import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfig } from '../config/store'
import { player } from '../audio'
import { dbToPercent } from '../audio/vad'
import { matchesHotkey, isTypingTarget, isMouseHotkey, matchesMouseHotkey, mouseHotkeyLabel } from '../pipeline/hotkey'
import { desktop } from '../desktop/bridge'
import { VoiceController, type VoicePhase } from '../pipeline/voice'
import { ScreenGrabber } from '../vision/screen'
import { synthesize } from '../services/siliconflow'
import { createBrain } from '../services/brain'
import { Segmenter, type Segment } from '../turn/segmenter'
import { ToneMerger } from '../turn/merger'
import { TONES } from '../turn/tones'
import type { SpeechConfig } from '../config/schema'
import { Button, Pill } from '../components/ui'
import iconUrl from '../assets/icon.svg'

type Entry =
  | { kind: 'user'; id: string; text: string; image?: boolean }
  | {
      kind: 'assistant'
      id: string
      segments: Segment[]
      status: 'thinking' | 'speaking' | 'done' | 'error' | 'interrupted'
      error?: string
      timing?: { firstToken?: number; firstAudio?: number }
    }

function uid(): string {
  return Math.random().toString(36).slice(2, 10)
}

class SpeechQueue {
  private chain: Promise<void> = Promise.resolve()
  private controller = new AbortController()
  private firstAudio = false

  constructor(
    private speech: SpeechConfig,
    private onTick: (segment: Segment, phase: 'play' | 'done') => void,
    private onFirstAudio?: () => void,
  ) {}

  push(segment: Segment): void {
    const signal = this.controller.signal
    this.chain = this.chain
      .then(async () => {
        if (signal.aborted) return
        this.onTick(segment, 'play')
        const response = await synthesize(segment.text, this.speech, { tone: segment.tone }, signal)
        if (!this.firstAudio) {
          this.firstAudio = true
          this.onFirstAudio?.()
        }
        if (response.body) await player.playStream(response.body)
        this.onTick(segment, 'done')
      })
      .catch(() => {
        /* 单段失败不拖垮整轮 */
      })
  }

  drain(): Promise<void> {
    return this.chain
  }

  stop(): void {
    this.controller.abort()
    player.fadeOut(80)
  }
}

const PHASE_TEXT: Record<VoicePhase, string> = {
  off: '待机',
  listening: '正在听…',
  recognizing: '识别中…',
}

