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

---

# 纯扩展模式（v2.0.0 引入，当前 2.0.1，拓扑反转）

v1 里手机是 WebSocket **客户端**、电脑是服务端。v2.0.0 新增的「浏览器扩展」模式把方向反过来：
**手机（安卓 App）在本机监听端口，充当 WebSocket 服务端；电脑上的浏览器扩展（Chrome / Edge，Manifest V3）作为客户端反向连接手机。**
这样电脑上无需安装任何桌面软件，只要浏览器里加载了扩展即可。协议消息名与字段与 v1 保持一致，仅方向与会话发起方不同；v1 的模式仍保留为手机端的「电脑面板」模式，可在配对页/设备页顶部的胶囊里切换。

## 角色与端口

| 角色 | 实现 | 监听 / 连接 |
| --- | --- | --- |
| 服务端（手机） | 安卓 `ExtensionServer` + `WsServer`（纯 JDK Socket 实现 RFC 6455 文本帧） | 监听 `0.0.0.0:8765`：`GET /ws`（WebSocket 升级）+ `GET /health`（JSON），其余路径 404 |
| 客户端（电脑） | 浏览器扩展 `background.js`（MV3 Service Worker） | 主动连接 `ws://<手机IP>:8765/ws`，地址在扩展弹窗里手动填写并保存（`chrome.storage.local.server`） |

- 手机端 `GET http://<手机IP>:8765/health` 返回：
  ```json
  {"ok":true,"app":"mukong-android","mode":"extension","version":"2.0.1","port":8765}
  ```
- 客户端 → 服务端的所有帧必须掩码（未掩码回 Close 1002）；单条消息上限 512 KB（超限 Close 1009）；仅文本帧承载 JSON，另支持分片重组、Ping/Pong、Close。
- 不支持 IPv6 字面量；扩展弹窗里的地址可写 `192.168.1.23`（默认端口 8765）或 `192.168.1.23:8765`。手机 IP 由 App 直接读取本机网卡（`wlan`/`wifi` 优先，过滤回环与 169.254），显示在配对页并支持一键复制。

## 握手（扩展 → 手机 → 扩展）

扩展的 WebSocket 连接建立后**立即**发送 `hello`（不带 `platform`）：

```json
{"type":"hello","client":"extension","version":"2.0.1","name":"Chrome 扩展"}
```

- `name` 由浏览器的 UA 推断：`Chrome 扩展` / `Edge 扩展` / `Opera 扩展` / `浏览器扩展`；手机端按 40 字符截断并清洗换行。
- 手机收到 `hello` 后回复 `welcome`（**不再携带 `state`**，视频状态由扩展自己上报）：

```json
{
  "type": "welcome",
  "session": "s-8f2c1a90",
  "server": {"name": "Pixel 8", "platform": "android", "version": "2.0.1"}
}
```

- 手机端把该连接记为唯一活动会话并触发界面的「欢迎」事件（配对页随之切到遥控页并语音播报「已连接 Chrome 扩展」）。
- **单活动会话**：新的连接发来 `hello` 时，旧连接会被服务端以 Close `4001`（被新连接替换）关闭，且不会触发手机的「已断开」回调；同一连接上重复 `hello` 只重发 `welcome`，不重复触发欢迎事件。
- 手机端 `session` 在服务启动时生成一次（`s-` + 8 位十六进制）。

## State（扩展 → 手机）

扩展主动推送，字段与 v1 的 State 相同，取值约定：

```json
{
  "type": "state",
  "state": {
    "source": "extension",
    "sourceLabel": "浏览器扩展",
    "title": "标签页标题或视频标题",
    "detail": "当前页面域名（hostname）",
    "hasMedia": true,
    "paused": false,
    "duration": 1440.0,
    "position": 120.25,
    "volume": 62,
    "supports": {"seekRel": true, "seekAbs": true, "prevNext": true, "timeline": true, "volume": true},
    "rev": 42,
    "serverTime": 1797942521312
  }
}
```

