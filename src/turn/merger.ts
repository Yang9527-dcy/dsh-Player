import type { Segment } from './segmenter'

/**
 * 把同一语气的连续分段合并成一次合成请求。
 *
 * 为什么第一段不合并：首包延迟是体感的核心，为了凑句子多等一拍不划算。
 * 所以第一段立刻发出去，之后同语气的段攒着，遇到语气切换或收尾再一起发。
 */
export class ToneMerger {
  private pending: Segment | null = null
  private emitted = false

  /**
   * @param maxChars 单次合成最多合并多少字，超了就切开，免得一口气太长
   */
  constructor(private readonly maxChars = 80) {}

  push(segment: Segment): Segment[] {
    if (!this.emitted) {
      this.emitted = true
      return [segment]
    }

    if (!this.pending) {
      this.pending = { ...segment }
      return []
    }

    if (this.pending.tone === segment.tone && this.pending.text.length + segment.text.length <= this.maxChars) {
      this.pending.text += segment.text
      return []
    }

    const out = [this.pending]
    this.pending = { ...segment }
    return out
  }

  /** 流结束时把攒着的吐出来。 */
  flush(): Segment[] {
    const out = this.pending ? [this.pending] : []
    this.pending = null
    return out
  }
}
