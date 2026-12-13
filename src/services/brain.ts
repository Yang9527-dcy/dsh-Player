import type { AppConfig } from '../config/schema'

export interface BrainHistoryItem {
  role: 'user' | 'assistant'
  text: string
}

export interface BrainTurn {
  text: string
  system: string
  maxTokens: number
  temperature: number
  /** data:image/jpeg;base64,... */
  imageDataUrl?: string
  /** 之前的对话（只带文字，不带历史截图，省 token 也省带宽） */
  history?: BrainHistoryItem[]
}

export type BrainEvent =
  | { type: 'start' }
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string }

export interface BrainClient {
  run(turn: BrainTurn, signal?: AbortSignal): AsyncGenerator<BrainEvent>
  dispose(): void
}

export interface BridgeModel {
  provider: string
  id: string
  name: string
  inputModalities: string[] | null
  reasoning: { efforts: Array<{ id: string; name: string }>; defaultEffort: string | null } | null
}

/** 桥的健康信息，用来在设置页挑模型。 */
export interface BridgeHealth {
  ok: boolean
  providers: Array<{ id: string; name: string }>
  models: BridgeModel[]
  defaults: { provider: string; model: string }
}

interface BridgeEvent {
  type?: string
  text?: string
  message?: string
  code?: string
  provider?: string
  model?: string
}

/** 从 /v1/turn 反推出 /v1/health。 */
export function healthUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, '')
  const base = trimmed.replace(/\/v1\/turn$/, '')
  return `${base}/v1/health`
}

export async function probeBridge(endpoint: string, token: string): Promise<BridgeHealth> {
  const response = await fetch(healthUrl(endpoint), {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  })
  if (!response.ok) throw new Error(`插件返回 HTTP ${response.status}`)
  const payload = (await response.json()) as BridgeHealth
  if (!payload || payload.ok !== true) throw new Error('插件没有返回有效信息')
  return payload
}

/** 把最近几轮拼成「前情」，放在同一条用户消息里。 */
export function withHistory(text: string, history?: BrainHistoryItem[]): string {
  const items = (history ?? []).filter((item) => item.text.trim().length > 0).slice(-12)
  if (items.length === 0) return text
  const lines = items.map((item) => `${item.role === 'user' ? '玩家' : '你'}：${item.text.trim()}`)
  return `（前情，仅供参考，不要复述）\n${lines.join('\n')}\n\n（现在玩家说）\n${text}`
}

/** 与 DSH 里 dsh-voice-bridge 插件通信：POST 一条 NDJSON 流回来。 */
export class DshBridge implements BrainClient {
  constructor(
    private endpoint: string,
    private token: string,
    private route: { provider?: string; model?: string; reasoningEffort?: string } = {},
  ) {}

  dispose(): void {
    /* 无长连接需要关闭 */
  }

  async *run(turn: BrainTurn, signal?: AbortSignal): AsyncGenerator<BrainEvent> {
    const parts: Array<Record<string, unknown>> = []
    if (turn.imageDataUrl) {
      const comma = turn.imageDataUrl.indexOf(',')
      const data = comma >= 0 ? turn.imageDataUrl.slice(comma + 1) : turn.imageDataUrl
      parts.push({ type: 'image', mimeType: 'image/jpeg', data })
    }
    // 历史渲染成「前情」放在同一条消息里：插件侧只认单条 user 消息，
    // 而 assistant 角色在 DSH 里需要完整的 durable 结构，不值得为此冒险。
    parts.push({ type: 'text', text: withHistory(turn.text, turn.history) })

    let response: Response
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({
          system: turn.system,
          messages: [{ role: 'user', parts }],
          maxTokens: turn.maxTokens,
          temperature: turn.temperature,
          provider: this.route.provider || undefined,
          model: this.route.model || undefined,
          reasoningEffort: this.route.reasoningEffort || undefined,
        }),
        signal,
      })
    } catch {
      if (signal?.aborted) return
      throw new Error(`连不上插件 ${this.endpoint}，确认 DSH 在运行且插件已启用`)
    }

    if (!response.ok) {
      let detail = ''
      try {
        detail = await response.text()
      } catch {
        /* 忽略 */
      }
      if (response.status === 401) throw new Error('令牌不匹配：插件 config.token 与设置里的要一致')
      throw new Error(`插件返回 HTTP ${response.status}${detail ? `：${detail.slice(0, 160)}` : ''}`)
    }
    if (!response.body) throw new Error('插件没有返回数据流')

    yield { type: 'start' }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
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

          let event: BridgeEvent
          try {
            event = JSON.parse(line) as BridgeEvent
          } catch {
            continue
          }

          if (event.type === 'delta' && typeof event.text === 'string') {
            yield { type: 'delta', text: event.text }
          } else if (event.type === 'done') {
            yield { type: 'done' }
            return
          } else if (event.type === 'error') {
            throw new Error(event.message || '大脑返回错误')
          }
        }
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* 已释放 */
      }
    }

    yield { type: 'done' }
  }
}

const DEMO_SCRIPT = [
  '嗯？[curious]你卡在这儿多久了？',
  '[excited]诶——这个角度其实可以啊，[curious]不过左边那块板子是不是快撑不住了？',
  '[teasing]行吧，你开心就好。',
]

/** 没接插件时用的假大脑：验证分段、语气、播放链路。 */
export class DemoBrain implements BrainClient {
  private turns = 0

  async *run(_turn: BrainTurn, signal?: AbortSignal): AsyncGenerator<BrainEvent> {
    const line = DEMO_SCRIPT[this.turns++ % DEMO_SCRIPT.length]
    yield { type: 'start' }
    await sleep(240, signal)
    for (const char of line) {
      if (signal?.aborted) return
      yield { type: 'delta', text: char }
      await sleep(26, signal)
    }
    yield { type: 'done' }
  }

  dispose(): void {
    /* 无资源 */
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = window.setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

export function createBrain(config: AppConfig): BrainClient {
  if (config.brain.mode === 'dsh') {
    return new DshBridge(config.brain.endpoint, config.brain.token, {
      provider: config.brain.provider,
      model: config.brain.model,
      reasoningEffort: config.brain.reasoningEffort,
    })
  }
  return new DemoBrain()
}
