/**
 * 桌面壳自检：启动真实的 Electron 应用，验证 preload 注入、原生截图、全局快捷键。
 * 会把应用窗口弹出来几秒——这是验证桌面能力的唯一办法。
 * 用法：npm run check:electron
 */
import { _electron as electron } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// DSH 的 shell 里带着 ELECTRON_RUN_AS_NODE=1，不清掉的话 electron 会当 node 跑
delete process.env.ELECTRON_RUN_AS_NODE

const root = fileURLToPath(new URL('..', import.meta.url))
// 传一个 exe 路径就测打包产物，否则测开发目录
const packagedExe = process.argv[2]
const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) problems.push(label)
}

const app = packagedExe
  ? await electron.launch({ executablePath: packagedExe, args: [] })
  : await electron.launch({ args: ['.'], cwd: root })
try {
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.waitForTimeout(1500)

  const consoleErrors = []
  win.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  win.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

  check(await win.evaluate(() => window.companion?.isDesktop === true), 'preload 注入 companion 桥')

  const shot = await win.evaluate(() => window.companion?.capture() ?? null)
  const okShot = typeof shot === 'string' && shot.startsWith('data:image/jpeg;base64,') && shot.length > 5000
  check(okShot, '原生截图返回 JPEG', shot ? `${Math.round(shot.length / 1024)} KB` : 'null')

  const registered = await win.evaluate(() => window.companion?.setHotkey('F9') ?? false)
  check(registered === true, '全局快捷键注册成功')

  const caps = await win.evaluate(() => window.companion?.capabilities?.() ?? null)
  check(Boolean(caps?.nativeHook), '原生全局钩子可用（游戏里也能按住）', JSON.stringify(caps))

  const title = await win.title()
  check(title.startsWith('伴玩'), '窗口标题正确', title)

  // file:// 下 localStorage 是否可用，决定设置能不能存住
  await win.evaluate(() => localStorage.setItem('companion.probe', 'yes'))
  await win.reload()
  await win.waitForTimeout(800)
  const probe = await win.evaluate(() => localStorage.getItem('companion.probe'))
  check(probe === 'yes', 'file:// 下配置可持久化', String(probe))

  // 窗口级截图：枚举目标 → 锁定自己这个窗口 → 抓一张
  const targets = await win.evaluate(() => window.companion.listTargets())
  check(Array.isArray(targets) && targets.length > 0, '枚举截图目标', `${targets.length} 个`)
  const self = targets.find((target) => target.kind === 'window' && target.name.includes('伴玩'))
  if (self) {
    await win.evaluate((id) => window.companion.setTarget(id, 'self'), self.id)
    const windowShot = await win.evaluate(() => window.companion.capture())
    check(
      typeof windowShot === 'string' && windowShot.startsWith('data:image/jpeg;base64,'),
      '按窗口截图',
      windowShot ? `${Math.round(windowShot.length / 1024)} KB` : 'null',
    )
    await win.evaluate(() => window.companion.setTarget('', ''))
  } else {
    check(false, '找到自己的窗口')
  }

  // 鼠标侧键 = 系统级「后退」：历史回退不能让界面跳页
  await win.getByRole('button', { name: '对话' }).click()
  await win.waitForTimeout(400)
  const beforeBack = await win.evaluate(() => document.querySelector('h1')?.textContent ?? '')
  await win.evaluate(() => window.history.back())
  await win.waitForTimeout(700)
  const afterBack = await win.evaluate(() => document.querySelector('h1')?.textContent ?? '')
  check(beforeBack === '对话' && afterBack === '对话', '历史回退不会把页面跳走', `${beforeBack} → ${afterBack}`)

  await win.screenshot({ path: join(tmpdir(), 'companion-electron.png') })
  console.log(`screenshot: ${join(tmpdir(), 'companion-electron.png')}`)

  await win.waitForTimeout(300)
  check(consoleErrors.length === 0, '渲染进程没有报错', consoleErrors.slice(0, 3).join(' | '))
} finally {
  await app.close()
}

if (problems.length > 0) {
  console.error(`\n${problems.length} 项失败`)
  process.exit(1)
}
console.log('\nelectron check passed')
