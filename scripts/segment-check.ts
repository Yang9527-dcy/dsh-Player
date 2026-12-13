/**
 * 分段器的离线自检：把一行行数据按“流式到达”的方式喂进去，检查切出来的段。
 * 运行：npm run check:segment
 */
import { Segmenter } from '../src/turn/segmenter'

type Out = { tone: string; text: string }

function feed(text: string, chunkSize = 1): Out[] {
  const segmenter = new Segmenter()
  const out: Out[] = []
  for (let i = 0; i < text.length; i += chunkSize) {
    out.push(...segmenter.push(text.slice(i, i + chunkSize)))
  }
  const tail = segmenter.flush()
  if (tail) out.push(tail)
  return out
}

const cases: Array<{ name: string; input: string; chunk?: number; expect: Out[] }> = [
  {
    name: '两句不同语气',
    input: '[excited]诶——这个角度其实可以啊，[curious]不过左边那块板子是不是快撑不住了？',
    expect: [
      { tone: 'excited', text: '诶——这个角度其实可以啊，' },
      { tone: 'curious', text: '不过左边那块板子是不是快撑不住了？' },
    ],
  },
  {
    name: '标记被切成两半',
    input: '[exci' + 'ted]你好呀，我们开始吧。',
    chunk: 3,
    // 「你好呀，」只有 4 个字，不够 6 字不单独成段，会等到句末
    expect: [{ tone: 'excited', text: '你好呀，我们开始吧。' }],
  },
  {
    name: '没有标记',
    input: '嗯。',
    expect: [{ tone: 'neutral', text: '嗯。' }],
  },
  {
    name: 'Markdown 噪音',
    input: '**好家伙**，这也能过？',
    expect: [{ tone: 'neutral', text: '好家伙，这也能过？' }],
  },
  {
    name: '短句不单独成段',
    input: '诶，这个可以啊，我们再试一次。',
    // 「诶，」2 字、「这个可以啊，」6 字刚好够
    expect: [
      { tone: 'neutral', text: '诶，这个可以啊，' },
      { tone: 'neutral', text: '我们再试一次。' },
    ],
  },
  {
    name: '语气标记写成 tone= 也要认',
    input: '[tone=happy]看到啦，[tone=curious]不过这是个啥？',
    expect: [
      { tone: 'happy', text: '看到啦，' },
      { tone: 'curious', text: '不过这是个啥？' },
    ],
  },
  {
    name: '中文语气标签也要吃掉',
    input: '[tone:急切]别交！[急]稳住补兵。',
    expect: [
      { tone: 'neutral', text: '别交！' },
      { tone: 'neutral', text: '稳住补兵。' },
    ],
  },
  {
    name: '句中出现语气切换',
    input: '嗯？[curious]你卡在这儿多久了？',
    expect: [
      { tone: 'neutral', text: '嗯？' },
      { tone: 'curious', text: '你卡在这儿多久了？' },
    ],
  },
  {
    name: 'angry 现在是合法语气',
    input: '[angry]这什么阴间设计，也太欺负人了。',
    expect: [
      { tone: 'angry', text: '这什么阴间设计，' },
      { tone: 'angry', text: '也太欺负人了。' },
    ],
  },
  {
    name: '未知标记丢弃',
    input: '[furious]别急，我看看。',
    expect: [{ tone: 'neutral', text: '别急，我看看。' }],
  },
  {
    name: '一直没标点',
    input: '啊'.repeat(100),
    expect: [
      { tone: 'neutral', text: '啊'.repeat(48) },
      { tone: 'neutral', text: '啊'.repeat(48) },
      { tone: 'neutral', text: '啊'.repeat(4) },
    ],
  },
]

let failed = 0
for (const testCase of cases) {
  const actual = feed(testCase.input, testCase.chunk ?? 1)
  const ok =
    actual.length === testCase.expect.length &&
    actual.every((segment, index) => {
      const expected = testCase.expect[index]
      return segment.tone === expected.tone && segment.text === expected.text
    })
  if (!ok) {
    failed += 1
    console.log(`✗ ${testCase.name}`)
    console.log('  expected:', JSON.stringify(testCase.expect))
    console.log('  actual  :', JSON.stringify(actual))
  } else {
    console.log(`✓ ${testCase.name}`)
  }
}

if (failed > 0) {
  console.error(`\n${failed} case(s) failed`)
  process.exit(1)
}
console.log('\nall segmenter cases passed')
