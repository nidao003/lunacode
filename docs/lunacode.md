# LunaCode Features & Fork Guide

<p>
  <strong>English</strong> · <a href="./lunacode.zh-CN.md">简体中文</a>
</p>

- **Version:** [LunaCode 1.4.0 release notes (English / 简体中文)](./releases/v1.4.0.md), based on upstream T3 Code v0.1.17.

> **Upstream attribution:** **LunaCode** ([`nidao003/lunacode`](https://github.com/nidao003/lunacode)) is an open-source fork of [**T3 Code (`pingdotgg/t3code`)**](https://github.com/pingdotgg/t3code) by T3 Tools Inc. (MIT License).

LunaCode preserves upstream T3 Code's multi-provider orchestration engine, remote architecture, and `~/.t3/userdata` database schema while adding privacy-by-default telemetry settings, a zero-dependency self-hosted Docker backend + `"t3_relay"` tunnel (`nidao008/lunacode-connect`), runtime backend server URL configuration, official-ToS-compliant quota/account tooling, cross-surface context & cache observability, explicit approval confirmation cards, read-only repo git history, LAN `.local` mDNS pairing, Antigravity media/session hardening, and a declarative `*.flow.json` visual DAG workflow studio across Web/Desktop and Mobile.

---

## 1. Branch Model & Coexistence with Official T3 Code (`LUNA-001`, `LUNA-002`)

- **Branch topology:**
  - `main`: Read-only automated mirror of `upstream/main` (synced by GitHub Actions). Do not commit custom work to `main`.
  - `lunacode`: Primary development and release branch for all LunaCode features and adaptations.
  - Upstream merges follow the SOP in [`AGENTS.fork.md`](../AGENTS.fork.md#2-定期合并上游标准流程upstream-merge-sop).
- **Side-by-side macOS installation:**
  - Builds with bundle ID `com.nidao003.lunacode` (mobile: `com.nidao003.lunacode.mobile`), isolated Electron `userData` (`lunacode-v2`), Chang'e moon-themed icons (`assets/lunacode/`), and `electron-updater` pointed to `nidao003/lunacode` (`LUNA-019`).
  - Both Official `T3 Code (Beta).app` and `LunaCode.app` share `~/.t3/userdata` safely. If the official app holds the home directory lock on launch, LunaCode detects it and offers a guided prompt to close the official app cleanly before starting.

---

## 2. Privacy & Telemetry Defaults (`LUNA-012`)

Unlike upstream T3 Code, LunaCode ships with external telemetry and crash reporting **off by default**:

- **Server product analytics:** Disabled by default in [`AnalyticsService.ts`](../apps/server/src/telemetry/AnalyticsService.ts) (`T3CODE_TELEMETRY_ENABLED=false`). Set `T3CODE_TELEMETRY_ENABLED=true` explicitly to opt back in.
- **Mobile crash reporting:** `expo-observe` relay crash reporting is disabled in [`observe.ts`](../apps/mobile/src/features/observability/observe.ts).
- **Mobile OTLP tracing:** Default upstream Axiom tracing is disabled in [`tracing.ts`](../apps/mobile/src/features/observability/tracing.ts) unless you explicitly configure `EXPO_PUBLIC_OTLP_TRACES_TOKEN`.
- **Upstream agent feedback disabled & hidden:** Upstream `agentFeedback` defaults to `"off"` in [`settings.ts`](../packages/contracts/src/settings.ts), advertises `capabilities.agentFeedback = false` in [`ServerEnvironment.ts`](../apps/server/src/environment/ServerEnvironment.ts) so the setting is hidden across Desktop, Web, and Mobile, and suppresses both runtime prompt injection ([`ProviderSessionManager.ts`](../apps/server/src/orchestration-v2/ProviderSessionManager.ts)) and the `t3_feedback` MCP tool ([`McpHttpServer.ts`](../apps/server/src/mcp/McpHttpServer.ts)).

---

## 3. Self-Hosted Backend (`lunacode-connect`) & Remote Access (`LUNA-017`)

Upstream T3 Code couples cloud login and remote relays to Clerk (`clerk.t3.codes`) and Cloudflare Workers/Zero Trust. LunaCode replaces that dependency with an open-source, self-hostable container:

- **All-in-one Docker backend (`services/lunacode-connect/`):** Zero external npm dependencies (`Node 22` + `node:sqlite`), published multi-arch on Docker Hub as [`nidao008/lunacode-connect`](https://hub.docker.com/r/nidao008/lunacode-connect) (`linux/amd64` + `linux/arm64`). Includes:
  - Email/password authentication + cookie/Bearer sessions + EdDSA (Ed25519) JWT & JWKS
  - OAuth2 PKCE + `/connect` portal + Device Code flows for CLI
  - Relay v1 control plane (`DPoP`, link challenges, `t3_relay` tunnel hub)
  - Webhook relay (`/v1/hooks/...`) with 24h offline hold & auto-replay queue
  - Agent Awareness & native push dispatcher (APNs HTTP/2 + iOS Live Activities, Android FCM HTTP v1, Expo Push fallback)
  - Optional bundled Web SPA (`WEB_DIST_DIR=/app/web-dist`) and live `/admin` super-admin console (quotas, permissions, allowlist, device/session management)
- **Single-domain & Wildcard tunnel routing:** Works on standard or custom HTTPS ports (e.g. `:8443`) using either `/t/<slug>/` path prefix routing (one domain + one cert) or wildcard subdomain routing (`env-<16hex>.example.com:port`, unlocking Guest Links, MCP OAuth, and PeerLinks).
- **Zero hardcoded private domains & Runtime URL Switcher:**
  - Public builds emit `LUNACODE_SELF_HOSTED_AUTH=1` with **no pre-baked private domain**.
  - Desktop, Web, and Mobile provide a built-in server URL configuration card (in the Sign In dialog, Account dialog, Web Settings → Labs → LunaCode, and Mobile Settings → Server/Account) persisted across launches. Switching URLs clears stale sessions cleanly and updates Electron's dynamic `Origin`/CORS whitelist via IPC (`luna:set-auth-url`).
- **Automatic LAN switchback:** Clients use `t3_relay` HTTPS/WSS when remote and automatically switch back to direct LAN IP or `.local` mDNS endpoints (`ROUTE_KIND_RANK.lan = 1 < relay = 5`) on Desktop and Mobile upon returning to the local network.
- See [`../services/lunacode-connect/README.md`](../services/lunacode-connect/README.md) for deployment & image build commands and [`./lunacode-connect-plan.md`](./lunacode-connect-plan.md) for full protocol architecture.

---

## 4. Web & Mobile Productivity & UX Additions

Core algorithms live in `packages/client-runtime/src/lunacode/` and render natively across Web/Desktop (`apps/web/src/lunacode/`) and iOS/Android (`apps/mobile/src/lunacode/`).

### Context Telemetry Bar, Turn Speed & Context Inspector (`LUNA-003`, `LUNA-004`)

- **Zero extra LLM calls:** Computed strictly from local turn usage metadata.
- **Footer bar:** Shows live context window usage, warning threshold marker, prompt cache hit rate, cache TTL countdown, and average output speed (`tok/s`).
- **Context & Cache Inspector:** Interactive modal showing thresholds, cache attribution, API-equivalent cost estimate, per-turn latency/speed, and context composition.

### Structured `/compact`, Auto-Compaction & Deterministic Handoff (`LUNA-005`, `LUNA-032`)

- **Structured `/compact` templates (opt-in, off by default):** Appends structured formatting rules when enabled without altering upstream behavior by default.
- **Multi-provider turn-boundary auto-compaction (`LUNA-032`, opt-in, off by default):** Supports every provider declaring `/compact`, with global defaults + per-CLI driver overrides (`driverOverrides`), dual `% + K tokens` thresholds, minimum reduction & consecutive-count circuit breakers, and zero-LLM structured new-thread handoff when context fatigue is detected. This is LunaCode's only automatic compaction policy; the upstream background and idle compaction workers stay dormant.
- **Deterministic handoff:** Generates a structured summary draft from local state into a new thread without hidden LLM calls.

### Approval Confirmation Card & Read-Only Git History (`LUNA-018`, `LUNA-016`)

- **Composer approval confirmation card (`LUNA-018`):** Restores a single prominent approval banner directly above the composer input with expanded localized Allow / Allow for Session / Deny / Cancel controls while suppressing duplicate timeline cards when the composer owns approval.
- **Read-only repository Git history (`LUNA-016`):** Paginated commit history across repository refs plus commit detail inspection on Web DiffPanel and Mobile GitOverview (`ReviewService` cwd-scoped read-only queries, zero write operations).

### LAN `.local` mDNS Discovery & Custom Domain Pairing (`LUNA-010`)

- Enabling **Network access** on macOS Desktop automatically reads `LocalHostName` and advertises `http://<host>.local:<port>/`.
- **Settings → Sharing & access** lets you switch pairing URLs and QR codes between LAN IP, `.local` hostname, and any custom LAN domain without restarting the server.

### Terminal Output Noise Reduction (`rtk`) (`LUNA-007`)

- Opt-in helper in Desktop Settings that checks for local [`rtk`](https://github.com/rtk-ai/rtk) and native Claude Code hooks without mutating tool output silently.

### Visual Workflow Studio (`*.flow.json`) (`LUNA-020`)

- **Coexists with upstream `.ts` / `.js` workflows:** Adds declarative `*.flow.json` (`FlowSpec` v1) execution alongside upstream programmatic workflows, supporting parallel fan-out/fan-in DAG stages, bounded `isLoop` + `maxHops` human approval circuit breakers, zero-token `precheck` gate scripts, `<untrusted_event_data>` isolation, and same-project concurrent `root` write conflict validation.
- **8 curated templates (6 auto-seeded on first run):** Auto-seeds 6 `manual` templates once per installation via `.lunacode-flow-presets.json` (`bug-repro-fix`, `pr-dual-review`, `ci-doctor-autofix`, `docs-drift-sync`, `release-notes-prep`, `daily-repo-standup`), plus on-demand `issue-triage` and `feature-plan-ship`.
- **Cross-surface orchestration & MCP:** Exposes the `workflows.start` RPC and in-thread `t3_flow_*` MCP tools (supporting versioned `vN+1` flows), paired with an interactive Web/Desktop DAG canvas + live run viewer and a Mobile vertical stage studio.

### Cross-Surface Orchestration, Squads, Kanban, Discussions & Analytics (`LUNA-022`–`LUNA-034`)

- **Quota-aware delegation, Antumi UX & unified Subagents panel (`LUNA-022`, `LUNA-023`, `LUNA-024`):** Uses local cached `usageLimits` to guard `orchestrator_capabilities` / delegation against exhausted instances, adds a hover send-mode card (`LunaComposerSendCard`), collapsible work rails, live subagent fan-out graphs (`LunaDelegationFanoutCard`), and embeds locate/follow-up/quick-delegate controls directly into upstream's `ThreadSubagentsPanel`.
- **Overview, Agent Squads, Kanban & Read-Only Roundtable (`LUNA-025`, `LUNA-026`, `LUNA-028`, `LUNA-029`):** Adds top-level `/overview`, static `.md` agent profiles and Squads in `/agents`, dependency-guarded `/tasks` Kanban (`<stateDir>/lunacode/tasks/`), and strictly read-only multi-agent `/discussions` (`luna-disc:*`) without modifying `statev2.sqlite`.
- **Usage Bento, 53w Heatmap & Account/Project Scoping (`LUNA-027`, `LUNA-034`):** Dual SVG Donut charts, 53-week 3-mode token activity heatmap, per-provider Bento cards, plus account (`instanceIds`) and project/worktree usage filtering and per-project cost breakdown across Web and Mobile.
- **Live Permission Sync & Platform Hardening (`LUNA-030`, `LUNA-031`, `LUNA-033`):** Syncs runtime permission mode updates immediately mid-turn and on steer (`LUNA-031`), resolves native `*64.exe` launchers for Windows JetBrains IDEs (`LUNA-030`), and adds Windows 11 WCO titlebar insets plus active-model sub-provider grouping (`LUNA-033`).

### End-to-End Token Cost Governance (`LUNA-035`–`LUNA-039`)

- **Claude ToolSearch, Subagent 5m Cache & Isolated TextGeneration (`LUNA-035`):** Forces Claude ToolSearch (`ENABLE_TOOL_SEARCH=true`, `auto:5`) and `5m` subagent/discussion prompt-cache TTL; keeps auxiliary `--setting-sources ""` calls isolated while safely preserving user `env`/auth settings (`ANTHROPIC_BASE_URL`, `apiKeyHelper`, proxy) and stripping hooks/permissions/thinking on lightweight tasks.
- **Zero-LLM Default Naming, Delta Discussions & Capability Pruning (`LUNA-036`–`LUNA-038`):** Defaults prompt suggestions to off (`false`) and thread/worktree naming to deterministic zero-LLM heuristics; delivers `/discussions` delta transcripts with `tracksTranscript` cursor guards; prunes inactive capability tools and parent-only orchestration tools from delegated subagents (with `< 1.5 KB` slim instructions and cache-safe proxy MCP for Copilot/Codex).
- **Standalone Governance Center, Cost/Cache Inspector & Anti-Spin Guard (`LUNA-039`):** Persists `<stateDir>/lunacode/token-policy.json` (`lunaTokenPolicy.get/update` WS RPC, zero fields added to upstream `settings.ts`) with `eco` / `balanced` / `upstream` presets and per-operation model overrides across Web and Mobile; adds `5m`/`1h` cache write cost breakdown and `wakeOnComplete` / caller-scoped spin-wait warnings (`t3_thread_launch` / `t3_thread_wait`).

### Chat Navigation, Image Annotation, CoW Worktrees & Micro-UX (`LUNA-040`–`LUNA-043`)

- **Chat History Navigator (`LUNA-040`):** Adds a searchable user-prompt index popover and floating one-click return pill alongside upstream `TimelineMinimap`.
- **Chat Image Annotation (`LUNA-041`):** Lazy-loaded modal triggered from the composer attachment strip with numbered pins, rectangle boxes, offscreen `<canvas>` PNG compositing, and structured `[图片标注]` prompt notes.
- **CoW Worktree Hydration & Cleanup Space Summary (`LUNA-042`):** Complements upstream `CheckoutCloner` with optional `.t3/worktree-include` fail-fast CoW (`cp -c -R` / `cp --reflink=always -R`) hydration for untracked dependencies and bounded directory byte measurement logging reclaimed space on worktree removal.
- **Micro-UX Pack & Startup Chunk Guard (`LUNA-043`):** Adds one-step `/plan <prompt>` switch-and-send, a Codex OAuth copy-link button, a read-only local storage disk breakdown card (`WS_METHODS.lunaStorageStats`), and `React.lazy` boundaries on heavy non-first-paint `lunacode/` dialogs and views (keeping startup eager chunks at 20/24).

---

## 5. Multi-Account Setup, Quotas & Compliance (`LUNA-006`, `LUNA-008`, `LUNA-009`, `LUNA-011`, `LUNA-013`)

- **Strict official CLI/ACP compliance (`LUNA-011`):** Zero MITM proxying, zero Keyring/OAuth scraping, zero hardcoded OAuth secrets, zero UA spoofing, and zero background `TextGeneration` calls on personal subscriptions.
- **Isolated account helper & per-account quota cards (`LUNA-006`):** Guides creation of isolated config homes (manual switching only, never auto-rotates) and displays per-account quota windows, upstream tier badges, and sibling comparisons.
- **Kimi Code quota integration (`LUNA-009`):** Reads `{KIMI_CODE_HOME:-~/.kimi-code}/credentials/kimi-code.json` (`/me` & `/usages`) with POSIX file locking, Windows read-only protection, a 5-minute TTL cache, and `turn.agent_busy` steering/retry guards.
- **Antigravity quota & session recovery (`LUNA-011`, `LUNA-013`):** Refreshes quotas via isolated `agy usage --json` only when `usageAccess` permission is granted (5-min cooldown + offline cache). Validates image/audio attachments before sending (rejecting empty files and Apple `CgBI` PNGs) and recovers automatically from `INVALID_MEDIA_INPUT` errors on the next turn.
- **OpenViking memory (`LUNA-008`, retired):** Handled exclusively by each agent CLI's native OpenViking plugin configured in `~/.openviking/ovcli.conf` to avoid duplicate injection or mismatched search thresholds.

---

## 6. Building Locally

```bash
# Install dependencies (from the lunacode branch)
vp i

# Start server + web dev environment
vp run dev

# Build locally signed macOS arm64 DMG
bash .claude/skills/lunacode-mac-dmg/scripts/build-signed-dmg.sh

# Build multi-arch lunacode-connect Docker image
bash services/lunacode-connect/scripts/build-image.sh --load
```

For mobile builds (iOS & Android), see [`apps/mobile/README.md`](../apps/mobile/README.md) and [`docs/operations/00_development.md`](./operations/00_development.md).

---

## 7. Feedback & Community

- **GitHub Issues:** [`nidao003/lunacode/issues`](https://github.com/nidao003/lunacode/issues)
- **Telegram:** [`@NIDAO003`](https://t.me/NIDAO003)
- **WeChat:** Scan the QR code below to add friend (`夭夭`)

<table>
  <tr>
    <th align="center">WeChat (夭夭)</th>
    <th align="center">Telegram (@NIDAO003)</th>
  </tr>
  <tr>
    <td align="center"><img src="./assets/feedback-wechat-qr.png" width="220" alt="WeChat QR code for 夭夭" /></td>
    <td align="center"><img src="./assets/feedback-telegram-qr.jpg" width="220" alt="Telegram QR code for @NIDAO003" /></td>
  </tr>
</table>
