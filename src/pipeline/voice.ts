import type { AppConfig } from '../config/schema'
import { Recorder, encodeWav } from '../audio'
import { EndpointDetector } from '../audio/vad'
import { transcribe } from '../services/siliconflow'
import type { ScreenGrabber } from '../vision/screen'

export type VoicePhase = 'off' | 'listening' | 'recognizing'

export interface VoiceHandlers {
  onPhase: (phase: VoicePhase) => void
  onLevel: (db: number) => void
  /** 自动模式的底噪校准状态，用来在界面上显示「校准中…」 */
  onCalibration?: (state: { calibrating: boolean; floorDb: number; thresholdDb: number }) => void
  /** asrMs 是从停录到拿到文字的时间，界面用它算「松手到出声」 */
  onUtterance: (text: string, image: string | null, asrMs: number) => void
  onError: (message: string) => void
}

/** 开口前多留一点，别把第一个字切掉 */
const PREROLL_SECONDS = 0.25
/** 常开录音时，多久没说话就裁一次旧缓冲 */
const TRIM_INTERVAL_SECONDS = 30
/** 裁完保留最近这么多秒 */
const KEEP_SECONDS = 5

/**
 * 语音输入控制器。
 * - PTT：beginPtt() / endPtt()，录音只在按键期间存在。
 * - 自动：startAuto()，录音**一直开着**，靠端点检测在缓冲区里切片，
 *   不用每句话都重开麦克风（省 100~300ms，也没有开关麦的爆音）。
 */
export class VoiceController {
  private recorder: Recorder | null = null
  private detector: EndpointDetector | null = null
  private phase: VoicePhase = 'off'
  private auto = false
  private busy = false
  private utteranceFrom = 0
  private lastTrimAt = 0
  private lastCalibrating: boolean | null = null

  constructor(
    private readonly getConfig: () => AppConfig,
    private readonly grabber: ScreenGrabber,
    private readonly handlers: VoiceHandlers,
  ) {}

  get currentPhase(): VoicePhase {
    return this.phase
  }

  get autoRunning(): boolean {
    return this.auto
  }

  async beginPtt(): Promise<void> {
    if (this.busy || this.phase !== 'off') return
    await this.startPttCapture()
  }

  async endPtt(): Promise<void> {
    if (this.phase !== 'listening') return
    await this.finishPtt()
  }

  async startAuto(): Promise<void> {
    if (this.auto) return
    this.auto = true
    await this.startAutoCapture()
    if (this.phase !== 'listening') this.auto = false
  }

  async stopAuto(): Promise<void> {
    this.auto = false
    await this.stopCapture()
  }

  async dispose(): Promise<void> {
    this.auto = false
    await this.stopCapture()
  }

  private setPhase(phase: VoicePhase): void {
    if (this.phase === phase) return
    this.phase = phase
    this.handlers.onPhase(phase)
  }

  private async startPttCapture(): Promise<void> {
    this.detector = null
    const recorder = new Recorder({ onFrame: (db) => this.handlers.onLevel(db) })
    this.recorder = recorder
    try {
      await recorder.start()
    } catch (error) {
      this.recorder = null
      this.setPhase('off')
      this.handlers.onError(error instanceof Error ? error.message : String(error))
      return
    }
    this.setPhase('listening')
  }

  private async startAutoCapture(): Promise<void> {
    const config = this.getConfig()
    this.detector = new EndpointDetector({
      thresholdDb: config.input.thresholdDb,
      silenceMs: config.input.silenceMs,
      minSpeechMs: config.input.minSpeechMs,
      maxUtteranceMs: config.input.maxUtteranceMs,
      calibrateMs: 2000,
      frameMs: 32,
    })

    const recorder = new Recorder({ onFrame: (db) => this.onAutoFrame(db) })
    this.recorder = recorder
    try {
      await recorder.start()
    } catch (error) {
      this.recorder = null
      this.detector = null
      this.setPhase('off')
      this.handlers.onError(error instanceof Error ? error.message : String(error))
      return
    }

    this.utteranceFrom = 0
    this.lastTrimAt = 0
    this.lastCalibrating = null
    this.setPhase('listening')
  }

