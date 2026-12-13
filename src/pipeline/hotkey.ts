/** 快捷键匹配：把存储的 "Ctrl+Shift+Space" 和真实的 keydown 对齐。 */

export function matchesHotkey(event: KeyboardEvent, hotkey: string): boolean {
  const parts = hotkey
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return false

  const key = parts[parts.length - 1].toLowerCase()
  const modifiers = parts.slice(0, -1).map((part) => part.toLowerCase())

  if (modifiers.includes('ctrl') !== event.ctrlKey) return false
  if (modifiers.includes('alt') !== event.altKey) return false
  if (modifiers.includes('shift') !== event.shiftKey) return false
  if (modifiers.includes('win') !== event.metaKey) return false

  const pressed = event.key.toLowerCase()
  if (key === 'space') return pressed === ' ' || pressed === 'spacebar'
  return pressed === key
}

/** 焦点在输入框里时不要抢快捷键。 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

/** 鼠标键在存储里的写法 → DOM button 编号 */
const MOUSE_BUTTONS: Record<string, number> = { mouse3: 1, mouse4: 3, mouse5: 4 }

export function isMouseHotkey(hotkey: string): boolean {
  return /^mouse[345]$/i.test(hotkey.trim())
}

export function mouseHotkeyLabel(hotkey: string): string {
  const map: Record<string, string> = { mouse3: '鼠标中键', mouse4: '鼠标侧键 1', mouse5: '鼠标侧键 2' }
  return map[hotkey.trim().toLowerCase()] ?? hotkey
}

export function matchesMouseHotkey(event: MouseEvent, hotkey: string): boolean {
  const want = MOUSE_BUTTONS[hotkey.trim().toLowerCase()]
  return want !== undefined && event.button === want
}
