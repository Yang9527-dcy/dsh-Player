/**
 * 极小的 PCM 播放器：AudioWorklet + 环形队列，段与段之间无缝衔接。
 * TTS 直接要 pcm/24k，这里不做任何解码，延迟最低。
 */

const WORKLET_SOURCE = /* js */ `
class PcmPlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.offset = 0
    this.gain = 1
    this.fadeLeft = 0
    this.fadeStep = 0
    this.starving = true
    this.port.onmessage = (event) => this.onMessage(event.data)
  }

  onMessage(message) {
    if (!message) return
    if (message.type === 'push') {
      const samples = message.samples
      if (samples && samples.length) {
        this.queue.push(samples)
        this.starving = false
      }
      return
    }
    if (message.type === 'flush') {
      this.queue.length = 0
      this.offset = 0
      this.gain = 1
      this.fadeLeft = 0
      this.starving = true
      return
    }
    if (message.type === 'fade') {
      const ms = message.ms || 80
      const frames = Math.max(1, Math.round(sampleRate * ms / 1000))
      this.fadeLeft = frames
      this.fadeStep = this.gain / frames
    }
  }

  process(_inputs, outputs) {
    const channel = outputs[0][0]
    let starvedNow = false

    for (let i = 0; i < channel.length; i++) {
      while (this.queue.length && this.offset >= this.queue[0].length) {
        this.queue.shift()
        this.offset = 0
      }
      let sample = 0
      if (this.queue.length) {
        sample = this.queue[0][this.offset++]
      } else {
        starvedNow = true
      }
      if (this.fadeLeft > 0) {
        this.fadeLeft--
        this.gain = Math.max(0, this.gain - this.fadeStep)
        if (this.fadeLeft === 0) {
          this.queue.length = 0
          this.offset = 0
          this.gain = 1
        }
      }
      channel[i] = sample * this.gain
    }

    if (starvedNow && !this.starving) {
      this.starving = true
      this.port.postMessage({ type: 'starved' })
    }
    return true
  }
}

registerProcessor('pcm-player', PcmPlayerProcessor)
`

export class PcmPlayer {
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private moduleUrl: string | null = null
  private rate = 0
  private initPromise: Promise<void> | null = null
  underruns = 0

  /** 按给定采样率准备播放链路；采样率变化会重建 AudioContext。 */
  async ensure(rate: number): Promise<void> {
    if (this.ctx && this.rate === rate && this.initPromise) {
      await this.initPromise
      await this.resume()
      return
    }
    await this.close()
    this.rate = rate
    const Ctor: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    let ctx: AudioContext
    try {
      ctx = new Ctor({ sampleRate: rate })
    } catch {
      ctx = new Ctor()
    }
    this.ctx = ctx

    const blob = new Blob([WORKLET_SOURCE], { type: 'text/javascript' })
    this.moduleUrl = URL.createObjectURL(blob)
    const url = this.moduleUrl

    this.initPromise = (async () => {
      await ctx.audioWorklet.addModule(url)
      if (this.ctx !== ctx) return
      const node = new AudioWorkletNode(ctx, 'pcm-player', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      })
      node.port.onmessage = (event) => {
        const data = event.data as { type?: string } | undefined
        if (data?.type === 'starved') this.underruns += 1
      }
      node.connect(ctx.destination)
      this.node = node
    })()

    await this.initPromise
    await this.resume()
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume()
      } catch {
        /* 用户手势尚未到达时忽略 */
      }
    }
  }

  push(samples: Float32Array) {
    if (!this.node) throw new Error('播放器尚未初始化')
    this.node.port.postMessage({ type: 'push', samples }, [samples.buffer])
  }

  flush() {
    this.node?.port.postMessage({ type: 'flush' })
  }

  fadeOut(ms = 80) {
    this.node?.port.postMessage({ type: 'fade', ms })
  }

  /** 把一条 PCM(16bit LE) 流灌进播放队列。 */
  async playStream(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader()
    let carry: Uint8Array | null = null
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        let bytes: Uint8Array = carry ? concatBytes(carry, value) : value
        carry = null
        if (bytes.byteLength & 1) {
          carry = bytes.slice(bytes.byteLength - 1)
          bytes = bytes.slice(0, bytes.byteLength - 1)
        }
        if (bytes.byteLength === 0) continue
        this.push(int16ToFloat32(bytes))
      }
    } finally {
      reader.releaseLock()
    }
  }

  async close(): Promise<void> {
    this.node?.disconnect()
    this.node = null
    this.initPromise = null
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

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a, 0)
  out.set(b, a.byteLength)
  return out
}

function int16ToFloat32(bytes: Uint8Array): Float32Array {
  const count = bytes.byteLength >> 1
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2)
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}
