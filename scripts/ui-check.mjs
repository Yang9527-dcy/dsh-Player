/**
 * 界面冒烟测试：首屏、缺 Key 提示、演示大脑、对话管线，以及接上真实插件协议后的流式对话。
 * 用法：node scripts/ui-check.mjs [baseUrl]
 */
import { chromium } from 'playwright-core'
import http from 'node:http'
import { writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeBridge } from './fake-bridge.mjs'

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const BRIDGE_PORT = 7822

/** 自带一个静态服务器：检查 dist/ 就行，不依赖 dev server 是否在跑。 */
async function serveDist() {
  const root = fileURLToPath(new URL('../dist/', import.meta.url))
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://x').pathname
    const file = join(root, pathname === '/' ? 'index.html' : pathname)
    try {
      const data = await readFile(file)
      const type = file.endsWith('.js')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.svg')
            ? 'image/svg+xml'
            : 'text/html'
      res.writeHead(200, { 'Content-Type': type })
      res.end(data)
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}

/**
 * 造一段「静音 3s → 440Hz 2s → 静音 1s」的 WAV 喂给假麦克风：
 * 前 3 秒正好用来校准底噪，之后才出现人声，自动模式才能被触发。
 */
function writeAudio(path) {
  const rate = 48000
  const parts = [
    { seconds: 3, amplitude: 0 },
    { seconds: 2, amplitude: 12000 },
    { seconds: 1, amplitude: 0 },
  ]
  const count = parts.reduce((sum, part) => sum + rate * part.seconds, 0)
  const buffer = Buffer.alloc(44 + count * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + count * 2, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(count * 2, 40)

  let offset = 0
  for (const part of parts) {
    const samples = rate * part.seconds
    for (let i = 0; i < samples; i++) {
      const value = part.amplitude === 0 ? 0 : Math.sin((2 * Math.PI * 440 * i) / rate) * part.amplitude
      buffer.writeInt16LE(Math.round(value), 44 + (offset + i) * 2)
    }
    offset += samples
  }
  writeFileSync(path, buffer)
  return path
}

const tonePath = writeAudio(join(tmpdir(), 'companion-tone.wav'))
const bridge = await startFakeBridge(BRIDGE_PORT)
const staticServer = process.argv[2] ? null : await serveDist()
const base = process.argv[2] ?? staticServer.base

const problems = []
const browser = await chromium.launch({
  executablePath: edge,
  headless: true,
  // 用假麦克风（440Hz 音），这样能验证采集 → 电平 → 停录 → 识别的整条路径
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${tonePath}`,
  ],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ['microphone'],
})
const page = await context.newPage()

page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
page.on('console', (msg) => {
  if (msg.type() !== 'error') return
  const text = msg.text()
  // 用例结束时关掉假桥会掐断 keep-alive 连接，属于清理动作，不算页面错误
  if (text.includes('ERR_INCOMPLETE_CHUNKED_ENCODING')) return
  problems.push(`console: ${text}`)
})

const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) problems.push(label)
}

try {
  // ---------- 默认（空配置）----------
  await page.goto(base + '/', { waitUntil: 'networkidle' })
  check(await page.locator('h1', { hasText: '设置' }).isVisible(), '设置页渲染')
  check((await page.locator('input[type="password"]').first().inputValue()) === '', 'API Key 默认留空')

  await page.getByRole('button', { name: '试听两句' }).click()
  await page.waitForSelector('.probe-error', { timeout: 8000 })
  const ttsError = (await page.locator('.probe-error').first().textContent()) ?? ''
  check(ttsError.includes('API Key'), '缺 Key 时给出提示', ttsError.trim())

  // 底噪可以自己测出来
  await page.getByRole('button', { name: '测一下底噪' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.probe-result')?.textContent ?? '').includes('实测底噪'),
    { timeout: 10000 },
  )
  const floorText = (await page.locator('.probe-result').first().textContent()) ?? ''
  check(/实测底噪\s*-?\d+\s*dB/.test(floorText), '底噪可测量并给出阈值', floorText.trim())

  await page.getByRole('button', { name: '发一句试试' }).click()
  await page.waitForSelector('.probe-result', { timeout: 10000 })
  const demoText = (await page.locator('.probe-result').first().textContent()) ?? ''
  check(demoText.length > 0, '演示大脑返回文本')

  // ---------- 按住 F8 说话（假麦克风）----------
  await page.goto(base + '/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '对话' }).click()
  await page.waitForTimeout(300)
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.down('F8')
  await page.waitForFunction(
    () => (document.querySelector('.status-text')?.textContent ?? '').includes('正在听'),
    { timeout: 8000 },
  )
  check(true, '按下 F8 进入录音')

  // 假音频是「静音 3s → 音调 2s」，等到有声音的区间再采样
  await page.waitForTimeout(3600)
  const meterWidth = await page.$eval('.meter-fill', (node) => (node instanceof HTMLElement ? node.style.width : ''))
  check(parseFloat(meterWidth) > 0, '电平表跟随输入', meterWidth)

  await page.keyboard.up('F8')
  await page.waitForFunction(
    () => (document.querySelector('.status-hint')?.textContent ?? '').includes('API Key'),
    { timeout: 15000 },
  )
  const hint = (await page.locator('.status-hint').textContent()) ?? ''
  check(hint.includes('API Key'), '松手后走识别链路（缺 Key 时报错）', hint.trim())

  // ---------- 自动收音：底噪校准 + 端点 ----------
  await page.addInitScript(() => {
    localStorage.setItem('companion.config.v1', JSON.stringify({ input: { mode: 'vad' } }))
  })
  await page.goto(base + '/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '对话' }).click()
  await page.waitForTimeout(300)
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '对话' }).click()
  await page.waitForTimeout(300)
  // 限定在对话页头部：设置页的「自动收音」是分段控件，同名会误点
  await page.locator('.chat-head').getByRole('button', { name: '自动收音' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.status-hint')?.textContent ?? '').includes('API Key'),
    { timeout: 20000 },
  )
  check(true, '自动模式自己断句并走识别')

  // 常开录音：识别失败后应回到「正在听」，而不是关掉麦克风
  await page.waitForFunction(
    () => (document.querySelector('.status-text')?.textContent ?? '').includes('正在听'),
    { timeout: 8000 },
  )
  check(true, '识别结束后录音仍在继续')
  await page.locator('.chat-head').getByRole('button', { name: '自动收音中' }).click()

  // ---------- 超长回答要被截断，别念三十秒 ----------
  const longBridge = await startFakeBridge(7823, {
    script: ['[excited]' + '这是一段特别长的台词，'.repeat(30)],
  })
  // 注意：前面自动收音注册过 addInitScript，这里必须再注册一个「后写的」才能覆盖配置
  await page.addInitScript(
    (port) => {
      localStorage.setItem(
        'companion.config.v1',
        JSON.stringify({ brain: { mode: 'dsh', endpoint: `http://127.0.0.1:${port}/v1/turn` } }),
      )
    },
    7823,
  )
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '对话' }).click()
  await page.waitForTimeout(700)
  await page.fill('.composer-input', '说点长的')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(3500)
  const spokenLength = await page.$$eval('.seg-line', (nodes) =>
    nodes.reduce((sum, node) => sum + (node.textContent?.length ?? 0), 0),
  )
  const segCount = await page.locator('.seg-line').count()
  const longError = await page.$eval('.bubble-error', (node) => node.textContent ?? '').catch(() => '')
  console.log(`    长回答诊断：segments=${segCount} chars=${spokenLength} error="${longError}"`)
  check(spokenLength > 0 && spokenLength <= 230, '超长回答被截断（上限 160 字）', `${spokenLength} 字（含语气标签）`)
  await longBridge.close()

  // ---------- 切到插件模式 ----------
  await page.addInitScript(
    ({ port }) => {
      localStorage.setItem(
        'companion.config.v1',
        JSON.stringify({
          brain: { mode: 'dsh', endpoint: `http://127.0.0.1:${port}/v1/turn`, token: '' },
        }),
      )
    },
    { port: BRIDGE_PORT },
  )

  await page.goto(base + '/', { waitUntil: 'networkidle' })
  await page.reload({ waitUntil: 'networkidle' })
  check(await page.getByRole('button', { name: '检查插件' }).isEnabled(), '插件模式已生效')

  await page.getByRole('button', { name: '检查插件' }).click()
  await page.waitForSelector('.model-chip', { timeout: 8000 })
  const models = await page.$$eval('.model-chip b', (nodes) => nodes.map((node) => node.textContent ?? ''))
  check(models.includes('fake-model'), '检查插件拿到模型列表', JSON.stringify(models))

  // 点模型 chip 应写回配置
  await page.locator('.model-chip').first().click()
  const modelInput = page.locator('input[placeholder="留空 = 自动选"]')
  check((await modelInput.inputValue()) === 'fake-model', '点击模型写回输入框')

  // ---------- 对话走 HTTP 流 ----------
  await page.goto(base + '/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '对话' }).click()
  await page.waitForTimeout(300)
  await page.fill('.composer-input', '这关我卡了好久')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.seg-line', { timeout: 15000 })
  await page.waitForTimeout(1500)

  const segments = await page.$$eval('.seg-line', (nodes) => nodes.map((node) => node.textContent ?? ''))
  check(segments.length >= 2, '插件回答被切成多段', JSON.stringify(segments))
  check(segments.some((text) => text.includes('兴奋')), '语气标记来自插件流')

  // 桥确实收到了带 system 的请求
  const last = bridge.streams.at(-1)
  check(Boolean(last?.system), 'system 提示词透传到插件')
  check(last?.messages[0].content[0].type === 'text', '纯文本轮次结构正确')

  // 第二轮应该带上「前情」
  await page.fill('.composer-input', '那我再试一次')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => document.querySelectorAll('.bubble-user').length >= 2,
    { timeout: 15000 },
  )
  await page.waitForTimeout(1200)
  const second = bridge.streams.at(-1)
  const secondText = second?.messages?.[0]?.content?.map((block) => block.text ?? '').join('') ?? ''
  check(secondText.includes('前情'), '第二轮带上对话上下文', secondText.slice(0, 40).replace(/\n/g, ' '))
  check(secondText.includes('这关我卡了好久'), '历史里包含上一轮用户的话')
} finally {
  await browser.close()
  await bridge.close()
  await staticServer?.close()
}

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):`)
  for (const problem of problems) console.error(` - ${problem}`)
  process.exit(1)
}
console.log('\nui check passed')
