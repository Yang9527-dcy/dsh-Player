# 伴玩端 架构设计 v0.2（定稿：硅基流动 + 自写 DSH 插件 + 独立应用）

## 0. 已定参数

| 项 | 决策 |
|---|---|
| ASR / TTS | 硅基流动（SiliconFlow） |
| 耳朵 | 耳机为主 → **不做 AEC**，但播放期仍需 VAD 门控 |
| 大脑 | 本机 DSH + **自写宿主插件**（不是 SDK 子进程） |
| 视频陪看 | 只听用户、看图，**不抓视频音轨** |
| 交付 | 独立桌面应用 |
| 大脑能力 | 几乎不用工具，只看图+文本，输出 1~2 句 |

---

## 1. 两个决定性发现

### 1.1 TTS 的情绪控制是「自然语言指令」，不是参数

硅基流动 `/v1/audio/speech` 的 `input` 支持指令前缀：

```
你能用高兴的情感说吗？<|endofprompt|>今天真是太开心了，马上要放假了！
```

`<|endofprompt|>` 之前是**指令**（情感/语速/角色/方言），之后才是正文。还支持 `[laughter]`、`[breath]` 这类音高标记。

> **这一条直接解决了"语气判断"的需求**：不需要找带 emotion 参数的 TTS，把语气写成一句中文指令拼在正文前面即可。
> 代价：每个语段多一次 HTTP 请求（可流水线化，见 §4.3）。

其他参数（都已确认）：`voice`（`FunAudioLLM/CosyVoice2-0.5B:alex` 等 8 个预置音色 + 克隆音色）、`speed` 0.25~4、`gain` -10~10dB、`response_format` mp3/opus/wav/pcm、`sample_rate`、**`stream: true`**。
价格 ¥0.05/千字符（UTF-8 字节），一句话 ≈ 0.2 分钱。
注意：官方要求 **正文不要带空格**。

### 1.2 ASR **没有流式**

`POST /v1/audio/transcriptions`，只有 `file` + `model`（`FunAudioLLM/SenseVoiceSmall` / `TeleAI/TeleSpeechASR`），返回 `{ text }`。没有 WebSocket、没有 SSE、没有 interim 结果，也没有 language/prompt/热词参数。

> **这一条改变了输入端的形态**：
> - 手动模式：松键后**整段上传**，拿不到"边说边出字"的字幕。
> - 自动模式：VAD 切段后整段上传。
> - 省了流式重连的复杂度，但端点检测必须自己做得更准（因为没有服务端 VAD 兜底）。

SenseVoiceSmall 目前实名后免费，适合做主力；`TeleSpeechASR` 做兜底抗 429。

---

## 2. 总体架构

```
┌──────────────────────────── 伴玩端（Tauri，~15MB） ────────────────────────────┐
│  WebView (React+TS，95% 逻辑)                                                   │
│   ├ 采集   getUserMedia → AudioWorklet 降采样 16k → 环形缓冲 → WAV            │
│   ├ VAD    Silero(onnxruntime-web) 帧级推理 + 底噪校准                         │
│   ├ ASR    POST /v1/audio/transcriptions（multipart）                          │
│   ├ 桥     WebSocket ⇄ DSH 插件（流式 text-delta）                             │
│   ├ 分段   [tone] 标记 + 标点切分 + 字数约束                                    │
│   ├ TTS    POST /v1/audio/speech（stream:true, pcm 24k）                       │
│   └ 播放   AudioWorklet 环形缓冲，无缝拼接、可打断                              │
│                                                                                │
│  Rust（只有两件事）                                                             │
│   ├ 截图   xcap / WGC → JPEG(base64)                                           │
│   └ 热键   tauri-plugin-global-shortcut                                       │
└────────────────────────────────────────────────────────────────────────────────┘
              │ ws://127.0.0.1:7811/voice
              ▼
┌──────────────────── DSH（已在跑，插件装进 profile） ───────────────────┐
│  dsh-voice-bridge 插件（~150 行）                                       │
│   · 起一个本地 WS                                                       │
│   · 收到 turn → ctx.llm.stream({provider, model, messages, maxTokens})  │
│   · 把 text-delta 原样推回，finish/error 推终止帧                        │
│   · 复用 DSH 的模型配置与凭据，不用客户端再存一份 key                     │
└─────────────────────────────────────────────────────────────────────────┘
```

### 为什么插件里用 `ctx.llm.stream` 而不是起 Agent

- `ctx.llm.stream()` 直接给 **token 级 `text-delta`**（DSH 的 `dsh-llm` 服务），没有 agent loop 的工具往返、没有 session 落盘、没有首步延迟。
- 不需要工具 → 不需要 Agent。
- 若以后要"能动手"（比如改 Algodoo 场景），再换成 `ctx.agents.create()` + 空 preset，协议不变，只是插件内部实现换掉。

