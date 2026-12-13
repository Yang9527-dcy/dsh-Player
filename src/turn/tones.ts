/** 语气闭集：大脑只允许输出这些标记，端侧据此挑选 TTS 指令。 */

export const TONE_KEYS = [
  'neutral',
  'happy',
  'excited',
  'curious',
  'worried',
  'surprised',
  'angry',
  'teasing',
  'calm',
] as const

export type Tone = (typeof TONE_KEYS)[number]

export interface ToneProfile {
  label: string
  /** 拼在正文前、<|endofprompt|> 之前的自然语言指令 */
  hint: string
  /** 相对语速倍率，最终会与用户设置相乘 */
  speed: number
  /** 相对增益 dB */
  gain: number
}

export const TONES: Record<Tone, ToneProfile> = {
  neutral: { label: '平静', hint: '用平常聊天的语气说', speed: 1, gain: 0 },
  happy: { label: '开心', hint: '用轻松开心的语气说', speed: 1.04, gain: 1 },
  excited: { label: '兴奋', hint: '用很兴奋、语速稍快的语气说', speed: 1.08, gain: 1.5 },
  curious: { label: '疑惑', hint: '用疑惑、尾音上扬的语气说', speed: 1, gain: 0 },
  worried: { label: '担心', hint: '用有点担心、压低声音的语气说', speed: 0.96, gain: -1 },
  surprised: { label: '惊讶', hint: '用惊讶的语气说', speed: 1.06, gain: 1 },
  angry: { label: '生气', hint: '用不满、压着火气的语气说', speed: 1.05, gain: 1.5 },
  teasing: { label: '调侃', hint: '用调侃、带笑意的语气说', speed: 1.02, gain: 0.5 },
  calm: { label: '温和', hint: '用平静温和的语气说', speed: 0.98, gain: -0.5 },
}

const TONE_SET = new Set<string>(TONE_KEYS)

export function isTone(value: string): value is Tone {
  return TONE_SET.has(value)
}

export function normalizeTone(value: string | undefined | null): Tone {
  return value && isTone(value) ? value : 'neutral'
}
