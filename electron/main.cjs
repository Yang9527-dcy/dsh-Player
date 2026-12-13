/**
 * Electron 宿主：给网页层补上它自己做不到的两件事——全局快捷键和静默截图。
 * 渲染层仍然是那套 Vite + React，靠 preload 注入的 window.companion 识别桌面环境。
 */
const { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen, shell } = require('electron')
const path = require('node:path')

const isDev = process.argv.includes('--dev')
const DEV_URL = process.env.COMPANION_DEV_URL || 'http://127.0.0.1:5178'

let win = null
let currentHotkey = null
/** '' = 主屏；否则是 desktopCapturer 的 source id（screen:xx / window:xx） */
let captureTarget = ''
let captureTargetName = ''

/**
 * 原生全局键鼠钩子。有了它，鼠标侧键和「按住说话」在游戏里也能用；
 * 拿不到就退回 globalShortcut（只支持键盘、只有按下）。
 */
let hook = null
try {
  // eslint-disable-next-line global-require
  hook = require('uiohook-napi')
} catch (error) {
  console.warn('[companion] 全局键鼠钩子不可用，退回键盘全局快捷键：', error?.message ?? error)
}

let parsedHotkey = null
let hookStarted = false
/** 上一次的边缘状态，用来吃掉键盘自动重复 */
let edgeDown = false

function formatKeyName(name) {
  if (name.length === 1) return name.toUpperCase()
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase()
}

function parseHotkey(text) {
  const parts = String(text || '')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return null
  const main = parts[parts.length - 1]
  const mods = parts.slice(0, -1).map((part) => part.toLowerCase())
  const mouseMatch = /^mouse([345])$/i.exec(main)
  return {
    main,
    mouse: Boolean(mouseMatch),
    button: mouseMatch ? Number(mouseMatch[1]) : 0,
    keycode: null,
    ctrl: mods.includes('ctrl'),
    alt: mods.includes('alt'),
    shift: mods.includes('shift'),
    meta: mods.includes('win'),
  }
}

function keycodeFor(name) {
  if (!hook) return null
  const keys = hook.UiohookKey || {}
  const candidates = [name, formatKeyName(name), name.toUpperCase()]
  for (const candidate of candidates) {
    if (typeof keys[candidate] === 'number') return keys[candidate]
  }
  return null
}

const MOUSE_BUTTON_NAMES = { 3: 'Mouse3', 4: 'Mouse4', 5: 'Mouse5' }

function emitEdge(kind) {
  if (kind === 'down') {
    if (edgeDown) return
    edgeDown = true
  } else {
    if (!edgeDown) return
    edgeDown = false
  }
  if (win && !win.isDestroyed()) win.webContents.send(`companion:ptt-${kind}`)
}

function matchesKeyboard(event) {
  const want = parsedHotkey
  if (!want || want.mouse) return false
  if (Boolean(event.ctrlKey) !== want.ctrl) return false
  if (Boolean(event.altKey) !== want.alt) return false
  if (Boolean(event.shiftKey) !== want.shift) return false
  if (Boolean(event.metaKey) !== want.meta) return false
  return event.keycode === want.keycode
}

function startHook() {
  if (!hook || hookStarted) return
  const { uIOhook } = hook
  uIOhook.on('keydown', (event) => {
    if (matchesKeyboard(event)) emitEdge('down')
  })
  uIOhook.on('keyup', (event) => {
    if (matchesKeyboard(event)) emitEdge('up')
  })
  uIOhook.on('mousedown', (event) => {
    if (!parsedHotkey?.mouse) return
    if (MOUSE_BUTTON_NAMES[event.button] === parsedHotkey.main.replace(/^mouse/i, 'Mouse')) emitEdge('down')
  })
  uIOhook.on('mouseup', (event) => {
    if (!parsedHotkey?.mouse) return
    if (MOUSE_BUTTON_NAMES[event.button] === parsedHotkey.main.replace(/^mouse/i, 'Mouse')) emitEdge('up')
  })
  try {
    uIOhook.start()
    hookStarted = true
    console.log('[companion] 全局键鼠钩子已启动')
  } catch (error) {
    hook = null
    console.warn('[companion] 全局键鼠钩子启动失败：', error?.message ?? error)
  }
}

