/**
 * 桌面宿主桥接：Electron 的 preload 会注入 window.companion。
 * 网页里跑的时候这里就是 null，所有能力退回浏览器实现。
 */

export interface CaptureTarget {
  id: string
  name: string
  kind: 'screen' | 'window'
}

export interface CompanionBridge {
  isDesktop: boolean
  platform: string
  capture: () => Promise<string | null>
  setHotkey: (hotkey: string) => Promise<boolean>
  listTargets: () => Promise<CaptureTarget[]>
  setTarget: (id: string, name: string) => Promise<boolean>
  onToggle: (callback: () => void) => () => void
  /** 原生全局钩子：有的话按下/抬起都能收到（可在游戏里按住说话） */
  onPttEdge?: (callback: (edge: 'down' | 'up') => void) => () => void
  capabilities?: () => Promise<{ nativeHook: boolean; hotkey: string | null }>
}

declare global {
  interface Window {
    companion?: CompanionBridge
  }
}

export const desktop: CompanionBridge | null =
  typeof window !== 'undefined' && window.companion?.isDesktop ? window.companion : null

export const isDesktop = Boolean(desktop)

/** Ctrl+Shift+Space → CommandOrControl+Shift+Space（Electron 的写法） */
export function toAccelerator(hotkey: string): string {
  return hotkey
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
