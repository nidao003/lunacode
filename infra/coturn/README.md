# LunaCode coturn 部署模板

本目录仅包含可公开的部署模板，**不含任何真实密钥或私有域名**。

- DNS 必须使用灰云直连（DNS Only）指向公网 IP，禁止走 Cloudflare Tunnel 或 CDN。
- 同时监听 `3478`（UDP/TCP STUN/TURN）、`5349`（TCP TURNS）与 **`443`（TCP TURNS）**，保证跨境弱网与受限网络下可回落 TLS 中继。
- 默认使用 `use-auth-secret` 短时效 REST 临时凭证，禁止配置长期静态账号密码或开放匿名中继。
- 已封禁 RFC1918 / loopback / link-local / CGNAT / IPv6 ULA 段，防止 SSRF 与内网穿透。

快速启动：

```bash
cp .env.example .env
cp turnserver.conf.example turnserver.conf
# 编辑 turnserver.conf 中的 realm 与 static-auth-secret（使用 openssl rand -hex 32 生成）
docker compose up -d
```