- 没有可控制的 `<video>` 时：`hasMedia=false`、`paused=null`、`duration=0`、`position=0`、`volume=null`、`supports` 五项仍为 `true`。
- `volume`（v2.0.0 新增）：目标 `<video>` 的当前音量百分比，整数 `0–100`（`el.muted=true` 时按 `0` 上报，其余按 `round(el.volume*100)`）；没有视频时为 `null`。`volumechange` 事件会立即触发一次上报（含手机调音量导致的回声）。手机端解析时同样夹紧到 `0–100` 并四舍五入，非数值视为 `null`。
- `supports.volume`（v2.0.0 新增）：扩展固定上报 `true`，表示可执行 `volume_abs`。旧版桌面面板（v1 模式）的 State 没有该字段，手机端按 `false` 处理——音量条置灰不可用，点按语音提示「当前受控方式不支持调节音量」。
- `paused`：`true` 暂停、`false` 播放中、`null` 未知。
- `position` 不会超过 `duration`；`detail` 取当前受控页面（或 iframe）的 hostname，取不到时为 `网页视频`。
- `rev` 单调递增，且只在真正发布一帧新的 `state` 时递增；**状态签名排除 `serverTime`**（2.0.1 起），内容与上次完全相同时不重复推送、不浪费一次 `rev`。短时间多次变化会合并（30ms 防抖）并按顺序串行推送；并发触发时合并为单条串行链，且计算过程中若页面快照已被更新（`framesVersion` 变化）会丢弃并重算，避免发出旧状态。
- 扩展上报节奏：页面按 1 秒（有视频在播放）或 **8 秒**（全部暂停，2.0.1 由 2.5 秒放宽）向后台发快照；`play/pause/ended/seeked/durationchange/loadedmetadata/emptied` 事件会立即触发一次（60ms 去抖）。`volumechange` 同样立即触发。
- 页面采集（`content.js`，2.0.1 起）：先浅层收集可见 `<video>`，仅首次、每 15 次 tick 或浅层不足以覆盖时做一次含 shadow/iframe 的深层扫描；尺寸过小的元素跳过 `getComputedStyle`；按规则排序后只保留前 8 个候选。暂停且无变化时手机端不会收到重复 `state`。

## 命令（手机 → 扩展）与应答（扩展 → 手机）

命令格式与 v1 完全一致：

```json
{"type":"cmd","id":"c-1720000000-3","action":"seek_rel","delta":-10}
```

应答：

```json
{
  "type": "ack",
  "id": "c-1720000000-3",
  "ok": true,
  "action": "seek_rel",
  "via": "extension",
  "boundary": false,
  "message": ""
}
```

- `via` 固定为 `"extension"`。
- 非法命令（未知 `action`、缺少数值参数/类型不对）→ `ok:false`，`message:"无效的命令格式"`，不推送新 `state`。
- 扩展串行执行命令；执行后回 `ack` 并立刻回推一帧新 `state`。执行目标：当前**激活标签页**里按同一套规则选出的视频（播放中优先 → 当前激活标签页 → 上次受控视频 → 可见面积最大）。
- 各动作语义：

| `action` | 扩展侧行为 |
| --- | --- |
| `play_pause` | 对目标 `<video>` 调 `play()` / `pause()`。若 `play()` 被浏览器自动播放策略拒绝：`ok:false`，`message:"浏览器阻止了自动播放，请先在页面上点一下播放"` |
| `volume_abs` |（v2.0.0 新增）参数 `level`：数值 `0–100`（百分比，小数允许，超出夹紧）。`level<=0` 时设 `el.muted=true; el.volume=0`；否则 `el.muted=false; el.volume=level/100`。非数值/`true`/`false`/空串/对象/数组/`NaN`/`Infinity` 均判为无效命令。成功回 `ok:true` 并回推含新 `volume` 的 `state` |
| `seek_rel` | 目标位置 = `position + delta` 夹到 `[0, duration-0.05]`；若与当前位置相差 < 0.03 秒判为边界：位置不变，`ok:true`、`boundary:true`，`message` 为 `已经到结尾了` / `已经到开头了`；`duration<=0` 时 `ok:false`，`message:"当前视频不能定位进度"` |
| `seek_abs` | 夹到 `[0, duration-0.05]` 后写入 `currentTime`；`duration<=0` 同上返回 `ok:false` |
| `prev` / `next` | 页面控件启发式点击（见下）：点击成功 `ok:true`；按钮存在但处于禁用态 → `ok:true, boundary:true`，`message` 为 `已经是第一个了` / `已经是最后一个了`；找不到按钮 → `ok:false`，`message:"当前页面没有找到「上一集」按钮"` / `…「下一集」按钮` |

