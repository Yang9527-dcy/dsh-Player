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

ipcMain.handle('companion:set-hotkey', (_event, hotkey) => registerHotkey(hotkey))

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
