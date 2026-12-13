const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('companion', {
  isDesktop: true,
  platform: process.platform,
  /** 抓一张主屏截图，返回 data:image/jpeg;base64 */
  capture: () => ipcRenderer.invoke('companion:capture'),
  /** 注册全局快捷键；true 表示注册成功 */
  setHotkey: (hotkey) => ipcRenderer.invoke('companion:set-hotkey', hotkey),
  /** 枚举可选截图目标（屏幕 / 窗口） */
  listTargets: () => ipcRenderer.invoke('companion:list-targets'),
  /** 指定截哪个目标；空字符串 = 主屏 */
  setTarget: (id, name) => ipcRenderer.invoke('companion:set-target', id, name),
  /** 全局快捷键的按下通知（Electron 只有按下，没有抬起，所以是「按一下切一次」） */
  onToggle: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('companion:toggle', handler)
    return () => ipcRenderer.removeListener('companion:toggle', handler)
  },
})
