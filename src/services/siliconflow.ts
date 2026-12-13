import type { SpeechConfig } from '../config/schema'
import { TONES, type Tone } from '../turn/tones'

export class SpeechError extends Error {
  status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'SpeechError'
    this.status = status
  }
}

async function describe(res: Response): Promise<string> {
  let detail = ''
  try {
    const text = await res.text()
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: { message?: string }; detail?: string }
      detail = parsed.message ?? parsed.error?.message ?? parsed.detail ?? text
    } catch {
      detail = text
    }
  } catch {
    /* 响应体不可读 */
  }
  const trimmed = detail.replace(/\s+/g, ' ').slice(0, 240)
  return `HTTP ${res.status}${trimmed ? ` — ${trimmed}` : ''}`
}

function authHeaders(cfg: SpeechConfig): HeadersInit {
  return { Authorization: `Bearer ${cfg.apiKey.trim()}` }
}

/** 429 是限流，不是配置错：等一秒自动重试一次，还失败就明确告诉用户。 */
async function withRateLimitRetry<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof SpeechError) || error.status !== 429) throw error
    await new Promise((resolve) => setTimeout(resolve, 1200))
    if (signal?.aborted) throw error
    try {
      return await run()
    } catch (second) {
      if (second instanceof SpeechError && second.status === 429) {
        throw new SpeechError(
          '服务端限流了（429 RPM limit exceeded）：这一分钟请求太多。等十几秒再说话，或者换一个不限流的识别/合成模型。',
          429,
        )
      }
      throw second
    }
  }
}

function endpoint(cfg: SpeechConfig, path: string): string {
  return `${cfg.baseUrl.replace(/\/+$/, '')}${path}`
}

/** 硅基流动要求合成文本里不要夹空格；中文之间顺手清掉。 */
function sanitizeForTts(text: string): string {
  return text
    .replace(/([\u3000-\u9fff\uff00-\uffef])[ \t]+/g, '$1')
    .replace(/[ \t]+([\u3000-\u9fff\uff00-\uffef])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface TtsOptions {
  tone: Tone
  voice?: string
  speed?: number
  gain?: number
  sampleRate?: number
  useToneInstruction?: boolean
}

/** 组装 /audio/speech 的请求体，语气指令拼在 <|endofprompt|> 之前。 */
export function buildTtsBody(text: string, cfg: SpeechConfig, options: TtsOptions): Record<string, unknown> {
  const tone = TONES[options.tone] ?? TONES.neutral
  const spoken = sanitizeForTts(text)
  const instruction = options.useToneInstruction ?? cfg.useToneInstruction
  const speed = clamp((options.speed ?? cfg.speed) * tone.speed, 0.25, 4)
  const gain = clamp((options.gain ?? cfg.gain) + tone.gain, -10, 10)
  const body: Record<string, unknown> = {
    model: cfg.ttsModel,
    voice: options.voice ?? cfg.voice,
    input: instruction ? `${tone.hint}<|endofprompt|>${spoken}` : spoken,
    response_format: 'pcm',
    sample_rate: options.sampleRate ?? cfg.sampleRate,
    stream: true,
    speed: Number(speed.toFixed(2)),
    gain: Number(gain.toFixed(1)),
  }
  return body
}

/** 发起一次流式合成，返回未解析的响应（body 就是 PCM 流）。 */
export async function synthesize(
  text: string,
  cfg: SpeechConfig,
  options: TtsOptions,
  signal?: AbortSignal,
): Promise<Response> {
  if (!cfg.apiKey.trim()) throw new SpeechError('还没有填写 API Key')
  const res = await withRateLimitRetry(
    () =>
      fetch(endpoint(cfg, '/audio/speech'), {
        method: 'POST',
        headers: { ...authHeaders(cfg), 'Content-Type': 'application/json' },
        body: JSON.stringify(buildTtsBody(text, cfg, options)),
        signal,
      }).then(async (response) => {
        if (!response.ok) throw new SpeechError(await describe(response), response.status)
        return response
      }),
    signal,
  )
  if (!res.body) throw new SpeechError('服务端没有返回音频流')
  return res
}

/** 语音识别：先把 SenseVoice 试掉，失败再换兜底模型。 */
export async function transcribe(
  audio: Blob,
  cfg: SpeechConfig,
  signal?: AbortSignal,
): Promise<string> {
  if (!cfg.apiKey.trim()) throw new SpeechError('还没有填写 API Key')
  const models = [cfg.asrModel, cfg.asrFallbackModel].filter((m): m is string => Boolean(m && m.trim()))
  let lastError: unknown = null

  for (const model of models) {
    try {
      const text = await withRateLimitRetry(async () => {
        const form = new FormData()
        form.append('file', audio, audio.type.includes('wav') ? 'speech.wav' : 'speech.webm')
        form.append('model', model)
        const res = await fetch(endpoint(cfg, '/audio/transcriptions'), {
          method: 'POST',
          headers: authHeaders(cfg),
          body: form,
          signal,
        })
        if (!res.ok) throw new SpeechError(await describe(res), res.status)
        const payload = (await res.json()) as { text?: string }
        return (payload.text ?? '').trim()
      }, signal)
      return text
    } catch (error) {
      lastError = error
      if (signal?.aborted) throw error
    }
  }

  throw lastError instanceof Error ? lastError : new SpeechError('识别失败')
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}
