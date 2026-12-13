/**
 * VAD 离线自检：喂合成 dB 序列，检查开口/断句/最短/最长/噪声环境。
 * 运行：npm run check:vad
 */
import { EndpointDetector, type VadEvent } from '../src/audio/vad'

const options = {
  thresholdDb: -45,
  silenceMs: 700,
  minSpeechMs: 250,
  maxUtteranceMs: 5000,
  calibrateMs: 640,
  frameMs: 32,
}

function run(frames: number[]): { events: VadEvent[]; detector: EndpointDetector } {
  const detector = new EndpointDetector(options)
  const events: VadEvent[] = []
  for (const db of frames) events.push(...detector.push(db))
  return { events, detector }
}

const repeat = (value: number, count: number) => Array.from({ length: count }, () => value)

let failures = 0
const check = (ok: boolean, label: string, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

// 1. 底噪校准：安静房间 -70，阈值应抬高到 -45（用户基准）
const quiet = run([...repeat(-70, 20), ...repeat(-30, 40), ...repeat(-70, 40)])
check(quiet.detector.noiseFloor === -70, '底噪取 P20', String(quiet.detector.noiseFloor))
check(quiet.detector.currentThreshold === -45, '阈值 = max(底噪+10, 基准)', String(quiet.detector.currentThreshold))

// 2. 说话 → 静音断句
const speechEnd = quiet.events.find((event) => event.type === 'speech-end')
check(quiet.events.some((event) => event.type === 'speech-start'), '检测到开口')
check(speechEnd?.type === 'speech-end' && speechEnd.reason === 'silence', '静音断句', JSON.stringify(speechEnd))

// 3. 太短的语音被丢弃：只说 3 帧
const short = run([...repeat(-70, 20), ...repeat(-30, 3), ...repeat(-70, 40)])
const shortEnd = short.events.find((event) => event.type === 'speech-end')
check(shortEnd?.type === 'speech-end' && shortEnd.reason === 'short', '短语音判为误触', JSON.stringify(shortEnd))

// 4. 最长一句强制断句
const long = run([...repeat(-70, 20), ...repeat(-30, 300)])
const maxEnd = long.events.find((event) => event.type === 'speech-end')
check(maxEnd?.type === 'speech-end' && maxEnd.reason === 'max', '超长强制断句', JSON.stringify(maxEnd))

// 5. 嘈杂房间：底噪 -30，阈值抬到 -20，安静声不触发
const noisy = run([...repeat(-30, 20), ...repeat(-38, 60), ...repeat(-30, 20)])
check(noisy.detector.noiseFloor === -30, '嘈杂底噪', String(noisy.detector.noiseFloor))
check(noisy.detector.currentThreshold === -20, '嘈杂阈值自适应', String(noisy.detector.currentThreshold))
check(!noisy.events.some((event) => event.type === 'speech-start'), '低于阈值不误触发')

// 6. 迟滞：句尾在阈值附近抖动不应反复打断
const jitter = run([
  ...repeat(-70, 20),
  ...repeat(-30, 20),
  ...repeat(-47, 5),
  ...repeat(-30, 5),
  ...repeat(-47, 5),
  ...repeat(-30, 5),
  ...repeat(-70, 40),
])
const ends = jitter.events.filter((event) => event.type === 'speech-end')
check(ends.length === 1, '抖动只结束一次', JSON.stringify(ends))

// 7. 校准期正好在放音乐：底噪被抬高，也不能把阈值顶到听不见人声
const musicDuringCalibration = run([
  ...repeat(-12, 40), // 校准期就是大声的音乐
  ...repeat(-30, 40), // 之后来了人声
  ...repeat(-12, 40),
])
check(
  musicDuringCalibration.detector.currentThreshold <= -20,
  '校准期有大声音也不会聋',
  `floor=${musicDuringCalibration.detector.noiseFloor} threshold=${musicDuringCalibration.detector.currentThreshold}`,
)
check(
  musicDuringCalibration.events.some((event) => event.type === 'speech-start'),
  '音乐打底时仍能触发',
)

if (failures > 0) {
  console.error(`\n${failures} 项失败`)
  process.exit(1)
}
console.log('\nvad check passed')