- `prev` / `next` 的页面控件启发式：先查常见播放器固定选择器（如 `.ytp-next-button`、`.ytp-prev-button`、`.bpx-player-ctrl-next`、`.bpx-player-ctrl-prev` 等），再在可见按钮里按无障碍文案精确匹配 `下一集 / 下一话 / 下一期 / 下集 / 下一…/ next`、`上一集 / 上一话 / 上一期 / 上集 / 上一…/ prev`（`aria-label`、`title`、`textContent`）；命中多个时取可见且面积最小者。点击后约 **120ms**（2.0.1 由 180ms 缩短）再取一次页面快照回推 `state`（因此换集后的新标题、新时长会很快出现在手机上）。
- 目标页面已关闭/刷新导致内容脚本失联：`prev/next` 视作成功（整页跳转常见），其余动作 `ok:false`，`message:"页面已关闭或刷新，请重试"`。
- `volume_abs` 命令帧示例：`{"type":"cmd","id":"c-1720000000-9","action":"volume_abs","level":62}`。

## 手机端主控界面（v2.0.0，配合 `volume_abs`）

主控页（连接成功后）保持顶部信息条不变（连接名 / 地址 / 受控来源、步长、语音、断开），下方改为竖向三层：

1. **第一行四个大按钮**：从左到右依次为 `上一集`、`快退`、`快进`、`下一集`，**不再提供播放/暂停键**。快退/快进沿用步长并支持长按连续触发；四键等高并排，各自保留原来的紫色 / 青色 / 琥珀色色相。
2. **第二行音量条**：一行很矮的横向滑条（800×360dp 下 30dp 高，640×320dp 小屏 24dp 高），左侧小喇叭图标、中间滑轨与圆点、右侧百分比读数。点按或左右滑动按轨道比例设置 `0–100%`，拖动中实时预览，松手才下发 `volume_abs` 并播报「音量 62」。可用条件为 `hasMedia && supports.volume && volume != null`；不可用时滑条置灰、只留淡灰圆点，按下会语音说明原因。
3. **进度信息（居中小字）**：位于音量条与进度条之间，显示 `当前时间 / 总时长`（800×360dp 下 20sp/12sp，小屏 17sp/10sp）。拖动进度条时实时预览目标时间（未知时间轴时预览 `±mm:ss` 增量），不再像 v1 在主控区显示大号读数和标题提示。
4. **第三行进度条**：宽度占满的进度条卡片，交互与 v1 相同——已知时间轴时点击/拖动定位（松手发 `seek_abs`），时间轴未知时左右滑动盲拖（累计每 0.8 秒发一次 `seek_rel`，滑满全轨约 90 秒）。

- 桌面面板（v1）模式复用同一界面：由于 v1 State 没有 `supports.volume`，音量条显示为不可用占位（若有 `volume` 值则以灰色显示），其余按钮与进度条照常工作。
- 手机端 ViewModel 对音量采用与播放/暂停、进度相同的**乐观更新**：松手后本地立刻更新 `volume` 与读数，650ms 窗口内忽略在途旧 state 的 `volume` 回拉，避免滑条闪回。

## 手机端性能与主线程（2.0.1）

2.0.0 在扩展模式下出现「操控反应慢约 5 秒、甚至吞操作」，协议层没有变化，2.0.1 修正的是两端的执行方式：

