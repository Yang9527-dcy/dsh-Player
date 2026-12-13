import { isTone, type Tone } from './tones'

export interface Segment {
  tone: Tone
  text: string
}

/** 一段最短多少字才值得单独合成（避免「诶」单独成一条音频）。 */
const MIN_LEN = 6
/** 一直没有标点时，最多攒到多少字强制切一刀。 */
const HARD_MAX = 48
/** 末尾可能是半个语气标记时，最多再等这么多字符。 */
const TAG_LOOKAHEAD = 16

const CUT_CHARS = new Set(['。', '！', '？', '；', '…', '，', '!', '?', ';', ',', '\n'])

// 模型不一定守格式：`[happy]`、`[tone=happy]`、`[tone:急切]`、`[急]` 都出现过。
// 这里统一把「方括号里不超过 12 个字」当作语气标记吃掉，认不出就忽略、不念出来。
const LEAD_TAG = /^\s*\[([^[\]]{1,12})\]\s*/
const ANY_TAG = /\[([^[\]]{1,12})\]/

/**
 * 把大脑吐出的流式文本切成「带语气的段」。
 *
 * 约定：句子开头用 [tone] 标语气，例如
 *   `[excited]诶——这个角度可以啊，[curious]不过左边那块板子是不是要散了？`
 * 切分目标是"能尽早开口"：遇到第一个逗号就可能切，而不是等整句结束。
 * 语气标记可以出现在任意位置：出现处就是段边界。
 */
export class Segmenter {
  private buffer = ''
  private tone: Tone = 'neutral'

  reset() {
    this.buffer = ''
    this.tone = 'neutral'
  }

  get pending(): string {
    return this.buffer
  }

  push(delta: string): Segment[] {
    if (!delta) return []
    this.buffer += delta
    const out: Segment[] = []

    for (let guard = 0; guard < 256; guard++) {
      // 1. 开头就是完整的语气标记，吃掉它
      const lead = LEAD_TAG.exec(this.buffer)
      if (lead) {
        // 兼容 [tone=happy] / [tone:happy] 这类写法
        const name = lead[1].toLowerCase().replace(/^tone\s*[=:]\s*/, '').trim()
        this.buffer = this.buffer.slice(lead[0].length)
        if (isTone(name)) this.tone = name
        continue
      }

      // 2. 可能是被拆成两半的标记（"[exci" + "ted]"），等下一片
      if (this.buffer.startsWith('[') && !this.buffer.includes(']') && this.buffer.length <= TAG_LOOKAHEAD) {
        return out
      }

      const tagIndex = this.indexOfTag()
      const cutIndex = this.findCut()

      // 3. 语气切换优先：标记前的文字不论长短都先成段
      if (tagIndex > 0 && (cutIndex < 0 || tagIndex < cutIndex)) {
        const text = cleanText(this.buffer.slice(0, tagIndex))
        this.buffer = this.buffer.slice(tagIndex)
        if (text) out.push({ tone: this.tone, text })
        continue
      }

      // 4. 标点切分
      if (cutIndex > 0) {
        const text = cleanText(this.buffer.slice(0, cutIndex))
        this.buffer = this.buffer.slice(cutIndex)
        if (text) out.push({ tone: this.tone, text })
        continue
      }

      break
    }

    if (this.buffer.length > HARD_MAX) {
      const text = cleanText(this.buffer.slice(0, HARD_MAX))
      this.buffer = this.buffer.slice(HARD_MAX)
      if (text) out.push({ tone: this.tone, text })
    }

    return out
  }

  /** 流结束时把残余吐出来。 */
  flush(): Segment | null {
    const text = cleanText(this.buffer)
    const tone = this.tone
    this.reset()
    return text ? { tone, text } : null
  }

  private indexOfTag(): number {
    const match = ANY_TAG.exec(this.buffer)
    return match ? match.index : -1
  }

  private findCut(): number {
    for (let i = 0; i < this.buffer.length; i++) {
      if (!CUT_CHARS.has(this.buffer[i])) continue
      const head = cleanText(this.buffer.slice(0, i + 1))
      if (head.length >= MIN_LEN) return i + 1
    }
    return -1
  }
}

/** 去掉残留标记、Markdown 噪音与首尾标点。 */
export function cleanText(raw: string): string {
  let text = raw.replace(/\[[^[\]]{1,12}\]/g, '')
  text = text.replace(/\[[^[\]]{0,12}$/, '')
  text = text.replace(/[*_`~#>]+/g, '')
  text = text.replace(/\s+/g, ' ')
  text = text.replace(/^[\s，。！？；、,.!?;:：…]+/, '')
  text = text.replace(/[\s]+$/, '')
  return text.trim()
}
