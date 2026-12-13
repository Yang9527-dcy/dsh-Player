/**
 * 便携版打包：把 Electron 运行时 + 构建产物拼成一个可以直接双击的目录。
 * 不依赖 electron-builder，也不需要联网。
 * 用法：npm run app:package
 */
import { cp, mkdir, readdir, rename, rm, writeFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const runtime = join(root, 'node_modules', 'electron', 'dist')
const webDist = join(root, 'dist')
const outDir = join(root, 'release', '伴玩')

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

if (!(await exists(runtime))) {
  console.error('找不到 Electron 运行时，先跑 npm install')
  process.exit(1)
}
if (!(await exists(webDist))) {
  console.error('找不到 dist/，先跑 npm run build')
  process.exit(1)
}

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

// 1. 复制运行时
await cp(runtime, outDir, { recursive: true })

// 2. 改个像样的可执行文件名
const exe = join(outDir, 'electron.exe')
if (await exists(exe)) await rename(exe, join(outDir, '伴玩.exe'))

// 2.1 只留中英文语言包，其余删掉能省二十多兆
const localeDir = join(outDir, 'locales')
if (await exists(localeDir)) {
  for (const file of await readdir(localeDir)) {
    if (!/^(zh-CN|en-US)\.pak$/.test(file)) await unlink(join(localeDir, file))
  }
}
const defaultApp = join(outDir, 'resources', 'default_app.asar')
if (await exists(defaultApp)) await unlink(defaultApp)

// 3. 把应用塞进 resources/app
const appDir = join(outDir, 'resources', 'app')
await mkdir(appDir, { recursive: true })
await cp(webDist, join(appDir, 'dist'), { recursive: true })
await cp(join(root, 'electron'), join(appDir, 'electron'), { recursive: true })
// 原生全局钩子：运行时 require 得到，必须随包带上
const nativeModules = ['uiohook-napi', 'node-gyp-build']
for (const name of nativeModules) {
  const from = join(root, 'node_modules', name)
  if (await exists(from)) {
    await cp(from, join(appDir, 'node_modules', name), { recursive: true })
  }
}
// 图标也放一份在根目录，快捷方式直接指向它，省得去改 exe 资源
await cp(join(root, 'electron', 'icon.ico'), join(outDir, '伴玩.ico'))
await writeFile(
  join(appDir, 'package.json'),
  JSON.stringify({ name: 'companion', productName: '伴玩', version: '0.1.0', main: 'electron/main.cjs' }, null, 2),
  'utf8',
)

const total = (await (async () => {
  const { execSync } = await import('node:child_process')
  return Number(execSync(`powershell -NoProfile -Command "(Get-ChildItem '${outDir}' -Recurse | Measure-Object Length -Sum).Sum"`).toString().trim())
})())

console.log(`打包完成：${outDir}`)
console.log(`体积：${(total / 1024 / 1024).toFixed(1)} MB`)
console.log('双击 伴玩.exe 即可运行')
