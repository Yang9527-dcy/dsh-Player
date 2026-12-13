/**
 * 起一个独立的 sdk profile 宿主，只为验证 voice-bridge 插件（端口 7833）。
 * 关键点：必须让 stdin 保持打开，否则 sdk-app 会按 EOF 立刻退出。
 */
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const exe = 'E:\\dsh\\DeepSeek Harness.exe'
const bin = 'E:\\dsh\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js'
const patch = join(root, 'plugin', 'standalone.patch.yml')

const log = createWriteStream(join(root, '.tmp', 'sdk-host.log'), { flags: 'a' })
const child = spawn(exe, [bin, '--profile', 'sdk', '--patch', patch], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
})

child.stdout.pipe(log)
child.stderr.pipe(log)
child.on('exit', (code) => {
  log.write(`\n[host] exited with ${code}\n`)
  process.exit(0)
})

console.log(`spawned pid=${child.pid}`)
const keepAlive = setInterval(() => {}, 1 << 30)
process.on('SIGTERM', () => {
  clearInterval(keepAlive)
  child.kill()
})
process.on('SIGINT', () => {
  clearInterval(keepAlive)
  child.kill()
  process.exit(0)
})
