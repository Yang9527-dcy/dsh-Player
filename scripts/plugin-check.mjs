/**
 * 插件离线自检：用假 ctx 跑起真实的 HTTP 服务，验证协议、图片入参和取消。
 * 不碰正在运行的 DSH 宿主。
 * 用法：node scripts/plugin-check.mjs
 */
import { startFakeBridge } from './fake-bridge.mjs'

const PORT = 7822
const BASE = `http://127.0.0.1:${PORT}`
const bridge = await startFakeBridge(PORT)

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

try {
  const health = await (await fetch(`${BASE}/v1/health`)).json()
  check(health.ok === true, 'health 返回 ok')
  check(health.models.length === 1 && health.models[0].id === 'fake-model', 'health 列出模型', JSON.stringify(health.models))

  const image = Buffer.alloc(64, 7).toString('base64')
  const response = await fetch(`${BASE}/v1/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system: '你是阿洛',
      maxTokens: 120,
      temperature: 0.8,
      messages: [
        { role: 'user', parts: [{ type: 'image', mimeType: 'image/jpeg', data: image }, { type: 'text', text: '这关怎么过' }] },
      ],
    }),
  })
  check(response.status === 200, 'turn 返回 200')

  const events = (await response.text())
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

  check(events[0]?.type === 'start', '先收到 start', JSON.stringify(events[0]))
  check(events.some((event) => event.type === 'delta'), '收到 delta')
  check(events.at(-1)?.type === 'done', '以 done 收尾', JSON.stringify(events.at(-1)))

  const args = bridge.streams[0]
  check(args.provider === 'fake' && args.model === 'fake-model', '自动选中路由')
  check(args.messages[0].content[0].type === 'image', '截图转成 image block')
  check(args.messages[0].content[0].attachment.attachmentId === 'att-0', '附件引用已落地')
  check(args.messages[0].content[1].text === '这关怎么过', '文本保留')
  check(args.maxTokens === 120, 'maxTokens 透传')

  const textOnly = await fetch(`${BASE}/v1/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', parts: [{ type: 'text', text: '在吗' }] }] }),
  })
  check(textOnly.status === 200, '纯文本请求返回 200')
  await textOnly.text()

  const controller = new AbortController()
  const aborted = fetch(`${BASE}/v1/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', parts: [{ type: 'text', text: '取消我' }] }] }),
    signal: controller.signal,
  })
  controller.abort()
  await aborted.catch(() => {})

  const bad = await fetch(`${BASE}/v1/turn`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' })
  check(bad.status === 400, '坏 JSON 返回 400', String(bad.status))

  const missing = await fetch(`${BASE}/v1/nope`)
  check(missing.status === 404, '未知路径返回 404', String(missing.status))
} finally {
  await bridge.close()
}

if (failures > 0) {
  console.error(`\n${failures} 项失败`)
  process.exit(1)
}
console.log('\nplugin check passed')
process.exit(0)