**代价要说清楚**：这条路等于「DSH = 模型网关 + 人格仓库」，不是「DSH 在替你思考」。会话历史由伴玩端自己维护（内存里滚动保留最近 N 轮），这样最可控。

---

## 3. 插件协议

**HTTP 分块流（NDJSON），不是 WebSocket。** 请求-响应单向就够，客户端 `abort` 即取消，
服务端 `req.on('close')` 掐掉模型流；不用实现帧协议，也没有额外依赖。

```
POST http://127.0.0.1:7811/v1/turn
GET  http://127.0.0.1:7811/v1/health
```

```jsonc
// 请求
{ "system": "你是阿洛……",
  "messages": [{ "role": "user", "parts": [
      { "type": "image", "mimeType": "image/jpeg", "data": "<base64>" },
      { "type": "text",  "text": "这关怎么过啊" } ]}],
  "maxTokens": 200, "temperature": 0.85,
  "provider": "", "model": "" }

// 响应（application/x-ndjson，一行一个）
{"type":"start","provider":"deepseek-official","model":"deepseek-chat"}
{"type":"delta","text":"[excited]诶——这个角度可以啊，"}
{"type":"usage","usage":{"inputTokens":1520,"outputTokens":46}}
{"type":"done","reason":"stop"}
```

插件内部就是 `ctx.llm.stream()` 转发，逐条 `text-delta` 写成一行。

### 踩过的坑：未处理的 Promise rejection 会杀死宿主

`ctx.llm.listModels(provider)` 是 **async**，provider 不能为空。传 `undefined` 会得到一个
rejected promise；谁都没 await 它，Node 24 就按致命错误处理，**整个 DSH 宿主进程退出**。
所以插件里每个异步调用都必须 await + try/catch，HTTP 处理链最外层再兜一层。

---

## 4. 语音链路

### 4.1 采集与端点

| 项 | 值 |
|---|---|
| 采样 | 48k 采集 → worklet 降到 16k mono |
| 帧 | 512 samples (32ms) |
| 底噪 | 启动 2s 取 RMS 的 P20，阈值 = max(floor×3, −45dBFS) |
| 起点 | 连续 3 帧超阈值 |
| 终点 | 静音 **700ms**（可调 500~1500），最短 250ms，最长 30s |
| WAV | 16k/mono/PCM16，8s ≈ 256KB |
| 播放期 | **VAD 降敏**（阈值 ×2 + 要求连续 6 帧），防耳机漏音自触发 |

### 4.2 ASR

- 松键/端点后：WAV → `multipart/form-data`（`file` + `model`）。
- 连接 keep-alive，省 TLS 握手。
- 超时 8s；失败重试 1 次换 `TeleAI/TeleSpeechASR`。
- 空结果（`text` 为空）→ 静默丢弃，不进大脑。

> 可选优化（先不做）：每 2s 把已录缓冲发一次拿"准中间结果"，既做语义断句又预热。SenseVoice 免费，成本可忽略，但会放大请求量。

### 4.3 TTS 与播放

- 格式：`response_format: "pcm"`, `sample_rate: 24000`, `stream: true` → 直接得到裸 PCM，零解码零抖动。
- 播放：AudioWorklet 环形缓冲；缓冲 ≥ 40ms 即起播；每段之间补 60ms 静音；欠载补 0。
- 拼接：段与段不重新起播（同一个 worklet 输出），因此没有 `<audio>` 那种 100~300ms 缝。
- 打断：`gain` 80ms 线性降到 0 → 丢弃缓冲 → 下一轮从静音开始。
- **流水线**：段 N 在播时，段 N+1 已经发请求了。TTS 请求数 ≈ 段数，每段独立请求的首包 ~200–400ms，只要在播放结束前拿到就不影响体感。

### 4.4 音色与语气映射

| tone | 指令前缀 |
|---|---|
| neutral | `用平常聊天的语气说` |
| happy | `用轻松开心的语气说` |
| excited | `用很兴奋、语速稍快的语气说` |
| curious | `用疑惑、尾音上扬的语气说` |
| worried | `用有点担心、压低声音的语气说` |
| surprised | `用惊讶的语气说` |
| teasing | `用调侃、带笑意的语气说` |
| calm | `用平静温和的语气说` |

请求体：

```json
{ "model": "FunAudioLLM/CosyVoice2-0.5B",
  "voice": "FunAudioLLM/CosyVoice2-0.5B:claire",
  "input": "用很兴奋、语速稍快的语气说<|endofprompt|>诶这个角度可以啊",
  "response_format": "pcm", "sample_rate": 24000, "stream": true,
  "speed": 1.06, "gain": 1.5 }
```

