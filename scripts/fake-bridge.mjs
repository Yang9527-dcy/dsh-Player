/**
 * 假的大脑桥：用真实的 plugin/index.js + 假的 ctx 起一个本地服务。
 * plugin-check 和 ui-check 都用它，避免碰正在运行的 DSH 宿主。
 */
import { apply } from '../plugin/index.js'

/** 一段带两个语气的台词，正好能验证分段与语气。 */
const SCRIPT = ['[excited]诶，这个可以啊。', '[curious]不过左边那块板子要散了？']

export function createFakeContext(options = {}) {
  const disposers = []
  const streams = []
  const script = options.script ?? SCRIPT
  const ctx = {
    effect: (driver) => {
      disposers.push(driver())
    },
    get: (name) =>
      name === 'attachments'
        ? {
            saveImages: async (inputs) =>
              inputs.map((input, index) => ({
                attachmentId: `att-${index}`,
                mediaType: input.mediaType,
                bytes: input.data.byteLength,
                width: 8,
                height: 8,
              })),
          }
        : undefined,
    llm: {
      listProviders: () => [{ id: 'fake', name: 'Fake' }],
      // 真实实现是 async，且 provider 必填
      listModels: async (provider) => {
        if (!provider) throw new Error('no adapter registered for provider "undefined"')
        return [{ provider, id: 'fake-model', name: 'fake-model', inputModalities: ['text', 'image'] }]
      },
      stream: async function* (streamOptions) {
        streams.push(streamOptions)
        yield { type: 'block-start', index: 0, blockType: 'text' }
        for (const sentence of script) {
          for (const char of sentence) {
            if (streamOptions.signal?.aborted) return
            yield { type: 'text-delta', index: 0, text: char }
            await new Promise((resolve) => setTimeout(resolve, 2))
          }
        }
        yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 18 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  return { ctx, disposers, streams }
}

export async function startFakeBridge(port, options = {}) {
  const { ctx, disposers, streams } = createFakeContext(options)
  apply(ctx, { port, token: '', provider: '', model: '' })
  await new Promise((resolve) => setTimeout(resolve, 250))

  return {
    streams,
    async close() {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* 忽略 */
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 120))
    },
  }
}
