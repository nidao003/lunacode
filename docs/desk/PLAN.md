# LunaCode 原生 WebRTC 远程桌面与 AI 桌面应用接手 — V2 落地定稿 (`LUNA-046`)

> 上游基线：`0.1.18`（`384278a334`）｜ 台账编号：`LUNA-046` ｜ 分支：`lunacode`
> 本文档为工程师可执行 V2 定稿，修正了早期草案中与 macOS 物理限制、仓库真实结构、签名条件及移动端架构冲突的 6 处问题。

## 1. 目标与边界

- **远程桌面（通道 A）**：复用自建 `services/lunacode-connect` 账号 / OAuth2 / DPoP / 推送底盘，独立部署灰云 `coturn`（支持 3478 UDP/TCP、5349 TLS、**443 TCP TURNS**），提供跨网 P2P 优先、TURN 兜底的 macOS 被控桌面实时画面与全量键鼠/剪贴板双向能力。
- **AI 桌面应用远程接手**：覆盖**非 LunaCode CLI 托管的桌面端 AI 会话**（如 Antigravity 桌面版、Claude Desktop、Cursor、Codex 桌面端/CLI 及通用终端），支持窗口级画面捕获与切换、四态检测（运行中/提问/待审批/完成）推送直达、可编辑语音草稿、文本/图片/文件粘贴注入（默认不自动回车发送）、审批快捷卡（必须本人确认，代码与配置中**严禁存在自动批准开关**）。
- **明确不做**：
  - 不做对外多租户、访客分享、计费；
  - 不绕过锁屏/登录窗口与 TCC 权限（锁屏明示 `DISPLAY_LOCKED`，由独立外挂 RustDesk 兜底）；
  - 媒体流绝不走 `t3_relay` WebSocket 隧道；
  - 绝不修改上游 `statev2.sqlite` 表结构或官方枚举，绝不硬编码私人域名入库；
  - 绝不向公开仓复制任何非开源源码。

## 2. 参考来源与许可证边界

| 参考项目                            | 许可证                                  | 本方案使用边界                                                                                           |
| ----------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Alma (`yetone/alma`)                | MIT                                     | 借鉴接管/审批/通知/ICE restart 重连体验；代码独立实现                                                    |
| RemoteFerry (`pnatale/remoteferry`) | Apache-2.0                              | 借鉴自架信令 + TURN + `/admin` 管理面板职责划分；独立用 Node/Swift 实现                                  |
| Sharkode (`challmy/Sharkode`)       | Personal, Non-Commercial（非 OSI 开源） | **仅参考产品功能形态（100% 净室独立重写）**，严禁复制其任何源码或并入本仓库                              |
| coturn (`coturn/coturn`)            | BSD-3-Clause                            | 必用底座：STUN/TURN/TURNS 独立容器部署，REST 临时凭证                                                    |
| stasel/WebRTC (`stasel/WebRTC`)     | BSD-3-Clause                            | 锁版预编译 macOS WebRTC xcframework（见 `native/macos-desk-host/Package.swift`，版本锁定 **`159.0.0`**） |
| Apple ScreenCaptureKit              | Apple 系统框架                          | 必用底座：按屏 / 按窗口捕获与可选系统音频                                                                |

## 3. V2 关键架构修正（相对初稿的 6 项定版）

1. **台账与基线对齐**：登记为 `LUNA-046`（`LUNA-044`、`LUNA-045` 已占用），基线 `0.1.18`。
2. **挂接现有 `environments` 表**：`services/lunacode-connect/src/desk/store.ts` 全部增量表挂接 `environments(environment_id, user_id)`，复用既有 DPoP 认证、设备归属与在线态，不另造孤立 `device_id`。
3. **尊重 macOS 物理边界**：
   - `ScreenCaptureKit` 可在被遮挡或跨 Space 状态下捕获单窗口画面；窗口**最小化**时 WindowServer 可能停帧，协议显式携带 `isMinimized` 并在 UI 明示。
   - `CGEvent` 与 `Cmd+V` 依赖前台活跃焦点：执行点击、粘贴注入或审批快捷键前，host **必须显式激活并置前目标窗口**。