- **手机端主线程绝不做同步反馈或网络写**：
  - `Feedback` 使用两条独立 `HandlerThread`：`mukong-voice`（TTS 初始化、`speak`、`stop/shutdown`）与 `mukong-haptic`（`vibrator.vibrate` 波形）；TTS 未就绪时的播报先暂存、就绪后补播；`setSpeechEnabled(false)` 清空待播队列。
  - `ExtensionServer.sendCommand()` 把指令帧投递到单线程发送队列 `mk-ext-send` 后立即返回（`send*` 系列 API 语义为「已入队」）；`stop()` 时 `shutdownNow`。
  - `RemoteViewModel` 的所有操作**先发指令、后给触觉/语音反馈**；乐观更新与合并逻辑不变。
  - 原因：Android 输入分发对主线程阻塞有约 5 秒的 ANR 级超时，超时后的触控事件会被直接丢弃；TTS 引擎、振动器、socket flush 都可能在厂商 ROM 上卡顿数秒。
- **扩展端不重复算、不重复发**：状态签名排除 `serverTime`；`pushState` 合并并发触发并丢弃过时计算（`framesVersion` 栅栏重算最多 8 次）；仅在目标位于标签页顶层帧时查询 `tabs.get` 取标题；页面暂停时快照上报放宽到 8 秒。
- 兼容性：`hello`/`welcome`/`state`/`cmd`/`ack` 的字段与 2.0.0 相同，版本号升为 `2.0.1`；`/health` 与 `welcome.server.version` 返回 `2.0.1`。新旧两端混用仍可通信，但建议同时升级。

## 保活、重连与心跳

- 手机端每 **12 秒**向扩展发一个 WebSocket Ping 帧；浏览器自动回 Pong（同时让扩展的 Service Worker 保持活跃）。手机端 45 秒收不到任何帧则关闭该连接。
- 扩展每 **14 秒**发 `{"type":"ping","t":<毫秒时间戳>}`；手机回 `{"type":"pong","t":<原样带回>}`。扩展若连续 **40 秒**没有收到任何消息（包含 pong / cmd / 状态帧）则判定超时，主动关闭并重连。
- 断线重连：指数退避 700ms → ×1.5 → 上限 3000ms；另外 `chrome.alarms` 每分钟兜底唤醒 Service Worker 并补发 ping。手机端在扩展断开后保持监听 8765 端口并切到「等待扩展自动重连」，扩展重连成功后自动恢复遥控页。
- 手机端在扩展模式下可随时「停止等待」/「断开」回到配对页；此时服务端关闭所有连接（Close `1001`），旧扩展连接靠自己的退避重连会自动连回新一次监听。

## 与 v1 的差异速查

| 项目 | v1（电脑面板 / 桌面 Electron） | v2 纯扩展模式 |
| --- | --- | --- |
| 拓扑 | 手机连电脑 `ws://<电脑>:8765/ws` | 扩展连手机 `ws://<手机>:8765/ws` |
| 服务端 | 桌面端 `main.js` / `core/proxy-server.js` | 安卓 `net/WsServer.kt` + `net/ExtensionServer.kt` |
| 客户端 | 安卓 OkHttp `RemoteClient` | 浏览器扩展 `background.js`（MV3 Service Worker） |
| 发现 | UDP 8766 广播 | 无（手机配对页显示 IP，扩展弹窗填一次） |
| `hello` | `client:"android"`，带 `platform` | `client:"extension"`，不带 `platform` |
| `welcome` | 带 `state` | 不带 `state`，扩展自己上报 |
| `ping` | 扩展/被控端语义同左 | 扩展发 `ping` 手机回 `pong`；手机另发 WS Ping 帧 |
| 非法消息 | 回 `{"type":"error",...}` | 静默忽略（非法 `cmd` 回 `ack ok:false`） |
| 动作数 | 5（无音量） | 6（新增 `volume_abs`） |
| 适用对象 | 任意桌面播放器（CDP/mpv/VLC/媒体键） | 仅浏览器网页里的 HTML5 `<video>` |

> 注意：`desktop/core/protocol.js` 的桌面端代理/适配器尚未实现 `volume_abs`；在「电脑面板」模式下手机端音量条会提示「当前受控方式不支持调节音量」。
