# 伴玩 · dsh-Player

一个 Windows 桌面端的**游戏伴玩 / 视频陪看**语音助手：耳朵、眼睛和嘴在本地，脑子接你本机的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。

你按下快捷键说一句话，它会看一眼你屏幕上的画面，用懂行的语气回你一两句，然后用云端语音说出来。

![界面预览](docs/preview.png)

```
麦克风 → 云端 ASR → 当前屏幕截图 → 本机 DSH（LLM）→ 分段 + 语气 → 云端 TTS → 无缝播放
```

## 特性

- **按住/切换说话**：全局快捷键（游戏在前台也生效），松手即发；也可以用鼠标中键/侧键（窗口有焦点时）。
- **自动收音**：启动时自动测底噪，之后按阈值自动断句，全程不用按键。
- **每次说话自带截图**：留一句的时间去抓屏，和文本一起进模型，所以它真的看得见你在打什么。
- **语气系统**：回答被切成小段，每段带 `[happy]` `[angry]` 之类的标记，逐段用不同语气合成，段与段之间无缝。
- **三种人设预设**：游戏搭档（懂术语、会一起吐槽）/ 战术教练 / 轻松陪玩，也可以自己改提示词。
- **打断**：新的一句话会直接掐掉上一轮正在播的语音。
- **轻后端**：不经过 agent loop，直接流式调用模型，首字延迟实测 0.7~1.0 秒。

## 为什么是这套架构

| 决定 | 原因 |
|---|---|
| 端侧只做感知和表达 | 麦克风、屏幕、扬声器都在本地；理解、人设、记忆交给 DSH |
| 插件走 **HTTP 分块 NDJSON** 而不是 WebSocket | 请求-响应单向就够；客户端 abort 即取消，不用实现帧协议，零依赖 |
| TTS 要 **PCM 裸流 + AudioWorklet** | 不做解码，段与段灌进同一个环形缓冲，听感上不会断开 |
| 不用 agent loop | 伴玩要的是首字延迟。`ctx.llm.stream()` 直接给 token 流，工具调用那套在这里是负担 |
| 历史渲染成「前情」而不是多轮 messages | DSH 里 assistant 角色需要完整的 durable 结构，包一层文本零风险 |

## 快速开始

### 前置

- Windows 10/11
- Node.js 20+
- 一个硅基流动 API Key（[cloud.siliconflow.cn](https://cloud.siliconflow.cn/account/ak)），ASR 和 TTS 共用
- 可选：本机已安装 DeepSeek Harness（不装也能用「演示大脑」体验交互）

### 1. 装依赖并启动

```powershell
npm install
npm run app:dev          # 开发模式（Vite + Electron）
```

打包成便携版：

```powershell
npm run app:package      # 输出到 release\伴玩\伴玩.exe，约 310MB
```

### 2. 填配置

打开应用 → **设置**：

1. 「语音服务」填 API Key，点 **试听两句** 确认有声音；
2. 「大脑」保持 `DSH 插件`，地址默认 `http://127.0.0.1:7811/v1/turn`；
3. 点 **检查插件** 选一个带视觉的模型（留空则插件自动挑第一个带视觉的）。

### 3. 装 DSH 插件（想用真大脑的话）

插件在 [`plugin/`](plugin/)，是一个标准的 DSH bundle：

```powershell
# 在 DSH 里用插件管理器指向这个目录即可
# 或者手动：把 plugin/ 装进 $DSH_HOME/profiles/<profile> 后重启 DSH
```

**装完必须重启一次 DSH**——它的加载器用不带缓存破坏的 `import()`，不重启跑的还是旧模块。

## 配置项

| 分组 | 字段 | 说明 |
|---|---|---|
| 语音服务 | API Key / 服务地址 | 对话、识别、合成共用一把 Key |
| 语音识别 | 主模型 / 兜底模型 | 默认 `SenseVoiceSmall`，失败自动切 `TeleSpeechASR` |
| 语音合成 | 模型 / 音色 / 采样率 / 语速 / 增益 | 默认 `CosyVoice2-0.5B:claire`、24kHz |
| 语音合成 | 语气指令开关 | 开：`用…的语气说<|endofprompt|>正文`；关：只发正文 |
| 大脑 | 插件地址 / 令牌 | 插件只监听 `127.0.0.1` |
| 大脑 | 模型 / provider | **留空 = 自动选**（优先视觉模型） |
| 大脑 | 人设 | 三套预设 + 自定义，改名会保留 |
| 交互 | 说话方式 / 快捷键 | 按键说话 或 自动收音 |
| 交互 | 底噪 / 阈值 / 静音断句 / 最短 / 最长 | 可以点「测一下底噪」看实测值 |
| 截图 | 抓取目标 | 主屏或某个窗口；窗口关掉会自动退回主屏 |

## 命令

```powershell
npm run dev            # 只跑前端（浏览器里也能用，截图走 getDisplayMedia）
npm run build          # 类型检查 + 打包前端
npm run app:dev        # Electron 开发模式
npm run app:package    # 便携版打包

npm run check:all      # 一把梭：构建 + 分段 + VAD + 插件 + 界面 + 桌面壳
npm run check:segment  # 分段器离线用例
npm run check:vad      # 端点检测离线用例
npm run check:plugin   # 插件自检（假 ctx 起真 HTTP 服务）
npm run check:ui       # 界面 + 麦克风 + 自动收音冒烟
npm run check:electron # 桌面壳：preload / 截图 / 全局快捷键
```

## 目录

```
src/
  audio/       录音、播放、底噪校准、端点检测
  pipeline/    语音控制器、快捷键匹配
  vision/      截图（桌面走 native，浏览器走 getDisplayMedia）
  services/    硅基流动 ASR/TTS、大脑客户端
  turn/        语气表、分段器
  pages/       设置、对话
  config/      配置模型与本地持久化
electron/      桌面壳（main / preload / 图标）
plugin/        DSH 宿主插件（HTTP 流式桥）
scripts/       自检、截图、打包、临时宿主
docs/          架构设计与交接说明
```

## 实测数字

| 场景 | 结果 |
|---|---|
| 插件纯文本一轮（真实 DeepSeek） | 首字 692~959ms |
| 带截图一轮 | 815ms，模型能准确描述图中的几何图形 |
| 桌面应用内打字 → 回答 | 首字 979ms |
| 全链路（假 ASR/TTS，真截图 + 真模型） | 首字 1.4~2.0s |

> 表里标「假」的部分是本地 mock 服务，用来在没有 Key 的情况下验证客户端管线；
> 真实硅基流动的链路需要你自己的 Key 才能跑。

## 已知限制

- **ASR 是文件式的**：硅基流动只有整段转写接口，没有流式，所以拿不到「边说边出字」。
- **鼠标侧键只在应用窗口有焦点时生效**：Electron 的 `globalShortcut` 只支持键盘，全局鼠标钩子需要额外的原生模块。
- **便携版的 exe 图标仍是 Electron 默认**：改成自己的图标需要重写 PE 资源。
- **没有做自动更新**，版本升级就是重新打包覆盖。
- 视频陪看不抓系统声音，只能从画面和你说的话里理解剧情。

## 隐私

- API Key 只存在本机（localStorage），不会上传到任何地方，也不在任何配置文件里。
- 截图只发给**本机的 DSH**，再由 DSH 发给你自己配置的模型。
- 本项目不收集任何遥测数据。

## License

[MIT](LICENSE)
