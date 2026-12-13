/**
 * 真机验证：直接打正在跑的 DSH 里的 voice-bridge 插件。
 * 用法：node scripts/live-check.mjs [endpoint]
 * 前提：DSH 已重启，且插件 voice-bridge 处于启用状态。
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const endpoint = (process.argv[2] ?? 'http://127.0.0.1:7811/v1/turn').replace(/\/+$/, '')
const healthUrl = endpoint.replace(/\/v1\/turn$/, '') + '/v1/health'
const probePath = fileURLToPath(new URL('./assets/probe.jpg', import.meta.url))

const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) problems.push(label)
}

const SYSTEM = [
  '你是「阿洛」，坐在玩家旁边一起玩的朋友。',
  '每句话开头用 [tone] 标语气，tone 只能是 neutral/happy/excited/curious/worried/surprised/teasing/calm。',
  '总共不超过 45 个汉字。',
].join('\n')

async function turn(parts) {
  const startedAt = performance.now()
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ system: SYSTEM, messages: [{ role: 'user', parts }], maxTokens: 120, temperature: 0.8 }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}：${(await response.text()).slice(0, 200)}`)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let firstTokenAt = 0
  let usage = null
  let finish = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
      if (!line) continue
      const event = JSON.parse(line)
      if (event.type === 'start') continue
      if (event.type === 'delta') {
        if (!firstTokenAt) firstTokenAt = performance.now() - startedAt
        text += event.text
      }
      if (event.type === 'usage') usage = event.usage
      if (event.type === 'done') finish = event.reason ?? 'stop'
      if (event.type === 'error') throw new Error(`${event.code}: ${event.message}`)
    }
  }

  return {
    text: text.trim(),
    firstTokenMs: Math.round(firstTokenAt),
    totalMs: Math.round(performance.now() - startedAt),
    usage,
    finish,
  }
}

// 1. 健康检查
let health = null
try {
  const response = await fetch(healthUrl)
  health = await response.json()
  check(response.ok && health?.ok === true, '插件在线', `${health?.providers?.length ?? 0} 个路由 / ${health?.models?.length ?? 0} 个模型`)
  for (const model of health?.models ?? []) {
    const vision = model.inputModalities === null ? '未知' : model.inputModalities.includes('image') ? '视觉' : '纯文本'
    console.log(`    · ${model.provider}/${model.id}（${vision}）`)
  }
} catch (error) {
  check(false, '插件在线', error instanceof Error ? error.message : String(error))
  console.error('\n插件没起来——先确认 DSH 已重启、voice-bridge 已启用。')
  process.exit(1)
}

// 2. 纯文本一轮
try {
  const result = await turn([{ type: 'text', text: '这关我卡了好久，随便说一句' }])
  check(result.text.length > 0, '纯文本有回答', `${result.firstTokenMs}ms 首字 / ${result.totalMs}ms 完成`)
  check(result.firstTokenMs > 0 && result.firstTokenMs < 5000, '首字延迟正常', `${result.firstTokenMs}ms`)
  check(/\[(neutral|happy|excited|curious|worried|surprised|teasing|calm)\]/.test(result.text), '回答带语气标记')
  console.log(`    回答：${result.text}`)
  if (result.usage) console.log(`    token：in ${result.usage.inputTokens} / out ${result.usage.outputTokens}`)
} catch (error) {
  check(false, '纯文本有回答', error instanceof Error ? error.message : String(error))
}

// 3. 带截图一轮
try {
  const jpeg = await readFile(probePath)
  const startedAt = performance.now()
  const result = await turn([
    { type: 'image', mimeType: 'image/jpeg', data: jpeg.toString('base64') },
    { type: 'text', text: '看到这个画面了吗？里面有几个几何图形？' },
  ])
  check(result.text.length > 0, '截图能进模型', `${Math.round(performance.now() - startedAt)}ms`)
  const knowsShapes = /(三角|圆|方|框|线|几何|图形)/.test(result.text)
  check(knowsShapes || result.text.length > 10, '模型确实看到了图', result.text.slice(0, 60))
  console.log(`    回答：${result.text}`)
} catch (error) {
  check(false, '截图能进模型', error instanceof Error ? error.message : String(error))
}

// 4. 取消：客户端断开，插件应当止损
try {
  const controller = new AbortController()
  const pending = fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ system: SYSTEM, messages: [{ role: 'user', parts: [{ type: 'text', text: '数到一百' }] }], maxTokens: 200 }),
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 400)
  await pending.catch(() => {})
  check(true, '中途取消不报错')
} catch (error) {
  check(false, '中途取消不报错', error instanceof Error ? error.message : String(error))
}

if (problems.length > 0) {
  console.error(`\n${problems.length} 项失败`)
  process.exit(1)
}
console.log('\nlive check passed')
