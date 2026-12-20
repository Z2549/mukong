# 幕控 MuKong

用**安卓手机**当遥控器，在局域网里控制 **Windows / macOS** 电脑上的视频播放：
快进、快退（可长按连续快进/快退）、上一集、下一集、播放/暂停、拖动进度条。
手机界面按「**盲操**」设计：横屏沉浸、三列巨型按钮、独立色相与触觉节奏、中文语音播报，不看屏幕也能准确操作。

| 主控页（播放中） | 主控页（键盘回退 · 盲拖模式） | 设备选择页 |
| --- | --- | --- |
| ![主控页](docs/screenshots/android/04-connected-playing.png) | ![盲拖模式](docs/screenshots/android/07-connected-keys-blind.png) | ![设备选择](docs/screenshots/android/01-setup-devices.png) |

> 更多截图见 `docs/screenshots/`：小屏 640×320dp 适配、暂停态、无视频待机、连接中/断线重连覆盖层、以及桌面被控端真实运行截图。  
> 手机截图由 Robolectric + Roborazzi 在 JVM 上按真实像素渲染（800×360dp 横屏，3x），不是设计稿。

---

## 下载（免编译）

不打算自己构建的话，直接到 GitHub Releases 下载安装包：

| 端 | 文件 | 说明 |
| --- | --- | --- |
| 安卓主控端 | [`mukong-android-1.0.0-release.apk`](https://github.com/Z2549/mukong/releases/download/v1.0.0/mukong-android-1.0.0-release.apk) | Android 8.0+，6.99 MB，本机 debug 证书签名可直接安装（另有 [`-debug.apk`](https://github.com/Z2549/mukong/releases/download/v1.0.0/mukong-android-1.0.0-debug.apk)） |
| macOS 被控端 | [`MuKong-1.0.0-darwin-arm64.zip`](https://github.com/Z2549/mukong/releases/download/v1.0.0/MuKong-1.0.0-darwin-arm64.zip) | Apple Silicon，114.4 MB，解压得 `MuKong.app`（ad-hoc 签名，未公证） |
| Windows 被控端 | [`MuKong-1.0.0-win32-x64.zip`](https://github.com/Z2549/mukong/releases/download/v1.0.0/MuKong-1.0.0-win32-x64.zip) | x64 免安装，151.9 MB，解压双击 `MuKong.exe` |

> 下文路径里的 `release/` 是本地打包输出目录（已在 `.gitignore` 中忽略，不随仓库提交），与 Releases 里的文件逐一对应，SHA-256 见文末「发布产物与校验和」。

## 目录结构

```
.
├── android/                 # 安卓主控端（Kotlin + Jetpack Compose）
│   ├── app/src/main/java/com/mukong/remote/
│   │   ├── MainActivity.kt          # 沉浸横屏入口 + 页面切换
│   │   ├── RemoteViewModel.kt       # 连接状态机、乐观更新、盲操指令、语音/触觉调度
│   │   ├── protocol/Protocol.kt     # 协议常量、发现/手动地址解析、时间格式化
│   │   ├── net/                     # UDP 发现、WebSocket 客户端
│   │   ├── feedback/                # 触觉波形与 TTS 播报
│   │   └── ui/                      # 主题、自绘图标、巨型按钮、设备页、主控页、覆盖层
│   └── app/src/test/…               # 协议单测 + 界面截图测试
├── desktop/                 # Windows / macOS 被控端（Electron）
│   ├── main.js / preload.js         # 主进程（托盘、单实例、IPC）与预加载桥
│   ├── core/                        # 协议、引擎、适配器（CDP / mpv / VLC / 键盘）、代理、发现
│   ├── helper/macos/                # Swift 原生辅助（媒体键、键盘事件、前台应用、辅助功能授权）
│   ├── helper/windows/              # PowerShell 常驻辅助（keybd_event、媒体键、前台进程）
│   ├── renderer/                    # 被控端面板界面
│   ├── test/                        # node:test 单测 + 真实 Chrome CDP 端到端脚本
│   └── scripts/package.js           # 打包 macOS / Windows 免安装包与 zip
├── docs/
│   ├── protocol.md                  # 局域网协议 v1（发现、握手、State/Ack、命令）
│   └── screenshots/                 # 手机端与桌面端运行截图
└── release/                         # 本地打包输出（不提交；对应 GitHub Releases，见文末校验和）
    ├── android/mukong-android-1.0.0-release.apk   (+ -debug.apk)
    └── desktop/MuKong-1.0.0-darwin-arm64.zip / MuKong-1.0.0-win32-x64.zip
```

---

## 快速开始

前提：手机和电脑连接**同一个 Wi-Fi / 局域网**，路由器未开启 AP 隔离（否则用「手动连接」）。

### 1. 电脑端（被控端）

**macOS（Apple Silicon，macOS 12+）**

- 直接双击 `release/desktop/MuKong-darwin-arm64/MuKong.app`，或解压 `release/desktop/MuKong-1.0.0-darwin-arm64.zip` 后拖入「应用程序」。包为 ad-hoc 签名、未经公证，首次打开若被 Gatekeeper 拦截：右键 → 打开，或执行 `xattr -dr com.apple.quarantine MuKong.app`。
- 首次进入「键盘 / 媒体键回退」前，在面板的权限卡上点「请求授权」，再到 系统设置 → 隐私与安全性 → 辅助功能 里勾选 MuKong。浏览器精准控制（CDP）、v1 的 mpv 与 VLC 接口不需要该权限。

**Windows（x64，Windows 10/11）**

- 解压 `release/desktop/MuKong-1.0.0-win32-x64.zip`，双击 `MuKong.exe`。无需安装、无需管理员权限（若媒体键对管理员权限的播放器无效，请以管理员身份运行 MuKong）。
- 原生按键由常驻 PowerShell 脚本（`resources/app/helper/windows/mukong-helper.ps1`，UTF-8 BOM）完成；该脚本在 macOS 上交叉打包，**尚未在 Windows 实机验证**，如遇杀毒软件拦截请放行或反馈。

**从源码运行**

```bash
cd desktop
npm install          # 需 Electron 45.8.2 运行时（见“构建与打包”）
npm start
npm test             # 24 个单测（协议 / 键位 / 引擎 / 适配器 / 代理 / 发现）
```

启动后面板会显示「手机连接地址」（如 `192.168.31.22:8765`）与运行状态，关闭窗口后缩到系统托盘继续服务。

### 2. 手机端（安卓主控端，Android 8.0+）

- 安装 `release/android/mukong-android-1.0.0-release.apk`（自用工具，release 与 debug 包都用本机 debug 证书签名，可直接安装）。
- 打开即进入横屏大字界面；首次启动自动扫描局域网。

### 3. 连接

- 手机页出现电脑卡片（显示名称、系统、`IP:端口`）后，**点一下卡片**即连接；连接成功会震动并语音播报「已连接 电脑名」。
- 没有广播发现时，点右上角「手动连接」或列表底部「手动输入 IP 地址连接」，输入电脑面板上显示的地址（`192.168.1.23` 或 `192.168.1.23:8765`）。
- 连接成功会自动记住这台电脑，下次启动直接重连；断线后自动重连并在恢复时播报「已重新连接」。

---

## 盲操说明

主控页（横屏，三列）：

```
┌──────────────────────────────────────────────────────────────────────┐
│ ● 电脑名  192.168.31.22 │ ● 受控：来源       [步长 10 秒] [语音 开] [断开] │
├───────────────┬──────────────────────────────────┬───────────────────┤
│  ⏪ 快退       │        16:02 / 45:12             │        ⏩ 快进      │
│  每次 10 秒    ├──────────────────────────────────┤        每次 10 秒   │
│ (青色·可长按)  │           ⏸ 暂停                  │  (琥珀色·可长按)    │
├───────────────┤       (奶油白·状态反色)            ├───────────────────┤
│  ⏮ 上一集     ├──────────────────────────────────┤        ⏭ 下一集    │
│  (紫色)       │  进度条卡片：点击/拖动定位 或 盲拖    │        (紫色)      │
└───────────────┴──────────────────────────────────┴───────────────────┘
```

| 区域 | 色相 | 单击 | 长按 | 语音播报 |
| --- | --- | --- | --- | --- |
| 左列上 · 快退 | 青色 | 快退一个步长（5/10/30 秒） | 约 0.38 秒后连续快退，间隔由 180ms 渐快到 110ms（只给轻触觉，不重复播报） | 「快退 10 秒」 |
| 左列下 · 上一集 | 紫色 | 上一集 / 播放列表上一项 | — | 双脉冲 +「上一集」 |
| 中间 · 播放/暂停 | 奶油白 | 播放↔暂停（图标与文字随状态反色：显示「暂停」= 按下去会暂停；状态未知时显示「播放/暂停」与播放图标，按下按暂停处理） | — | 「暂停 / 播放」 |
| 右列上 · 快进 | 琥珀色 | 快进一个步长 | 同快退，连续快进 | 「快进 10 秒」 |
| 右列下 · 下一集 | 紫色 | 下一集 / 播放列表下一项 | — | 「下一集」 |
| 底部 · 时间轴 | — | 见下 | — | 见下 |

- **步长**：顶部「步长 N 秒」点一下在 5 → 10 → 30 秒间循环，播报「步长 10 秒」并记住选择。
- **语音开关**：顶部「语音 开/关」，关闭时清空待播队列。
- **断开**：顶部「断开」→ 大字确认弹窗（防误触）→ 回到设备选择页。
- **边界语音/触觉**：到达开头/结尾、第一集/最后一集、没有可控制视频时，给三下急促触觉 + 语音（如「已经到结尾了」「已经是最后一个了」「还无法控制视频」）。
- **连接状态**：连接中显示全屏雷达卡片（可取消）；意外断线显示全屏「连接已断开」+「立即重试 / 断开连接」，同时自动重连。

### 时间轴卡片的两种模式

| 模式 | 触发条件 | 行为 |
| --- | --- | --- |
| **绝对定位**（有真实时间轴） | `supports.timeline=true` 且 `duration>0`（浏览器 CDP / mpv / VLC）。中间大字显示 `当前 / 总时长`，播放中按本地单调时钟平滑推进 | 点击轨道任意位置 → 松手/抬手即定位并播报「定位到 12 分 30 秒」；按住圆点拖动时卡片标题实时显示「松手定位到 mm:ss」，每到 10dp 给一次拖动触觉，松手后发送 `seek_abs` |
| **盲拖相对定位**（无时间轴，键盘回退） | 无时长 / `supports.timeline=false`。大字显示「盲拖 · 时间轴未知」，轨道变成居中「← ● →」双箭头 | 在轨道上左右滑动（向右快进、向左快退）：从最左滑到最右约 90 秒，累计每 0.8 秒发送一次 `seek_rel`，卡片标题大字显示「松手确认快进 +00:25」等；松手播报「已快进 25 秒 / 已快退 12 秒」。没有发送命令的轻点只给一次轻触觉 |

### 触觉节奏（与语音互补）

| 事件 | 波形（振动时长 @ 幅度 0–255，间隔略） |
| --- | --- |
| 单击播放/暂停、快进/快退、上一集/下一集按下瞬间、定位落点、步长/语音切换 | `press`：24ms @235（重而短） |
| 快退/快进长按连发、时间轴拖动刻度（每 10dp） | `dragTick`：7ms @95（轻点，可连续快速叠加） |
| 上一集 / 下一集（触发时） | `doublePulse`：22ms@210 + 隔 55ms + 28ms@240 |
| 命中开头/结尾/边界、没有可控制视频 | `boundary`：42ms@255 + 隔 58ms ×2，最后一下 110ms |
| 操作失败 / 底层返回错误 | `error`：30ms@220 ×3，隔 45ms，最后一拍 60ms |
| 连接成功 | `connected`：18ms@160 + 隔 45ms + 18ms@190 + 隔 45ms + 48ms@250 |
| 连接断开 | `disconnected`：130ms@245 + 隔 70ms + 140ms@245 |
| 连接失败 / 取消连接 / 盲拖单击未拖动 / 已连接时再次点按已选设备 | `softTick`(7ms@80) 或 `tick`(10ms@120) |

---

## 被控端：四种受控方式（自动选择，约 400ms 探测一次）

引擎按优先级自动挑选当前最合适的适配器，并在面板上实时显示状态：

| 优先级 | 方式 | 能力 | 如何启用 |
| --- | --- | --- | --- |
| 1 | **浏览器精准控制（CDP）** | 读/写 HTML5 `<video>` 的真实 `currentTime` / `duration` / `paused`：绝对定位、快进快退、播放暂停、进度与总时长回显；上一集/下一集自动回退媒体键 | 点面板上的「打开受控浏览器」（使用 Chrome / Edge / Brave 的独立配置目录 `userData/controlled-browser` 和 `--remote-debugging-port=9222` 启动，并打开内置起始页 `assets/browser-start.html`，可在里面输入视频网址或点常用站点）。也可以自行用 `--remote-debugging-port=9222 --user-data-dir=<独立目录>` 启动 Chrome。需浏览器在前台或视频正在播放 |
| 2 | **mpv IPC** | 读/写真实时间轴、绝对定位、快进快退、播放暂停、播放列表上一项/下一项 | 启动 mpv 时加 `--input-ipc-server=/tmp/mpv-socket`（macOS/Linux）或 `--input-ipc-server=\\.\pipe\mpv`（Windows）；或用环境变量 `MPV_IPC` 指定其他 socket/管道名。另会自动探测 `/tmp/mpv.sock`、`$TMPDIR/mpv-socket`、`\\.\pipe\mpv-pipe`、`\\.\pipe\mukong-mpv` |
| 3 | **VLC 网页接口** | 读/写时间轴、绝对定位、快进快退、播放暂停、上一曲/下一曲 | `vlc --extraintf http --http-host 127.0.0.1`（默认 `http://127.0.0.1:8080`，可用 `VLC_URL` 覆盖）。遇到 401 时会自动以空用户名/密码的 Basic 认证重试一次，适配 VLC 默认的本地无密码网页接口；若你给网页接口设置了密码，请改用其他受控方式或去掉接口密码 |
| 4 | **键盘 / 媒体键回退** | 媒体键 + 键盘事件；步长 5/10 秒，不读取真实进度（手机端切到盲拖模式） | 无需额外配置；macOS 需在辅助功能里授权 MuKong |

**键盘回退的按键方案**（按前台应用自动切换，Windows / macOS 键值各自映射）：

| 前台应用 | 播放/暂停 | 快退 / 快进 | 上一集 / 下一集 |
| --- | --- | --- | --- |
| 浏览器、通用播放器 | 媒体键 Play/Pause | ← / →（每次 5 秒） | 媒体键上一曲 / 下一曲 |
| PotPlayer、mpv | 空格 | ← / → | PageUp / PageDown |
| VLC | 空格 | Alt(Option) + ← / →（每次 10 秒） | P / N |
| IINA（macOS） | 空格 | ← / → | Cmd + ← / → |

> 说明：VLC 网页接口不支持小数秒，引擎把目标夹到 `duration-0.1`；mpv / CDP 夹到 `duration-0.05`。一次大幅快进被夹到结尾前不会立刻算作命中边界，紧接着再快进一次才返回「已经到结尾了」，避免误报。

---

## 构建与打包

### 桌面端（Electron 45.8.2）

```bash
cd desktop
npm install
npm test                       # 24 个单测
npm run e2e:cdp                # 真实无头 Chrome + CDP 适配器的端到端联调（需要本机有 Chrome/Chromium）
node scripts/package.js mac    # 产出 release/desktop/MuKong-darwin-arm64/MuKong.app + zip
node scripts/package.js win    # 产出 release/desktop/MuKong-win32-x64/ + zip（可在 macOS 上交叉打）
node scripts/package.js all    # 两者都打
```

- 打包脚本读取本地 Electron 运行时 zip 目录 `desktop/.cache-electron/`（可用 `MUKONG_ELECTRON_ZIP_DIR` 指定），文件名：
  `electron-v45.8.2-darwin-arm64.zip`、`electron-v45.8.2-win32-x64.zip`，来源 `https://github.com/electron/electron/releases/download/v45.8.2/<文件名>`。
- 打包采用 `asar: false` 的一体化应用目录，保证 `helper/macos/mukong-helper` 与 `helper/windows/mukong-helper.ps1` 是真实可执行文件；只拷贝 `main.js / preload.js / core / renderer / assets / helper / node_modules/ws`，测试与脚本不进包。
- macOS 打包后自动对 helper 与 `.app` 做 ad-hoc 签名并 `codesign --verify --deep --strict` 校验（修改 Info.plist / 图标后 Electron 原签名失效，Apple Silicon 会拒绝启动）。
- 重新编译 macOS 原生辅助：`npm run build:helper:mac`（`helper/macos/build.sh`，本机有完整 Xcode 时尝试产出 x86_64+arm64 通用二进制，仅 CommandLineTools 时回退 arm64）。
- 图标资源由 `python3 scripts/make_icons.py` 生成（依赖 Pillow + numpy）。

### 安卓端（Kotlin 2.0.21 · AGP 8.7.3 · Gradle 8.11.1 · JDK 17 · compileSdk 35）

```bash
cd android
./gradlew :app:assembleRelease          # release APK（复用本机 debug keystore 签名）
./gradlew :app:assembleDebug
./gradlew :app:testDebugUnitTest        # ProtocolTest(12) + ScreenshotTest(10，Robolectric/Roborazzi 截图)
MUKONG_SHOT_DIR=/your/output/dir ./gradlew :app:testDebugUnitTest \
    --tests "com.mukong.remote.ScreenshotTest"   # 仅重渲染界面截图到指定目录（默认 app/build/screenshots）
```

- SDK 路径写在 `android/local.properties`（`sdk.dir=.../Library/Android/sdk`），该文件不入库。
- 截图测试用 Robolectric 原生图形渲染真实 Compose 页面（`@Config(qualifiers="w800dp-h360dp-land-xxhdpi")`，小屏用例为 `w640dp-h320dp`），不需要模拟器；首次运行 Robolectric 需要能访问 Maven Central（下载 `android-all` 运行时，缓存在 `~/.m2`）。
- 若网络需要代理，给 Gradle 传入 `-Dhttp.proxyHost=… -Dhttp.proxyPort=… -Dhttps.proxyHost=… -Dhttps.proxyPort=…`，并设置环境变量 `JDK_JAVA_OPTIONS` 带上同样的 `-D` 参数（供测试 JVM 内的 Robolectric 下载运行时使用）。

---

## 测试与验证记录

| 项目 | 结果 |
| --- | --- |
| 桌面端 `npm test` | **24 / 24 通过**（协议编解码、键盘方案、引擎选择/回退/边界、CDP/mpv/VLC 适配器假服务、代理 HTTP/WS/UDP 发现/错误处理） |
| 桌面端 `npm run e2e:cdp` | 通过：无头 Chrome 真实 `<video>` 的时长识别、播放/暂停、绝对定位、相对快进快退夹紧与边界、上一集/下一集回退媒体键、日志与状态推送 |
| 打包后的 macOS 应用实际运行 | 通过：`MuKong.app` 启动后 `/health` 返回 `{"ok":true,"app":"mukong",…}`，UDP 8766 发现应答正确，helper 正常识别前台应用，界面截图见 `docs/screenshots/desktop/macos-packaged.png`；`codesign --verify --deep --strict` 通过 |
| 打包后的 Windows 目录/zip | 结构校验通过：`MuKong.exe`（PE32+ x86-64）、`resources/app` 只含运行必需文件、`mukong-helper.ps1` 带 UTF-8 BOM、zip 无 `__MACOSX` 垃圾；**未在 Windows 实机运行** |
| 安卓 `testDebugUnitTest` | **22 / 22 通过**（协议解析/地址/时间文本/状态外推 12 项 + 10 张界面渲染截图），逐张目检布局无裁切、无溢出 |
| 安卓真机 / 模拟器 | 本环境没有可用的模拟器或真机，`adb devices` 为空：**APK 未做真机安装与联调** |

---

## 已知限制

- **仅局域网、无安全设计**（按需求）：UDP 发现无鉴权，HTTP/WS 明文、ws 无配对，任何能访问 8765/8766 端口的设备都能发送指令；请只在可信家庭/办公 Wi-Fi 使用。
- **Windows 原生按键脚本未实机验证**；PowerShell 执行策略、杀毒软件拦截、UAC 提权播放器需按实际情况处理。
- **macOS 包为 arm64、ad-hoc 签名、未公证**；Intel Mac 需在 Intel 机器上以 `MUKONG_MAC_ARCH=x64` 重新打包（并准备对应的 Electron 运行时 zip 与 x64/intel 版 helper）。
- **安卓端未在真机/模拟器实测**：界面已用 Robolectric 原生渲染逐张目检，但 UDP 广播发现、OkHttp WebSocket、TTS 中文引擎、振动强度在不同厂商 ROM 上可能有差异（部分机型需在系统设置里允许「幕控」后台弹窗/自启动以保持连接）。
- CDP 精准控制依赖 Chrome 136+ 的 `--remote-debugging-port` 需配独立 `--user-data-dir`（工具已自动使用独立目录 `userData/controlled-browser`）；网页视频的「上一集/下一集」没有通用语义，会自动回退为媒体键。
- 手动地址暂不支持 IPv6 字面量（`[::1]:8765` 会被拒绝）；主机名与 IPv4 均支持。
- 语音播报使用系统 TTS 中文引擎；若设备未安装中文语音数据则只有触觉反馈。

---

## 发布产物与校验和（v1.0.0）

以下文件由 `scripts/package.js` 与 Gradle 生成到 `release/`（不入库），并同步上传到 [GitHub Releases v1.0.0](https://github.com/Z2549/mukong/releases/tag/v1.0.0)：

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| `release/android/mukong-android-1.0.0-release.apk` | 6.99 MB | `d1d0f691d870abdd73aa9651eb8b8536fb98e028bd3c31c3ef007dc5fb649b46` |
| `release/android/mukong-android-1.0.0-debug.apk` | 10.3 MB | `e762f564d23e65032c1c2e74b7e348f1a7359b3c2ede663d640df7f93c862dfc` |
| `release/desktop/MuKong-1.0.0-darwin-arm64.zip`（解压得 `MuKong.app`，253 MB） | 114.4 MB | `d487cf8977ff0f8a9bdc35ed524f74d241b935bb69930f3c57f0e17a1da28b77` |
| `release/desktop/MuKong-1.0.0-win32-x64.zip`（解压得 `MuKong-win32-x64/`，359 MB） | 151.9 MB | `c0bd4017eb39f64368437a71ee1888065679443fe838203bfb019f563a3a8839` |

`release/desktop/desktop-manifest.json` 记录了桌面端产物的平台、架构与大小；APK 版本 `1.0.0`（versionCode 1），桌面端 `1.0.0`，Electron `45.8.2`。

---

## 进阶环境变量与文档

- 桌面端：`MPV_IPC`（额外 mpv socket/管道）、`VLC_URL`（VLC 接口地址）、`MUKONG_BROWSER`（指定受控浏览器可执行文件）、`MUKONG_NAME`（发现时显示的电脑名）、`MUKONG_USER_DATA`（用户数据目录）。
- 协议细节（发现报文、握手、State/Ack 字段表、动作、保活与错误）见 [`docs/protocol.md`](docs/protocol.md)。
