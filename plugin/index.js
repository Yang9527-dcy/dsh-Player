/**
 * dsh-voice-bridge —— 给伴玩端用的本地语音桥。
 *
 * 只做一件事：把「一张截图 + 一句话」变成一条流式的模型回答。
 *   POST /v1/turn   → NDJSON 流（start / delta / usage / done / error）
 *   GET  /v1/health → 可用路由与模型
 *
 * 设计取舍：
 * - 用 HTTP 分块流而不是 WebSocket：请求-响应单向就够，客户端 abort 即取消，
 *   不需要自己实现帧协议，也没有额外依赖。
 * - 不经过 agent loop：不挂工具、不写会话，首字延迟就是模型首字延迟。
 * - 只监听 127.0.0.1；token 非空时才校验，避免本机随手开发被卡住。
 */

import http from 'node:http'
import { Buffer } from 'node:buffer'

export const name = 'voice-bridge'

/** 只需要模型服务；attachments 按需取用，缺失时降级为纯文本。 */
export const inject = ['llm']

const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 8 * 1024 * 1024

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '600',
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ port?: number, token?: string, provider?: string, model?: string }} config
 */
export function apply(ctx, config = {}) {
  const settings = {
    port: Number.isFinite(Number(config.port)) ? Number(config.port) : 7811,
    token: typeof config.token === 'string' ? config.token.trim() : '',
    provider: typeof config.provider === 'string' ? config.provider.trim() : '',
    model: typeof config.model === 'string' ? config.model.trim() : '',
    reasoningEffort: typeof config.reasoningEffort === 'string' ? config.reasoningEffort.trim() : '',
  }

  const server = http.createServer((req, res) => {
    // 任何一条分支抛出的异常都不能变成 unhandled rejection：宿主会直接退出。
    Promise.resolve()
      .then(() => handle(ctx, settings, req, res))
      .catch((error) => {
        console.warn(`[voice-bridge] 请求处理失败：${error?.message ?? error}`)
        try {
          writeJson(res, 500, { error: String(error?.message ?? error) })
        } catch {
          /* 响应已结束 */
        }
      })
  })

  server.on('upgrade', (_req, socket) => socket.destroy())
  server.keepAliveTimeout = 15_000

  // HMR 重载时旧实例可能还占着端口，重试几次再放弃。
  let attempts = 0
  const listen = () => {
    server.listen(settings.port, HOST, () => {
      console.log(`[voice-bridge] ready on http://${HOST}:${settings.port}/v1/turn`)
    })
  }
  server.on('error', (error) => {
    attempts += 1
    if (attempts <= 3 && error.code === 'EADDRINUSE') {
      setTimeout(listen, 300)
      return
    }
    console.warn(`[voice-bridge] 监听 ${HOST}:${settings.port} 失败：${error.message}`)
  })
  listen()

  ctx.effect(
    () => () => {
      try {
        server.closeAllConnections?.()
        server.close()
      } catch {
        /* 已关闭 */
      }
    },
    'voice-bridge.server',
  )
}

async function handle(ctx, settings, req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    res.end()
    return
  }

  let path = '/'
  try {
    path = new URL(req.url ?? '/', `http://${HOST}`).pathname
  } catch {
    path = '/'
  }

  if (settings.token && !isAuthorized(req, settings.token)) {
    writeJson(res, 401, { error: '令牌不匹配：插件 config.token 与伴玩端设置要一致' })
    return
  }

  if (req.method === 'GET' && (path === '/v1/health' || path === '/health')) {
    writeJson(res, 200, await health(ctx, settings))
    return
  }

  if (req.method === 'POST' && path === '/v1/turn') {
    await turn(ctx, settings, req, res)
    return
  }

  writeJson(res, 404, { error: `未知路径 ${path}` })
}

async function health(ctx, settings) {
  const providers = listProviders(ctx)
  const models = await listModels(ctx)

  // 顺带把每个模型支持的「思考强度」问出来，界面上才能给出可选项
  const detailed = []
  for (const model of models) {
    const entry = {
      provider: model.provider,
      id: model.id,
      name: model.name ?? model.id,
      inputModalities: model.inputModalities ?? null,
      reasoning: null,
    }
    try {
      const info = await ctx.llm.resolveModelInfo(model.provider, model.id)
      if (info?.reasoning) {
        entry.reasoning = {
          efforts: (info.reasoning.efforts ?? []).map((effort) => ({ id: effort.id, name: effort.name ?? effort.id })),
          defaultEffort: info.reasoning.defaultEffort ?? null,
        }
      }
    } catch (error) {
      console.warn(`[voice-bridge] 读取 ${model.provider}/${model.id} 的模型信息失败：${error?.message ?? error}`)
    }
    detailed.push(entry)
  }

  return {
    ok: true,
    turn: '/v1/turn',
    providers: providers.map((item) => ({ id: item.id, name: item.name ?? item.id })),
    models: detailed,
    defaults: { provider: settings.provider, model: settings.model },
  }
}

