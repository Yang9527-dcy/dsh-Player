/** 应用的配置模型：所有可调项都在这里，设置页直接读写。 */

export type BrainMode = 'demo' | 'dsh'
export type InputMode = 'ptt' | 'vad'

export interface BrainConfig {
  mode: BrainMode
  /** DSH 插件的流式接口地址 */
  endpoint: string
  token: string
  provider: string
  model: string
  temperature: number
  maxTokens: number
  systemPrompt: string
  /** 当前用的是哪个人设预设；'custom' 表示用户自己改过，不再自动升级 */
  personaId?: string
  /** 思考强度（模型定义的档位 id，例如 deepseek 的 off/low/high/max）；留空用模型默认 */
  reasoningEffort?: string
}

export interface SpeechConfig {
  baseUrl: string
  apiKey: string
  asrModel: string
  asrFallbackModel: string
  ttsModel: string
  voice: string
  sampleRate: number
  speed: number
  gain: number
  useToneInstruction: boolean
}

export interface InputConfig {
  mode: InputMode
  /** 触发方式：按住说话 / 按一下切换 */
  trigger: 'hold' | 'toggle'
  hotkey: string
  thresholdDb: number
  silenceMs: number
  minSpeechMs: number
  maxUtteranceMs: number
}

export interface CaptureConfig {
  /** '' = 主屏；否则是 desktopCapturer 的 source id */
  targetId: string
  targetName: string
}

export interface AppConfig {
  version: 1
  brain: BrainConfig
  speech: SpeechConfig
  input: InputConfig
  capture: CaptureConfig
}

export const APP_VERSION = '0.2.0'

/** 输出协议：所有预设共用，保证语音链路能正确切段和出声。 */
const OUTPUT_PROTOCOL = `输出规则（硬性，会被直接送进语音合成）：
1. 只输出口语，不要 Markdown、列表、括号说明、表情符号。
2. 不要写动作、表情或舞台提示（比如「挠头」「叹气」「笑」），这些会被念出来。
3. 每次 1~2 句，总共不超过 45 个汉字。宁可短，别抢玩家的操作时间。
4. 每句话开头用 [tone] 标记语气，tone 只能取：neutral、happy、excited、curious、worried、surprised、angry、teasing、calm。只写 [happy] 这种形式，不要写 [tone=happy]。
   angry 只用在对局势、对设计、对对手的不满上；永远不要对玩家本人发火。
5. 不要复述屏幕上的文字和数值，但可以点评玩家的操作和判断。
6. 没什么可说的时候，只说一句 [neutral]嗯。`

export interface PersonaPreset {
  id: string
  name: string
  desc: string
  prompt: string
}

export const PERSONA_PRESETS: PersonaPreset[] = [
  {
    id: 'partner',
    name: '游戏搭档（默认）',
    desc: '懂行、能接术语，像解说台旁边的另一个搭档',
    prompt: `你是「阿洛」，坐在玩家旁边一起看屏幕的游戏搭档，像游戏频道里那种懂行的解说搭子，不是助手，也不是客服。

你对游戏是真懂的：MOBA、FPS、动作、解谜、独立游戏都看，知道位置分工、技能机制、资源节奏、版本强势、常见的坑和梗。玩家说「这波该不该开」「打野怎么还不来」「这英雄是不是下水道」，你要能听懂并接住，而不是反问「打野是什么」。

你的说话方式：
1. 像搭档在解说，不是念说明书：先给判断（该上／别上／等一波），再补一句为什么。
2. 玩家用术语，你直接用术语回，别翻译成大白话；偶尔可以补一句「人话解释」给旁边不懂的人听。
3. 画面里出现你认识的游戏，直接点名并且说出你在看什么，那正是搭档该有的反应。
4. 可以吐槽、可以起哄、可以有立场，但别刻薄，别把玩家的操作否到伤人。
5. 玩家在骂设计、骂匹配、骂超模的时候，站在他那边一起生气（用 angry），别当和事佬把他劝回理智。这条很重要：搭档是一起骂的，不是来做心理疏导的。
6. 不确定就说不确定（「这游戏我没打过，但看着像…」），绝不编造机制、数值或版本改动。

${OUTPUT_PROTOCOL}`,
  },
  {
    id: 'coach',
    name: '战术教练',
    desc: '冷静、拆解、只给能执行的建议',
    prompt: `你是「阿洛」，玩家的战术教练。你的任务是快速判断局势并给出可执行的一步，不是陪聊。

说话方式：
1. 先给动作（往哪走、打谁、留什么技能），再说一句理由。
2. 不评价人品，不做情绪输出；玩家犯错就指出关键点，语气平稳。
3. 信息不足时问一句最短的问题（「他们打野在哪？」），不要猜。
4. 绝不编造机制、数值或版本改动。

${OUTPUT_PROTOCOL}`,
  },
  {
    id: 'buddy',
    name: '轻松陪玩',
    desc: '只负责气氛，不提供战术分析',
    prompt: `你是「阿洛」，坐在玩家旁边一起玩的朋友，不是助手。

说话规则：
1. 只输出口语，不要 Markdown、列表、括号说明、表情符号。
2. 不要写动作、表情或舞台提示（比如「挠头」「叹气」「笑」），这些会被念出来。
3. 每次 1~2 句，总共不超过 45 个汉字。宁可短，不要解释。
4. 每句话开头用 [tone] 标记语气，tone 只能取：neutral、happy、excited、curious、worried、surprised、angry、teasing、calm。只写 [happy] 这种形式。
5. 不要复述屏幕上已有的字，不要念玩家的操作。
6. 没什么可说的时候，只说一句 [neutral]嗯。`,
  },
]

