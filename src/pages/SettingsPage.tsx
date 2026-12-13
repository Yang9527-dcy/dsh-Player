import { useEffect, useRef, useState } from 'react'
import {
  applyPersonaName,
  ASR_MODELS,
  DEFAULT_SYSTEM_PROMPT,
  detectPersonaId,
  HOTKEYS,
  PERSONA_PRESETS,
  personaName,
  SAMPLE_RATES,
  TTS_MODELS,
  VOICES,
} from '../config/schema'
import { useConfig } from '../config/store'
import { measureNoiseFloor, player, Recorder, encodeWav, type NoiseFloorResult } from '../audio'
import { dbToPercent } from '../audio/vad'
import { synthesize, transcribe } from '../services/siliconflow'
import { createBrain, probeBridge, type BridgeHealth } from '../services/brain'
import { desktop } from '../desktop/bridge'
import { TONES, type Tone } from '../turn/tones'
import type { SpeechConfig } from '../config/schema'
import {
  Button,
  Card,
  HotkeyRecorder,
  PasswordInput,
  Pill,
  Row,
  Segmented,
  Select,
  Slider,
  Switch,
  TextInput,
  Textarea,
} from '../components/ui'

function message(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** 下拉里的「自定义音色」哨兵值，不会真的当音色发出去 */
const CUSTOM_VOICE = '__custom__'

function formatClock(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function SettingsPage() {
  const { config, update, reset, savedAt } = useConfig()
  const speech = config.speech
  const keyReady = speech.apiKey.trim().length > 0
  const customVoice = !VOICES.some((voice) => voice.id === speech.voice)
  const [hookReady, setHookReady] = useState(false)

  useEffect(() => {
    void desktop
      ?.capabilities?.()
      .then((info) => setHookReady(Boolean(info?.nativeHook)))
      .catch(() => setHookReady(false))
  }, [])
  const activePersona = config.brain.personaId ?? detectPersonaId(config.brain.systemPrompt)

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>设置</h1>
          <p>所有配置只存在这台机器上，改完立即生效。</p>
        </div>
        <div className="page-head-actions">
          <span className="save-state">已自动保存 · {formatClock(savedAt)}</span>
          <Button variant="ghost" onClick={reset}>
            恢复默认
          </Button>
        </div>
      </header>

      <Card
        title="语音服务"
        desc="语音识别和语音合成共用一把 Key，在 cloud.siliconflow.cn 生成。"
        aside={<Pill tone={keyReady ? 'ok' : 'warn'}>{keyReady ? '已配置' : '待填写'}</Pill>}
      >
        <Row label="API Key" hint="仅存本机">
          <PasswordInput
            value={speech.apiKey}
            placeholder="sk-…"
            onChange={(value) => update((draft) => void (draft.speech.apiKey = value))}
          />
        </Row>
        <Row label="服务地址" hint="填到 /v1 为止">
          <TextInput
            value={speech.baseUrl}
            mono
            placeholder="https://api.siliconflow.cn/v1"
            onChange={(value) => update((draft) => void (draft.speech.baseUrl = value))}
          />
        </Row>
      </Card>

      <Card title="语音识别" desc="整段上传，没有流式；录完立刻发。">
        <Row label="识别模型">
          <Select
            value={speech.asrModel}
            options={ASR_MODELS}
            onChange={(value) => update((draft) => void (draft.speech.asrModel = value))}
          />
        </Row>
        <Row label="兜底模型" hint="主模型报错时自动改用它">
          <Select
            value={speech.asrFallbackModel}
            options={ASR_MODELS}
            onChange={(value) => update((draft) => void (draft.speech.asrFallbackModel = value))}
          />
        </Row>
        <Row label="试一下" hint="录一段，听听它认得准不准">
          <AsrProbe speech={speech} />
        </Row>
      </Card>

      <Card title="语音合成" desc="要 pcm 裸流，端侧直接灌进播放器，不做解码。">
        <Row label="合成模型">
          <Select
            value={speech.ttsModel}
            options={TTS_MODELS}
            onChange={(value) => update((draft) => void (draft.speech.ttsModel = value))}
          />
        </Row>
        <Row
          label="音色"
          hint={customVoice ? '填自定义音色 ID（克隆音色用）' : undefined}
        >
          <div className="stack">
            <Select
              value={customVoice ? CUSTOM_VOICE : speech.voice}
              options={[...VOICES, { id: CUSTOM_VOICE, name: '自定义音色…' }]}
              onChange={(value) =>
                update((draft) => {
                  draft.speech.voice = value === CUSTOM_VOICE ? '' : value
                })
              }
            />
            {customVoice ? (
              <TextInput
                value={speech.voice}
                mono
                placeholder="speech:音色名:cmxxxxxxxx:yyyyyyyy"
                onChange={(value) => update((draft) => void (draft.speech.voice = value))}
              />
            ) : null}
          </div>
        </Row>
        <Row label="采样率">
          <Select
            value={String(speech.sampleRate)}
            options={SAMPLE_RATES.map((rate) => ({ id: String(rate), name: `${rate} Hz` }))}
            onChange={(value) => update((draft) => void (draft.speech.sampleRate = Number(value)))}
          />
        </Row>
        <Row label="语速" hint="语气还会在此基础上再微调">
          <Slider
            value={speech.speed}
            min={0.5}
            max={1.6}
            step={0.02}
            suffix="×"
            onChange={(value) => update((draft) => void (draft.speech.speed = value))}
          />
        </Row>
        <Row label="音量增益">
          <Slider
            value={speech.gain}
            min={-6}
            max={6}
            step={0.5}
            suffix=" dB"
            onChange={(value) => update((draft) => void (draft.speech.gain = value))}
          />
        </Row>
        <Row label="语气指令" hint="在正文前拼一句「用…的语气说」，用 <|endofprompt|> 分隔">
          <Switch
            checked={speech.useToneInstruction}
            onChange={(checked) => update((draft) => void (draft.speech.useToneInstruction = checked))}
          />
        </Row>
        <Row label="试听" hint="两段不同语气，验证拼接是否无缝">
          <TtsProbe speech={speech} />
        </Row>
      </Card>

      <Card
        title="大脑"
        desc="接本机 DSH：需要装好 dsh-voice-bridge 插件。演示模式不发网络请求。"
        aside={
          <Pill tone={config.brain.mode === 'dsh' ? 'ok' : 'neutral'}>
            {config.brain.mode === 'dsh' ? 'DSH' : '演示'}
          </Pill>
        }
      >
        <Row label="接入方式">
          <Segmented
            value={config.brain.mode}
            options={[
              { value: 'demo', label: '演示（假数据）' },
              { value: 'dsh', label: 'DSH 插件' },
            ]}
            onChange={(value) => update((draft) => void (draft.brain.mode = value))}
          />
        </Row>
        <Row label="插件地址">
          <TextInput
            value={config.brain.endpoint}
            mono
            placeholder="http://127.0.0.1:7811/v1/turn"
            onChange={(value) => update((draft) => void (draft.brain.endpoint = value))}
          />
        </Row>
        <Row label="访问令牌" hint="和 DSH 插件里的 token 保持一致">
          <PasswordInput
            value={config.brain.token}
            onChange={(value) => update((draft) => void (draft.brain.token = value))}
          />
        </Row>
        <Row label="模型" hint="都留空就行：等于让插件自动挑，优先带视觉的">
          <div className="inline">
            <TextInput
              value={config.brain.model}
              mono
              placeholder="留空 = 自动选"
              onChange={(value) => update((draft) => void (draft.brain.model = value))}
            />
            <TextInput
              value={config.brain.provider}
              mono
              placeholder="留空 = 自动"
              onChange={(value) => update((draft) => void (draft.brain.provider = value))}
            />
          </div>
        </Row>
        <Row label="温度">
          <Slider
            value={config.brain.temperature}
            min={0}
            max={1.5}
            step={0.05}
            onChange={(value) => update((draft) => void (draft.brain.temperature = value))}
          />
        </Row>
        <Row label="思考强度" hint="off 最快最省；deepseek 系默认是 high">
          <TextInput
            value={config.brain.reasoningEffort ?? ''}
            mono
            placeholder="留空 = 模型默认"
            onChange={(value) => update((draft) => void (draft.brain.reasoningEffort = value))}
          />
        </Row>
        <Row label="最大输出" hint="token 上限，越小越快">
          <Slider
            value={config.brain.maxTokens}
            min={64}
            max={800}
            step={8}
            onChange={(value) => update((draft) => void (draft.brain.maxTokens = value))}
          />
        </Row>
        <Row label="人设" hint="选一个会覆盖下面的提示词">
          <div className="stack">
            <div className="inline">
              <Select
                value={activePersona}
                options={[
                  ...PERSONA_PRESETS.map((preset) => ({ id: preset.id, name: preset.name })),
                  { id: 'custom', name: '自定义' },
                ]}
                onChange={(value) => {
                  const preset = PERSONA_PRESETS.find((item) => item.id === value)
                  if (!preset) return
                  update((draft) => {
                    // 换人设不动名字：玩家自己改的名字要留着
                    draft.brain.systemPrompt = applyPersonaName(preset.prompt, personaName(draft.brain.systemPrompt))
                    draft.brain.personaId = preset.id
                  })
                }}
              />
              <Button
                variant="ghost"
                onClick={() =>
                  update((draft) => {
                    draft.brain.systemPrompt = applyPersonaName(
                      DEFAULT_SYSTEM_PROMPT,
                      personaName(draft.brain.systemPrompt),
                    )
                    draft.brain.personaId = 'partner'
                  })
                }
              >
                恢复默认
              </Button>
            </div>
            <p className="probe-note">
              {activePersona === 'custom'
                ? '当前是自定义文案'
                : PERSONA_PRESETS.find((item) => item.id === activePersona)?.desc}
            </p>
          </div>
        </Row>
        <Row label="系统提示词" wide hint="人设 + 输出协议都在这里，可以自己改">
          <Textarea
            value={config.brain.systemPrompt}
            rows={12}
            onChange={(value) =>
              update((draft) => {
                draft.brain.systemPrompt = value
                // 手改过就不再跟着预设升级，避免下次把改的内容冲掉
                draft.brain.personaId = 'custom'
              })
            }
          />
        </Row>
        <Row label="连通性测试" wide>
          <BrainProbe />
        </Row>
      </Card>

      <Card title="截图" desc="每次说完话自动抓一张，和文字一起送进大脑。">
        <Row label="抓取目标" wide hint="抓窗口比抓全屏省 token，也不会把别的窗口拍进去">
          <CapturePicker />
        </Row>
      </Card>

      <Card title="交互" desc="自动收音已经接好：每次开启先测 2 秒底噪，之后按阈值断句。">
        <Row label="说话方式">
          <Segmented
            value={config.input.mode}
            options={[
              { value: 'ptt', label: '按键说话' },
              { value: 'vad', label: '自动收音' },
            ]}
            onChange={(value) => update((draft) => void (draft.input.mode = value))}
          />
        </Row>
        <Row label="触发方式" hint="长按更像对讲机；切换适合鼠标侧键和后台热键">
          <Segmented
            value={config.input.trigger}
            options={[
              { value: 'hold', label: '按住说话' },
              { value: 'toggle', label: '按一下切换' },
            ]}
            onChange={(value) => update((draft) => void (draft.input.trigger = value))}
          />
        </Row>
        <Row label="快捷键">
          <div className="inline">
            <HotkeyRecorder
              value={config.input.hotkey}
              onChange={(value) => update((draft) => void (draft.input.hotkey = value))}
            />
            <Select
              value=""
              options={[{ id: '', name: '常用…' }, ...HOTKEYS.map((key) => ({ id: key, name: key }))]}
              onChange={(value) => {
                if (value) update((draft) => void (draft.input.hotkey = value))
              }}
            />
          </div>
        </Row>
        <Row label="快捷键说明" wide>
          {hookReady ? (
            <p className="probe-note">
              <b>已启用原生全局钩子</b>：键盘键和鼠标键都能在游戏里用，「按住说话」也是全局生效的。
              <br />
              注意：全局键鼠钩子属于系统级监听，个别带反作弊的网游可能把它判为可疑行为；
              遇到游戏异常或封号风险时，把触发方式改成「按一下切换」并换用键盘键。
            </p>
          ) : (
            <p className="probe-note">
              支持键盘键和鼠标键（中键 / 侧键 1 / 侧键 2）。原生钩子没装成，
              <b>「按住说话」只在应用窗口有焦点时可用</b>——窗口失焦时走 Electron 全局快捷键，
              它只发按下事件、拿不到抬起，所以那边自动退化成「按一下切换」。
            </p>
          )}
        </Row>
        <Row label="底噪" hint="自己测一下，看它到底听到多少">
          <NoiseFloorProbe baseDb={config.input.thresholdDb} />
        </Row>
        <Row label="触发阈值" hint="基准值；实测底噪偏高时会自动往上抬，最多高 25dB">
          <Slider
            value={config.input.thresholdDb}
            min={-70}
            max={-20}
            step={1}
            suffix=" dB"
            onChange={(value) => update((draft) => void (draft.input.thresholdDb = value))}
          />
        </Row>
        <Row label="静音断句" hint="说话停顿多久算说完">
          <Slider
            value={config.input.silenceMs}
            min={300}
            max={2000}
            step={50}
            suffix=" ms"
            onChange={(value) => update((draft) => void (draft.input.silenceMs = value))}
          />
        </Row>
        <Row label="最短语音" hint="短于这个时长的声音当误触丢弃">
          <Slider
            value={config.input.minSpeechMs}
            min={100}
            max={1000}
            step={50}
            suffix=" ms"
            onChange={(value) => update((draft) => void (draft.input.minSpeechMs = value))}
          />
        </Row>
        <Row label="最长一句" hint="超时强制断句，防止一直录">
          <Slider
            value={config.input.maxUtteranceMs}
            min={5000}
            max={60000}
            step={1000}
            suffix=" ms"
            onChange={(value) => update((draft) => void (draft.input.maxUtteranceMs = value))}
          />
        </Row>
      </Card>

      <div className="tone-table">
        <div className="tone-table-head">语气闭集（大脑只能从这 8 个里选）</div>
        <div className="tone-chips">
          {(Object.keys(TONES) as Tone[]).map((tone) => (
            <span key={tone} className={`tone-chip tone-${tone}`}>
              <b>{tone}</b>
              <i>{TONES[tone].label}</i>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

function NoiseFloorProbe({ baseDb }: { baseDb: number }) {
  const { update } = useConfig()
  const [state, setState] = useState<'idle' | 'measuring' | 'done' | 'error'>('idle')
  const [result, setResult] = useState<NoiseFloorResult | null>(null)
  const [applied, setApplied] = useState<number | null>(null)
  const [level, setLevel] = useState(-100)
  const [error, setError] = useState('')

  const run = async () => {
    setError('')
    setResult(null)
    setApplied(null)
    setState('measuring')
    try {
      const measured = await measureNoiseFloor({ baseDb, onLevel: setLevel })
      setResult(measured)
      // 测完直接写进去，不给用户抄数字的机会
      const value = Math.round(measured.thresholdDb)
      update((draft) => {
        draft.input.thresholdDb = value
      })
      setApplied(value)
      setState('done')
    } catch (err) {
      setError(message(err))
      setState('error')
    }
  }

  return (
    <div className="probe">
      <div className="probe-actions">
        <Button variant="primary" onClick={() => void run()} disabled={state === 'measuring'}>
          {state === 'measuring' ? '正在测（2 秒，别说话）…' : '测一下底噪'}
        </Button>
        {state === 'measuring' ? (
          <div className="meter" style={{ flex: 1, minWidth: 120 }}>
            <div className="meter-fill" style={{ width: `${dbToPercent(level)}%` }} />
          </div>
        ) : null}
      </div>
      {result ? (
        <p className="probe-result">
          实测底噪 <b>{Math.round(result.floorDb)} dB</b>
          {applied !== null ? (
            <>
              {' '}
              → 已把触发阈值设为 <b>{applied} dB</b>，自动收音立刻按这个走。
            </>
          ) : null}
          <span className="probe-meta">（{result.frames} 帧）</span>
        </p>
      ) : null}
      {state === 'error' ? <p className="probe-error">{error}</p> : null}
    </div>
  )
}

function CapturePicker() {
  const { config, update } = useConfig()
  const [targets, setTargets] = useState<Array<{ id: string; name: string; kind: string }>>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const refresh = async () => {
    if (!desktop) return
    setLoading(true)
    setError('')
    try {
      setTargets(await desktop.listTargets())
    } catch (err) {
      setError(message(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  if (!desktop) {
    return <p className="probe-note">网页版每次都要在系统弹窗里选一次屏幕；桌面版可以固定抓某个窗口。</p>
  }

  const options = [
    { id: '', name: '主屏（整个显示器）' },
    ...targets.map((target) => ({
      id: target.id,
      name: `${target.kind === 'window' ? '窗口' : '屏幕'} · ${target.name}`,
    })),
  ]

  return (
    <div className="probe">
      <div className="inline">
        <Select
          value={config.capture.targetId}
          options={options}
          onChange={(value) => {
            const hit = targets.find((target) => target.id === value)
            update((draft) => {
              draft.capture.targetId = value
              draft.capture.targetName = hit?.name ?? ''
            })
          }}
        />
        <Button variant="ghost" onClick={() => void refresh()} disabled={loading}>
          {loading ? '读取中…' : '刷新列表'}
        </Button>
      </div>
      {config.capture.targetId ? (
        <p className="probe-note">当前锁定：{config.capture.targetName || config.capture.targetId}</p>
      ) : (
        <p className="probe-note">当前抓主屏。选中某个游戏窗口可以只拍游戏画面。</p>
      )}
      {error ? <p className="probe-error">{error}</p> : null}
    </div>
  )
}

function AsrProbe({ speech }: { speech: SpeechConfig }) {
  const [state, setState] = useState<'idle' | 'recording' | 'working' | 'done' | 'error'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [cost, setCost] = useState(0)
  const recorder = useRef<Recorder | null>(null)
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current)
      void recorder.current?.cancel()
    },
    [],
  )

  const start = async () => {
    setError('')
    setResult('')
    if (!speech.apiKey.trim()) {
      setError('还没有填写 API Key，先把上面的 Key 粘进来')
      setState('error')
      return
    }
    const rec = new Recorder()
    recorder.current = rec
    try {
      await rec.start()
      setState('recording')
      const startedAt = performance.now()
      timer.current = window.setInterval(() => {
        setElapsed(Math.round((performance.now() - startedAt) / 100) / 10)
      }, 100)
    } catch (err) {
      setError(message(err))
      setState('error')
    }
  }

  const stop = async () => {
    if (timer.current) {
      window.clearInterval(timer.current)
      timer.current = null
    }
    const rec = recorder.current
    if (!rec) return
    setState('working')
    try {
      const { samples, sampleRate } = await rec.stop()
      const wav = encodeWav(samples, sampleRate)
      const startedAt = performance.now()
      const text = await transcribe(wav, speech)
      setCost(Math.round(performance.now() - startedAt))
      setResult(text || '（没听清）')
      setState('done')
    } catch (err) {
      setError(message(err))
      setState('error')
    }
  }

  return (
    <div className="probe">
      <div className="probe-actions">
        {state === 'recording' ? (
          <Button variant="danger" onClick={stop}>
            停止并识别 · {elapsed.toFixed(1)}s
          </Button>
        ) : (
          <Button variant="primary" onClick={start} disabled={state === 'working'}>
            {state === 'working' ? '识别中…' : '开始录音'}
          </Button>
        )}
        {state === 'done' ? <span className="probe-meta">耗时 {cost} ms</span> : null}
      </div>
      {state === 'done' ? <p className="probe-result">{result}</p> : null}
      {state === 'error' ? <p className="probe-error">{error}</p> : null}
    </div>
  )
}

const PREVIEW: Array<{ tone: Tone; text: string }> = [
  { tone: 'excited', text: '诶——这个角度其实可以啊，' },
  { tone: 'curious', text: '不过左边那块板子是不是快撑不住了？' },
]

function TtsProbe({ speech }: { speech: SpeechConfig }) {
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle')
  const [error, setError] = useState('')
  const [firstByte, setFirstByte] = useState<number | null>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => () => abort.current?.abort(), [])

  const play = async () => {
    setError('')
    setFirstByte(null)
    if (!speech.apiKey.trim()) {
      setError('还没有填写 API Key，先把上面的 Key 粘进来')
      setState('error')
      return
    }
    if (!speech.voice.trim()) {
      setError('先选一个音色，或者在上面的输入框里填自定义音色 ID')
      setState('error')
      return
    }
    setState('working')
    const controller = new AbortController()
    abort.current = controller
    try {
      await player.ensure(speech.sampleRate)
      for (const [index, segment] of PREVIEW.entries()) {
        const startedAt = performance.now()
        const response = await synthesize(segment.text, speech, { tone: segment.tone }, controller.signal)
        if (index === 0) setFirstByte(Math.round(performance.now() - startedAt))
        if (!response.body) throw new Error('没有音频流')
        await player.playStream(response.body)
      }
      setState('idle')
    } catch (err) {
      if (controller.signal.aborted) {
        setState('idle')
        return
      }
      setError(message(err))
      setState('error')
    }
  }

  return (
    <div className="probe">
      <div className="probe-actions">
        <Button variant="primary" onClick={play} disabled={state === 'working'}>
          {state === 'working' ? '合成中…' : '试听两句'}
        </Button>
        <Button variant="ghost" onClick={() => { abort.current?.abort(); player.fadeOut(120) }}>
          停止
        </Button>
        {firstByte !== null ? <span className="probe-meta">首包 {firstByte} ms</span> : null}
      </div>
      {state === 'error' ? <p className="probe-error">{error}</p> : null}
    </div>
  )
}

function BrainProbe() {
  const { config, update } = useConfig()
  const [state, setState] = useState<'idle' | 'running' | 'error'>('idle')
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [cost, setCost] = useState(0)
  const [health, setHealth] = useState<BridgeHealth | null>(null)
  const [checking, setChecking] = useState(false)

  const check = async () => {
    setChecking(true)
    setError('')
    setHealth(null)
    try {
      setHealth(await probeBridge(config.brain.endpoint, config.brain.token))
    } catch (err) {
      setError(message(err))
    } finally {
      setChecking(false)
    }
  }

  const run = async () => {
    setError('')
    setText('')
    setState('running')
    const brain = createBrain(config)
    const startedAt = performance.now()
    let first = 0
    try {
      for await (const event of brain.run({
        text: '在吗？随便说一句',
        system: config.brain.systemPrompt,
        maxTokens: config.brain.maxTokens,
        temperature: config.brain.temperature,
      })) {
        if (event.type === 'delta') {
          if (!first) first = Math.round(performance.now() - startedAt)
          setText((prev) => prev + event.text)
        }
        if (event.type === 'error') throw new Error(event.message)
      }
      setCost(first || Math.round(performance.now() - startedAt))
      setState('idle')
    } catch (err) {
      setError(message(err))
      setState('error')
    } finally {
      brain.dispose()
    }
  }

  const isDemo = config.brain.mode === 'demo'
  // 和插件里的选路规则保持一致：优先第一个带视觉的模型
  const autoPick =
    health?.models.find((model) => model.inputModalities?.includes('image')) ?? health?.models[0] ?? null
  // 当前实际会用的模型（用户选过就用选的，否则用自动挑的那个）
  const focused = health?.models.find((model) => model.id === config.brain.model) ?? autoPick

  return (
    <div className="probe">
      <div className="probe-actions">
        <Button variant="primary" onClick={run} disabled={state === 'running'}>
          {state === 'running' ? '等待首个字…' : '发一句试试'}
        </Button>
        <Button variant="ghost" onClick={check} disabled={checking || isDemo}>
          {checking ? '检查中…' : '检查插件'}
        </Button>
        {cost > 0 ? <span className="probe-meta">首字 {cost} ms</span> : null}
      </div>

      {isDemo ? <p className="probe-note">演示模式不发网络请求；接了插件再切到「DSH 插件」。</p> : null}

      {health ? (
        <div className="models">
          <div className="models-head">
            可用模型（点一下填进上面的模型）
            {health.providers.length > 0 ? <span className="probe-meta"> · {health.providers.map((p) => p.name).join(' / ')}</span> : null}
          </div>
          {!config.brain.model && autoPick ? (
            <p className="probe-note">
              模型留空 → 自动用 <b>{autoPick.provider}/{autoPick.id}</b>
              {autoPick.inputModalities?.includes('image') ? '（带视觉）' : '（注意：这个没有视觉）'}
            </p>
          ) : null}
          <div className="model-chips">
            {health.models.length === 0 ? <span className="probe-note">这个路由没有可用模型</span> : null}
            {health.models.map((model) => {
              const active = config.brain.model === model.id && (config.brain.provider || model.provider) === model.provider
              const textOnly = model.inputModalities !== null && !model.inputModalities.includes('image')
              return (
                <button
                  type="button"
                  key={`${model.provider}/${model.id}`}
                  className={active ? 'model-chip model-chip-on' : 'model-chip'}
                  onClick={() =>
                    update((draft) => {
                      draft.brain.provider = model.provider
                      draft.brain.model = model.id
                    })
                  }
                >
                  <b>{model.id}</b>
                  <i>{model.provider}</i>
                  {textOnly ? <em>无视觉</em> : null}
                </button>
              )
            })}
          </div>

          {focused?.reasoning ? (
            <div className="models-effort">
              <span className="models-effort-label">思考强度</span>
              <div className="model-chips">
                <button
                  type="button"
                  className={!config.brain.reasoningEffort ? 'model-chip model-chip-on' : 'model-chip'}
                  onClick={() => update((draft) => void (draft.brain.reasoningEffort = ''))}
                >
                  默认{focused.reasoning.defaultEffort ? `（${focused.reasoning.defaultEffort}）` : ''}
                </button>
                {focused.reasoning.efforts.map((effort) => (
                  <button
                    type="button"
                    key={effort.id}
                    className={config.brain.reasoningEffort === effort.id ? 'model-chip model-chip-on' : 'model-chip'}
                    onClick={() => update((draft) => void (draft.brain.reasoningEffort = effort.id))}
                    title={effort.name}
                  >
                    <b>{effort.id}</b>
                  </button>
                ))}
              </div>
              <span className="probe-note">off 最快最省，high 会先想很久</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {text ? <p className="probe-result mono">{text}</p> : null}
      {state === 'error' ? <p className="probe-error">{error}</p> : null}
      {state !== 'error' && error ? <p className="probe-error">{error}</p> : null}
    </div>
  )
}
