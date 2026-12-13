/**
 * 全链路：假麦克风 → 假 ASR → 真实 DSH 大脑（带真实截图）→ 假 TTS → 播放。
 * 只把两个厂商接口替换成本地假服务，其余全是真的。
 * 用法：node scripts/full-live.mjs
 */
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockSpeech } from './mock-speech.mjs'

delete process.env.ELECTRON_RUN_AS_NODE

/** 清掉上次没退干净的实例，否则它会继续占着麦克风打假服务。 */
function killStrayApps() {
  try {
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*dsh player*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      { stdio: 'ignore' },
    )
  } catch {
    /* 没有残留 */
  }
}

killStrayApps()

const root = fileURLToPath(new URL('..', import.meta.url))
const SPEECH_PORT = 7834
const BRAIN_ENDPOINT =
  process.argv.slice(2).find((arg) => arg.startsWith('http')) ?? 'http://127.0.0.1:7833/v1/turn'

const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) problems.push(label)
}

/** 假麦克风素材：静音 1s → 440Hz 3s → 静音 1s，按一下就能录到"人声" */
function writeMicAudio(path) {
  const rate = 48000
  const parts = [
    { seconds: 1, amplitude: 0 },
    { seconds: 3, amplitude: 12000 },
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

const micPath = writeMicAudio(join(tmpdir(), 'companion-mic.wav'))
const speech = await startMockSpeech(SPEECH_PORT)

// 传 --packaged 就测打包产物，默认测源码目录
const packagedIndex = process.argv.indexOf('--packaged')
const packagedExe = packagedIndex >= 0 ? process.argv[packagedIndex + 1] : null

const launchArgs = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${micPath}`,
]

const app = await electron.launch(
  packagedExe
    ? { executablePath: packagedExe, args: launchArgs }
    : { args: ['.', ...launchArgs], cwd: root },
)

try {
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')

  await win.evaluate(
    ({ speechBase, brainEndpoint }) => {
      // 清掉上一轮遗留的配置：Electron 的 localStorage 跨进程保留，不清理会串味
      localStorage.removeItem('companion.config.v1')
      const config = {
        brain: { mode: 'dsh', endpoint: brainEndpoint, token: '' },
        speech: { baseUrl: speechBase, apiKey: 'test-key' },
        input: { mode: 'ptt' },
        capture: { targetId: '', targetName: '' },
      }
      localStorage.setItem('companion.config.v1', JSON.stringify(config))
    },
    { speechBase: `http://127.0.0.1:${SPEECH_PORT}/v1`, brainEndpoint: BRAIN_ENDPOINT },
  )

  await win.reload()
  await win.waitForTimeout(1200)
  await win.evaluate(() => {
    window.location.hash = 'chat'
  })
  await win.waitForTimeout(800)

  // 开屏幕：之后每一轮都会带一张真实截图
  await win.getByRole('button', { name: '开屏幕' }).click()
  await win.waitForTimeout(600)
  check((await win.getByRole('button', { name: '屏幕已开' }).count()) === 1, '屏幕捕获已开启')

  // 用主进程发一次快捷键事件，等价于用户按 F8
  const toggle = () => app.evaluate(({ BrowserWindow }) => {
    const target = BrowserWindow.getAllWindows()[0]
    target?.webContents.send('companion:toggle')
  })

  const asrBefore = speech.requests.filter((item) => item.kind === 'asr').length
  const ttsBefore = speech.requests.filter((item) => item.kind === 'tts').length

  await toggle()
  await win.waitForFunction(
    () => (document.querySelector('.status-text')?.textContent ?? '').includes('正在听'),
    { timeout: 8000 },
  )
  check(true, '按下 F8 开始录音')

  await win.waitForTimeout(2200)
  await toggle()

  // ASR（假）→ 发送 → 真实大脑 → TTS（假）
  await win.waitForSelector('.bubble-user', { timeout: 20000 })
  const userText = (await win.locator('.bubble-user').first().textContent()) ?? ''
  check(userText.includes('这关我卡了好久'), '假 ASR 的文字回到界面', userText.trim())
  check(userText.includes('含截图'), '这一轮带上了截图')

  try {
    await win.waitForSelector('.seg-line', { timeout: 90000 })
  } catch (error) {
    const bubbleError = await win.$eval('.bubble-error', (node) => node.textContent ?? '').catch(() => '(无)')
    console.error('没有拿到回答，界面报错：', bubbleError || '(空)')
    throw error
  }
  await win.waitForTimeout(4000)

  const segments = await win.$$eval('.seg-line', (nodes) => nodes.map((node) => node.textContent ?? ''))
  check(segments.length > 0, '真实大脑给出回答', segments.join(' | '))

  const timing = await win.$eval('.bubble-timing', (node) => node.textContent ?? '').catch(() => '')
  check(/首字/.test(timing), '有首字延迟埋点', timing)

  const errorText = await win.$eval('.bubble-error', (node) => node.textContent ?? '').catch(() => '')
  check(!errorText, '界面没有报错', errorText)

  // 假 TTS 侧应当收到正确的请求
  const tts = speech.requests.filter((item) => item.kind === 'tts').slice(ttsBefore)
  check(tts.length > 0, 'TTS 被调用', `${tts.length} 次`)
  const first = tts[0]?.body ?? {}
  check(first.response_format === 'pcm', 'TTS 要的是 pcm 裸流', String(first.response_format))
  check(first.stream === true, 'TTS 开了流式', String(first.stream))
  check(String(first.input ?? '').includes('<|endofprompt|>'), '语气指令拼在正文前')
  check(Number(first.sample_rate) === 24000, '采样率按设置传', String(first.sample_rate))

  const asrAll = speech.requests.filter((item) => item.kind === 'asr')
  console.log(
    'ASR 请求明细:',
    JSON.stringify(asrAll.map((item) => ({ bytes: item.bytes, auth: (item.auth || '').slice(0, 20) }))),
  )
  const asr = asrAll.slice(asrBefore)
  check(asr.length >= 1, '这一轮发出了 ASR', `${asr.length} 次`)
  check((asr[0]?.bytes ?? 0) > 10000, '上传的 WAV 有实际内容', `${asr[0]?.bytes ?? 0} bytes`)
  check(String(asr.at(-1)?.auth ?? '').includes('test-key'), '带上了 Authorization')

  const shot = join(tmpdir(), 'companion-full-live.png')
  await win.screenshot({ path: shot })
  console.log(`screenshot: ${shot}`)

  // ---------- 自动收音：不按任何键，靠自己断句 ----------
  await win.evaluate(() => {
    const raw = localStorage.getItem('companion.config.v1') || '{}'
    const config = JSON.parse(raw)
    config.input = { ...(config.input || {}), mode: 'vad', silenceMs: 700, minSpeechMs: 250, maxUtteranceMs: 6000 }
    localStorage.setItem('companion.config.v1', JSON.stringify(config))
  })
  await win.reload()
  await win.waitForTimeout(1200)
  await win.evaluate(() => {
    window.location.hash = 'chat'
  })
  await win.waitForTimeout(800)
  await win.getByRole('button', { name: '开屏幕' }).click()
  await win.waitForTimeout(500)

  const beforeAuto = await win.locator('.bubble-user').count()
  await win.getByRole('button', { name: '自动收音' }).click()

  try {
    await win.waitForFunction(
      (count) => document.querySelectorAll('.bubble-user').length > count,
      beforeAuto,
      { timeout: 60000 },
    )
  } catch (error) {
    const state = await win.evaluate(() => ({
      status: document.querySelector('.status-text')?.textContent ?? '',
      hint: document.querySelector('.status-hint')?.textContent ?? '',
      level: document.querySelector('.meter-fill')?.style?.width ?? '',
      users: document.querySelectorAll('.bubble-user').length,
    }))
    console.error('自动模式没有产出，当前状态：', JSON.stringify(state))
    throw error
  }
  check(true, '自动模式自己断句并发出了一轮')

  const autoText = (await win.locator('.bubble-user').last().textContent()) ?? ''
  check(autoText.includes('这关我卡了好久'), '自动轮的 ASR 文字正确', autoText.trim())
  check(autoText.includes('含截图'), '自动轮也带了截图')

  await win.waitForSelector('.seg-line', { timeout: 90000 })
  await win.waitForTimeout(3000)
  const autoSegments = await win.$$eval('.seg-line', (nodes) => nodes.map((node) => node.textContent ?? ''))
  check(autoSegments.length > 0, '自动轮也拿到了真实回答', autoSegments.slice(0, 2).join(' | '))

  const autoShot = join(tmpdir(), 'companion-full-live-auto.png')
  await win.screenshot({ path: autoShot })
  console.log(`screenshot: ${autoShot}`)
} finally {
  await app.close()
  await speech.close()
}

if (problems.length > 0) {
  console.error(`\n${problems.length} 项失败`)
  process.exit(1)
}
console.log('\nfull live check passed')
