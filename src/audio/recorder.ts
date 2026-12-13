/**
 * 录音：AudioWorklet 抓原始 PCM，停录后重采样成 16k 单声道 WAV。
 * 硅基流动的识别接口只吃整段文件，所以这里不做流式。
 */

import { frameDb } from './vad'

const CAPTURE_WORKLET = /* js */ `
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.active = false
    this.port.onmessage = (event) => {
      if (!event.data) return
      if (event.data.type === 'start') this.active = true
      if (event.data.type === 'stop') this.active = false
    }
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (this.active && channel) this.port.postMessage(channel.slice(0))
    return true
  }
}
registerProcessor('pcm-capture', CaptureProcessor)
`

export interface RecorderOptions {
  /** 每 32ms 回调一次当前帧的 dBFS，用于电平表和 VAD。 */
  onFrame?: (db: number) => void
}

export class Recorder {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null
  private moduleUrl: string | null = null
  private chunks: Float32Array[] = []
  private pending: Float32Array[] = []
  private pendingLength = 0
  private frameSize = 1536
  private sampleRate = 48000
  /** 绝对采样数（含已丢弃的部分） */
  private received = 0
  /** 已经丢掉的绝对采样数 */
  private dropped = 0
  private readonly options: RecorderOptions
  recording = false

  constructor(options: RecorderOptions = {}) {
    this.options = options
  }

  async start(): Promise<void> {
    if (this.recording) return
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
        channelCount: 1,
      },
    })
    this.stream = stream
    const ctx = new AudioContext()
    this.ctx = ctx
    this.sampleRate = ctx.sampleRate
    this.frameSize = Math.max(256, Math.round((ctx.sampleRate * 32) / 1000))

    const blob = new Blob([CAPTURE_WORKLET], { type: 'text/javascript' })
    this.moduleUrl = URL.createObjectURL(blob)
    await ctx.audioWorklet.addModule(this.moduleUrl)

    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'pcm-capture')
    node.port.onmessage = (event) => {
      if (!this.recording) return
      const frame = event.data as Float32Array
      this.chunks.push(frame)
      this.received += frame.length
      if (!this.options.onFrame) return
      this.pending.push(frame)
      this.pendingLength += frame.length
      while (this.pendingLength >= this.frameSize) {
        const merged = new Float32Array(this.frameSize)
        let offset = 0
        while (offset < this.frameSize && this.pending.length > 0) {
          const head = this.pending[0]
          const take = Math.min(head.length, this.frameSize - offset)
          merged.set(take === head.length ? head : head.subarray(0, take), offset)
          offset += take
          if (take === head.length) this.pending.shift()
          else this.pending[0] = head.subarray(take)
        }
        this.pendingLength -= this.frameSize
        this.options.onFrame(frameDb(merged))
      }
    }
    const sink = ctx.createGain()
    sink.gain.value = 0
    source.connect(node)
    node.connect(sink)
    sink.connect(ctx.destination)

    this.node = node
    this.chunks = []
    this.pending = []
    this.pendingLength = 0
    this.received = 0
    this.dropped = 0
    this.recording = true
    node.port.postMessage({ type: 'start' })
    if (ctx.state === 'suspended') await ctx.resume()
  }

  /** 停止并返回合并后的单声道采样（原始采样率）。 */
  async stop(): Promise<{ samples: Float32Array; sampleRate: number }> {
    const rate = this.sampleRate
    if (this.recording) {
      this.recording = false
      this.node?.port.postMessage({ type: 'stop' })
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    const total = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const merged = new Float32Array(total)
    let offset = 0
    for (const chunk of this.chunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    this.chunks = []
    await this.release()
    return { samples: merged, sampleRate: rate }
  }

  async cancel(): Promise<void> {
    this.recording = false
    this.chunks = []
    this.pending = []
    this.pendingLength = 0
    await this.release()
  }

  /** 至今收到的采样总数（绝对坐标，不受丢弃影响）。 */
  get totalSamples(): number {
    return this.received
  }

  /** 当前录音采样率。 */
  get rate(): number {
    return this.sampleRate
  }

  /** 当前还能取到的最早采样位置。 */
  get availableFrom(): number {
    return this.dropped
  }

  /**
   * 取一段音频，不打断录音。自动模式靠这个在一条常开的录音流里切句。
   * @param fromSample 绝对采样位置
   */
  snapshot(fromSample = 0): { samples: Float32Array; sampleRate: number } {
    const start = Math.max(this.dropped, Math.min(this.received, Math.floor(fromSample)))
    const relativeStart = start - this.dropped
    const total = this.received - this.dropped
    const out = new Float32Array(Math.max(0, total - relativeStart))

    let global = 0
    let written = 0
    for (const chunk of this.chunks) {
      const from = Math.max(0, relativeStart - global)
      if (from < chunk.length) {
        out.set(from === 0 ? chunk : chunk.subarray(from), written)
        written += chunk.length - from
      }
      global += chunk.length
    }

    return { samples: out, sampleRate: this.sampleRate }
  }

  /** 丢掉某个位置之前的缓冲，避免常开录音一直涨内存。 */
  discardBefore(sample: number): void {
    const target = Math.min(this.received, Math.max(this.dropped, Math.floor(sample)))
    let drop = target - this.dropped
    while (drop > 0 && this.chunks.length > 0) {
      const head = this.chunks[0]
      if (head.length <= drop) {
        this.chunks.shift()
        drop -= head.length
        this.dropped += head.length
      } else {
        this.chunks[0] = head.subarray(drop)
        this.dropped += drop
        drop = 0
      }
    }
  }

  private async release(): Promise<void> {
    this.node?.disconnect()
    this.node = null
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
    if (this.moduleUrl) {
      URL.revokeObjectURL(this.moduleUrl)
      this.moduleUrl = null
    }
    if (this.ctx) {
      const ctx = this.ctx
      this.ctx = null
      try {
        await ctx.close()
      } catch {
        /* 已关闭 */
      }
    }
  }
}

/** Float32[-1,1] → 16k 单声道 PCM16 WAV */
export function encodeWav(samples: Float32Array, sampleRate: number, targetRate = 16000): Blob {
  const data = sampleRate === targetRate ? samples : resample(samples, sampleRate, targetRate)
  const buffer = new ArrayBuffer(44 + data.length * 2)
  const view = new DataView(buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + data.length * 2, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, targetRate, true)
  view.setUint32(28, targetRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, data.length * 2, true)
  let offset = 44
  for (let i = 0; i < data.length; i++, offset += 2) {
    const sample = Math.max(-1, Math.min(1, data[i]))
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input
  const ratio = from / to
  const length = Math.max(1, Math.round(input.length / ratio))
  const output = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const index = Math.floor(position)
    const frac = position - index
    const a = input[index] ?? 0
    const b = input[index + 1] ?? a
    output[i] = a + (b - a) * frac
  }
  return output
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}
