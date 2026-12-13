/**
 * 端点检测：按底噪自适应的能量 VAD。
 *
 * 不引入模型，先把「底噪校准 + 阈值 + 静音断句」这条路走通；
 * 后面要换 Silero 只需要替换 push(db) 的来源。
 */

export interface VadOptions {
  /** 用户设置的基准阈值（dBFS），实际阈值不会低于它 */
  thresholdDb: number
  /** 静音多久算说完 */
  silenceMs: number
  /** 短于这个时长当误触丢弃 */
  minSpeechMs: number
  /** 超过这个时长强制断句 */
  maxUtteranceMs: number
  /** 启动时用多少毫秒估底噪 */
  calibrateMs: number
  /** 每帧时长 */
  frameMs: number
}

export type VadEvent =
  | { type: 'speech-start' }
  | { type: 'speech-end'; reason: 'silence' | 'max' | 'short'; durationMs: number }

/** 连续多少帧超过阈值才算开口（90ms @32ms 帧） */
const ONSET_FRAMES = 3
/** 迟滞：低于阈值这么多才算静音，避免句尾抖动 */
const HYSTERESIS_DB = 4

/** 底噪上限：再吵的房间也按这个算，否则阈值会被顶到听不见人声 */
export const FLOOR_CEILING_DB = -25
/** 阈值至少比底噪高这么多 */
export const THRESHOLD_MARGIN_DB = 10
/** 阈值最多在基准上抬这么多 */
export const MAX_LIFT_DB = 25

/** 取分位数：用 P20 估底噪，比平均值抗偶发噪声。 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return -60
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))
  return sorted[index]
}

/** 由底噪和用户基准算出实际阈值（校准和手动测量共用这一条规则）。 */
export function adaptiveThreshold(floorDb: number, baseDb: number): number {
  const floor = Math.min(floorDb, FLOOR_CEILING_DB)
  return Math.min(Math.max(floor + THRESHOLD_MARGIN_DB, baseDb), baseDb + MAX_LIFT_DB)
}

export class EndpointDetector {
  private readonly options: VadOptions
  private levels: number[] = []
  private calibrated = false
  private floor = -60
  private threshold: number
  private state: 'idle' | 'speech' = 'idle'
  private aboveFrames = 0
  private belowFrames = 0
  private speechMs = 0
  private elapsedMs = 0
  private lastLevel = -100

  constructor(options: VadOptions) {
    this.options = options
    this.threshold = options.thresholdDb
  }

  get level(): number {
    return this.lastLevel
  }

  get noiseFloor(): number {
    return this.floor
  }

  get currentThreshold(): number {
    return this.threshold
  }

  get active(): boolean {
    return this.state === 'speech'
  }

  get calibrating(): boolean {
    return !this.calibrated
  }

  reset(): void {
    this.state = 'idle'
    this.aboveFrames = 0
    this.belowFrames = 0
    this.speechMs = 0
  }

  push(db: number): VadEvent[] {
    this.lastLevel = db
    this.elapsedMs += this.options.frameMs

    if (!this.calibrated) {
      this.levels.push(db)
      if (this.elapsedMs >= this.options.calibrateMs) this.calibrate()
      return []
    }

    const events: VadEvent[] = []

    if (this.state === 'idle') {
      if (db > this.threshold) {
        this.aboveFrames += 1
        if (this.aboveFrames >= ONSET_FRAMES) {
          this.state = 'speech'
          this.speechMs = this.aboveFrames * this.options.frameMs
          this.belowFrames = 0
          events.push({ type: 'speech-start' })
        }
      } else {
        this.aboveFrames = 0
      }
      return events
    }

    this.speechMs += this.options.frameMs

    if (db < this.threshold - HYSTERESIS_DB) this.belowFrames += 1
    else this.belowFrames = 0

    const silentMs = this.belowFrames * this.options.frameMs
    if (silentMs >= this.options.silenceMs) {
      // 有效发声时长要扣掉尾部的静音，否则「咳一声」也会被当成一句话
      const voicedMs = Math.max(0, this.speechMs - silentMs)
      events.push(this.end(voicedMs < this.options.minSpeechMs ? 'short' : 'silence', voicedMs))
      return events
    }

    if (this.speechMs >= this.options.maxUtteranceMs) {
      events.push(this.end('max', this.speechMs))
      return events
    }

    return events
  }

  private end(reason: 'silence' | 'max' | 'short', durationMs: number): VadEvent {
    this.reset()
    return { type: 'speech-end', reason, durationMs }
  }

  /** 取前 20% 分位当底噪：比平均值更抗偶发噪声。 */
  private calibrate(): void {
    // 校准期如果正好有大声音（音乐、说话），底噪会被抬高，阈值跟着飙到听不见人声。
    // 这里两头都夹住：底噪不高于 -25dB，阈值不高于「基准 + 25dB」。
    this.floor = Math.min(percentile(this.levels, 0.2), FLOOR_CEILING_DB)
    this.threshold = adaptiveThreshold(this.floor, this.options.thresholdDb)
    this.calibrated = true
  }
}

/** 归一化采样 → dBFS（-100 兜底）。 */
export function frameDb(samples: Float32Array): number {
  if (samples.length === 0) return -100
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  if (!Number.isFinite(rms) || rms <= 1e-6) return -100
  return 20 * Math.log10(rms)
}

export function dbToPercent(db: number, min = -70, max = -10): number {
  const value = ((db - min) / (max - min)) * 100
  return Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0))
}
