# dsh-voice-bridge

给伴玩端用的本地语音桥。把「一张截图 + 一句话」变成一条流式的模型回答，
复用这台 DSH 里已经配好的模型和凭据，**不挂工具、不写会话记录**。

## 为什么是 HTTP 而不是 WebSocket

请求-响应单向就够了：客户端 `abort` 即取消，服务端 `req.on('close')` 立刻掐掉模型流。
不用实现帧协议，也没有额外依赖。

## 接口

### `GET /v1/health`

```json
{
  "ok": true,
  "turn": "/v1/turn",
  "providers": [{ "id": "deepseek-official", "name": "DeepSeek" }],
  "models": [{ "provider": "deepseek-official", "id": "deepseek-chat", "name": "deepseek-chat", "inputModalities": ["text", "image"] }],
  "defaults": { "provider": "", "model": "" }
}
```

### `POST /v1/turn`

请求：

```json
{
  "system": "你是阿洛……",
  "messages": [
    {
      "role": "user",
      "parts": [
        { "type": "image", "mimeType": "image/jpeg", "data": "<base64>" },
        { "type": "text", "text": "这关怎么过啊" }
      ]
    }
  ],
  "maxTokens": 200,
  "temperature": 0.85,
  "provider": "",
  "model": ""
}
```

响应是 `application/x-ndjson`，一行一个事件：

```jsonl
{"type":"start","provider":"deepseek-official","model":"deepseek-chat"}
{"type":"delta","text":"诶——这个角度"}
{"type":"delta","text":"其实可以啊，"}
{"type":"usage","usage":{"inputTokens":1520,"outputTokens":46}}
{"type":"done","reason":"stop"}
```

出错时是 `{"type":"error","code":"...","message":"..."}`，流照样以这一行收尾。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `port` | `7811` | 只监听 `127.0.0.1` |
| `token` | 空 | 非空时校验 `Authorization: Bearer <token>` 或 `?token=` |
| `provider` | 空 | 留空则自动选**第一个真的有模型**的路由，并优先挑支持视觉的 |
| `model` | 空 | 留空则取该路由下第一个支持图片的模型 |

配置在 `cordis.patch.yml` 的 `config` 里；装好后也可以从插件管理器改。

> 踩过的坑：不能简单取 `listProviders()[0]`——它可能是「没配模型的路由」
> （比如 `deepseek-official`），而模型全挂在 `deepseek-account` 下。
> 自动选路要以「真的有模型」为准。

## 限制

- 没有工具调用：这是故意的，伴玩要的是首字延迟。
- 截图会落成 DSH 的附件对象（`ctx.attachments.saveImages`），不会自动清理。
- 模型必须支持图片输入，否则截图会被替换成占位文字。
- 一次请求是一条流，没有会话历史；历史由伴玩端自己维护。