async function turn(ctx, settings, req, res) {
  let payload
  try {
    payload = await readJsonBody(req)
  } catch (error) {
    writeJson(res, 400, { error: String(error?.message ?? error) })
    return
  }

  const controller = new AbortController()
  let closed = false
  req.on('close', () => {
    if (!res.writableEnded) {
      closed = true
      controller.abort()
    }
  })

  res.writeHead(200, {
    ...CORS,
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  })
  req.socket?.setNoDelay?.(true)

  const send = (event) => {
    if (closed || res.writableEnded) return
    res.write(`${JSON.stringify(event)}\n`)
  }

  try {
    const route = await resolveRoute(ctx, settings, payload)
    if (!route) {
      send({
        type: 'error',
        code: 'NO_ROUTE',
        message: 'DSH 里没有可用的模型路由：先在 DSH 设置里选一个模型，或在伴玩端填 provider/model',
      })
      return
    }

    const messages = await buildMessages(ctx, payload)
    if (messages.length === 0) {
      send({ type: 'error', code: 'EMPTY_INPUT', message: '没有可发送的内容' })
      return
    }

    send({ type: 'start', provider: route.provider, model: route.model })

    // 思考强度：请求里带就用请求的，否则用插件配置；都没给就用模型默认
    const requestedEffort =
      typeof payload.reasoningEffort === 'string' && payload.reasoningEffort.trim()
        ? payload.reasoningEffort.trim()
        : typeof settings.reasoningEffort === 'string' && settings.reasoningEffort.trim()
          ? settings.reasoningEffort.trim()
          : undefined

    const stream = ctx.llm.stream({
      provider: route.provider,
      model: route.model,
      system: typeof payload.system === 'string' && payload.system.trim() ? payload.system : undefined,
      messages,
      maxTokens: positiveInt(payload.maxTokens),
      temperature: typeof payload.temperature === 'number' ? payload.temperature : undefined,
      reasoningEffort: requestedEffort,
      signal: controller.signal,
    })

    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') {
        send({ type: 'delta', text: chunk.text })
        continue
      }
      if (chunk.type === 'usage') {
        send({ type: 'usage', usage: chunk.usage })
        continue
      }
      if (chunk.type === 'finish') {
        const reason = chunk.reason ?? {}
        if (reason.kind === 'error' || reason.kind === 'aborted') {
          send({
            type: 'error',
            code: reason.failure?.code ?? 'LLM_FAILURE',
            message: reason.failure?.message ?? '模型调用失败',
          })
        } else {
          send({ type: 'done', reason: reason.kind ?? 'stop' })
        }
      }
    }
  } catch (error) {
    send({ type: 'error', code: 'BRIDGE_FAILURE', message: String(error?.message ?? error) })
  } finally {
    if (!res.writableEnded) res.end()
  }
}

async function resolveRoute(ctx, settings, payload) {
  let provider = String(payload.provider ?? '').trim() || settings.provider
  let model = String(payload.model ?? '').trim() || settings.model

  const models = await listModels(ctx)
  const vision = models.find((item) => Array.isArray(item.inputModalities) && item.inputModalities.includes('image'))

  if (!provider) {
    // 不能简单取第一个路由：可能是个没配模型的路由。以「真的有模型」为准。
    provider = (vision ?? models[0])?.provider ?? listProviders(ctx)[0]?.id ?? ''
  }

  if (!model) {
    const candidates = models.filter((item) => !provider || item.provider === provider)
    // 伴玩要看图，优先挑支持视觉的
    const preferred = candidates.find(
      (item) => Array.isArray(item.inputModalities) && item.inputModalities.includes('image'),
    )
    model = (preferred ?? candidates[0])?.id ?? ''
  }

  return provider && model ? { provider, model } : null
}

function listProviders(ctx) {
  try {
    const value = ctx.llm.listProviders()
    return Array.isArray(value) ? value : []
  } catch (error) {
    console.warn(`[voice-bridge] listProviders 失败：${error?.message ?? error}`)
    return []
  }
}

/**
 * `listModels(provider)` 是异步的，而且 provider 不能为空。
 * 传 undefined 会返回一个 rejected promise——没人 await 的话宿主进程会直接退出。
 */
async function listModels(ctx) {
  const found = new Map()
  for (const provider of listProviders(ctx)) {
    try {
      const value = await ctx.llm.listModels(provider.id)
      if (!Array.isArray(value)) continue
      for (const item of value) {
        if (item && typeof item.id === 'string') found.set(`${item.provider ?? provider.id}/${item.id}`, item)
      }
    } catch (error) {
      console.warn(`[voice-bridge] 读取 ${provider.id} 的模型列表失败：${error?.message ?? error}`)
    }
  }
  return [...found.values()]
}

async function buildMessages(ctx, payload) {
  const incoming = Array.isArray(payload.messages) ? payload.messages : []
  const messages = []

  for (const message of incoming) {
    if (!message || typeof message !== 'object') continue
    const content = []
    const parts = Array.isArray(message.parts) ? message.parts : []

    for (const part of parts) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'text') {
        const text = String(part.text ?? '')
        if (text.trim()) content.push({ type: 'text', text })
        continue
      }
      if (part.type === 'image') {
        const block = await toImageBlock(ctx, part)
        if (block) content.push(block)
      }
    }

    if (content.length > 0) {
      messages.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content })
    }
  }

  return messages
}

async function toImageBlock(ctx, part) {
  const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments
  if (!attachments || typeof attachments.saveImages !== 'function') return null

  const base64 = String(part.data ?? '')
  if (!base64) return null

  const bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  if (bytes.byteLength === 0) return null

  const mediaType = part.mimeType === 'image/png' ? 'image/png' : 'image/jpeg'
  const refs = await attachments.saveImages([{ data: bytes, mediaType, name: 'screen.jpg' }])
  const ref = refs?.[0]
  return ref ? { type: 'image', attachment: ref } : null
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0

    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(new Error(`请求体不是合法 JSON：${error.message}`))
      }
    })

    req.on('error', reject)
  })
}

function isAuthorized(req, token) {
  const header = req.headers.authorization ?? ''
  if (header === `Bearer ${token}`) return true
  try {
    return new URL(req.url ?? '/', `http://${HOST}`).searchParams.get('token') === token
  } catch {
    return false
  }
}

function writeJson(res, status, payload) {
  if (res.headersSent || res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    ...CORS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function positiveInt(value) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : undefined
}