4. **复用 libwebrtc 内置 VideoToolbox 硬编**：不手写独立 VideoToolbox 编码器；直接将 `CVPixelBuffer` 零拷贝送入 `RTCVideoSource`，由 `RTCDefaultVideoEncoderFactory` 走硬编，按档位控制 `maxBitrate` / `maxFramerate`（流畅 720p/30/1.5Mbps、均衡 1080p/30/3Mbps、清晰 原生/60/8Mbps）。
5. **移动端 WebView 复用路线**：不在 Expo 58 / RN 0.88 中引入 `react-native-webrtc`（规避原生构建风险及 `apps/mobile-nitro` 迁移债）；移动端原生提供设备与 AI 窗口看板及深链入口，点击直达内嵌 WebView 复用同源 Web Desk Viewer（iOS `WKWebView` / Android `WebView` 原生支持 WebRTC H.264 硬解）。
6. **零外部依赖 connect + i18n 豁免目录**：`services/lunacode-connect` 保持 0 运行时依赖（复用 `tunnelProtocol.ts` 原生 WS 帧编解码与 `pushDispatcher.ts` APNs/FCM）；Web/Mobile 新增代码全部放在 `apps/{web,mobile}/src/lunacode/desk/`，直接享受 `vite.config.ts` 的 `*/lunacode/**` 豁免。

## 4. 模块落位

- `packages/shared/src/lunaDeskProtocol.ts`：共享协议 `desk/1` 常量、类型、SDP 白名单校验、文件名防穿越消毒、letterbox 坐标映射、`computeMultiDisplayBounds` 多屏联合外接框、`LDF1` 文件分片编解码、`LAU1` 音频 PCM 帧编解码、图文剪贴板信封、`view.geometry` / `agent.action_result` 反馈与 `desk-thumbs` 缩略图协议。
- `infra/coturn/`：coturn 部署模板（3478 UDP/TCP + 5349 TLS + **443 TCP TURNS** + 内网 peer 封禁 + REST 临时凭证）。
- `services/lunacode-connect/src/desk/`：`protocol.ts`、`turn.ts`、`store.ts`、`signaling.ts`、`routes.ts`、`adminDeskRoutes.ts`；并与 `pushDispatcher.ts`/`relayRoutes.ts` 打通灵动岛 Live Activity 聚合（遵守标题脱敏与设备/应用静音）。
- `native/macos-desk-host/`：SwiftPM 工程（`DeskHostCore` + `luna-desk-host` + `DeskHostTests`），锁定 `stasel/WebRTC` `159.0.0`，包含：
  - `FileTransferManager.swift`（64 KB 分片接收、`.part` 断点续传、`SHA-256` 校验与过期清理）；
  - `ScreenCapturer.swift` + `MultiDisplayCompositor.swift`（`ScreenCaptureKit` 单屏/单窗口/多屏拼合画布 + Metal `CIContext` 合成 + `view.geometry` 跨屏坐标 + 可热开关的 24 kHz 单声道 `desk-audio` 系统音频帧采集与静音门控，绕开 macOS `stasel/WebRTC` 不导出 `RTCAudioDevice` 的限制）；
  - `WindowThumbnailCapturer.swift`（仅在会话订阅时用 `SCScreenshotManager` 低频采集非最小化窗口 ≤48 KB JPEG 缩略图，走 `desk-thumbs` 加密 DataChannel 内存流直传，绝不落盘或上传服务端）；
  - `WindowRegistry.swift` / `AgentAppAdapter.swift` / `TakeoverInjector.swift`（针对 Electron `AXWebArea` 深度遍历与 `AXDescription` 读取校准、可选终端尾随匹配、输入框聚焦、AX 按钮直点优先于快捷键降级、800 ms 状态回读确认）；
  - `SignalingClient.swift`（20 s ping 与 30 s 指数退避自动重连，保持单调递增 `seq`）；
  - `ClipboardSync.swift`（1 s 轮询双向文本与 PNG 图片剪贴板同步）。
