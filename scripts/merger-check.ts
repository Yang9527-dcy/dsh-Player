/** 语气合并器自检：同语气合一次、切换要切开、第一段不延迟。 */
import { ToneMerger } from '../src/turn/merger'
import type { Segment } from '../src/turn/segmenter'

const seg = (tone: Segment['tone'], text: string): Segment => ({ tone, text })

let failures = 0
const check = (ok: boolean, label: string, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

// 1. 第一段立刻出去
{
  const m = new ToneMerger()
  const out = m.push(seg('happy', '诶，'))
  check(out.length === 1 && out[0].text === '诶，', '第一段立即发送')
}

// 2. 同语气连续三段 → 一次
{
  const m = new ToneMerger()
  const out = [
    ...m.push(seg('happy', '诶，')),
    ...m.push(seg('happy', '这个可以啊，')),
    ...m.push(seg('happy', '真不错。')),
    ...m.flush(),
  ]
  check(out.length === 2, '三段同语气合成两次（首段 + 合并段）', JSON.stringify(out.map((s) => s.text)))
  check(out[1].text === '这个可以啊，真不错。', '合并内容正确', out[1].text)
}

// 3. 语气切换要切开
{
  const m = new ToneMerger()
  const out = [
    ...m.push(seg('happy', '好耶，')),
    ...m.push(seg('curious', '不过这是啥？')),
    ...m.push(seg('curious', '没见过。')),
    ...m.flush(),
  ]
  // 首段（happy）立刻发；后面两段同为 curious，合并成一次
  check(out.length === 2, '语气切换必须切开', JSON.stringify(out.map((s) => [s.tone, s.text])))
  check(out[0].tone === 'happy' && out[1].tone === 'curious', '切开后语气保持')
  check(out[1].text === '不过这是啥？没见过。', '切换后的两段被合并', out[1].text)
}

// 4. 超过上限就切
{
  const m = new ToneMerger(20)
  const out = [
    ...m.push(seg('calm', '第一段先出去。')),
    ...m.push(seg('calm', ''.padEnd(10, '啊'))),
    ...m.push(seg('calm', ''.padEnd(10, '呀'))),
    ...m.push(seg('calm', ''.padEnd(10, '哦'))),
    ...m.flush(),
  ]
  check(out.length >= 3, '超过字数上限会切开', `${out.length} 段`)
}

// 5. 只有一段时 flush 是空
{
  const m = new ToneMerger()
  m.push(seg('neutral', '嗯。'))
  check(m.flush().length === 0, '没有待发内容时 flush 为空')
}

if (failures > 0) {
  console.error(`\n${failures} 项失败`)
  process.exit(1)
}
console.log('\nmerger check passed')
