/**
 * 屏幕抓帧：桌面端走 Electron 的 desktopCapturer（静默、无需授权框），
 * 浏览器端退回 getDisplayMedia。进 Tauri 之后换成 Rust 的 WGC，接口不变。
 */

import { desktop } from '../desktop/bridge'

export class ScreenGrabber {
  private stream: MediaStream | null = null
  private video: HTMLVideoElement | null = null
  private canvas: HTMLCanvasElement | null = null
  private native = false

  get active(): boolean {
    return this.native || Boolean(this.stream)
  }

  async enable(): Promise<void> {
    if (desktop) {
      this.native = true
      return
    }
    if (this.stream) return
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('这个环境不支持屏幕捕获')
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 5 },
      audio: false,
    })
    const track = stream.getVideoTracks()[0]
    if (!track) {
      stream.getTracks().forEach((item) => item.stop())
      throw new Error('没有拿到画面轨道')
    }
    track.addEventListener('ended', () => this.dispose())

    const video = document.createElement('video')
    video.srcObject = stream
    video.muted = true
    video.playsInline = true
    await video.play().catch(() => undefined)
    await new Promise<void>((resolve) => {
      if (video.readyState >= 2) {
        resolve()
        return
      }
      const timer = window.setTimeout(() => resolve(), 1500)
      video.onloadeddata = () => {
        window.clearTimeout(timer)
        resolve()
      }
    })

    this.stream = stream
    this.video = video
  }

  /** 抓一帧，长边缩到 maxEdge，返回 data:image/jpeg;base64。 */
  async grab(maxEdge = 1280, quality = 0.8): Promise<string | null> {
    if (this.native && desktop) {
      const shot = await desktop.capture()
      if (shot) return shot
      // 原生抓取失败时继续尝试网页路径
      this.native = false
    }

    const video = this.video
    if (!video || !this.stream) return null
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height) return null

    const scale = Math.min(1, maxEdge / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))

    const canvas = this.canvas ?? (this.canvas = document.createElement('canvas'))
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(video, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', quality)
  }

  dispose(): void {
    this.native = false
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
    if (this.video) {
      this.video.srcObject = null
      this.video = null
    }
  }
}
