/**
 * 手动测底噪：录一小段环境音，用和自动模式完全相同的规则算出底噪与阈值。
 * 存在的意义是让用户「看见」校准结果，而不是盲信一个 -45 的数字。
 */
import { Recorder } from './recorder'
import { adaptiveThreshold, percentile } from './vad'

export interface NoiseFloorResult {
  /** 实测底噪（已按上限夹住） */
  floorDb: number
  /** 自动模式接下来会用的阈值 */
  thresholdDb: number
  /** 采到的帧数，太少说明录音没起来 */
  frames: number
}

export async function measureNoiseFloor(options: {
  baseDb: number
  durationMs?: number
  onLevel?: (db: number) => void
}): Promise<NoiseFloorResult> {
  const durationMs = options.durationMs ?? 2000
  const levels: number[] = []
  const recorder = new Recorder({
    onFrame: (db) => {
      levels.push(db)
      options.onLevel?.(db)
    },
  })

  await recorder.start()
  try {
    await new Promise((resolve) => setTimeout(resolve, durationMs))
  } finally {
    await recorder.cancel()
  }

  if (levels.length < 10) throw new Error('没听到声音，检查麦克风是否被占用')

  const floor = percentile(levels, 0.2)
  return {
    floorDb: Math.min(floor, -25),
    thresholdDb: adaptiveThreshold(floor, options.baseDb),
    frames: levels.length,
  }
}