`speed/gain` 也跟着 tone 微调（excited +6%/+1.5dB，calm −4%/0dB），指令不稳时还有兜底。

---

## 5. 输出协议：内联语气标记

模型输出纯文本，句子开头带标记：

```
[excited]诶——这个角度可以啊，[curious]不过左边那块板子是不是要散了？
```

切分器状态机：

1. 遇 `[xxx]` 且 `xxx` ∈ 闭集 → 切换 tone（不输出）。
2. 遇 `。！？；…，` → 候选切点；长度 ≥ 6 字才切（避免"诶"单独成段）。
3. 切出的段 → TTS 队列。
4. 流结束时 flush 残余。
5. 未知标记/星号/Markdown → 直接剥掉，不报错。

> 比 NDJSON 好在：**不用等整行**，第一个逗号就能起播；且模型不用学 JSON 语法，服从率高。

### 系统提示词（硬约束）

```
你是「阿洛」，坐在玩家旁边一起玩的朋友，不是助手。
说话规则：
1. 只输出口语，不要 Markdown、列表、括号说明、表情符号。
2. 每次 1~2 句，总共不超过 45 个汉字。宁可短，不要解释。
3. 每句话开头用 [tone] 标记语气，tone 只能取：
   neutral/happy/excited/curious/worried/surprised/teasing/calm
4. 不要复述屏幕上已有的字，不要念玩家的操作。
5. 如果没什么可说的，只输出 [neutral]嗯。
```

外面再包一层兜底：`maxTokens: 200` + 客户端硬截断（超过 90 字停止送 TTS）。

---

## 6. 延迟预算（目标，待实测校准）

| 阶段 | 手动 | 自动 |
|---|---|---|
| 端点/松键 → WAV 就绪 | 15ms | 700ms |
| 截图 + JPEG（并行） | 40ms | 40ms |
| ASR 上传 + 推理 | 300~700ms | 300~700ms |
| 插件 TTFT（DeepSeek，无工具） | 300~600ms | 300~600ms |
| 首句切出（到第一个逗号） | 150~300ms | 150~300ms |
| TTS 首包 | 200~400ms | 200~400ms |
| 起播缓冲 | 40ms | 40ms |
| **合计** | **1.0~2.0s** | **1.7~2.7s** |

优化顺序：① 缩系统提示词（TTFT 直接受益）② 提高 `speed` 或缩短首句 ③ 插件与 app 同机，网络可忽略 ④ 垫一句固定短音（"嗯？"）先出声。

---

## 7. 应用栈

| 层 | 选型 | 理由 |
|---|---|---|
| 壳 | **Electron 45** | 本机没有 Rust/MSVC 工具链，Tauri 起不来；Electron 还直接给了全局快捷键和静默截图 |
| UI/逻辑 | React + TS（Vite） | 同一套代码，网页里也能跑，靠 `window.companion` 判断环境 |
| 音频 | Web Audio + AudioWorklet | 录制、播放都走 worklet，不用原生音频栈 |
| VAD | 自写能量 VAD + 底噪校准 | 零依赖、可离线测；后续可换 Silero |
| 截图 | Electron `desktopCapturer` | 静默、无授权框；网页端退回 `getDisplayMedia` |
| 热键 | `globalShortcut` | 游戏在前台也能触发；只有按下没有抬起，所以做成「按一下开、再按一下关」 |
| 存储 | localStorage（file:// 下可用） | 进 Tauri 或需要加密时再换系统凭据 |

> 体积：便携版 358MB（Electron 运行时占绝大部分）。要压到 10MB 级别只有 Tauri 一条路，
> 前提是装 Rust + MSVC Build Tools。

### 目录（当前已落地）

```
E:\dsh player\
  src/                     # 界面与全部 TS 逻辑，将来原样搬进 WebView
    config/                # 配置模型 + 默认值 + 持久化
    audio/player.ts        # AudioWorklet 无缝播放（PCM 直灌）
    audio/recorder.ts      # 录音 + 16k WAV 编码
    services/siliconflow.ts# ASR / TTS
    services/brain.ts      # DSH 桥（WS）/ 演示大脑
    turn/segmenter.ts      # 分段器 + 语气解析
    pages/                 # 设置 / 对话
  scripts/                 # 分段自检、界面冒烟、截图
  plugin/                  # 下一步：dsh-voice-bridge（DSH 宿主插件）
  src-tauri/               # 再下一步：Tauri 壳（截图 + 全局热键）
```

---

