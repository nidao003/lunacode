# LunaCode Desk 运维、部署与排障手册

## 1. 部署 coturn（支持 443/TCP TURNS 跨境穿透）

模板位于 `infra/coturn/`。**不要**将 UDP/TURN 经过 Cloudflare Tunnel 或 CDN 代理，必须使用灰云 DNS（DNS Only）直接指向具备公网 IP 的服务器。

```bash
cd infra/coturn
cp .env.example .env
cp turnserver.conf.example turnserver.conf
# 生成强随机密钥（与 lunacode-connect 的 DESK_TURN_SECRET 保持一致）
openssl rand -hex 32
# 按实际域名与公网 IP 修改 .env 与 turnserver.conf，挂载 Let's Encrypt 证书后启动
docker compose up -d
```

必须放行的端口：

- `3478/udp`、`3478/tcp`：STUN / TURN
- `5349/tcp`：TURNS (TLS)
- `443/tcp`：TURNS (TLS) — 大陆宽带/蜂窝跨海弱网及公司防火墙下最稳定通道
- `49152-49251/udp`：relay 媒体端口段

## 2. 配置 `lunacode-connect`

在 `services/lunacode-connect/.env` 中追加：

```dotenv
DESK_TURN_URLS=stun:turn.example.com:3478,turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp,turns:turn.example.com:5349?transport=tcp
DESK_TURN_SECRET=<与 coturn static-auth-secret 相同>
DESK_TURN_REALM=turn.example.com
```

重启 `lunacode-connect` 后，使用管理员账号登录 `/admin`，切到「远程桌面（Desk）」标签页：

1. 开启全局总开关（默认关闭）；
2. 按需调整单设备并发（默认 1）、单账号并发（默认 3）、会话上限（默认 8 小时）、是否上报窗口标题。

## 3. 大陆 Mac mini 无头运行前提

不接物理显示器时，macOS `ScreenCaptureKit` 可能无有效显示输出或帧率极低（host 会上报 `HEADLESS_NO_DISPLAY`）。部署无头 Mac mini 时务必：

- 插入 4K HDMI 欺骗头（Dummy Plug）或配置系统认可的虚拟显示器；
- 关闭系统自动休眠（保持显示器可熄屏但主机不睡眠，且处于已登录桌面会话内）；
- 提醒：锁屏/登录窗口下普通进程无法采集，系统会上报 `DISPLAY_LOCKED`，此时通过独立 RustDesk 通道解锁或排障。

## 4. macOS TCC 权限与 LaunchAgent

`luna-desk-host` 固定 bundle/label 为 `com.nidao003.lunacode.deskhost`（定版后切勿修改，否则 TCC 授权会失效）：

- **屏幕录制**：用于 `ScreenCaptureKit` 整屏/单窗口采集。
- **辅助功能**：用于 `CGEvent` 键鼠注入、AX 树读取与输入框聚焦。

自检命令：

```bash
native/macos-desk-host/.build/debug/luna-desk-host --print-permissions
```

日志位置：`~/Library/Logs/LunaCodeDesk/desk-host.log`（仅记录脱敏状态与错误码，不记录凭证、画面、剪贴板或对话内容）。

配置文件位置：`<stateDir>/lunacode/desk-host.json`（与官方 `statev2.sqlite` 完全隔离）。

## 5. 付费 Apple Developer 账号开通后的切换步骤

开发期可用免费 Personal Team 本地签名与 Android FCM 验证；账号生效后执行：

1. **iOS APNs 与灵动岛**：在 Apple Developer 后台生成 `.p8` APNs Key，配置 `lunacode-connect` 的 `APNS_KEY_ID`、`APNS_TEAM_ID`、`APNS_BUNDLE_ID`、`APNS_PRIVATE_KEY_PATH`，并重新签名打包启用 `aps-environment` 的 iOS App。
2. **macOS 公证与稳定签名**：使用同一 Team 的 `Developer ID Application` 证书依次签 `WebRTC.xcframework`、`luna-desk-host` 与 `LunaCode.app`，开启 Hardened Runtime + `notarytool` 公证 + stapling；更新后自动复检 TCC 权限。

## 6. RustDesk 独立兜底演练清单

1. 临时停用 `luna-desk-host`（或关闭 `/admin` 中 Desk 全局开关）。
2. 从控制端用独立 RustDesk（自架 `hbbs`/`hbbr`）连接目标 Mac mini。
3. 确认画面可控、可打开终端查看 `~/Library/Logs/LunaCodeDesk/desk-host.log` 并拉起恢复服务。
4. 演练完成后记录结果，长期保持 RustDesk 独立于 LunaCode 进程之外运行。