/** 有钩子就用钩子，没有才退回 globalShortcut。 */
function setHotkey(hotkey) {
  const parsed = parseHotkey(hotkey)
  parsedHotkey = parsed
  edgeDown = false

  if (hook) {
    if (parsed && !parsed.mouse) {
      parsed.keycode = keycodeFor(parsed.main)
      if (parsed.keycode === null) {
        console.warn(`[companion] 钩子不认识这个键：${parsed.main}`)
        parsedHotkey = null
        return false
      }
    }
    if (parsed) startHook()
    return Boolean(parsed)
  }

  // 兜底：Electron 全局快捷键（只有键盘、只有按下）
  const accelerator = toAccelerator(hotkey)
  if (!accelerator) return false
  if (currentHotkey) {
    globalShortcut.unregister(currentHotkey)
    currentHotkey = null
  }
  try {
    const ok = globalShortcut.register(accelerator, () => {
      if (win && !win.isDestroyed()) win.webContents.send('companion:toggle')
    })
    if (ok) currentHotkey = accelerator
    return ok
  } catch {
    return false
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 880,
    minHeight: 560,
    backgroundColor: '#0e1621',
    title: '伴玩',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    win = null
  })

  // 外链走系统浏览器，不要在应用里开新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  // 鼠标侧键 / 拖放文件都不该把页面导航走
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (isDev) void win.loadURL(DEV_URL)
  else void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
}

/** Ctrl+Shift+Space → CommandOrControl+Shift+Space */
function toAccelerator(hotkey) {
  return String(hotkey || '')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase()
      if (lower === 'ctrl') return 'CommandOrControl'
      if (lower === 'win') return 'Super'
      return part
    })
    .join('+')
}

function registerHotkey(hotkey) {
  return setHotkey(hotkey)
}

ipcMain.handle('companion:set-hotkey', (_event, hotkey) => registerHotkey(hotkey))

/** 界面需要知道有没有全局钩子（有的话「按住说话」在游戏里也成立）。 */
ipcMain.handle('companion:capabilities', () => ({
  nativeHook: Boolean(hook),
  hotkey: parsedHotkey?.main ?? null,
}))

/** 可选的截图目标：屏幕 + 所有窗口。 */
ipcMain.handle('companion:list-targets', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    })
    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.id.startsWith('screen:') ? 'screen' : 'window',
    }))
  } catch (error) {
    console.warn('[companion] 枚举截图目标失败：', error)
    return []
  }
})

ipcMain.handle('companion:set-target', (_event, id, name) => {
  captureTarget = String(id || '')
  captureTargetName = String(name || '')
  return true
})

async function grabSource(types, thumbnailSize) {
  return desktopCapturer.getSources({ types, thumbnailSize, fetchWindowIcons: false })
}

function toJpegDataUrl(source) {
  if (!source || source.thumbnail.isEmpty()) return null
  const size = source.thumbnail.getSize()
  const scale = Math.min(1, 1280 / Math.max(size.width, size.height))
  const image =
    scale < 1
      ? source.thumbnail.resize({
          width: Math.round(size.width * scale),
          height: Math.round(size.height * scale),
          quality: 'good',
        })
      : source.thumbnail
  return `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}`
}

ipcMain.handle('companion:capture', async () => {
  const size = { width: 1920, height: 1080 }
  try {
    if (captureTarget) {
      const type = captureTarget.startsWith('window:') ? 'window' : 'screen'
      const sources = await grabSource([type], size)
      const hit = sources.find((item) => item.id === captureTarget)
      if (hit) return toJpegDataUrl(hit)
      // 目标窗口被关掉了：退回主屏
      captureTarget = ''
      captureTargetName = ''
    }

    const primary = screen.getPrimaryDisplay()
    const screens = await grabSource(['screen'], size)
    const source = screens.find((item) => String(item.display_id) === String(primary.id)) ?? screens[0]
    return toJpegDataUrl(source)
  } catch (error) {
    console.warn('[companion] 截图失败：', error)
    return null
  }
})

app.whenReady().then(() => {
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})
