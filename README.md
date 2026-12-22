# 幕控 MuKong

用**安卓手机**当遥控器，在局域网里控制电脑上正在播放的视频：快进、快退（可长按连发）、上一集、下一集、音量、拖动进度条。
手机界面按「**盲操**」设计：横屏沉浸、巨型按钮、独立色相与触觉节奏、中文语音播报，不看屏幕也能准确操作。

**v2.0.0 新增「纯扩展」模式**：电脑上不用装任何桌面软件——安卓端自己监听 `8765` 端口当服务端，Chrome / Edge 浏览器里装一个 MV3 扩展作为被控端反向连手机，直接控制网页里的 HTML5 `<video>`。手机端主控页也同步换新：顶部信息条不变，第一行四个大按钮「上一集 / 快退 / 快进 / 下一集」（去掉播放/暂停键），第二行一条很矮的音量条，音量条与第三行进度条之间是小号进度时间。

| 浏览器扩展模式 · 主控页 | 电脑面板模式 · 主控页 | 小屏 640×320dp | 扩展配对页 |
| --- | --- | --- | --- |
| ![扩展模式主控页](docs/screenshots/android/14-extension-connected.png) | ![主控页](docs/screenshots/android/04-connected-playing.png) | ![小屏](docs/screenshots/android/06-connected-compact-640x320.png) | ![配对页](docs/screenshots/android/11-extension-pair-ready.png) |

| 键盘回退 · 盲拖模式 | 暂停态 · 当前方式不支持音量（VLC） | 扩展弹窗（浏览器端） |
| --- | --- | --- |
| ![盲拖模式](docs/screenshots/android/07-connected-keys-blind.png) | ![暂停态](docs/screenshots/android/05-connected-paused-step30.png) | ![扩展弹窗](docs/screenshots/extension/popup-connected.png) |

> 更多截图见 `docs/screenshots/`：无视频待机、连接中/断线重连覆盖层、扩展配对页的异常态、桌面被控端运行截图等。  
> 手机截图由 Robolectric + Roborazzi 在 JVM 上按真实像素渲染（800×360dp 横屏，3x；小屏用例 640×320dp），不是设计稿。

---

## 下载（免编译）

