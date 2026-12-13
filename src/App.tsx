import { useEffect, useState } from 'react'
import { APP_VERSION } from './config/schema'
import { useConfig } from './config/store'
import { ChatPage } from './pages/ChatPage'
import { SettingsPage } from './pages/SettingsPage'
import { Pill } from './components/ui'
import iconUrl from './assets/icon.svg'

type Route = 'chat' | 'settings'

function routeFromHash(): Route {
  return window.location.hash.replace('#', '') === 'chat' ? 'chat' : 'settings'
}

export function App() {
  const [route, setRoute] = useState<Route>(routeFromHash)
  const { config } = useConfig()
  const keyReady = config.speech.apiKey.trim().length > 0

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (next: Route) => {
    window.location.hash = next
    setRoute(next)
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-mark" src={iconUrl} alt="" />
          <div className="brand-text">
            <strong>伴玩</strong>
            <span>Companion</span>
          </div>
        </div>

        <nav className="nav">
          <button
            type="button"
            className={route === 'chat' ? 'nav-item nav-on' : 'nav-item'}
            onClick={() => go('chat')}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.6 3.4A1.4 1.4 0 0 1 4 2h8a1.4 1.4 0 0 1 1.4 1.4v5.2A1.4 1.4 0 0 1 12 10H7.2l-3 2.6v-2.6H4A1.4 1.4 0 0 1 2.6 8.6z" />
            </svg>
            对话
          </button>
          <button
            type="button"
            className={route === 'settings' ? 'nav-item nav-on' : 'nav-item'}
            onClick={() => go('settings')}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
              <circle cx="6" cy="4.5" r="1.6" />
              <circle cx="10.5" cy="8" r="1.6" />
              <circle cx="5" cy="11.5" r="1.6" />
            </svg>
            设置
          </button>
        </nav>

        <div className="sidebar-foot">
          <div className="foot-row">
            <span>语音</span>
            <Pill tone={keyReady ? 'ok' : 'warn'}>{keyReady ? '就绪' : '未配置'}</Pill>
          </div>
          <div className="foot-row">
            <span>大脑</span>
            <Pill tone={config.brain.mode === 'dsh' ? 'ok' : 'neutral'}>
              {config.brain.mode === 'dsh' ? 'DSH' : '演示'}
            </Pill>
          </div>
          <div className="version">v{APP_VERSION} · 本机</div>
        </div>
      </aside>

      <main className="main">{route === 'chat' ? <ChatPage /> : <SettingsPage />}</main>
    </div>
  )
}
