/**
 * 真实截图 → 真实模型：验证应用实际产出的 JPEG 能不能被模型看懂。
 * 前提：scripts/sdk-host.mjs 在 7833 起着。
 * 用法：node scripts/vision-live.mjs [endpoint]
 */
import { _electron as electron } from 'playwright-core'
import { fileURLToPath } from 'node:url'

delete process.env.ELECTRON_RUN_AS_NODE

const root = fileURLToPath(new URL('..', import.meta.url))
const endpoint = process.argv[2] ?? 'http://127.0.0.1:7833/v1/turn'

const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) problems.push(label)
}

async function ask(imageDataUrl, question, attempts = 2) {
  let last = { answer: '', ms: 0 }
  for (let i = 0; i < attempts; i++) {
    last = await askOnce(imageDataUrl, question)
    if (last.answer.trim().length > 0) return last
  }
  return last
}

async function askOnce(imageDataUrl, question) {
  const comma = imageDataUrl.indexOf(',')
  const base64 = comma >= 0 ? imageDataUrl.slice(comma + 1) : imageDataUrl
  const startedAt = Date.now()
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system: '你是图像理解助手。只回答被问到的问题，一句话，不超过 30 字。',
      messages: [
        {
          role: 'user',
          parts: [
            { type: 'image', mimeType: 'image/jpeg', data: base64 },
            { type: 'text', text: question },
          ],
        },
      ],
      maxTokens: 200,
      temperature: 0.2,
    }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const text = await response.text()
  let answer = ''
  for (const line of text.split('\n').filter(Boolean)) {
    const event = JSON.parse(line)
    if (event.type === 'delta') answer += event.text
    if (event.type === 'error') throw new Error(`${event.code}: ${event.message}`)
  }
  return { answer: answer.trim(), ms: Date.now() - startedAt }
}

const app = await electron.launch({ args: ['.'], cwd: root })
try {
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.waitForTimeout(1500)

  // 1. 主屏截图
  const screenShot = await win.evaluate(() => window.companion.capture())
  check(typeof screenShot === 'string' && screenShot.startsWith('data:image/jpeg;base64,'), '主屏截图产出 JPEG')
  const screenKb = Math.round(((screenShot?.length ?? 0) * 0.75) / 1024)
  console.log(`    主屏截图约 ${screenKb} KB`)

  const screenAnswer = await ask(screenShot, '这张截图里主要是什么？用一句话说。')
  check(screenAnswer.answer.length > 4, '模型能描述主屏', `${screenAnswer.ms}ms：${screenAnswer.answer}`)

  // 2. 锁定本应用窗口再抓一张
  const targets = await win.evaluate(() => window.companion.listTargets())
  const self = targets.find((target) => target.kind === 'window' && target.name.includes('伴玩'))
  if (self) {
    await win.evaluate((id) => window.companion.setTarget(id, 'self'), self.id)
    await win.waitForTimeout(400)
    const windowShot = await win.evaluate(() => window.companion.capture())
    const windowKb = Math.round(((windowShot?.length ?? 0) * 0.75) / 1024)
    check(typeof windowShot === 'string', '窗口截图产出 JPEG', `${windowKb} KB`)

    const windowAnswer = await ask(windowShot, '这个窗口的标题是什么？只回答标题文字。')
    const looksRight = /伴玩|对话|设置|Companion/i.test(windowAnswer.answer)
    check(looksRight, '模型读到了窗口里的内容', windowAnswer.answer)
  } else {
    check(false, '找到应用窗口')
  }
} finally {
  await app.close()
}

if (problems.length > 0) {
  console.error(`\n${problems.length} 项失败`)
  process.exit(1)
}
console.log('\nvision live check passed')