export function ChatPage() {
  const { config, update } = useConfig()
  const [entries, setEntries] = useState<Entry[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [voicePhase, setVoicePhase] = useState<VoicePhase>('off')
  const [level, setLevel] = useState(-100)
  const [notice, setNotice] = useState('')
  const [calibration, setCalibration] = useState<{ calibrating: boolean; thresholdDb: number } | null>(null)
  /** 装了原生全局钩子时，快捷键走钩子（全局可用、能长按）；否则走 local/globalShortcut */
  const [nativeHook, setNativeHook] = useState(false)
  const [screenOn, setScreenOn] = useState(false)
  const [autoOn, setAutoOn] = useState(false)

  const configRef = useRef(config)
  configRef.current = config

  const entriesRef = useRef(entries)
  entriesRef.current = entries

  const grabberRef = useRef<ScreenGrabber | null>(null)
  const controllerRef = useRef<VoiceController | null>(null)
  const phaseRef = useRef<VoicePhase>('off')
  const runTurnRef = useRef<(text: string, image?: string | null, asrMs?: number) => Promise<void>>(async () => {})
  const abortRef = useRef<AbortController | null>(null)
  const queueRef = useRef<SpeechQueue | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [entries])

  const runTurn = useCallback(async (rawText: string, image?: string | null, asrMs = 0) => {
    const text = rawText.trim()
    if (!text) return

    // 「松手」作为计时起点：ASR 已经花掉的时间补回来
    const anchor = performance.now() - asrMs

    // 带上最近几轮的文字上下文（历史截图不带，省 token）
    const history = entriesRef.current
      .slice(-12)
      .map((entry) => {
        if (entry.kind === 'user') return { role: 'user' as const, text: entry.text }
        const spoken = entry.segments.map((segment) => segment.text).join('')
        return spoken ? { role: 'assistant' as const, text: spoken } : null
      })
      .filter((item): item is { role: 'user' | 'assistant'; text: string } => item !== null)

    // 新的一轮就是打断：停掉上一轮的音频和请求
    abortRef.current?.abort()
    queueRef.current?.stop()

    const userId = uid()
    const replyId = uid()
    setEntries((prev) => [
      ...prev,
      { kind: 'user', id: userId, text, image: Boolean(image) },
      { kind: 'assistant', id: replyId, segments: [], status: 'thinking' },
    ])
    setBusy(true)
    setNotice('')

    const patchTiming = (patch: { firstToken?: number; firstAudio?: number }) => {
      setEntries((prev) =>
        prev.map((entry) =>
          entry.kind === 'assistant' && entry.id === replyId
            ? { ...entry, timing: { ...entry.timing, ...patch } }
            : entry,
        ),
      )
    }
    let firstToken = 0
    let produced = 0

    const controller = new AbortController()
    abortRef.current = controller
    const brain = createBrain(configRef.current)
    const segmenter = new Segmenter()
    const appendSegment = (segment: Segment) => {
      produced += 1
      setEntries((prev) =>
        prev.map((entry) =>
          entry.kind === 'assistant' && entry.id === replyId
            ? { ...entry, segments: [...entry.segments, segment], status: 'speaking' }
            : entry,
        ),
      )
    }
    const queue = new SpeechQueue(
      configRef.current.speech,
      (segment, tick) => {
        if (tick === 'play') appendSegment(segment)
      },
      () => patchTiming({ firstAudio: Math.round(performance.now() - anchor) }),
    )
    queueRef.current = queue

    // 硬上限：模型偶尔会忘了字数要求，别让它一口气念三十秒
    const MAX_SPOKEN_CHARS = 160
    let spokenChars = 0
    const pushSegment = (segment: Segment) => {
      if (spokenChars >= MAX_SPOKEN_CHARS) return
      spokenChars += segment.text.length
      queue.push(segment)
    }
    // 同语气的连续分段合成一次，少发几次 TTS；首段仍然立刻走
    const merger = new ToneMerger()
    const enqueue = (segment: Segment) => {
      for (const merged of merger.push(segment)) pushSegment(merged)
    }

    try {
      await player.ensure(configRef.current.speech.sampleRate)
    } catch {
      /* 播放器初始化失败也要继续跑文本 */
    }

    try {
      for await (const event of brain.run(
        {
          text,
          system: configRef.current.brain.systemPrompt,
          maxTokens: configRef.current.brain.maxTokens,
          temperature: configRef.current.brain.temperature,
          imageDataUrl: image ?? undefined,
          history,
        },
        controller.signal,
      )) {
        if (event.type === 'delta') {
          if (!firstToken) {
            firstToken = Math.round(performance.now() - anchor)
            patchTiming({ firstToken })
          }
          for (const segment of segmenter.push(event.text)) enqueue(segment)
        }
        if (event.type === 'error') throw new Error(event.message)
      }
      const tail = segmenter.flush()
      if (tail) enqueue(tail)
      for (const rest of merger.flush()) pushSegment(rest)
      await queue.drain()

      if (produced === 0) {
        // 推理型模型可能把预算全烧在思考上，一个字都没吐
        setEntries((prev) =>
          prev.map((entry) =>
            entry.kind === 'assistant' && entry.id === replyId
              ? { ...entry, status: 'error', error: '模型没有输出内容：可能是思考占满了预算，把「最大输出」调大试试' }
              : entry,
          ),
        )
        return
      }

      setEntries((prev) =>
        prev.map((entry) =>
          entry.kind === 'assistant' && entry.id === replyId ? { ...entry, status: 'done' } : entry,
        ),
      )
    } catch (error) {
      if (controller.signal.aborted) {
        // 被下一轮打断：保留已经说出去的话，不要留个「在想…」挂在原地
        setEntries((prev) =>
          prev.map((entry) =>
            entry.kind === 'assistant' && entry.id === replyId
              ? { ...entry, status: 'interrupted' }
              : entry,
          ),
        )
        return
      }
      const reason = error instanceof Error ? error.message : String(error)
      setEntries((prev) =>
        prev.map((entry) =>
          entry.kind === 'assistant' && entry.id === replyId
            ? { ...entry, status: 'error', error: reason }
            : entry,
        ),
      )
    } finally {
      brain.dispose()
      if (abortRef.current === controller) abortRef.current = null
      if (queueRef.current === queue) queueRef.current = null
      setBusy(false)
    }
  }, [])

  runTurnRef.current = runTurn

  // 语音控制器只建一次，配置通过 ref 读最新值
  useEffect(() => {
    const grabber = new ScreenGrabber()
    grabberRef.current = grabber
    const controller = new VoiceController(
      () => configRef.current,
      grabber,
      {
        onPhase: (phase) => {
          phaseRef.current = phase
          setVoicePhase(phase)
          if (phase === 'off') setLevel(-100)
        },
        onLevel: setLevel,
        onUtterance: (text, image, asrMs) => void runTurnRef.current(text, image, asrMs),
        onCalibration: (state) => setCalibration({ calibrating: state.calibrating, thresholdDb: state.thresholdDb }),
        onError: (message) => setNotice(message),
      },
    )
    controllerRef.current = controller
    return () => {
      void controller.dispose()
      grabber.dispose()
    }
  }, [])

  // 桌面端：把截图目标同步给主进程
  useEffect(() => {
    if (!desktop) return
    void desktop.setTarget(config.capture.targetId, config.capture.targetName)
  }, [config.capture.targetId, config.capture.targetName])

  // 探测有没有原生全局钩子
  useEffect(() => {
    const bridge = desktop
    if (!bridge?.capabilities) return
    void bridge
      .capabilities()
      .then((info) => setNativeHook(Boolean(info?.nativeHook)))
      .catch(() => setNativeHook(false))
  }, [])

  // 桌面端快捷键：有原生钩子就交给钩子（全局、可长按）；没有才用 globalShortcut
  useEffect(() => {
    const bridge = desktop
    if (!bridge) return

    if (nativeHook) {
      let alive = true
      void bridge.setHotkey(config.input.hotkey).then((ok) => {
        if (!alive) return
        if (!ok) setNotice(`全局钩子不认识「${config.input.hotkey}」，换一个键试试`)
      })
      return () => {
        alive = false
      }
    }

    if (isMouseHotkey(config.input.hotkey)) {
      // Electron 的 globalShortcut 只认键盘，鼠标侧键只能在应用窗口有焦点时用
      setNotice('鼠标键只在应用窗口有焦点时生效；游戏里请用键盘键')
      return
    }
    // 窗口有焦点时由本地监听处理（能拿到 keyup），别同时占着全局键
    if (document.hasFocus()) return
    let alive = true
    void bridge.setHotkey(config.input.hotkey).then((ok) => {
      if (!alive) return
      if (!ok) setNotice(`全局快捷键 ${config.input.hotkey} 注册失败，可能被别的程序占了`)
    })
    const off = bridge.onToggle(() => {
      const controller = controllerRef.current
      if (!controller) return
      if (phaseRef.current === 'off') void controller.beginPtt()
      else void controller.endPtt()
    })
    return () => {
      alive = false
      off()
    }
  }, [config.input.hotkey, nativeHook])

  // 原生钩子的按下/抬起：游戏里也能「按住说话」
  useEffect(() => {
    const bridge = desktop
    if (!bridge || !nativeHook || !bridge.onPttEdge) return
    return bridge.onPttEdge((edge) => {
      const current = configRef.current
      if (current.input.mode !== 'ptt') return
      const controller = controllerRef.current
      if (!controller) return
      if (edge === 'down') {
        if (current.input.trigger === 'hold') void controller.beginPtt()
        else if (phaseRef.current === 'off') void controller.beginPtt()
        else void controller.endPtt()
      } else if (current.input.trigger === 'hold') {
        void controller.endPtt()
      }
    })
  }, [nativeHook])

  // 窗口被聚焦时把全局快捷键让出来：本地事件能拿到 keyup，才做得了「按住说话」；
  // 失焦（回到游戏里）再交回全局，那边只能切换。
  useEffect(() => {
    const bridge = desktop
    if (!bridge || nativeHook) return
    // 启动时窗口通常已经是聚焦的，不会有 focus 事件，这里主动让一次
    if (document.hasFocus()) void bridge.setHotkey('')
    const onFocus = () => void bridge.setHotkey('')
    const onBlur = () => void bridge.setHotkey(configRef.current.input.hotkey)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // 鼠标侧键：没有原生钩子时只在窗口内有效
  useEffect(() => {
    if (nativeHook) return
    const onDown = (event: MouseEvent) => {
      const current = configRef.current
      if (!isMouseHotkey(current.input.hotkey)) return
      if (!matchesMouseHotkey(event, current.input.hotkey)) return
      event.preventDefault()
      const controller = controllerRef.current
      if (!controller) return
      if (current.input.mode !== 'ptt') {
        // 自动收音模式下这两个键不参与
        return
      }
      if (current.input.trigger === 'hold') {
        void controller.beginPtt()
      } else if (phaseRef.current === 'off') {
        void controller.beginPtt()
      } else {
        void controller.endPtt()
      }
    }
    const onUp = (event: MouseEvent) => {
      const current = configRef.current
      if (current.input.trigger !== 'hold' || current.input.mode !== 'ptt') return
      if (!isMouseHotkey(current.input.hotkey)) return
      if (!matchesMouseHotkey(event, current.input.hotkey)) return
      void controllerRef.current?.endPtt()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('mouseup', onUp, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('mouseup', onUp, true)
    }
  }, [])

  // 键盘：没有原生钩子时，窗口有焦点就走本地事件
  useEffect(() => {
    if (nativeHook) return
    const down = (event: KeyboardEvent) => {
      const current = configRef.current
      if (isMouseHotkey(current.input.hotkey)) return
      if (current.input.mode !== 'ptt') return
      if (isTypingTarget(event.target)) return
      if (!matchesHotkey(event, current.input.hotkey)) return
      event.preventDefault()
      if (event.repeat) return
      if (current.input.trigger === 'hold') {
        void controllerRef.current?.beginPtt()
      } else if (phaseRef.current === 'off') {
        void controllerRef.current?.beginPtt()
      } else {
        void controllerRef.current?.endPtt()
      }
    }
    const up = (event: KeyboardEvent) => {
      const current = configRef.current
      if (current.input.trigger !== 'hold' || current.input.mode !== 'ptt') return
      if (isMouseHotkey(current.input.hotkey)) return
      if (!matchesHotkey(event, current.input.hotkey)) return
      void controllerRef.current?.endPtt()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  const stopTurn = () => {
    abortRef.current?.abort()
    queueRef.current?.stop()
  }

  const toggleScreen = async () => {
    const grabber = grabberRef.current
    if (!grabber) return
    if (screenOn) {
      grabber.dispose()
      setScreenOn(false)
      setNotice('已关闭屏幕捕获，之后只听声音')
      return
    }
    try {
      await grabber.enable()
      setScreenOn(true)
      setNotice('屏幕已接通：每一轮说话都会带一张截图')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const toggleAuto = async () => {
    const controller = controllerRef.current
    if (!controller) return
    if (autoOn) {
      await controller.stopAuto()
      setAutoOn(false)
      return
    }
    // 在「按键说话」模式下点它，顺便把模式切过来，省得再去设置页
    if (config.input.mode !== 'vad') {
      update((draft) => {
        draft.input.mode = 'vad'
      })
      setNotice('已切换到自动收音')
    }
    await controller.startAuto()
    setAutoOn(true)
  }

  // 设置里切回按键模式时，把常开的自动收音停掉
  useEffect(() => {
    if (config.input.mode === 'vad' || !autoOn) return
    void controllerRef.current?.stopAuto()
    setAutoOn(false)
  }, [config.input.mode, autoOn])

  const holding = voicePhase !== 'off'
  const mode = config.input.mode
  const triggerLabel = isMouseHotkey(config.input.hotkey)
    ? mouseHotkeyLabel(config.input.hotkey)
    : config.input.hotkey
  // 触发方式由用户选：按住说话 / 按一下切换
  const holdToTalk = config.input.trigger === 'hold'
  const triggerHint = holdToTalk ? `按住 ${triggerLabel} 说话，松开发送` : `按 ${triggerLabel} 开始，再按一次结束`

  return (
    <div className="chat">
      <header className="chat-head">
        <div>
          <h1>对话</h1>
          <p>
            {holdToTalk
              ? `${triggerHint}；说完会自动带一张截图。`
              : `${triggerHint}；自动模式则按底噪断句。`}
          </p>
        </div>
        <div className="chat-head-actions">
          <Pill tone={config.brain.mode === 'dsh' ? 'ok' : 'neutral'}>
            {config.brain.mode === 'dsh' ? 'DSH 大脑' : '演示大脑'}
          </Pill>
          <Button variant={screenOn ? 'primary' : 'default'} small onClick={toggleScreen}>
            {screenOn ? '屏幕已开' : '开屏幕'}
          </Button>
          <Button variant={autoOn ? 'primary' : 'default'} small onClick={() => void toggleAuto()}>
            {autoOn ? '自动收音中' : '自动收音'}
          </Button>
          {busy ? (
            <Button variant="ghost" small onClick={stopTurn}>
              打断
            </Button>
          ) : null}
        </div>
      </header>

      <div className="chat-scroll">
        {entries.length === 0 ? (
          <div className="empty">
            <img className="empty-mark" src={iconUrl} alt="" />
            <h2>先说一句话</h2>
            <p>
              在设置里填好硅基流动的 API Key，点「试听两句」确认音色；
              {triggerHint}，或者直接在下面打字。
            </p>
          </div>
        ) : null}

        {entries.map((entry) =>
          entry.kind === 'user' ? (
            <div key={entry.id} className="bubble bubble-user">
              {entry.text}
              {entry.image ? <span className="with-image">含截图</span> : null}
            </div>
          ) : (
            <div key={entry.id} className="bubble bubble-bot">
              {entry.segments.length === 0 ? (
                <div className="thinking">
                  {entry.status === 'thinking' ? (
                    <>
                      <span className="dot" />
                      <span className="dot" />
                      <span className="dot" />
                    </>
                  ) : null}
                  <em>
                    {entry.status === 'error'
                      ? '出错了'
                      : entry.status === 'interrupted'
                        ? '已打断'
                        : '在想…'}
                  </em>
                </div>
              ) : (
                entry.segments.map((segment, index) => (
                  <div key={`${entry.id}-${index}`} className="seg-line">
                    <span className={`tone-chip tone-${segment.tone}`}>
                      {TONES[segment.tone]?.label ?? segment.tone}
                    </span>
                    <span>{segment.text}</span>
                  </div>
                ))
              )}
              {entry.status === 'error' ? <p className="bubble-error">{entry.error}</p> : null}
              {entry.timing && (entry.timing.firstToken || entry.timing.firstAudio) ? (
                <div className="bubble-timing">
                  {entry.timing.firstToken ? `首字 ${entry.timing.firstToken}ms` : ''}
                  {entry.timing.firstToken && entry.timing.firstAudio ? ' · ' : ''}
                  {entry.timing.firstAudio ? `出声 ${entry.timing.firstAudio}ms` : ''}
                </div>
              ) : null}
            </div>
          ),
        )}
        <div ref={bottomRef} />
      </div>

      <div className="status-strip">
        <span className={holding ? 'status-dot status-dot-on' : 'status-dot'} />
        <span className="status-text">
          {calibration?.calibrating && voicePhase === 'listening'
            ? '校准底噪…'
            : mode === 'vad'
              ? autoOn
                ? PHASE_TEXT[voicePhase]
                : '自动收音未开启'
              : PHASE_TEXT[voicePhase]}
        </span>
        <div className="meter">
          <div className="meter-fill" style={{ width: `${dbToPercent(level)}%` }} />
        </div>
        <span className="status-hint">{notice || triggerHint}</span>
      </div>

      <div className="composer">
        <button
          type="button"
          className={holding ? 'mic-btn mic-btn-on' : 'mic-btn'}
          onClick={
            holdToTalk
              ? undefined
              : () => {
                  const controller = controllerRef.current
                  if (!controller) return
                  if (phaseRef.current === 'off') void controller.beginPtt()
                  else void controller.endPtt()
                }
          }
          onPointerDown={holdToTalk ? () => void controllerRef.current?.beginPtt() : undefined}
          onPointerUp={holdToTalk ? () => void controllerRef.current?.endPtt() : undefined}
          onPointerLeave={holdToTalk ? () => void controllerRef.current?.endPtt() : undefined}
          disabled={mode === 'vad'}
        >
          {voicePhase === 'listening'
            ? holdToTalk
              ? '松开发送'
              : '再按结束'
            : voicePhase === 'recognizing'
              ? '识别中'
              : holdToTalk
                ? '按住说'
                : `按 ${triggerLabel} 说话`}
        </button>
        <textarea
          className="composer-input"
          rows={1}
          placeholder="也可以直接打字…（Enter 发送 / Shift+Enter 换行）"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              const value = input
              setInput('')
              void runTurn(value)
            }
          }}
        />
        <Button
          variant="primary"
          onClick={() => {
            const value = input
            setInput('')
            void runTurn(value)
          }}
          disabled={!input.trim()}
        >
          发送
        </Button>
      </div>
    </div>
  )
}
