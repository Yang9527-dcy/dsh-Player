import { PcmPlayer } from './player'

/** 全应用共用一个播放器实例，保证段与段之间不重新起播。 */
export const player = new PcmPlayer()

export { PcmPlayer } from './player'
export { Recorder, encodeWav } from './recorder'
export { measureNoiseFloor, type NoiseFloorResult } from './calibrate'
