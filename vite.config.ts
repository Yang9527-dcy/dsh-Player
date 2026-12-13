import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // 桌面端用 file:// 装载 dist，必须走相对路径
  base: './',
  server: { host: '127.0.0.1', port: 5178, strictPort: true },
  build: { target: 'chrome110' },
})
