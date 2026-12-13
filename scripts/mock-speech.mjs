/**
 * 假硅基流动：本地模拟 /audio/transcriptions 和 /audio/speech。
 * 用来在没有 API Key 的情况下验证客户端的请求结构和音频播放管线。
 */
import http from 'node:http'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

export async function startMockSpeech(port = 7834, options = {}) {
  const transcript = options.transcript ?? '这关我卡了好久，给我点提示'
  const requests = []

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      res.end()
      return
    }

    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)

    if (req.url?.startsWith('/v1/audio/transcriptions')) {
      requests.push({ kind: 'asr', bytes: body.length, auth: req.headers.authorization ?? '' })
      const payload = JSON.stringify({ text: transcript })
      res.writeHead(200, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(payload)
      return
    }

    if (req.url?.startsWith('/v1/audio/speech')) {
      let payload = {}
      try {
        payload = JSON.parse(body.toString('utf8'))
      } catch {
        /* 忽略 */
      }
      requests.push({ kind: 'tts', body: payload })

      const rate = Number(payload.sample_rate) || 24000
      const text = String(payload.input ?? '')
      const seconds = Math.min(2.5, Math.max(0.4, text.length * 0.035))
      const total = Math.round(rate * seconds)
      const pcm = Buffer.alloc(total * 2)
      for (let i = 0; i < total; i++) {
        const value = Math.sin((2 * Math.PI * 220 * i) / rate) * 0.25 * 32767
        pcm.writeInt16LE(Math.round(value), i * 2)
      }

      res.writeHead(200, {
        ...CORS,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-cache',
      })

      const pieces = 4
      const size = Math.ceil(pcm.length / pieces)
      for (let index = 0; index < pieces; index++) {
        res.write(pcm.subarray(index * size, (index + 1) * size))
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      res.end()
      return
    }

    res.writeHead(404, CORS)
    res.end('not found')
  })

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
