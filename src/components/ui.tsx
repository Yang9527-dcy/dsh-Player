import { useEffect, useState, type ReactNode } from 'react'

export function Card({
  title,
  desc,
  aside,
  children,
}: {
  title: string
  desc?: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2 className="card-title">{title}</h2>
          {desc ? <p className="card-desc">{desc}</p> : null}
        </div>
        {aside ? <div className="card-aside">{aside}</div> : null}
      </header>
      <div className="card-body">{children}</div>
    </section>
  )
}

export function Row({
  label,
  hint,
  children,
  wide,
}: {
  label: string
  hint?: string
  children: ReactNode
  wide?: boolean
}) {
  return (
    <div className={wide ? 'row row-wide' : 'row'}>
      <div className="row-label">
        <span>{label}</span>
        {hint ? <span className="row-hint">{hint}</span> : null}
      </div>
      <div className="row-control">{children}</div>
    </div>
  )
}

export function TextInput({
  value,
  onChange,
  placeholder,
  type = 'text',
  mono,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
  mono?: boolean
  disabled?: boolean
}) {
  return (
    <input
      className={mono ? 'input input-mono' : 'input'}
      type={type}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

export function PasswordInput({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="input-group">
      <input
        className={visible ? 'input input-mono' : 'input input-mono input-secret'}
        type={visible ? 'text' : 'password'}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
      <button type="button" className="input-affix" onClick={() => setVisible((v) => !v)}>
        {visible ? '隐藏' : '显示'}
      </button>
    </div>
  )
}

export function Select<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T
  onChange: (value: T) => void
  options: ReadonlyArray<{ id: string; name: string }>
}) {
  return (
    <select className="input select" value={value} onChange={(event) => onChange(event.target.value as T)}>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </select>
  )
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
  suffix,
}: {
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step: number
  suffix?: string
}) {
  return (
    <div className="slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="slider-value">
        {Number.isInteger(value) ? value : value.toFixed(2)}
        {suffix ?? ''}
      </span>
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T
  onChange: (value: T) => void
  options: ReadonlyArray<{ value: T; label: string }>
}) {
  return (
    <div className="seg">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.value === value ? 'seg-btn seg-btn-on' : 'seg-btn'}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className={checked ? 'switch switch-on' : 'switch'}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" />
      {label ? <span className="switch-label">{label}</span> : null}
    </button>
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  small,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  disabled?: boolean
  small?: boolean
}) {
  const classes = ['btn', `btn-${variant}`]
  if (small) classes.push('btn-sm')
  return (
    <button type="button" className={classes.join(' ')} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  )
}

export function Pill({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'error' | 'busy'
  children: ReactNode
}) {
  return <span className={`pill pill-${tone}`}>{children}</span>
}

export function HotkeyRecorder({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const [capturing, setCapturing] = useState(false)

  useEffect(() => {
    if (!capturing) return
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setCapturing(false)
        return
      }
      if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock'].includes(event.key)) return
      const parts: string[] = []
      if (event.ctrlKey) parts.push('Ctrl')
      if (event.altKey) parts.push('Alt')
      if (event.shiftKey) parts.push('Shift')
      if (event.metaKey) parts.push('Win')
      let key = event.key
      if (key === ' ') key = 'Space'
      else if (key.length === 1) key = key.toUpperCase()
      parts.push(key)
      onChange(parts.join('+'))
      setCapturing(false)
    }
    // 鼠标键：中键=button 1，侧键=button 3/4
    const onMouse = (event: MouseEvent) => {
      if (event.button < 1) return
      const map: Record<number, string> = { 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' }
      const label = map[event.button]
      if (!label) return
      event.preventDefault()
      event.stopPropagation()
      onChange(label)
      setCapturing(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mousedown', onMouse, true)
    window.addEventListener('auxclick', onMouse, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mousedown', onMouse, true)
      window.removeEventListener('auxclick', onMouse, true)
    }
  }, [capturing, onChange])

  return (
    <button
      type="button"
      className={capturing ? 'hotkey hotkey-capturing' : 'hotkey'}
      onClick={() => setCapturing((v) => !v)}
    >
      {capturing ? '按下组合键…（Esc 取消）' : value || '点击录制'}
    </button>
  )
}

export function Textarea({
  value,
  onChange,
  rows = 8,
}: {
  value: string
  onChange: (value: string) => void
  rows?: number
}) {
  return (
    <textarea
      className="input textarea"
      rows={rows}
      value={value}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}
