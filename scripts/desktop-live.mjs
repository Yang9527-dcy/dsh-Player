/**
 * 桌面应用 × 真实 DSH 桥：在 Electron 里打一句，看模型是不是真的回了。
 * 前提：scripts/sdk-host.mjs 已经把 voice-bridge 起在 7833。
 * 用法：node scripts/desktop-live.mjs [endpoint]
 */
import { _electron as electron } from 'playwright-core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

delete process.env.ELECTRON_RUN_AS_NODE

const root = fileURLToPath(new URL('..', import.meta.url))
const endpoint = process.argv[2] ?? 'http://127.0.0.1:7833/v1/turn'
const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) problems.push(label)
}

const app = await electron.launch({ args: ['.'], cwd: root })
try {
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')

  await win.evaluate((url) => {
    const raw = localStorage.getItem('companion.config.v1') || '{}'
    const config = JSON.parse(raw)
    config.brain = { ...(config.brain || {}), mode: 'dsh', endpoint: url, token: '' }
    localStorage.setItem('companion.config.v1', JSON.stringify(config))
  }, endpoint)

  await win.reload()
  await win.waitForTimeout(1200)
  await win.evaluate(() => {
    window.location.hash = 'chat'
  })
  await win.waitForTimeout(800)

  await win.fill('.composer-input', '这关我卡了好久，给我点提示')
  await win.keyboard.press('Enter')
  await win.waitForSelector('.seg-line', { timeout: 90000 })
  await win.waitForTimeout(2500)

  const segments = await win.$$eval('.seg-line', (nodes) => nodes.map((node) => node.textContent ?? ''))
  check(segments.length > 0, '桌面应用收到真实回答', segments.join(' | '))

  const timing = await win.$eval('.bubble-timing', (node) => node.textContent ?? '').catch(() => '')
  check(/首字/.test(timing), '延迟埋点有数据', timing)

  const errorText = await win.$eval('.bubble-error', (node) => node.textContent ?? '').catch(() => '')
  check(!errorText, '回答过程中没有报错', errorText)

  const shot = join(tmpdir(), 'companion-live.png')
  await win.screenshot({ path: shot })
  console.log(`screenshot: ${shot}`)
} finally {
  await app.close()
}

if (problems.length > 0) {
  console.error(`\n${problems.length} 项失败`)
  process.exit(1)
}
console.log('\ndesktop live check passed')
