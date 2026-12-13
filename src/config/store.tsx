import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  applyPersonaName,
  createDefaultConfig,
  detectPersonaId,
  personaName,
  PERSONA_PRESETS,
  type AppConfig,
} from './schema'

const STORAGE_KEY = 'companion.config.v1'

function loadConfig(): AppConfig {
  const base = createDefaultConfig()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return base
    const parsed = JSON.parse(raw) as Partial<AppConfig> & { brain?: { wsUrl?: string } }
    const brain = { ...base.brain, ...(parsed.brain ?? {}) }
    // 旧版本存的是 WebSocket 地址，顺手迁移成 HTTP 流接口
    const legacy = (parsed.brain as { wsUrl?: string } | undefined)?.wsUrl
    if (legacy && !legacy.startsWith('http')) {
      brain.endpoint = legacy.replace(/^ws/, 'http').replace(/\/voice$/, '/v1/turn')
    }
    delete (brain as { wsUrl?: string }).wsUrl
    // 人设升级：personaId 指向某个预设时，文案始终跟随最新版；
    // 名字是用户自己的，套回去。'custom' 的文案一概不动。
    const OLD_TONES = 'neutral、happy、excited、curious、worried、surprised、teasing、calm'
    const NEW_TONES = 'neutral、happy、excited、curious、worried、surprised、angry、teasing、calm'
    const name = personaName(brain.systemPrompt)
    const personaId = (parsed.brain as { personaId?: string } | undefined)?.personaId ?? detectPersonaId(brain.systemPrompt)
    const preset = PERSONA_PRESETS.find((item) => item.id === personaId)
    if (preset) {
      brain.systemPrompt = applyPersonaName(preset.prompt, name)
      brain.personaId = preset.id
    } else {
      brain.personaId = 'custom'
      if (brain.systemPrompt.includes(OLD_TONES)) {
        brain.systemPrompt = brain.systemPrompt.replace(OLD_TONES, NEW_TONES)
      }
    }
    return {
      version: 1,
      brain,
      speech: { ...base.speech, ...(parsed.speech ?? {}) },
      input: { ...base.input, ...(parsed.input ?? {}) },
      capture: { ...base.capture, ...(parsed.capture ?? {}) },
    }
  } catch {
    return base
  }
}

function saveConfig(config: AppConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
  } catch {
    /* 存储不可用时静默降级 */
  }
}

interface ConfigContextValue {
  config: AppConfig
  update: (mutate: (draft: AppConfig) => void) => void
  reset: () => void
  savedAt: number
}

const ConfigContext = createContext<ConfigContextValue | null>(null)

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig>(loadConfig)
  const [savedAt, setSavedAt] = useState(0)

  useEffect(() => {
    saveConfig(config)
    setSavedAt(Date.now())
  }, [])

  const update = useCallback((mutate: (draft: AppConfig) => void) => {
    setConfig((prev) => {
      const next = structuredClone(prev)
      mutate(next)
      saveConfig(next)
      setSavedAt(Date.now())
      return next
    })
  }, [])

  const reset = useCallback(() => {
    const next = createDefaultConfig()
    saveConfig(next)
    setConfig(next)
    setSavedAt(Date.now())
  }, [])

  const value = useMemo(() => ({ config, update, reset, savedAt }), [config, update, reset, savedAt])
  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>
}

export function useConfig(): ConfigContextValue {
  const ctx = useContext(ConfigContext)
  if (!ctx) throw new Error('useConfig 必须在 ConfigProvider 内使用')
  return ctx
}

export function isSpeechReady(config: AppConfig): boolean {
  return config.speech.apiKey.trim().length > 0
}