- `apps/desktop/src/lunacode/deskHostManager.ts` & `apps/desktop/scripts/build-desk-host.mjs` & `scripts/build-desktop-artifact.ts`：本地独立配置 `<stateDir>/lunacode/desk-host.json`、LaunchAgent 托管（含 `--terminal-log-tail`）、Unix socket IPC、以及 macOS DMG `Contents/Resources/desk-host/` 独立打包（`lipo -thin` 瘦身 `WebRTC.framework` 并清除构建机 `LC_RPATH`）。
- `apps/web/src/lunacode/desk/`：Web/Electron 完整 viewer（`desk-audio` Web Audio API 抖动缓冲播放、单指点击/长按右键/双指滚轮/捏合缩放手势、多显示器切换与真·多屏拼合画面+精准跨屏坐标、图文剪贴板横条、WS 30 s 自动重连）、AI 桌面窗口接手面板（默认缩略墙/列表切换并按需订阅 `desk-thumbs`、真实 `desk-file` 分片上传/粘贴截图/进度条/取消、AX 直点与回读结果提示、审批卡、可编辑语音草稿）、深链自动连接与 8 s 状态刷新、设置卡片。
- `apps/mobile/src/lunacode/desk/`：移动端列表、兼容 `t3code://desk/:env?` / `t3code://desk?env=&window=` 深链、纯内存 `window.__lunaMobileDeskToken` 同源 WebView 无感鉴权。

## 5. 里程碑与外部前置门禁

| 里程碑   | 内容                                                                                                                          | 本仓交付状态                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| M0       | V2 定稿、`desk/1` 协议、coturn 模板                                                                                           | 本仓完成                                                                              |
| M1       | `native/macos-desk-host` 完全体（含文件续传、系统音频、多屏拼合、实时缩略墙、AX 校准与回读、图文剪贴板、WS 重连）+ 13 项单测  | 本仓完成（本机 `swift test` 与独立 release 包验通；公证待付费账号）                   |
| M2/M3    | `lunacode-connect` desk 模块、WS 信令、TURN 临时凭证、`/admin` 面板、灵动岛 Live Activity 合并                                | 本仓完成（`test/connect.test.ts` + `test/desk.test.ts` 全通；公网 TURN 待服务器部署） |
| M4/M5    | Desktop IPC + macOS DMG `stageDeskHost` 打包 + Web/Electron viewer 完全体 + 接手面板                                          | 本仓完成（单测 + Chromium 浏览器测试 + `build-desk-host.mjs` 独立验证）               |
| M6/A1–A4 | Mobile 看板 + 深链 + 纯内存令牌 WebView 无感鉴权 + 6 大适配器（Codex/Claude Code/Claude Desktop/Antigravity/Cursor/Terminal） | 本仓完成（iOS APNs 远程推送/灵动岛真机验收待付费 Apple Developer 账号开通）           |
| M7/M8    | Developer ID 公证、大陆 Mac mini 无头欺骗头实测、RustDesk 兜底演练                                                            | 需外部环境/硬件/付费账号后完成（详见 `docs/desk/OPERATIONS.md`）                      |

## 6. 安全与隐私红线

- 全局默认关闭（`desk_global_enabled = "false"`），需 `/admin` 显式开启。
- 设备首次启用必须本机确认（`localConfirmed: true`）；预授权只免连接确认，**绝不免任务审批确认**。
- 审批操作**无自动批准开关**；文本/语音注入**默认不自动回车发送**。
- 审计只追加、不提供改删接口；严禁记录 TURN 凭证、画面、剪贴板、对话原文或文件内容。
- `desk_report_window_titles` 可在 `/admin` 关闭以只上报 `appId`。