| 端 | 文件 | 说明 |
| --- | --- | --- |
| 安卓主控端 | [`mukong-android-2.0.0-release.apk`](https://github.com/Z2549/mukong/releases/download/v2.0.0/mukong-android-2.0.0-release.apk) | Android 8.0+，6.70 MB，本机 debug 证书签名可直接安装（另有 [`-debug.apk`](https://github.com/Z2549/mukong/releases/download/v2.0.0/mukong-android-2.0.0-debug.apk)，9.95 MB） |
| 浏览器扩展被控端（Chrome / Edge） | [`mukong-extension-2.0.0.zip`](https://github.com/Z2549/mukong/releases/download/v2.0.0/mukong-extension-2.0.0.zip) | 60.2 KB，解压得 `mukong-extension/`，在 `chrome://extensions` 或 `edge://extensions` 开启开发者模式后「加载已解压的扩展程序」 |
| 桌面被控端（旧版 · 电脑面板模式） | 仍见 [v1.0.0 Release](https://github.com/Z2549/mukong/releases/tag/v1.0.0) | macOS / Windows 免安装包，配合手机端「电脑面板」模式使用；v2.0.0 未改动桌面端代码 |

> 下文路径里的 `release/` 是本地打包输出目录（已在 `.gitignore` 中忽略，不随仓库提交），与 Releases 里的文件逐一对应，SHA-256 见文末「发布产物与校验和」。

## 目录结构

```
.
├── android/                 # 安卓主控端（Kotlin + Jetpack Compose）
│   ├── app/src/main/java/com/mukong/remote/
│   │   ├── MainActivity.kt          # 沉浸横屏入口 + 页面切换（浏览器扩展配对页 / 设备页 / 主控页）
│   │   ├── RemoteViewModel.kt       # 连接状态机、乐观更新（暂停/进度/音量）、盲操指令、语音/触觉调度
│   │   ├── protocol/Protocol.kt     # 协议常量、发现/手动地址解析、MediaState、时间格式化
│   │   ├── net/                     # UDP 发现、RemoteClient（电脑面板客户端）、
│   │   │                            # WsServer + ExtensionServer（扩展模式手机端服务端）、NetAddresses
│   │   ├── feedback/                # 触觉波形与 TTS 播报
│   │   └── ui/                      # 主题、自绘图标、巨型按钮、配对页、设备页、主控页、覆盖层
│   └── app/src/test/…               # 协议/服务端/跨端联调单测 + 界面截图测试
├── extension/               # 浏览器扩展被控端（Chrome/Edge MV3，无构建步骤）
│   ├── manifest.json / background.js / content.js / popup.*   # 后台反连手机、页面执行、弹窗
│   ├── lib/protocol.js / lib/engine.js                        # 动作校验与 State 构造（与桌面端同源思路）
│   ├── test/                        # node:test 单测、真实 Chrome for Testing 端到端、跨端联调脚本
│   └── icons/                       # 扩展图标
├── desktop/                 # Windows / macOS 被控端（Electron，电脑面板模式，v1.0.0 起沿用）
│   ├── main.js / preload.js         # 主进程（托盘、单实例、IPC）与预加载桥
│   ├── core/                        # 协议、引擎、适配器（CDP / mpv / VLC / 键盘）、代理、发现
│   ├── helper/macos/                # Swift 原生辅助（媒体键、键盘事件、前台应用、辅助功能授权）
│   ├── helper/windows/              # PowerShell 常驻辅助（keybd_event、媒体键、前台进程）
│   ├── renderer/                    # 被控端面板界面
│   ├── test/                        # node:test 单测 + 真实 Chrome CDP 端到端脚本
│   └── scripts/package.js           # 打包 macOS / Windows 免安装包与 zip
├── docs/
│   ├── protocol.md                  # 局域网协议（v1 + 纯扩展模式 v2：握手、State/Ack、音量、保活）
│   └── screenshots/                 # 手机端、扩展弹窗与桌面端运行截图
└── release/                         # 本地打包输出（不提交；对应 GitHub Releases，见文末校验和）
    ├── android/mukong-android-2.0.0-release.apk   (+ -debug.apk)
    ├── extension/mukong-extension-2.0.0.zip
    └── desktop/MuKong-1.0.0-darwin-arm64.zip / MuKong-1.0.0-win32-x64.zip
```

---

## 快速开始

前提：手机和电脑连接**同一个 Wi-Fi / 局域网**，路由器未开启 AP 隔离（否则需在同一网段内手动填地址）。

### 方式 A：浏览器扩展模式（v2.0.0 推荐，电脑免安装）

1. **电脑**：解压 `mukong-extension-2.0.0.zip` 得到 `mukong-extension/`（或直接指向仓库里的 `extension/` 目录）。打开 Chrome（或 Edge）→ 地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）→ 打开右上角「开发者模式」→「加载已解压的扩展程序」→ 选择 `mukong-extension` 文件夹。工具栏出现橙色播控图标即安装成功（可把它固定到工具栏）。
2. **电脑**：在这个浏览器里打开要看的视频页面并开始播放（任何网页里的 HTML5 `<video>`，如 B 站等）。
3. **手机**：安装 `mukong-android-2.0.0-release.apk` 并打开。默认就是「浏览器扩展」模式：手机自动在 `8765` 端口监听，配对页用大字显示本机地址（如 `192.168.31.22`，推荐填第一个）以及「电脑浏览器扩展怎么连」三步指引。
4. **电脑**：点扩展图标打开弹窗，在「手机连接」里填手机配对页显示的 IP（如 `192.168.31.22`，端口默认 `8765`，也可写 `192.168.31.22:8765`）→ 点「保存并连接」。连接成功弹窗顶部变绿「已连接 · 手机名」，手机同时切换到主控页并语音播报「已连接 Chrome 扩展」。
5. 之后扩展会记住地址并自动重连；手机端断线时显示「正在等待浏览器扩展自动重连」，扩展重连成功自动回到主控页。

- 也可在 `GET http://<手机IP>:8765/health` 确认手机端服务在监听（返回 `{"ok":true,"app":"mukong-android","mode":"extension",…}`）。
- 手机端可随时点顶部「断开」→ 确认弹窗 → 停止监听并回到配对页；或在配对页把模式胶囊切到「电脑面板」改用旧版桌面被控端。
- 想自己打包扩展 zip：见下文「构建与打包 · 浏览器扩展」。

### 方式 B：电脑面板模式（旧版桌面被控端，v1.0.0）

**macOS（Apple Silicon，macOS 12+）**

- 从 [v1.0.0 Release](https://github.com/Z2549/mukong/releases/tag/v1.0.0) 下载 `MuKong-1.0.0-darwin-arm64.zip`，解压后拖入「应用程序」。包为 ad-hoc 签名、未经公证，首次打开若被 Gatekeeper 拦截：右键 → 打开，或执行 `xattr -dr com.apple.quarantine MuKong.app`。
- 首次进入「键盘 / 媒体键回退」前，在面板的权限卡上点「请求授权」，再到 系统设置 → 隐私与安全性 → 辅助功能 里勾选 MuKong。浏览器精准控制（CDP）与 mpv / VLC 接口不需要该权限。

**Windows（x64，Windows 10/11）**

- 从 [v1.0.0 Release](https://github.com/Z2549/mukong/releases/tag/v1.0.0) 下载 `MuKong-1.0.0-win32-x64.zip`，解压双击 `MuKong.exe`。无需安装、无需管理员权限（若媒体键对管理员权限的播放器无效，请以管理员身份运行 MuKong）。
- 原生按键由常驻 PowerShell 脚本完成，**尚未在 Windows 实机验证**，如遇杀毒软件拦截请放行或反馈。

**从源码运行**：`cd desktop && npm install && npm start`（`npm test` 24 个单测）。启动后面板会显示「手机连接地址」（如 `192.168.31.22:8765`），关闭窗口后缩到系统托盘继续服务。

**手机端切换**：配对页/设备页顶部有「浏览器扩展 / 电脑面板」胶囊，选「电脑面板」后与 v1.0.0 用法一致——设备卡片出现后点一下连接，或「手动连接」输入 `IP` / `IP:端口`；断线自动重连。

---

## 手机端主控界面（v2.0.0 新版）

连接成功后的主控页（横屏）：

```
┌────────────────────────────────────────────────────────────────────────┐
│ ● 电脑名 / Chrome 扩展  地址 │ ● 受控：来源     [步长 10 秒] [语音 开] [断开] │   ← 顶部不变
├──────────────┬──────────────┬──────────────┬───────────────────────────┤
│   ⏮ 上一集    │   ⏪ 快退      │   ⏩ 快进      │   ⏭ 下一集                 │   ← 第一行：4 个大按钮
│   (紫色)      │ 每次 10 秒    │ 每次 10 秒    │   (紫色)                   │      （无播放/暂停键）
├──────────────┴──────────────┴──────────────┴───────────────────────────┤
│ 🔊 ━━━━━━━━━━━━━●─────────────────────────────────────  62%            │   ← 第二行：很矮的音量条
├────────────────────────────────────────────────────────────────────────┤
│                         16:02 / 45:12                                  │   ← 进度信息（音量条下方、进度条上方）
├────────────────────────────────────────────────────────────────────────┤
│ ━━━━━━━━━━━━●───────────────────────────────────────────────────────── │   ← 第三行：进度条
└────────────────────────────────────────────────────────────────────────┘
```

| 区域 | 色相 | 单击 | 长按 / 拖动 | 语音播报 |
| --- | --- | --- | --- | --- |
| 第一行 · 上一集 | 紫色 | 上一集 / 播放列表上一项 | — | 双脉冲 +「上一集」 |
| 第一行 · 快退 | 青色 | 快退一个步长（5/10/30 秒） | 约 0.38 秒后连续快退，间隔由 180ms 渐快到 110ms（只给轻触觉） | 「快退 10 秒」 |
| 第一行 · 快进 | 琥珀色 | 快进一个步长 | 同快退，连续快进 | 「快进 10 秒」 |
| 第一行 · 下一集 | 紫色 | 下一集 / 播放列表下一项 | — | 双脉冲 +「下一集」 |
| 第二行 · 音量条 | 青→琥珀渐变 | 点按轨道任意位置设为对应百分比（0–100%） | 左右滑动实时预览百分比，松手才下发并播报 | 「音量 62」 |
| 进度信息 | 白 / 灰 | 只读显示 `当前 / 总时长`；拖动进度条时实时预览目标时间 | — | — |
| 第三行 · 进度条 | 青→琥珀渐变 | 已知时间轴：点按定位；未知时间轴：滑动盲拖 | 已知：拖圆点；未知：左右滑动 | 「定位到 12 分 30 秒」/「已快进 25 秒」 |

- **步长**：顶部「步长 N 秒」点一下在 5 → 10 → 30 秒间循环，播报「步长 10 秒」并记住选择。
- **语音开关**：顶部「语音 开/关」，关闭时清空待播队列。
- **断开**：顶部「断开」→ 大字确认弹窗（防误触）→ 扩展模式回到配对页并停止监听；电脑面板模式回到设备选择页。
- **边界语音/触觉**：到达开头/结尾、第一集/最后一集、没有可控制视频时，给三下急促触觉 + 语音（如「已经到结尾了」「已经是最后一个了」「还无法控制视频」）。
- **连接状态**：连接中显示全屏雷达卡片（可取消）；意外断线显示全屏「连接已断开 / 等待重连」+「立即重试 / 断开」，同时自动重连。
- 与 v1.0.0 界面的区别：移除了中央「播放/暂停」大按钮、左右三列布局与大字时间读数；改为四个并排大按钮 + 矮音量条 + 小号进度信息 + 进度条。

### 音量条

- 可用条件：`hasMedia && supports.volume && volume != null`。浏览器扩展模式恒为可用（`supports.volume=true`，`volume` 为 `0–100` 的整数）。
- 拖动中显示预览百分比并高亮圆点，松手才发送 `volume_abs`，同时本地乐观更新 650ms，避免在途旧 state 把滑条回拉；`0%` 会让扩展把 `<video>` 静音并归零（`muted=true; volume=0`），再次调高会取消静音。
- **电脑面板（旧版桌面端）模式不支持调节音量**：v1 State 没有 `supports.volume`，音量条呈灰色只读（若有 `volume` 值显示淡灰圆点与百分比），点按语音提示「当前受控方式不支持调节音量」。桌面端的 `volume_abs` 支持尚未实现，属于已知限制。

### 进度信息与进度条的两种模式

| 模式 | 触发条件 | 行为 |
| --- | --- | --- |
| **绝对定位**（有真实时间轴） | `supports.timeline=true` 且 `duration>0`（浏览器扩展 / CDP / mpv / VLC） | 音量条下方的小字显示 `当前 / 总时长`，播放中按本地单调时钟平滑推进；第三行进度条可点击任意位置或在圆点拖动，拖动时读数变为青色目标时间，松手即定位并播报「定位到 12 分 30 秒」，发送 `seek_abs` |
| **盲拖相对定位**（无时间轴，键盘回退） | 无时长 / `supports.timeline=false`。读数显示「盲拖 时间轴未知」，进度条中间变成「← ● →」双箭头基准 | 在进度条上左右滑动（向右快进、向左快退）：从最左滑到最右约 90 秒，累计每 0.8 秒发送一次 `seek_rel`；松手前读数实时显示 `+00:25` / `-00:12` 与「松手确认」，松手播报「已快进 25 秒 / 已快退 12 秒」。没有发送命令的轻点只给一次轻触觉 |

### 触觉节奏（与语音互补）

| 事件 | 波形（振动时长 @ 幅度 0–255，间隔略） |
| --- | --- |
| 快退/快进/上一集/下一集按下瞬间、音量松手（落点）、定位落点、步长/语音切换 | `press`（或 `tick`）：24ms @235 / 10ms @120（重而短） |
| 快退/快进长按连发、进度条拖动刻度（每 10dp） | `dragTick`：7ms @95（轻点，可连续快速叠加） |
| 上一集 / 下一集（触发时） | `doublePulse`：22ms@210 + 隔 55ms + 28ms@240 |
| 命中开头/结尾/边界、没有可控制视频、当前方式不支持音量 | `boundary`：42ms@255 + 隔 58ms ×2，最后一下 110ms |
| 操作失败 / 底层返回错误 | `error`：30ms@220 ×3，隔 45ms，最后一拍 60ms |
| 连接成功 | `connected`：18ms@160 + 隔 45ms + 18ms@190 + 隔 45ms + 48ms@250 |
| 连接断开 | `disconnected`：130ms@245 + 隔 70ms + 160ms@245 |
| 盲拖单击未拖动 / 取消连接 / 再次点按已选设备 | `softTick`(7ms@80) |

---

## 浏览器扩展被控端（v2.0.0）

- **角色**：MV3 Service Worker（`background.js`）作为 WebSocket **客户端**主动连接 `ws://<手机IP>:8765/ws`；`content.js` 注入页面执行动作并采集 `<video>` 状态；弹窗 `popup.html` 负责填手机地址、显示连接状态/当前受控视频/活动日志。
- **连接与保活**：连上后立即发 `hello`（`client:"extension"`，名字按 UA 推断为 `Chrome 扩展` / `Edge 扩展` 等），手机回 `welcome`（不带 state）；扩展上报 `state`（`source:"extension"`、`sourceLabel:"浏览器扩展"`、`supports` 五项全 `true`）。扩展每 14 秒发应用层 `ping`，40 秒收不到任何消息判定超时并指数退避重连（700ms → ×1.5 → 上限 3000ms）；手机每 12 秒发 WebSocket Ping 帧，45 秒无帧关闭连接。`chrome.alarms` 每分钟兜底唤醒 Service Worker。
- **单活动会话**：手机端同一时刻只保留一个扩展会话，新连接发来 `hello` 时旧连接被以 Close `4001` 关闭且不触发「连接断开」；同一连接重复 `hello` 只重发 `welcome`。
- **目标选择**：每次命令/状态推送都按同一规则选 `<video>`：播放中优先 → 当前激活标签页 → 上次受控视频 → 可见面积最大。
- **支持的动作**：`play_pause`、`seek_rel`、`seek_abs`、`volume_abs`、`prev`、`next`，语义与字段见 [`docs/protocol.md`](docs/protocol.md)。非法命令（未知 `action`、缺少数值参数/类型不对）回 `ok:false` +「无效的命令格式」。
- **音量**：`{"action":"volume_abs","level":0–100}`；`level<=0` 时 `muted=true, volume=0`，否则 `muted=false, volume=level/100`；`volumechange` 会立即触发一次状态上报，`state.volume` 为四舍五入后的 `0–100` 整数（静音按 0）。手机端调音量后回推的 state 会带新 `volume`。
- **上一集 / 下一集**：页面没有通用语义，扩展按启发式找按钮——先查常见播放器固定选择器（`.ytp-next-button`、`.ytp-prev-button`、`.bpx-player-ctrl-next` 等），再在可见按钮里按无障碍文案（`下一集/下一话/下一期/下集/next`、`上一集/…/prev`）匹配并点击；找不到按钮回 `ok:false` 与明确提示，按钮存在但禁用回 `ok:true, boundary:true`。
- **权限**：`scripting`、`storage`、`alarms`、`tabs`、`activeTab`，host 权限覆盖 `http/https` 页面；仅在本机浏览器内控制网页 `<video>`，不访问其他系统资源。

---

## 被控端（电脑面板模式）：四种受控方式

桌面端引擎按优先级自动挑选当前最合适的适配器，并在面板上实时显示状态（与 v1.0.0 相同）：

| 优先级 | 方式 | 能力 | 如何启用 |
| --- | --- | --- | --- |
| 1 | **浏览器精准控制（CDP）** | 读/写 HTML5 `<video>` 的真实 `currentTime` / `duration` / `paused`：绝对定位、快进快退、播放暂停、进度与总时长回显；上一集/下一集自动回退媒体键 | 点面板上的「打开受控浏览器」（Chrome / Edge / Brave 独立配置目录 `userData/controlled-browser`，`--remote-debugging-port=9222`），或自行用 `--remote-debugging-port=9222 --user-data-dir=<独立目录>` 启动 Chrome。需浏览器在前台或视频正在播放 |
| 2 | **mpv IPC** | 读/写真实时间轴、绝对定位、快进快退、播放暂停、播放列表上一项/下一项 | 启动 mpv 时加 `--input-ipc-server=/tmp/mpv-socket`（macOS/Linux）或 `--input-ipc-server=\\.\pipe\mpv`（Windows）；或用 `MPV_IPC` 指定；另会自动探测 `/tmp/mpv.sock`、`$TMPDIR/mpv-socket` 等 |
| 3 | **VLC 网页接口** | 读/写时间轴、绝对定位、快进快退、播放暂停、上一曲/下一曲 | `vlc --extraintf http --http-host 127.0.0.1`（默认 `http://127.0.0.1:8080`，可用 `VLC_URL` 覆盖）；遇到 401 自动以空用户名/密码重试一次 |
| 4 | **键盘 / 媒体键回退** | 媒体键 + 键盘事件；步长 5/10/30 秒，不读取真实进度（手机端切到盲拖模式） | 无需额外配置；macOS 需在辅助功能里授权 MuKong |

> 桌面端「电脑面板」模式不支持 `volume_abs`，手机端音量条此时为灰色不可用。

**键盘回退的按键方案**（按前台应用自动切换）：

| 前台应用 | 播放/暂停 | 快退 / 快进 | 上一集 / 下一集 |
| --- | --- | --- | --- |
| 浏览器、通用播放器 | 媒体键 Play/Pause | ← / →（每次 5 秒） | 媒体键上一曲 / 下一曲 |
| PotPlayer、mpv | 空格 | ← / → | PageUp / PageDown |
| VLC | 空格 | Alt(Option) + ← / →（每次 10 秒） | P / N |
| IINA（macOS） | 空格 | ← / → | Cmd + ← / → |

> 说明：VLC 网页接口不支持小数秒，引擎把目标夹到 `duration-0.1`；mpv / CDP 夹到 `duration-0.05`。一次大幅快进被夹到结尾前不会立刻算作命中边界，紧接着再快进一次才返回「已经到结尾了」，避免误报。

---

## 构建与打包

### 浏览器扩展（无构建步骤）

```bash
cd extension
npm test                       # 15 个 node:test 单测（动作校验/夹紧、State 构造、音量字段）
npm run e2e                    # 真实 Chrome for Testing 加载扩展 + 假手机 WebSocket 全流程
# 打包 zip（顶层 mukong-extension/）：
# 把 manifest.json background.js content.js popup.html popup.css popup.js lib/ icons/ 拷进 mukong-extension/ 后 zip -r
```

- `npm run e2e` 需要本机有 Chrome for Testing（可用 `MUKONG_CHROME` 指定路径）；脚本通过浏览器级 CDP `Extensions.loadUnpacked` 加载仓库里的 `extension/`，在真实视频页上验证：连接握手、`play_pause`、`seek_abs`、`seek_rel` 及边界、`volume_abs`（37.6→38、0 静音、120→夹紧 100）、`next` 真实点击换集、`prev` 无按钮提示、非法命令、WS Ping/Pong、弹窗截图与内容、断开自动重连。
- 图标资源由 `python3 scripts/make_icons.py` 生成（依赖 Pillow + numpy）。

### 安卓端（Kotlin 2.0.21 · AGP 8.7.3 · Gradle 8.11.1 · JDK 17 · compileSdk 35）

```bash
cd android
./gradlew :app:assembleRelease          # release APK（复用本机 debug keystore 签名）
./gradlew :app:assembleDebug
./gradlew :app:testDebugUnitTest        # 49 个测试：ProtocolTest(13) + ExtensionServerTest(19)
                                        # + CrossEndSmokeTest(1) + ScreenshotTest(16，截图)
MUKONG_SHOT_DIR=/your/output/dir ./gradlew :app:testDebugUnitTest \
    --tests "com.mukong.remote.ScreenshotTest"   # 仅重渲染界面截图（默认 app/build/screenshots）
```

- SDK 路径写在 `android/local.properties`（`sdk.dir=.../Library/Android/sdk`），该文件不入库。
- 截图测试用 Robolectric 原生图形渲染真实 Compose 页面，不需要模拟器；首次运行 Robolectric 需能访问 Maven Central（下载 `android-all` 运行时，缓存在 `~/.m2`）。
- 若网络需要代理，给 Gradle 传入 `-Dhttp.proxyHost=… -Dhttp.proxyPort=… -Dhttps.proxyHost=… -Dhttps.proxyPort=…`，并设置 `JDK_JAVA_OPTIONS` 带上同样的 `-D` 参数。
- `CrossEndSmokeTest` 用 Node `ws` 客户端扮演浏览器扩展，反向连接真实运行的安卓 `ExtensionServer`（纯 JVM Socket），自动发现工程根目录与 `node`（可用 `MUKONG_NODE` 指定）；环境缺少 node 或 `desktop/node_modules/ws` 时自动跳过。

### 桌面端（Electron 45.8.2，电脑面板模式，与 v1.0.0 相同）

```bash
cd desktop
npm install
npm test                       # 24 个单测
npm run e2e:cdp                # 真实无头 Chrome + CDP 适配器的端到端联调
node scripts/package.js mac    # 产出 release/desktop/MuKong-darwin-arm64/MuKong.app + zip
node scripts/package.js win    # 产出 release/desktop/MuKong-win32-x64/ + zip（可在 macOS 上交叉打）
node scripts/package.js all    # 两者都打
```

- 打包脚本读取本地 Electron 运行时 zip 目录 `desktop/.cache-electron/`（可用 `MUKONG_ELECTRON_ZIP_DIR` 指定），文件名 `electron-v45.8.2-darwin-arm64.zip`、`electron-v45.8.2-win32-x64.zip`，来源 `https://github.com/electron/electron/releases/download/v45.8.2/<文件名>`。
- 打包采用 `asar: false` 的一体化应用目录，保证 `helper/macos/mukong-helper` 与 `helper/windows/mukong-helper.ps1` 是真实可执行文件；只拷贝 `main.js / preload.js / core / renderer / assets / helper / node_modules/ws`。
- macOS 打包后自动对 helper 与 `.app` 做 ad-hoc 签名并 `codesign --verify --deep --strict` 校验；重新编译原生辅助：`npm run build:helper:mac`。

---

## 测试与验证记录

| 项目 | 结果 |
| --- | --- |
| 扩展 `npm test` | **15 / 15 通过**（动作归一化：`volume_abs` 数值校验与 0–100 夹紧、对象/布尔/空串/NaN 拒绝；State 构造：`volume` 取整与 `supports.volume` 等） |
| 扩展 `npm run e2e` | 通过（Chrome for Testing 159 + 真实 `<video>` 页）：握手、`play_pause`、`seek_abs`、`seek_rel` 夹紧与边界、`volume_abs`（37.6→38、0→静音、120→100）、`next` 真实点击换集、`prev` 无按钮提示、非法命令、WS Ping/Pong、popup 文案与截图、断开自动重连 |
| 安卓 `testDebugUnitTest` | **49 / 49 通过**：`ProtocolTest` 13（含 `volume`/`supports.volume` 解析）、`ExtensionServerTest` 19（`/health`、握手、hello/welcome、state/ack、分片、会话替换、`send*` 命令含 `volume_abs` 的 `level` 与夹紧）、`CrossEndSmokeTest` 1（Node 扩展 ↔ 安卓真实服务端：播放、相对/绝对定位、边界、音量 35.6→36 / 150→100 / -5→0、上一集失败提示、下一集换集）、`ScreenshotTest` 16（逐张目检新界面无裁切/无溢出；含扩展配对页各状态与扩展连接态） |
| 桌面端 `npm test` / `e2e:cdp` | **24 / 24 通过**（v1.0.0 时代结果，v2.0.0 未改动桌面端代码） |
| 打包后的 macOS 应用实际运行 | 通过（v1.0.0 结果）：`MuKong.app` 启动 `/health`、UDP 发现、helper 前台识别、截图、`codesign` 校验；Windows 目录/zip 仅结构校验，**未在 Windows 实机运行** |
| 安卓真机 / 模拟器 | 本环境没有可用的模拟器或真机，`adb devices` 为空：**APK 未做真机安装；Robolectric 下的 Compose 手势（新音量条拖动、进度条拖动）未在真机触屏验证** |
| 浏览器扩展真机 | 仅在 Chrome for Testing（macOS，通过 CDP 加载解压扩展）验证；Edge 与正式版 Chrome 的手动「加载已解压的扩展程序」流程未逐一实机走查 |

---

## 已知限制

- **仅局域网、无安全设计**（按需求）：服务端 `8765` 无鉴权、明文 WS/HTTP，任何能访问该端口的设备都能发指令；`/health` 会暴露版本与端口。请只在可信家庭/办公 Wi-Fi 使用。
- **音量调节仅浏览器扩展模式支持**：桌面端（电脑面板模式）尚未实现 `volume_abs`，手机端音量条置灰并语音提示「当前受控方式不支持调节音量」。
- **浏览器扩展只控制网页 HTML5 `<video>`**：无法控制系统播放器、桌面客户端 App、DRM/Canvas 渲染的视频或隐藏 `<video>` 的极少数站点；`prev/next` 依赖页面按钮启发式，找不到时返回明确失败提示，部分站点需把按钮文案/类名补进选择器。
- **纯扩展模式不支持 IPv6 字面量**：手机配对页只展示本机 IPv4（`wlan`/`wifi` 优先，过滤回环与 169.254）；若手机只有蜂窝网络则无地址可显示，需先连 Wi-Fi。
- **安卓端未在真机/模拟器实测**：界面由 Robolectric 原生渲染逐张目检，但真实触屏上的手势跟手度、TTS 中文引擎、不同厂商 ROM 的振动强度与后台保活策略可能有差异（部分机型需允许「幕控」后台弹窗/自启动以保持 WebSocket 监听与连接）。
- **Windows 桌面被控端未实机验证**；**macOS 桌面包仅 arm64、ad-hoc 签名、未公证**（Intel Mac 需以 `MUKONG_MAC_ARCH=x64` 重新打包）。
- 桌面端 CDP 精准控制依赖 Chrome 136+ 的 `--remote-debugging-port` 需配独立 `--user-data-dir`；网页视频的上一集/下一集没有通用语义，会自动回退为媒体键。
- 扩展为 MV3，需要 Chromium 内核浏览器（Chrome / Edge 等），不支持 Firefox / Safari 旧版扩展模型；正式版 Chrome 手动加载解压扩展需在扩展页开启开发者模式，浏览器重启后可能提示「停用开发者模式扩展」需重新确认。

---

## 发布产物与校验和（v2.0.0）

以下文件生成到 `release/`（不入库），并同步上传到 [GitHub Releases v2.0.0](https://github.com/Z2549/mukong/releases/tag/v2.0.0)：

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| `release/android/mukong-android-2.0.0-release.apk` | 6.70 MB | `74b50e55aab3df3a494146a21399b31e2d20b7a1134172ce2c7691b18326652d` |
| `release/android/mukong-android-2.0.0-debug.apk` | 9.95 MB | `c0b498c1ba46ba1364c93f73c81377223328345081210bdfad16c9b85769a415` |
| `release/extension/mukong-extension-2.0.0.zip`（解压得 `mukong-extension/`） | 60.2 KB | `9ca1c3f79c48b30503be6d7ce40303a56e9b4bd6cd00f2eaa44faa51fe456d7f` |

APK 版本 `2.0.0`（versionCode 2），扩展 `manifest.json` 版本 `2.0.0`；两者均用本机 debug 证书/无签名压缩包分发（扩展为未打包源文件目录）。

**v1.0.0 历史产物**（[v1.0.0 Release](https://github.com/Z2549/mukong/releases/tag/v1.0.0)，桌面端仍可用）：

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| `mukong-android-1.0.0-release.apk` | 6.99 MB | `d1d0f691d870abdd73aa9651eb8b8536fb98e028bd3c31c3ef007dc5fb649b46` |
| `mukong-android-1.0.0-debug.apk` | 10.3 MB | `e762f564d23e65032c1c2e74b7e348f1a7359b3c2ede663d640df7f93c862dfc` |
| `MuKong-1.0.0-darwin-arm64.zip`（解压得 `MuKong.app`，253 MB） | 114.4 MB | `d487cf8977ff0f8a9bdc35ed524f74d241b935bb69930f3c57f0e17a1da28b77` |
| `MuKong-1.0.0-win32-x64.zip`（解压得 `MuKong-win32-x64/`，359 MB） | 151.9 MB | `c0bd4017eb39f64368437a71ee1888065679443fe838203bfb019f563a3a8839` |

---

## 进阶环境变量与文档

- 扩展端：`MUKONG_CHROME`（指定 e2e 用的 Chrome for Testing 可执行文件）、`MUKONG_NODE`（指定跨端测试用的 node）。
- 桌面端：`MPV_IPC`、`VLC_URL`、`MUKONG_BROWSER`、`MUKONG_NAME`、`MUKONG_USER_DATA`、`MUKONG_MAC_ARCH`、`MUKONG_ELECTRON_ZIP_DIR`。
- 协议细节（角色与端口、`/health`、握手、State 字段含 `volume`/`supports.volume`、命令表含 `volume_abs`、上一集/下一集启发式、保活重连、v1 与 v2 差异、手机端新版界面说明）见 [`docs/protocol.md`](docs/protocol.md)。