## 8. 进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| M0 | 分段器 / VAD 纯逻辑 + 离线自检 | ✅ |
| M1 | 设置页、TTS 试听、ASR 试听、无缝播放 | ✅ |
| M2 | DSH 插件（HTTP 流 + 截图入参） | ✅ 已装，待重启验证 |
| M3 | 麦克风采集、按键说话、自动收音、打断 | ✅ 假麦克风自动化验证 |
| M4 | 桌面壳（全局快捷键 + 原生截图）+ 便携版打包 | ✅ |
| M5 | 真实 Key 下的端到端 | ⛔ 等 Key |
| M6 | 视频陪看专项（关键帧、画面摘要、静音策略） | ⛔ |

---

## 9. 验证状态

**已用自动化跑过（`npm run check:all`）**

| 范围 | 覆盖 |
|---|---|
| 分段器 | 9 例：语气切换、`tone=` 写法、半截标记、Markdown 噪音、超长、短句 |
| 端点检测 | 6 例：底噪校准、自适应阈值、静音断句、误触、超长、抖动 |
| 插件 | 协议、图片入参、附件落地、取消、坏 JSON、404 |
| 界面 | 设置页、缺 Key 提示、演示大脑、F8 录音、电平、自动收音断句、常开录音、插件模式、模型 chip、对话上下文 |
| 桌面壳 | preload、原生截图、窗口级截图、全局快捷键、file:// 持久化、无控制台报错 |

**真机验证（独立 sdk 宿主 + 真实 DeepSeek 路由）**

| 项 | 结果 |
|---|---|
| 插件在线 | 2 个路由 / 2 个模型；`deepseek-flash` 带视觉，`deepseek-v4-pro` 纯文本 |
| 纯文本一轮 | 首字 **692ms**，总 859ms，输出带语气标记 |
| 截图一轮 | 815ms；模型准确说出「矩形和圆各一个，底下还有条绿线」——**图是真的进去了** |
| 真实主屏截图 | 模型描述「左侧是 B 站视频，右侧是代码编辑界面」，与当时屏幕一致 |
| 中途取消 | 不报错，上游止损 |

**全链路（只把两个厂商接口换成本地假服务）**

`假麦克风 → 假 ASR → 真实大脑（带真实截图）→ 假 TTS → 播放`，一次跑通：

| 检查点 | 结果 |
|---|---|
| 按 F8 开始录音 | ✅ |
| ASR 文字回到界面 | ✅ 并标注「含截图」 |
| 真实大脑回答 | ✅ 5 段带语气；模型还反问「你说的关是游戏里的还是右边那个？」——它看到了真实屏幕 |
| 首字 / 出声 | 1557ms / 1633ms |
| TTS 请求结构 | ✅ `pcm` + `stream:true` + `<|endofprompt|>` 指令 + 24k |
| 上传的 WAV | 64.7 KB，带 Authorization |
| 自动收音 | ✅ 不按任何键，自己断句 → ASR → 真实回答；同样带截图 |
| 打包产物 | ✅ `release/伴玩/伴玩.exe` 跑同一套全链路，21 项全过 |

**这一轮真机暴露并修掉的问题**

1. 自动选路取到了没有模型的 `deepseek-official` → `NO_ROUTE`。
2. 模型有时写 `[tone=happy]`、还会写「挠头」这类动作提示。
3. 推理模型会把 token 烧在思考上、一个字不吐（默认 200 太小，改 400 + 空输出提示）。
4. 自动模式被中断的一轮永久停在「在想…」。
5. **校准期正好在放音乐**时，底噪被抬到 -11dB、阈值飙到 +1dB，从此再也触发不了。
   现在底噪夹在 -25dB 以下、阈值不超过「基准 + 25dB」。

**还没验的**

1. 真实 SenseVoice 的格式兼容性与耗时 —— 要硅基流动 Key。
2. 真实 CosyVoice2 的首包延迟和 `<|endofprompt|>` 稳定性 —— 要 Key。
3. 桌面 profile 里的插件（要重启 DSH 才会加载修好的版本）。

## 10. 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| ASR 无流式，静音段也上传 | 延迟、流量 | VAD 切段精确；不送空段 |
| TTS 指令在短句上不稳 | 语气不生效/串味 | speed/gain 兜底；短句合并到 ≥8 字再合成 |
| SenseVoice 免费但限流 | 429 | TeleSpeechASR 兜底 + 重试 |
| 独占全屏抓不到图 | 游戏伴玩失效 | 锁定窗口抓取；失败退回主屏 |
| DSH 关掉则哑巴 | 可用性 | 设置里可配"降级直连 OpenAI 兼容端点" |
| 插件跨 DSH 版本 | 装不上 | 锁版本，文档标注兼容 0.2.2-rc.5 |
