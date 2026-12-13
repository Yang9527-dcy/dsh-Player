# 交接说明

> 状态：功能全部写完，**除「真实 ASR/TTS」和「桌面 profile 里的插件」两项外都已真机验证**。
> 这两项各卡在一个只有你能做的动作上，见 §4。

## 1. 现在就能用

```powershell
# 桌面应用（已打包）
release\伴玩\伴玩.exe

# 或者源码跑
npm run app:dev
```

首次打开进「设置」：

1. 填硅基流动 API Key（ASR/TTS 共用一把）；
2. 点「试听两句」确认音色；
3. 大脑可以先用「演示」模式试手感。

## 2. 已验证的东西（`npm run check:all` 全绿）

| 范围 | 内容 |
|---|---|
| 分段器 | 9 例：`[happy]` / `[tone=happy]` / 半截标记 / Markdown / 超长 |
| 端点检测 | 8 例：底噪校准、自适应阈值、静音断句、误触、超长、抖动、**校准期有音乐也不聋** |
| 插件 | 16 项：协议、图片入参、附件落地、取消、坏 JSON、404、自动选路 |
| 界面 | 18 项：设置页、缺 Key 提示、F8 录音、电平、自动收音、常开录音、对话上下文、**超长截断**、插件模式、模型选择 |
| 桌面壳 | 8 项：preload、原生截图、窗口级截图、全局快捷键、file:// 持久化、无控制台报错 |
| 全链路 | 假麦克风 → 假 ASR → **真截图 + 真大脑** → 假 TTS → 播放；源码目录和打包产物各跑一遍 |

真机数字：纯文本首字 **692ms**；带截图一轮 815ms；桌面应用内打字到回答 **979ms**；全链路（含录音/ASR/TTS）首字 1.4~2.0s。

## 3. 项目结构

```
src/                 界面与全部逻辑（Electron 和浏览器通用）
  audio/player.ts    AudioWorklet 无缝播放，PCM 直灌
  audio/recorder.ts  录音 + 16k WAV + 32ms 电平帧 + 缓冲切片
  audio/vad.ts       底噪校准 + 端点检测（纯函数）
  pipeline/          语音控制器、快捷键匹配
  vision/screen.ts   截图：桌面 native / 网页 getDisplayMedia
  services/          硅基流动 ASR/TTS、大脑客户端
  turn/              语气表、分段器
  pages/             设置、对话
electron/            桌面壳（main / preload）
plugin/              DSH 宿主插件：HTTP 流式桥
scripts/             自检、截图、打包、临时宿主
docs/architecture.md 架构与决策
```

## 4. 只剩两件事

### ① 重启 DSH（让桌面 profile 加载修好的插件）

插件已经装进 `desktop` profile，但**处于停用状态**——第一次装的版本有个 bug 把宿主搞崩过，修好后我不敢在旧进程里重新挂载（ESM 模块缓存按 URL 算，不重启就还是旧代码）。

步骤：

1. 完全退出 DSH（托盘退出，确认进程没了）；
2. 重新打开；
3. 在「插件」里把 **`voice-bridge`** 启用（或者让我来做）。

启用后验证：

```powershell
node scripts/live-check.mjs http://127.0.0.1:7811/v1/turn
```

### ② 硅基流动 API Key

填进设置页即可，不需要重启。填完先点「试听两句」：

- 有声音 → CosyVoice2 这条通了；
- 报错 → 把错误贴给我，多半是 `response_format: pcm` 或 `<|endofprompt|>` 指令的兼容问题。

> 临时宿主现在跑在 7833（`npm run host:standalone`），DSH 重启后就没用了，
> 可以 `Stop-Process -Id <pid>` 关掉。

## 5. 踩过的坑（省得再踩）

| 坑 | 结论 |
|---|---|
| 插件里未 await 的 promise rejection | **会杀死整个 DSH 宿主**。所有异步调用必须 await + try/catch，请求链最外层再兜一层 |
| 宿主里改插件代码不生效 | 加载器用不带缓存破坏的 `import()`，必须重启进程 |
| `listProviders()[0]` | 可能是「没配模型的路由」，自动选路要以「真的有模型」为准 |
| 推理型模型 + 小 maxTokens | 预算全烧在思考上，一个字不吐。默认给 400 |
| VAD 校准撞上大声音 | 底噪被抬高后阈值飙到听不见人声。底噪夹 ≤ -25dB，阈值 ≤ 基准+25dB |
| Electron 下载卡住 | npm 的下载器卡在 3MB，`curl` 直连 npmmirror 18 秒下完 |
| `ELECTRON_RUN_AS_NODE=1` | 这个环境里默认开着，跑 electron 前要清掉 |
| 测试互相污染 | Electron 的 localStorage 跨进程保留；`addInitScript` 会持续覆盖配置 |
| sdk profile 宿主秒退 | sdk-app 把 stdin EOF 绑成正常退出，必须保持 stdin 打开 |

## 6. 已知限制

- **ASR 无流式**（硅基流动只有文件转写），拿不到"边说边出字"，延迟 300~700ms。
- **TTS 语气靠自然语言指令**（`用…的语气说<|endofprompt|>`），真实稳定性待 Key 验证；不生效时有 `speed`/`gain` 兜底。
- **视频陪看不听视频声音**（按你的选择），所以它只能从画面和你自己的话里理解剧情。
- **便携版 310MB**，Electron 运行时占绝大部分。要压到 10MB 级只有 Tauri 一条路，前提是装 Rust + MSVC。
