/**
 * 用本机 Edge 跑一遍界面，出两张图，顺便冒烟测试对话链路（演示大脑）。
 * 用法：node scripts/shot.mjs [baseUrl]
 */
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const base = process.argv[2] ?? 'http://127.0.0.1:5178'
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const outDir = fileURLToPath(new URL('../.shots/', import.meta.url))

await mkdir(outDir, { recursive: true })

const browser = await chromium.launch({ executablePath: edge, headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })

// 设置页
await page.goto(base + '/', { waitUntil: 'networkidle' })
await page.waitForTimeout(400)
await page.screenshot({ path: `${outDir}settings.png`, fullPage: true })

// 对话页：发一句话，等演示大脑吐完两段
await page.goto(base + '/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '对话' }).click()
  await page.waitForTimeout(300)
await page.fill('.composer-input', '这关我卡了好久')
await page.keyboard.press('Enter')
await page.waitForSelector('.seg-line', { timeout: 15000 })
await page.waitForTimeout(3500)
await page.screenshot({ path: `${outDir}chat.png` })

const segments = await page.$$eval('.seg-line', (nodes) => nodes.map((node) => node.textContent ?? ''))
console.log('segments:', JSON.stringify(segments))
await browser.close()

if (segments.length === 0) {
  console.error('对话没有产生任何分段')
  process.exit(1)
}
console.log('ok')