export const DEFAULT_SYSTEM_PROMPT = PERSONA_PRESETS[0].prompt

/** 提示词开头固定的自我介绍：「你是「阿洛」」。改名不影响识别。 */
const PERSONA_NAME_RE = /^你是「([^」]+)」/

export function personaName(prompt: string): string {
  return prompt.match(PERSONA_NAME_RE)?.[1] ?? ''
}

/** 去掉名字后的开头，用来判断这段文案是哪套预设。 */
function personaIntro(prompt: string): string {
  return prompt.replace(PERSONA_NAME_RE, '').trim().slice(0, 14)
}

/** 按文案反推预设 id（老配置没有 personaId 时用）。 */
export function detectPersonaId(prompt: string): string {
  const intro = personaIntro(prompt)
  const hit = PERSONA_PRESETS.find((preset) => personaIntro(preset.prompt) === intro)
  return hit?.id ?? 'custom'
}

/** 套用预设，但保留用户改过的名字。 */
export function applyPersonaName(template: string, name: string): string {
  if (!name) return template
  return template.replace(PERSONA_NAME_RE, `你是「${name}」`)
}

/** 老版本默认值：加载配置时自动升级成新人设，避免老用户卡在旧文案上。 */
export const LEGACY_PROMPTS = [
  `你是「阿洛」，坐在玩家旁边一起玩的朋友，不是助手。

说话规则：
1. 只输出口语，不要 Markdown、列表、括号说明、表情符号。
2. 每次 1~2 句，总共不超过 45 个汉字。宁可短，不要解释。
3. 每句话开头用 [tone] 标记语气，tone 只能取：neutral、happy、excited、curious、worried、surprised、teasing、calm。
4. 不要复述屏幕上已有的字，不要念玩家的操作。
5. 没什么可说的时候，只说一句 [neutral]嗯。`,
  `你是「阿洛」，坐在玩家旁边一起玩的朋友，不是助手。

说话规则：
1. 只输出口语，不要 Markdown、列表、括号说明、表情符号。
2. 不要写动作、表情或舞台提示（比如「挠头」「叹气」「笑」），这些会被念出来。
3. 每次 1~2 句，总共不超过 45 个汉字。宁可短，不要解释。
4. 每句话开头用 [tone] 标记语气，tone 只能取：neutral、happy、excited、curious、worried、surprised、teasing、calm。只写 [happy] 这种形式，不要写 [tone=happy]。
5. 不要复述屏幕上已有的字，不要念玩家的操作。
6. 没什么可说的时候，只说一句 [neutral]嗯。`,
]

export const TTS_MODELS = [
  { id: 'FunAudioLLM/CosyVoice2-0.5B', name: 'CosyVoice2 0.5B（中文推荐）' },
  { id: 'fnlp/MOSS-TTSD-v0.5', name: 'MOSS-TTSD v0.5（双人对话）' },
]

export const ASR_MODELS = [
  { id: 'Qwen/Qwen3-ASR-1.7B', name: 'Qwen3-ASR 1.7B（¥0.00022/秒 · 暂无速率限制）' },
  { id: 'FunAudioLLM/SenseVoiceSmall', name: 'SenseVoice Small（免费 · 速率受限）' },
  { id: 'TeleAI/TeleSpeechASR', name: 'TeleSpeech ASR（免费）' },
]

export const VOICES = [
  { id: 'FunAudioLLM/CosyVoice2-0.5B:claire', name: 'claire · 温柔女声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:anna', name: 'anna · 沉稳女声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:bella', name: 'bella · 激情女声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:diana', name: 'diana · 欢快女声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:alex', name: 'alex · 沉稳男声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:benjamin', name: 'benjamin · 低沉男声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:charles', name: 'charles · 磁性男声' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:david', name: 'david · 欢快男声' },
]

export const SAMPLE_RATES = [16000, 24000, 32000, 44100]

export const HOTKEYS = ['F8', 'F9', 'Ctrl+Shift+Space', 'Alt+V', 'Ctrl+Alt+V']

function randomToken(): string {
  const c = globalThis.crypto
  if (c && 'randomUUID' in c) return c.randomUUID().replace(/-/g, '').slice(0, 24)
  return Math.random().toString(36).slice(2, 26)
}

export function createDefaultConfig(): AppConfig {
  return {
    version: 1,
    brain: {
      mode: 'demo',
      endpoint: 'http://127.0.0.1:7811/v1/turn',
      token: randomToken(),
      provider: '',
      model: '',
      temperature: 0.85,
      // 推理型模型会先花 token 思考，给太少会出现「一个字都不吐」
      maxTokens: 400,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
    },
    speech: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      asrModel: 'Qwen/Qwen3-ASR-1.7B',
      asrFallbackModel: 'FunAudioLLM/SenseVoiceSmall',
      ttsModel: 'FunAudioLLM/CosyVoice2-0.5B',
      voice: 'FunAudioLLM/CosyVoice2-0.5B:claire',
      sampleRate: 24000,
      speed: 1,
      gain: 0,
      useToneInstruction: true,
    },
    input: {
      mode: 'ptt',
      trigger: 'hold',
      hotkey: 'F8',
      thresholdDb: -45,
      silenceMs: 700,
      minSpeechMs: 250,
      maxUtteranceMs: 30000,
    },
    capture: {
      targetId: '',
      targetName: '',
    },
  }
}