  private onAutoFrame(db: number): void {
    this.handlers.onLevel(db)
    const detector = this.detector
    const recorder = this.recorder
    if (!detector || !recorder) return

    for (const event of detector.push(db)) {
      if (event.type === 'speech-start') {
        const preroll = Math.round(recorder.rate * PREROLL_SECONDS)
        this.utteranceFrom = Math.max(recorder.availableFrom, recorder.totalSamples - preroll)
        continue
      }
      if (event.reason !== 'short') void this.finishAuto()
    }

    // 校准状态变化时上报一次，界面好显示「校准中…」
    if (detector.calibrating !== this.lastCalibrating) {
      this.lastCalibrating = detector.calibrating
      this.handlers.onCalibration?.({
        calibrating: detector.calibrating,
        floorDb: detector.noiseFloor,
        thresholdDb: detector.currentThreshold,
      })
    }

    // 一直没人说话时裁掉旧缓冲，避免常开录音把内存撑爆
    if (!detector.active) {
      const rate = recorder.rate
      if (recorder.totalSamples - this.lastTrimAt > rate * TRIM_INTERVAL_SECONDS) {
        this.lastTrimAt = recorder.totalSamples
        recorder.discardBefore(recorder.totalSamples - rate * KEEP_SECONDS)
      }
    }
  }

  private async finishAuto(): Promise<void> {
    const recorder = this.recorder
    if (!recorder || this.busy) return
    this.busy = true
    this.setPhase('recognizing')

    try {
      const imagePromise = this.grabber.active
        ? this.grabber.grab().catch(() => null)
        : Promise.resolve(null)

      const { samples, sampleRate } = recorder.snapshot(this.utteranceFrom)
      recorder.discardBefore(recorder.totalSamples)
      this.lastTrimAt = recorder.totalSamples
      const image = await imagePromise

      const wav = encodeWav(samples, sampleRate)
      const startedAt = performance.now()
      const text = (await transcribe(wav, this.getConfig().speech)).trim()
      const asrMs = Math.round(performance.now() - startedAt)

      if (text) this.handlers.onUtterance(text, image, asrMs)
    } catch (error) {
      this.handlers.onError(error instanceof Error ? error.message : String(error))
    } finally {
      this.busy = false
      this.setPhase(this.auto ? 'listening' : 'off')
    }
  }

  private async finishPtt(): Promise<void> {
    const recorder = this.recorder
    if (!recorder || this.busy) return
    this.busy = true
    this.recorder = null
    this.setPhase('recognizing')

    try {
      // 截图和停录并行：截图要的是「用户刚说完那一刻」的画面
      const imagePromise = this.grabber.active
        ? this.grabber.grab().catch(() => null)
        : Promise.resolve(null)

      const { samples, sampleRate } = await recorder.stop()
      const image = await imagePromise
      const wav = encodeWav(samples, sampleRate)
      const startedAt = performance.now()
      const text = (await transcribe(wav, this.getConfig().speech)).trim()
      const asrMs = Math.round(performance.now() - startedAt)

      if (text) this.handlers.onUtterance(text, image, asrMs)
      else this.handlers.onError('没听清，再说一遍？')
    } catch (error) {
      this.handlers.onError(error instanceof Error ? error.message : String(error))
    } finally {
      this.busy = false
      this.setPhase('off')
    }
  }

  private async stopCapture(): Promise<void> {
    const recorder = this.recorder
    this.recorder = null
    this.detector = null
    if (recorder) {
      try {
        await recorder.cancel()
      } catch {
        /* 已释放 */
      }
    }
    this.setPhase('off')
  }
}
