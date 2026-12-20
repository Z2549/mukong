# 幕控（MuKong）局域网协议 v1

幕控只面向**可信局域网**设计：不做配对、不做加密、不做鉴权。任何能访问被控端端口的设备都可以发送控制命令。

## 端口

| 用途 | 传输 | 默认端口 |
| --- | --- | --- |
| 设备发现 | UDP 广播 / 单播应答 | `8766` |
| 控制通道（HTTP + WebSocket） | TCP | `8765` |

- WebSocket 地址：`ws://<电脑IP>:8765/ws`
- 健康检查：`GET http://<电脑IP>:8765/health` 返回 `{"ok":true,"app":"mukong",...}`
- 被控端监听 `0.0.0.0`，允许来自任意局域网网卡的连接。

## 设备发现（UDP 8766）

手机向 `255.255.255.255:8766` 以及本机各网卡的广播地址发送：

```json
{"mukong":1,"type":"discover"}
```

电脑收到后向发送方单播应答：

```json
{
  "mukong": 1,
  "type": "device",
  "id": "a1b2c3d4",
  "name": "DESKTOP-ABC",
  "platform": "windows",
  "port": 8765,
  "version": "1.0.0"
}
```

电脑的 UDP 套接字绑定 `0.0.0.0:8766`，手机以收到应答的源 IP 作为电脑地址；如果网络屏蔽广播，可在手机端手动输入 `IP` 或 `IP:端口`。

## 控制通道（WebSocket）

所有消息均为 UTF-8 JSON 文本帧，字段 `type` 区分类型。

### 握手

手机连接后发送：

```json
{"type":"hello","client":"android","version":"1.0.0","name":"Pixel 8"}
```

被控端在连接建立后立即发送 `welcome`，并在收到 `hello` 后回复 `welcome`：

```json
{
  "type": "welcome",
  "session": "s-8f2c1a",
  "server": {"name": "MacBook-Pro", "platform": "macos", "version": "1.0.0"},
  "state": { "...见下方 State..." }
}
```

### State（被控端 → 手机，周期推送）

被控端每约 400ms 推送一次最新状态；在命令执行后也会立即推送。

```json
{
  "type": "state",
  "state": {
    "rev": 42,
    "mode": "auto",
    "source": "cdp",
    "sourceLabel": "浏览器精准控制",
    "title": "示例视频 - 第 3 集",
    "detail": "Chrome · HTML5",
    "hasMedia": true,
    "paused": false,
    "duration": 600.0,
    "position": 125.4,
    "supports": {
      "seekRel": true,
      "seekAbs": true,
      "prevNext": false,
      "timeline": true
    },
    "serverTime": 1797744000000
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `source` | 当前实际生效的受控方式：`cdp`（浏览器 HTML5 精准控制）、`mpv`（IPC）、`vlc`（HTTP 接口）、`keys`（键盘/媒体键回退）、`none`（不可用） |
| `sourceLabel` | 给界面展示的中文名称，例如 `键盘 · PotPlayer` |
| `hasMedia` | 当前是否存在可控制的目标 |
| `paused` | `true` 暂停，`false` 播放中，`null` 表示键盘模式下尚未确定 |
| `duration` / `position` | 秒。键盘模式均为 `0`，`supports.timeline=false` |
| `supports.timeline` | 为 `true` 时手机显示绝对进度条；为 `false` 时进度区域变为“左右盲拖相对快进/快退” |
| `supports.prevNext` | `false` 时（例如纯网页视频），上一集/下一集自动回退到媒体键 |
| `serverTime` | 被控端生成该状态时的 Unix 毫秒时间，可用于计算推送延迟 |

手机在 `paused=false` 且 `duration>0` 时，用本地单调时钟在两次推送之间平滑外推播放位置。

### 命令（手机 → 被控端）

```json
{"type":"cmd","id":"c-1720000000-3","action":"seek_rel","delta":-10}
```

| `action` | 附加字段 | 说明 |
| --- | --- | --- |
| `play_pause` | — | 切换播放 / 暂停 |
| `seek_rel` | `delta`（秒，可正可负） | 相对快进 / 快退 |
| `seek_abs` | `position`（秒） | 跳转到绝对位置（仅在 `supports.seekAbs=true` 时使用） |
| `prev` | — | 上一集 / 上一个播放列表条目 |
| `next` | — | 下一集 / 下一个播放列表条目 |

### 应答（被控端 → 手机）

```json
{
  "type": "ack",
  "id": "c-1720000000-3",
  "ok": true,
  "action": "seek_rel",
  "via": "cdp",
  "boundary": false,
  "message": ""
}
```

- `ok=false` 时 `message` 给出中文原因（例如“受控浏览器中没有找到视频”）。
- `via` 是实际执行该命令的适配器；上一集/下一集从 `cdp` 回退到 `keys` 时，`via` 为 `keys`。
- `boundary=true` 表示命令命中开头或结尾，位置没有变化（手机端会给出“已到开头/结尾”的触觉与语音提示）。

### 保活与错误

- 被控端每 15 秒发送 WebSocket Ping 帧；手机 OkHttp 自动回复 Pong。
- 手机可发送 `{"type":"ping","t":123}`，被控端回 `{"type":"pong","t":123}`。
- 非法 JSON 或未知类型返回 `{"type":"error","code":"bad_request","message":"..."}`。

## 受控方式与自动选择（v1.0）

被控端只有一种模式 `auto`，每 400ms 探测并按以下优先级选择：

1. **CDP（浏览器精准控制）**：Chrome / Edge 等以 `--remote-debugging-port=9222` 启动的受控浏览器里存在 `<video>`，且浏览器在前台或视频正在播放。
2. **mpv IPC**：检测到 `MPV_IPC`、`/tmp/mpv-socket` 等套接字且播放器活跃，并且 mpv 在前台或正在播放。
3. **VLC HTTP**：`http://127.0.0.1:8080/requests/status.json` 可达且正在播放/暂停，并且 VLC 在前台或正在播放。
4. **键盘回退（`keys`）**：根据前台应用选择按键方案（浏览器、PotPlayer、VLC、mpv、IINA、通用），通过系统级按键和媒体键控制。

CDP 适配器不支持通用的“上一集/下一集”，这类命令自动回退到键盘方案的媒体上一曲/下一曲键。键盘模式下不读取真实播放进度，因此手机端进度区域切换为相对拖动模式。
