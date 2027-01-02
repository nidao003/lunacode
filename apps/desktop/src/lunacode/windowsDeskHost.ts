// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-fetch -- Imperative Electron/Win32 native child-process & IPC host controller outside Effect fibers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import {
  decodeDeskFileChunk,
  DESK_DATA_CHANNELS,
  DESK_LIMITS,
  DESK_PROTOCOL_VERSION,
  parseDeskClipboardPayload,
  sanitizeDeskFileName,
  type DeskQualityPreset,
  type DeskViewMode,
} from "@t3tools/shared/lunaDeskProtocol";
import * as Electron from "electron";

interface WinHelperDisplay {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly isPrimary: boolean;
}

interface WinHelperWindow {
  readonly windowId: string;
  readonly appId: string;
  readonly appName: string;
  readonly exeName?: string;
  readonly windowTitle: string;
  readonly isAgent: boolean;
  readonly isMinimized: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly state: string;
  readonly confidence: string;
  readonly reason?: string;
}

interface WinHelperResponse {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly message?: string;
  readonly displays?: ReadonlyArray<WinHelperDisplay>;
  readonly windows?: ReadonlyArray<WinHelperWindow>;
}

interface WinDeskConnectConfig {
  readonly connectUrl: string;
  readonly environmentId: string;
  readonly bearerToken: string;
}

interface WinDeskHostRuntimeConfig {
  readonly enabled: boolean;
  readonly preauthorized: boolean;
  readonly launchAgentEnabled: boolean;
  readonly terminalLogTailEnabled: boolean;
}

interface CaptureGeometry {
  readonly mode: DeskViewMode;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly displayCount: number;
}

interface ActiveFileTransfer {
  readonly transferId: string;
  readonly windowId: string;
  readonly kind: "image" | "file";
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly totalChunks: number;
  readonly chunks: Map<number, Uint8Array>;
}

export interface WinDeskHostStatusSnapshot {
  readonly running: boolean;
  readonly connectConfigured: boolean;
  readonly state: string;
  readonly reasonCode: string | null;
  readonly displayCount: number;
  readonly binaryPath: string | null;
}

// Self-contained hidden Chromium page (loaded via file:// for secure WebRTC + desktopCapturer context).
const WIN_DESK_HOST_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>LunaCode Windows Desk Host</title></head>
<body>
<script>
(() => {
  const bridge = window.lunaWinDeskHostBridge;
  if (!bridge) return;

  const CHANNELS = ${JSON.stringify(DESK_DATA_CHANNELS)};
  const PROTOCOL = ${JSON.stringify(DESK_PROTOCOL_VERSION)};
  let ws = null;
  let pc = null;
  let localStream = null;
  let videoSender = null;
  let sessionId = null;
  let seq = 0;
  let pingTimer = null;
  let remoteDescReady = false;
  let pendingIce = [];
  let signalQueue = Promise.resolve();
  const dcs = new Map();

  function qualityConstraints(preset) {
    if (preset === "smooth") return { maxWidth: 1280, maxHeight: 720, maxFrameRate: 30, maxBitrate: 2_500_000 };
    if (preset === "crisp") return { maxWidth: 2560, maxHeight: 1440, maxFrameRate: 30, maxBitrate: 8_000_000 };
    return { maxWidth: 1920, maxHeight: 1080, maxFrameRate: 30, maxBitrate: 4_500_000 };
  }

  function sendSignal(type, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !sessionId) return;
    seq += 1;
    ws.send(JSON.stringify({
      v: PROTOCOL,
      type,
      session_id: sessionId,
      seq,
      ts: Date.now(),
      payload: payload || {},
    }));
  }

  async function captureSource(sourceId, preset) {
    const q = qualityConstraints(preset);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: "desktop",
          chromeMediaSourceId: sourceId,
          maxWidth: q.maxWidth,
          maxHeight: q.maxHeight,
          maxFrameRate: q.maxFrameRate,
        },
      },
    });
    return stream;
  }

  function preferH264(transceiver) {
    try {
      if (!transceiver || typeof transceiver.setCodecPreferences !== "function") return;
      const caps = RTCRtpSender.getCapabilities("video");
      if (!caps || !Array.isArray(caps.codecs)) return;
      const h264 = caps.codecs.filter((c) => String(c.mimeType || "").toLowerCase() === "video/h264");
      const rest = caps.codecs.filter((c) => String(c.mimeType || "").toLowerCase() !== "video/h264");
      if (h264.length > 0) transceiver.setCodecPreferences([...h264, ...rest]);
    } catch {}
  }

  function bindChannel(dc) {
    dcs.set(dc.label, dc);
    if (dc.label === CHANNELS.file) {
      dc.binaryType = "arraybuffer";
    }
    dc.onmessage = (event) => {
      if (dc.label === CHANNELS.control && typeof event.data === "string") {
        bridge.notifyControlMessage(event.data);
      } else if (dc.label === CHANNELS.clipboard && typeof event.data === "string") {
        bridge.notifyClipboardMessage(event.data);
      } else if (dc.label === CHANNELS.file) {
        if (typeof event.data === "string") {
          bridge.notifyFileMessage({ isBinary: false, text: event.data });
        } else if (event.data instanceof ArrayBuffer) {
          bridge.notifyFileMessage({ isBinary: true, bytes: new Uint8Array(event.data) });
        }
      }
    };
    dc.onopen = () => {
      if (dc.label === CHANNELS.control) {
        bridge.notifyState("channel-open");
      }
    };
  }

  function cleanup() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    for (const dc of dcs.values()) { try { dc.close(); } catch {} }
    dcs.clear();
    if (pc) { try { pc.close(); } catch {} pc = null; }
    videoSender = null;
    if (localStream) {
      for (const t of localStream.getTracks()) { try { t.stop(); } catch {} }
      localStream = null;
    }
    if (ws) {
      const old = ws;
      ws = null;
      try { old.close(); } catch {}
    }
    sessionId = null;
    seq = 0;
    remoteDescReady = false;
    pendingIce = [];
    signalQueue = Promise.resolve();
  }

  async function flushPendingIce() {
    if (!pc || !remoteDescReady || pendingIce.length === 0) return;
    const queued = pendingIce;
    pendingIce = [];
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        bridge.notifyState("warn", "ice_add_failed:" + String(err && err.message || err));
      }
    }
  }

  async function startSession(payload) {
    cleanup();
    sessionId = payload.sessionId;
    bridge.notifyState("connecting");

    try {
      localStream = await captureSource(payload.sourceId, payload.quality);
      bridge.notifyState("info", "capture_ready:" + payload.sourceId);
    } catch (err) {
      bridge.notifyState("error", "capture_failed:" + String(err && err.message || err));
      bridge.notifySessionClosed("capture_failed");
      return;
    }

    pc = new RTCPeerConnection({ iceServers: payload.iceServers || [] });
    const videoTrack = localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        bridge.notifyState("track-ended");
      };
      videoSender = pc.addTrack(videoTrack, localStream);
      const trans = pc.getTransceivers().find((t) => t.sender === videoSender);
      preferH264(trans);
    }

    pc.ondatachannel = (event) => bindChannel(event.channel);
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal("ice.candidate", {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
        });
      }
    };
    pc.oniceconnectionstatechange = () => {
      const st = pc && pc.iceConnectionState;
      bridge.notifyState("info", "ice_state:" + String(st));
      if (st === "connected" || st === "completed") {
        bridge.notifyState("live");
        sendSignal("state.update", { sessionState: "live" });
      } else if (st === "failed" || st === "closed") {
        bridge.notifySessionClosed("ice_" + st);
      }
    };

    ws = new WebSocket(payload.signalWsUrl);
    ws.onopen = () => {
      bridge.notifyState("info", "ws_open");
      pingTimer = setInterval(() => sendSignal("ping", {}), 20000);
    };
    ws.onerror = () => {
      bridge.notifyState("warn", "ws_error");
    };
    ws.onmessage = (event) => {
      const raw = String(event.data);
      signalQueue = signalQueue.then(async () => {
        if (!pc) return;
        try {
          const msg = JSON.parse(raw);
          if (!msg || !msg.type) return;
          if ((msg.type === "sdp.offer" || msg.type === "ice.restart") && msg.payload && typeof msg.payload.sdp === "string") {
            bridge.notifyState("info", "rx_" + msg.type);
            remoteDescReady = false;
            await pc.setRemoteDescription({ type: "offer", sdp: msg.payload.sdp });
            remoteDescReady = true;
            for (const t of pc.getTransceivers()) {
              if (t.sender && t.sender.track && t.sender.track.kind === "video") {
                preferH264(t);
              }
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendSignal("sdp.answer", { sdp: answer.sdp || "" });
            bridge.notifyState("info", "tx_sdp_answer");
            await flushPendingIce();
          } else if (msg.type === "ice.candidate" && msg.payload && typeof msg.payload.candidate === "string") {
            const candidateInit = {
              candidate: msg.payload.candidate,
              sdpMid: typeof msg.payload.sdpMid === "string" ? msg.payload.sdpMid : null,
              sdpMLineIndex: typeof msg.payload.sdpMLineIndex === "number" ? msg.payload.sdpMLineIndex : null,
            };
            if (!remoteDescReady) {
              pendingIce.push(candidateInit);
            } else {
              await pc.addIceCandidate(candidateInit);
            }
          } else if (msg.type === "session.close" || msg.type === "session.rejected" || msg.type === "session.expired") {
            const reason = msg.type;
            cleanup();
            bridge.notifySessionClosed(reason);
          }
        } catch (err) {
          bridge.notifyState("warn", "signal_err:" + String(err && err.message || err));
        }
      });
    };
    ws.onclose = () => {
      if (sessionId) {
        cleanup();
        bridge.notifySessionClosed("ws_closed");
      }
    };
  }

  async function switchSource(payload) {
    if (!pc || !videoSender) return;
    try {
      const nextStream = await captureSource(payload.sourceId, payload.quality);
      const nextTrack = nextStream.getVideoTracks()[0];
      if (!nextTrack) return;
      nextTrack.onended = () => bridge.notifyState("track-ended");
      await videoSender.replaceTrack(nextTrack);
      const old = localStream;
      localStream = nextStream;
      if (old) {
        for (const t of old.getTracks()) { try { t.stop(); } catch {} }
      }
      const ctrl = dcs.get(CHANNELS.control);
      if (ctrl && ctrl.readyState === "open" && payload.geometry) {
        ctrl.send(JSON.stringify({ type: "view.geometry", ...payload.geometry }));
      }
    } catch (err) {
      bridge.notifyState("warn", "switch_failed:" + String(err && err.message || err));
    }
  }

  bridge.onSessionStart((payload) => { void startSession(payload); });
  bridge.onSessionStop(() => cleanup());
  bridge.onSwitchSource((payload) => { void switchSource(payload); });
  bridge.onSendControlJson((json) => {
    const dc = dcs.get(CHANNELS.control);
    if (dc && dc.readyState === "open") dc.send(json);
  });
  bridge.onSendClipboardJson((json) => {
    const dc = dcs.get(CHANNELS.clipboard);
    if (dc && dc.readyState === "open") dc.send(json);
  });
  bridge.onSendFileJson((json) => {
    const dc = dcs.get(CHANNELS.file);
    if (dc && dc.readyState === "open") dc.send(json);
  });
  bridge.onSendThumbnailJson((json) => {
    const dc = dcs.get(CHANNELS.thumbs);
    if (dc && dc.readyState === "open") dc.send(json);
  });
  bridge.notifyReady();
})();
</script>
</body>
</html>`;

export function findWinDeskHelperBinary(): string | null {
  const resourcesPath = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const candidates = [
    resourcesPath ? NodePath.join(resourcesPath, "desk-host", "luna-desk-win-helper.exe") : "",
    NodePath.resolve(
      process.cwd(),
      "apps/desktop/prod-resources/desk-host/luna-desk-win-helper.exe",
    ),
    NodePath.resolve(process.cwd(), "native/windows-desk-helper/luna-desk-win-helper.exe"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.R_OK);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

class WinDeskHelperClient {
  private child: NodeChildProcess.ChildProcess | null = null;
  private seq = 0;
  private readonly pending = new Map<
    string,
    {
      readonly resolve: (value: WinHelperResponse) => void;
      readonly timer: NodeJS.Timeout;
    }
  >();

  private readonly binaryPath: string;

  constructor(binaryPath: string) {
    this.binaryPath = binaryPath;
  }

  private ensureStarted(): void {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return;
    }
    const child = NodeChildProcess.spawn(this.binaryPath, [], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    this.child = child;
    if (child.stdout) {
      const rl = NodeReadline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        try {
          const resp = JSON.parse(line) as WinHelperResponse;
          const entry = this.pending.get(resp.id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(resp.id);
            entry.resolve(resp);
          }
        } catch {
          // ignore malformed helper line
        }
      });
    }
    child.once("exit", () => {
      this.child = null;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.resolve({ id, ok: false, error: "helper_exited" });
      }
      this.pending.clear();
    });
  }

  request(payload: Record<string, unknown>, timeoutMs = 3_000): Promise<WinHelperResponse> {
    this.ensureStarted();
    const child = this.child;
    if (!child || !child.stdin || child.stdin.destroyed) {
      return Promise.resolve({ id: "0", ok: false, error: "helper_unavailable" });
    }
    this.seq += 1;
    const id = String(this.seq);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, error: "helper_timeout" });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      child.stdin?.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  }

  stop(): void {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // ignore kill race
      }
      this.child = null;
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({ id, ok: false, error: "helper_stopped" });
    }
    this.pending.clear();
  }
}

export class WindowsDeskHostController {
  private helper: WinDeskHelperClient | null = null;
  private hostWindow: Electron.BrowserWindow | null = null;
  private hostWindowReady = false;
  private ipcInstalled = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private clipboardTimer: NodeJS.Timeout | null = null;
  private thumbsTimer: NodeJS.Timeout | null = null;

  private config: WinDeskHostRuntimeConfig = {
    enabled: false,
    preauthorized: false,
    launchAgentEnabled: false,
    terminalLogTailEnabled: false,
  };
  private connect: WinDeskConnectConfig | null = null;
  private state: string = "disabled";
  private activeSessionId: string | null = null;
  private joiningSessionId: string | null = null;
  private quality: DeskQualityPreset = "balanced";
  private lastDisplays: ReadonlyArray<WinHelperDisplay> = [];
  private lastWindows: ReadonlyArray<WinHelperWindow> = [];
  private lastGeometry: CaptureGeometry = {
    mode: "display",
    logicalWidth: 1920,
    logicalHeight: 1080,
    originX: 0,
    originY: 0,
    displayCount: 1,
  };
  private lastClipboardText = "";
  private readonly promptedSessionIds = new Set<string>();
  private readonly transfers = new Map<string, ActiveFileTransfer>();

  private readonly stateDir: string;
  private readonly logPath: string;

  constructor(stateDir: string, logPath: string) {
    this.stateDir = stateDir;
    this.logPath = logPath;
  }

  private appendLog(level: string, event: string, meta?: Record<string, string>): void {
    const pairs = meta
      ? ` ${Object.entries(meta)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ")}`
      : "";
    const line = `[${new Date().toISOString()}] [${level}] ${event}${pairs}\n`;
    void NodeFSP.mkdir(NodePath.dirname(this.logPath), { recursive: true })
      .then(() => NodeFSP.appendFile(this.logPath, line, "utf8"))
      .catch(() => undefined);
  }

  private ensureHelper(): WinDeskHelperClient | null {
    const bin = findWinDeskHelperBinary();
    if (!bin) return null;
    if (!this.helper) {
      this.helper = new WinDeskHelperClient(bin);
    }
    return this.helper;
  }

  getStatus(): WinDeskHostStatusSnapshot {
    const bin = findWinDeskHelperBinary();
    const running = Boolean(this.config.enabled && this.heartbeatTimer !== null && bin !== null);
    return {
      running,
      connectConfigured: Boolean(this.connect),
      state: this.config.enabled ? (running ? this.state : "idle") : "disabled",
      reasonCode: !this.config.enabled ? "DESK_DISABLED" : bin === null ? "HOST_OFFLINE" : null,
      displayCount: this.lastDisplays.length || Electron.screen.getAllDisplays().length,
      binaryPath: bin,
    };
  }

  async applyConfig(next: WinDeskHostRuntimeConfig): Promise<void> {
    this.config = next;
    try {
      Electron.app.setLoginItemSettings({ openAtLogin: next.launchAgentEnabled });
    } catch {
      // ignore login item failure in dev mode
    }
    if (!next.enabled) {
      this.stopSession("disabled_by_user");
      this.stopHeartbeat();
      this.helper?.stop();
      this.helper = null;
      this.state = "disabled";
      this.appendLog("INFO", "win_desk_disabled");
      return;
    }
    this.ensureHelper();
    this.state = this.activeSessionId ? "live" : "idle";
    await this.refreshHardwareSnapshot();
    if (this.connect) {
      this.startHeartbeat();
    }
    this.appendLog("INFO", "win_desk_enabled");
  }

  async syncConnect(payload: WinDeskConnectConfig): Promise<boolean> {
    this.connect = payload;
    if (!this.config.enabled) {
      return false;
    }
    this.ensureHelper();
    this.startHeartbeat();
    await this.tickHeartbeat();
    return true;
  }

  async restart(): Promise<void> {
    this.stopSession("restarted");
    this.stopHeartbeat();
    this.helper?.stop();
    this.helper = null;
    if (this.config.enabled) {
      this.ensureHelper();
      this.state = "idle";
      await this.refreshHardwareSnapshot();
      if (this.connect) {
        this.startHeartbeat();
        await this.tickHeartbeat();
      }
    }
    this.appendLog("INFO", "win_desk_restarted");
  }

  private async refreshHardwareSnapshot(): Promise<void> {
    const helper = this.ensureHelper();
    if (!helper) return;
    const [dispRes, winRes] = await Promise.all([
      helper.request({ cmd: "displays.list" }),
      helper.request({ cmd: "windows.list" }),
    ]);
    if (dispRes.ok && Array.isArray(dispRes.displays) && dispRes.displays.length > 0) {
      this.lastDisplays = dispRes.displays;
    } else {
      const electronDisplays = Electron.screen.getAllDisplays();
      const primaryId = Electron.screen.getPrimaryDisplay().id;
      this.lastDisplays = electronDisplays.map((d, idx) => ({
        id: String(d.id),
        name: d.id === primaryId ? "主显示器" : `显示器 ${idx + 1}`,
        x: d.bounds.x,
        y: d.bounds.y,
        width: d.bounds.width,
        height: d.bounds.height,
        scale: d.scaleFactor,
        isPrimary: d.id === primaryId,
      }));
    }
    if (winRes.ok && Array.isArray(winRes.windows)) {
      this.lastWindows = winRes.windows;
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      void this.tickHeartbeat();
    }, 3_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async tickHeartbeat(): Promise<void> {
    const conn = this.connect;
    if (!conn || !this.config.enabled) return;
    await this.refreshHardwareSnapshot();
    const base = conn.connectUrl.replace(/\/+$/u, "");
    const agentWindows = this.lastWindows
      .filter((w) => w.isAgent)
      .map((w) => ({
        windowId: w.windowId,
        appId: w.appId,
        appName: w.appName,
        windowTitle: w.windowTitle,
        state: w.state || "idle-unknown",
        confidence: w.confidence || "weak",
        reason: w.reason ?? null,
        isMinimized: w.isMinimized,
      }));
    const body = {
      helperVersion: "0.1.0-win",
      protocolVersion: DESK_PROTOCOL_VERSION,
      state: this.activeSessionId ? this.state : "idle",
      reasonCode: null,
      permScreen: true,
      permAccessibility: true,
      displays: this.lastDisplays,
      windows: agentWindows,
    };

    try {
      const resp = await fetch(`${base}/api/desk/devices/${conn.environmentId}/heartbeat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${conn.bearerToken}`,
        },
        body: JSON.stringify(body),
      });
      if (!resp.ok) return;
      const json = (await resp.json()) as {
        readonly activeSessions?: ReadonlyArray<{
          readonly sessionId: string;
          readonly state: string;
          readonly viewerLabel?: string;
          readonly hostSignalToken?: string;
          readonly targetWindowId?: string;
          readonly turnCredentials?: { readonly iceServers?: ReadonlyArray<RTCIceServer> };
        }>;
      };
      const sessions = json.activeSessions ?? [];
      for (const session of sessions) {
        if (session.state === "pending" && !this.promptedSessionIds.has(session.sessionId)) {
          this.promptedSessionIds.add(session.sessionId);
          void this.handlePendingSession(session.sessionId, session.viewerLabel ?? "远程设备");
        } else if (
          session.state === "approved" &&
          session.hostSignalToken &&
          this.activeSessionId !== session.sessionId &&
          this.joiningSessionId !== session.sessionId
        ) {
          this.joiningSessionId = session.sessionId;
          void this.joinSession({
            sessionId: session.sessionId,
            hostSignalToken: session.hostSignalToken,
            iceServers: session.turnCredentials?.iceServers ?? [],
            ...(session.targetWindowId ? { targetWindowId: session.targetWindowId } : {}),
          }).finally(() => {
            if (this.joiningSessionId === session.sessionId) {
              this.joiningSessionId = null;
            }
          });
        }
      }
    } catch {
      // transient network error; next 3s tick retries
    }
  }

  private async handlePendingSession(sessionId: string, viewerLabel: string): Promise<void> {
    const conn = this.connect;
    if (!conn) return;
    let approved = this.config.preauthorized;
    if (!approved) {
      const result = await Electron.dialog.showMessageBox({
        type: "question",
        buttons: ["拒绝", "允许远程控制"],
        defaultId: 0,
        cancelId: 0,
        title: "远程桌面连接请求",
        message: `${viewerLabel} 请求远程控制当前 Windows 电脑`,
        detail: "允许后对方将看到屏幕画面并可操作键鼠；你可以随时在设置中关闭远程桌面。",
        noLink: true,
      });
      approved = result.response === 1;
    }
    const base = conn.connectUrl.replace(/\/+$/u, "");
    await fetch(`${base}/api/desk/sessions/${sessionId}/respond`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${conn.bearerToken}`,
      },
      body: JSON.stringify({ decision: approved ? "approve" : "reject" }),
    }).catch(() => undefined);
  }

  private installInternalIpc(): void {
    if (this.ipcInstalled) return;
    this.ipcInstalled = true;

    Electron.ipcMain.on("luna:win-desk:ready", () => {
      this.hostWindowReady = true;
    });

    Electron.ipcMain.on(
      "luna:win-desk:state",
      (_event, payload: { readonly state?: string; readonly detail?: string }) => {
        if (!payload?.state) return;
        if (payload.state === "live") {
          this.state = "live";
          this.startClipboardPolling();
          this.sendControlToPeer({ type: "view.geometry", ...this.lastGeometry });
          void this.sendWindowsCatalogToPeer();
          this.sendControlToPeer({
            type: "virtual_display.state",
            enabled: false,
          });
        } else if (payload.state === "channel-open") {
          this.sendControlToPeer({ type: "view.geometry", ...this.lastGeometry });
          void this.sendWindowsCatalogToPeer();
        } else if (payload.state === "track-ended" && this.activeSessionId) {
          // Captured window closed -> automatically fall back to primary physical display.
          void this.switchCapture("display");
        } else if (payload.state === "info") {
          this.appendLog("INFO", "win_desk_renderer", { detail: payload.detail ?? "info" });
        } else if (payload.state === "warn" || payload.state === "error") {
          this.appendLog("WARN", "win_desk_renderer", { detail: payload.detail ?? payload.state });
        }
      },
    );

    Electron.ipcMain.on("luna:win-desk:rx-control", (_event, rawJson: unknown) => {
      if (typeof rawJson === "string") {
        void this.handleControlMessage(rawJson);
      }
    });

    Electron.ipcMain.on("luna:win-desk:rx-clipboard", (_event, rawJson: unknown) => {
      if (typeof rawJson === "string") {
        this.handleClipboardFromPeer(rawJson);
      }
    });

    Electron.ipcMain.on(
      "luna:win-desk:rx-file",
      (
        _event,
        payload: {
          readonly isBinary: boolean;
          readonly text?: string;
          readonly bytes?: Uint8Array;
        },
      ) => {
        void this.handleFileMessageFromPeer(payload);
      },
    );

    Electron.ipcMain.on("luna:win-desk:closed", (_event, reason: unknown) => {
      this.stopSession(typeof reason === "string" ? reason : "closed");
    });
  }

  private async ensureHostWindow(): Promise<Electron.BrowserWindow> {
    this.installInternalIpc();
    if (this.hostWindow && !this.hostWindow.isDestroyed() && this.hostWindowReady) {
      return this.hostWindow;
    }
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.destroy();
    }
    this.hostWindow = null;
    this.hostWindowReady = false;

    await NodeFSP.mkdir(this.stateDir, { recursive: true });
    const htmlPath = NodePath.join(this.stateDir, "win-desk-host.html");
    await NodeFSP.writeFile(htmlPath, WIN_DESK_HOST_HTML, "utf8");

    const preloadPath = NodePath.join(__dirname, "win-desk-host-preload.cjs");
    const hostSession = Electron.session.fromPartition("luna-win-desk-host");
    hostSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(permission === "media" || permission === "display-capture");
    });
    const win = new Electron.BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      skipTaskbar: true,
      webPreferences: {
        partition: "luna-win-desk-host",
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    });
    this.hostWindow = win;
    const readyPromise = new Promise<void>((resolve) => {
      const onReady = () => {
        this.hostWindowReady = true;
        resolve();
      };
      Electron.ipcMain.once("luna:win-desk:ready", onReady);
      win.once("closed", () => {
        Electron.ipcMain.removeListener("luna:win-desk:ready", onReady);
        resolve();
      });
    });
    await win.loadFile(htmlPath);
    await readyPromise;
    return win;
  }

  private async resolveCaptureSource(
    mode: DeskViewMode,
    target?: { readonly displayId?: string; readonly windowId?: string },
  ): Promise<{ readonly sourceId: string; readonly geometry: CaptureGeometry } | null> {
    if (mode === "window" && target?.windowId) {
      await this.ensureHelper()?.request({ cmd: "window.focus", windowId: target.windowId });
      await new Promise((r) => setTimeout(r, 150));
      const sources = await Electron.desktopCapturer.getSources({
        types: ["window"],
        thumbnailSize: { width: 1, height: 1 },
      });
      const prefix = `window:${target.windowId}:`;
      const matched = sources.find((s) => s.id.startsWith(prefix));
      if (matched) {
        await this.refreshHardwareSnapshot();
        const winMeta = this.lastWindows.find((w) => w.windowId === target.windowId);
        return {
          sourceId: matched.id,
          geometry: {
            mode: "window",
            logicalWidth: Math.max(120, winMeta?.width ?? 1280),
            logicalHeight: Math.max(80, winMeta?.height ?? 800),
            originX: winMeta?.x ?? 0,
            originY: winMeta?.y ?? 0,
            displayCount: 1,
          },
        };
      }
    }

    const sources = await Electron.desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 1, height: 1 },
    });
    if (sources.length === 0) return null;

    const displays = Electron.screen.getAllDisplays();
    const primary = Electron.screen.getPrimaryDisplay();
    let chosenSource = sources[0]!;
    let chosenDisplay = primary;

    if (target?.displayId) {
      const byElectronId = sources.find((s) => s.display_id === target.displayId);
      if (byElectronId) {
        chosenSource = byElectronId;
        chosenDisplay = displays.find((d) => String(d.id) === byElectronId.display_id) ?? primary;
      } else {
        const idx = this.lastDisplays.findIndex((d) => d.id === target.displayId);
        if (idx >= 0 && sources[idx]) {
          chosenSource = sources[idx]!;
          chosenDisplay = displays[idx] ?? primary;
        }
      }
    } else {
      const primarySource = sources.find((s) => s.display_id === String(primary.id));
      if (primarySource) chosenSource = primarySource;
    }

    // Use physical pixel bounds from Win32 helper when available so mouse coordinates stay 1:1 with DPI-aware SendInput.
    const helperDisp =
      this.lastDisplays.find((d) =>
        target?.displayId ? d.id === target.displayId : d.isPrimary,
      ) ?? this.lastDisplays[0];
    const originX = helperDisp?.x ?? Math.round(chosenDisplay.bounds.x * chosenDisplay.scaleFactor);
    const originY = helperDisp?.y ?? Math.round(chosenDisplay.bounds.y * chosenDisplay.scaleFactor);
    const logicalWidth =
      helperDisp?.width ?? Math.round(chosenDisplay.bounds.width * chosenDisplay.scaleFactor);
    const logicalHeight =
      helperDisp?.height ?? Math.round(chosenDisplay.bounds.height * chosenDisplay.scaleFactor);

    return {
      sourceId: chosenSource.id,
      geometry: {
        mode: "display",
        logicalWidth: Math.max(320, logicalWidth),
        logicalHeight: Math.max(240, logicalHeight),
        originX,
        originY,
        displayCount: Math.max(1, this.lastDisplays.length || displays.length),
      },
    };
  }

  private async joinSession(input: {
    readonly sessionId: string;
    readonly hostSignalToken: string;
    readonly iceServers: ReadonlyArray<RTCIceServer>;
    readonly targetWindowId?: string;
  }): Promise<void> {
    const conn = this.connect;
    if (!conn) return;
    this.stopSession("replaced");
    this.activeSessionId = input.sessionId;
    this.state = "connecting";

    const resolved = await this.resolveCaptureSource(
      input.targetWindowId ? "window" : "display",
      input.targetWindowId ? { windowId: input.targetWindowId } : undefined,
    );
    if (!resolved) {
      this.appendLog("WARN", "win_desk_no_capture_source");
      this.stopSession("no_source");
      return;
    }
    this.lastGeometry = resolved.geometry;

    const wsUrl = new URL(conn.connectUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.pathname = "/_desk/signal";
    wsUrl.searchParams.set("session_id", input.sessionId);
    wsUrl.searchParams.set("token", input.hostSignalToken);

    const win = await this.ensureHostWindow();
    win.webContents.send("luna:win-desk:start", {
      sessionId: input.sessionId,
      signalWsUrl: wsUrl.toString(),
      iceServers: input.iceServers,
      sourceId: resolved.sourceId,
      quality: this.quality,
      geometry: resolved.geometry,
    });
    this.appendLog("INFO", "win_desk_session_joined", { sessionId: input.sessionId });
  }

  private stopSession(reason: string): void {
    this.stopClipboardPolling();
    this.stopThumbnailPolling();
    this.transfers.clear();
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.webContents.send("luna:win-desk:stop");
      this.hostWindow.destroy();
    }
    this.hostWindow = null;
    this.hostWindowReady = false;
    if (this.activeSessionId) {
      this.appendLog("INFO", "win_desk_session_stopped", { reason });
    }
    this.activeSessionId = null;
    this.state = this.config.enabled ? "idle" : "disabled";
  }

  private sendControlToPeer(payload: Record<string, unknown>): void {
    if (!this.hostWindow || this.hostWindow.isDestroyed()) return;
    this.hostWindow.webContents.send("luna:win-desk:tx-control", JSON.stringify(payload));
  }

  private sendFileJsonToPeer(payload: Record<string, unknown>): void {
    if (!this.hostWindow || this.hostWindow.isDestroyed()) return;
    this.hostWindow.webContents.send("luna:win-desk:tx-file", JSON.stringify(payload));
  }

  private async sendWindowsCatalogToPeer(): Promise<void> {
    await this.refreshHardwareSnapshot();
    this.sendControlToPeer({
      type: "windows.catalog",
      windows: this.lastWindows.map((w) => ({
        windowId: w.windowId,
        appId: w.appId,
        appName: w.appName,
        windowTitle: w.windowTitle,
        isAgent: w.isAgent,
        isMinimized: w.isMinimized,
        width: w.width,
        height: w.height,
      })),
    });
  }

  private async switchCapture(
    mode: DeskViewMode,
    target?: { readonly displayId?: string; readonly windowId?: string },
  ): Promise<void> {
    const resolved = await this.resolveCaptureSource(mode, target);
    if (!resolved || !this.hostWindow || this.hostWindow.isDestroyed()) return;
    this.lastGeometry = resolved.geometry;
    this.hostWindow.webContents.send("luna:win-desk:switch-source", {
      sourceId: resolved.sourceId,
      quality: this.quality,
      geometry: resolved.geometry,
    });
  }

  private async handleControlMessage(rawJson: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof msg.type === "string" ? msg.type : "";
    const helper = this.ensureHelper();
    const geom = this.lastGeometry;

    switch (type) {
      case "mouse.move":
      case "mouse.down":
      case "mouse.up": {
        if (typeof msg.x === "number" && typeof msg.y === "number" && helper) {
          const absX = Math.round(geom.originX + msg.x);
          const absY = Math.round(geom.originY + msg.y);
          await helper.request({
            cmd: type,
            x: absX,
            y: absY,
            button: typeof msg.button === "number" ? msg.button : 0,
            ...(typeof msg.windowId === "string" ? { windowId: msg.windowId } : {}),
          });
        }
        break;
      }
      case "mouse.wheel": {
        if (helper) {
          await helper.request({
            cmd: "mouse.wheel",
            deltaX: typeof msg.deltaX === "number" ? msg.deltaX : 0,
            deltaY: typeof msg.deltaY === "number" ? msg.deltaY : 0,
            mode: msg.mode === "line" ? "line" : "pixel",
          });
        }
        break;
      }
      case "key.down":
      case "key.up": {
        if (typeof msg.code === "string" && helper) {
          await helper.request({
            cmd: type,
            code: msg.code,
            modifiers: Array.isArray(msg.modifiers) ? msg.modifiers : [],
            ...(typeof msg.windowId === "string" ? { windowId: msg.windowId } : {}),
          });
        }
        break;
      }
      case "text.input": {
        if (typeof msg.text === "string" && msg.text.length > 0 && helper) {
          const res = await helper.request({
            cmd: "text.input",
            text: msg.text,
            sendEnter: msg.sendEnter === true,
            ...(typeof msg.windowId === "string" ? { windowId: msg.windowId } : {}),
          });
          if (!res.ok) {
            this.sendControlToPeer({
              type: "agent.action_result",
              windowId: typeof msg.windowId === "string" ? msg.windowId : "display",
              action: "inject",
              method: "shortcut",
              ok: false,
              message: `输入失败：${res.error ?? "unknown"}`,
            });
          }
        }
        break;
      }
      case "windows.list": {
        await this.sendWindowsCatalogToPeer();
        break;
      }
      case "window.zoom": {
        if (typeof msg.direction === "string" && helper) {
          await helper.request({
            cmd: "window.zoom",
            direction: msg.direction,
            ...(typeof msg.windowId === "string" ? { windowId: msg.windowId } : {}),
          });
        }
        break;
      }
      case "window.fit": {
        if (typeof msg.windowId === "string") {
          await this.switchCapture("window", { windowId: msg.windowId });
        }
        break;
      }
      case "virtual_display.set": {
        this.sendControlToPeer({
          type: "virtual_display.state",
          enabled: false,
          message: "Windows 端暂不支持虚拟副屏，已保持当前窗口/物理屏直控",
        });
        break;
      }
      case "view.select": {
        const mode: DeskViewMode =
          msg.mode === "window" ? "window" : msg.mode === "multi" ? "multi" : "display";
        await this.switchCapture(mode, {
          ...(typeof msg.displayId === "string" ? { displayId: msg.displayId } : {}),
          ...(typeof msg.windowId === "string" ? { windowId: msg.windowId } : {}),
        });
        break;
      }
      case "quality.set": {
        if (msg.preset === "smooth" || msg.preset === "balanced" || msg.preset === "crisp") {
          this.quality = msg.preset;
          await this.switchCapture(this.lastGeometry.mode);
        }
        break;
      }
      case "thumbnails.subscribe": {
        if (msg.enabled === true) {
          this.startThumbnailPolling(
            typeof msg.intervalMs === "number" ? msg.intervalMs : 2_500,
            typeof msg.maxWidth === "number" ? msg.maxWidth : DESK_LIMITS.defaultThumbnailMaxWidth,
          );
        } else {
          this.stopThumbnailPolling();
        }
        break;
      }
      case "agent.inject": {
        const payload = msg.payload as Record<string, unknown> | undefined;
        if (payload && payload.kind === "text" && typeof payload.text === "string" && helper) {
          const windowId = typeof payload.windowId === "string" ? payload.windowId : "";
          const res = await helper.request({
            cmd: "text.input",
            windowId,
            text: payload.text,
            sendEnter: payload.sendAfterInject === true,
          });
          this.sendControlToPeer({
            type: "agent.action_result",
            windowId: windowId || "display",
            action: "inject",
            method: "clipboard",
            ok: res.ok,
            message: res.ok ? "已发送到目标 Windows 窗口" : `发送失败：${res.error ?? "unknown"}`,
          });
        }
        break;
      }
      case "agent.approval": {
        if (
          typeof msg.windowId === "string" &&
          (msg.decision === "approve" || msg.decision === "reject") &&
          helper
        ) {
          const res = await helper.request({
            cmd: "agent.approval",
            windowId: msg.windowId,
            decision: msg.decision,
          });
          this.sendControlToPeer({
            type: "agent.action_result",
            windowId: msg.windowId,
            action: "approval",
            decision: msg.decision,
            method: "shortcut",
            ok: res.ok,
            message: res.ok ? "已向窗口发送确认指令" : `执行失败：${res.error ?? "unknown"}`,
          });
        }
        break;
      }
      default:
        break;
    }
  }

  private startClipboardPolling(): void {
    this.stopClipboardPolling();
    void Electron.clipboard
      .readText()
      .then((text) => {
        this.lastClipboardText = text || "";
      })
      .catch(() => {
        this.lastClipboardText = "";
      });
    this.clipboardTimer = setInterval(() => {
      if (!this.hostWindow || this.hostWindow.isDestroyed()) return;
      void Electron.clipboard
        .readText()
        .then((rawText) => {
          const text = rawText || "";
          if (
            text &&
            text !== this.lastClipboardText &&
            Buffer.byteLength(text, "utf8") <= DESK_LIMITS.maxClipboardTextBytes &&
            this.hostWindow &&
            !this.hostWindow.isDestroyed()
          ) {
            this.lastClipboardText = text;
            this.hostWindow.webContents.send(
              "luna:win-desk:tx-clipboard",
              JSON.stringify({ kind: "text", text }),
            );
          }
        })
        .catch(() => undefined);
    }, 1_000);
  }

  private stopClipboardPolling(): void {
    if (this.clipboardTimer) {
      clearInterval(this.clipboardTimer);
      this.clipboardTimer = null;
    }
  }

  private handleClipboardFromPeer(rawJson: string): void {
    const parsed = parseDeskClipboardPayload(rawJson);
    if (!parsed) return;
    if (parsed.kind === "text") {
      this.lastClipboardText = parsed.text;
      void Electron.clipboard.writeText(parsed.text).catch(() => undefined);
    } else if (parsed.kind === "image") {
      const buf = Buffer.from(parsed.base64, "base64");
      if (buf.byteLength <= DESK_LIMITS.maxClipboardImageBytes) {
        const blob = new Blob([buf], { type: "image/png" });
        void Electron.clipboard
          .write([new Electron.ClipboardItem({ "image/png": blob })])
          .catch(() => undefined);
      }
    }
  }

  private startThumbnailPolling(intervalMs: number, maxWidth: number): void {
    this.stopThumbnailPolling();
    const clampedInterval = Math.max(1_500, Math.min(10_000, intervalMs));
    const clampedWidth = Math.max(160, Math.min(480, maxWidth));
    const captureOnce = async () => {
      if (!this.hostWindow || this.hostWindow.isDestroyed()) return;
      const sources = await Electron.desktopCapturer
        .getSources({
          types: ["window"],
          thumbnailSize: { width: clampedWidth, height: Math.round((clampedWidth * 10) / 16) },
        })
        .catch(() => []);
      for (const win of this.lastWindows.slice(0, 12)) {
        const prefix = `window:${win.windowId}:`;
        const src = sources.find((s) => s.id.startsWith(prefix));
        if (!src) continue;
        const jpeg = src.thumbnail.toJPEG(68);
        if (jpeg.byteLength === 0 || jpeg.byteLength > DESK_LIMITS.maxThumbnailBytes) continue;
        const size = src.thumbnail.getSize();
        this.hostWindow.webContents.send(
          "luna:win-desk:tx-thumb",
          JSON.stringify({
            type: "window.thumbnail",
            windowId: win.windowId,
            appId: win.appId,
            appName: win.appName,
            width: size.width,
            height: size.height,
            mimeType: "image/jpeg",
            base64: jpeg.toString("base64"),
            capturedAt: Date.now(),
          }),
        );
      }
    };
    void captureOnce();
    this.thumbsTimer = setInterval(() => {
      void captureOnce();
    }, clampedInterval);
  }

  private stopThumbnailPolling(): void {
    if (this.thumbsTimer) {
      clearInterval(this.thumbsTimer);
      this.thumbsTimer = null;
    }
  }

  private async handleFileMessageFromPeer(payload: {
    readonly isBinary: boolean;
    readonly text?: string;
    readonly bytes?: Uint8Array;
  }): Promise<void> {
    if (!payload.isBinary && payload.text) {
      let ctrl: Record<string, unknown>;
      try {
        ctrl = JSON.parse(payload.text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (ctrl.type === "file.offer" && typeof ctrl.transferId === "string") {
        const sizeBytes = typeof ctrl.sizeBytes === "number" ? ctrl.sizeBytes : 0;
        if (sizeBytes > DESK_LIMITS.maxFileTransferBytes) {
          this.sendFileJsonToPeer({
            type: "file.error",
            transferId: ctrl.transferId,
            reason: "file_too_large",
          });
          return;
        }
        const transfer: ActiveFileTransfer = {
          transferId: ctrl.transferId,
          windowId: typeof ctrl.windowId === "string" ? ctrl.windowId : "display",
          kind: ctrl.kind === "image" ? "image" : "file",
          fileName: sanitizeDeskFileName(
            typeof ctrl.fileName === "string" ? ctrl.fileName : "download.bin",
          ),
          mimeType: typeof ctrl.mimeType === "string" ? ctrl.mimeType : "application/octet-stream",
          sizeBytes,
          sha256: typeof ctrl.sha256 === "string" ? ctrl.sha256.toLowerCase() : "",
          totalChunks: typeof ctrl.totalChunks === "number" ? ctrl.totalChunks : 0,
          chunks: new Map(),
        };
        this.transfers.set(transfer.transferId, transfer);
        this.sendFileJsonToPeer({
          type: "file.resume",
          transferId: transfer.transferId,
          nextChunkIndex: 0,
        });
        if (transfer.totalChunks === 0) {
          await this.finalizeFileTransfer(transfer);
        }
      } else if (ctrl.type === "file.cancel" && typeof ctrl.transferId === "string") {
        this.transfers.delete(ctrl.transferId);
      }
      return;
    }

    if (payload.isBinary && payload.bytes) {
      const chunk = decodeDeskFileChunk(payload.bytes);
      if (!chunk) return;
      const transfer = this.transfers.get(chunk.transferId);
      if (!transfer) return;
      transfer.chunks.set(chunk.chunkIndex, chunk.payload);
      const received = transfer.chunks.size;
      if (received % 4 === 0 || received >= transfer.totalChunks) {
        this.sendFileJsonToPeer({
          type: "file.ack",
          transferId: transfer.transferId,
          receivedChunks: received,
          totalChunks: transfer.totalChunks,
        });
      }
      if (received >= transfer.totalChunks) {
        await this.finalizeFileTransfer(transfer);
      }
    }
  }

  private async finalizeFileTransfer(transfer: ActiveFileTransfer): Promise<void> {
    this.transfers.delete(transfer.transferId);
    const ordered: Uint8Array[] = [];
    for (let i = 0; i < transfer.totalChunks; i += 1) {
      const part = transfer.chunks.get(i);
      if (!part) {
        this.sendFileJsonToPeer({
          type: "file.error",
          transferId: transfer.transferId,
          reason: "missing_chunk",
        });
        return;
      }
      ordered.push(part);
    }
    const merged = Buffer.concat(ordered);
    const digest = NodeCrypto.createHash("sha256").update(merged).digest("hex").toLowerCase();
    const verified = !transfer.sha256 || digest === transfer.sha256;
    if (!verified) {
      this.sendFileJsonToPeer({
        type: "file.error",
        transferId: transfer.transferId,
        reason: "sha256_mismatch",
      });
      return;
    }

    const downloadDir = NodePath.join(NodeOS.homedir(), "Downloads", "LunaCodeDesk");
    await NodeFSP.mkdir(downloadDir, { recursive: true });
    const targetPath = NodePath.join(downloadDir, `${Date.now()}-${transfer.fileName}`);
    await NodeFSP.writeFile(targetPath, merged);

    let message = `文件已保存到 ${targetPath}`;
    if (transfer.kind === "image" && transfer.mimeType.toLowerCase().includes("png")) {
      try {
        const blob = new Blob([merged], { type: "image/png" });
        await Electron.clipboard.write([new Electron.ClipboardItem({ "image/png": blob })]);
        if (transfer.windowId && transfer.windowId !== "display") {
          await this.ensureHelper()?.request({
            cmd: "window.paste",
            windowId: transfer.windowId,
          });
          message = "图片已粘贴到目标窗口并保存备份";
        }
      } catch {
        // fallback saved path already set
      }
    }

    this.sendFileJsonToPeer({
      type: "file.complete",
      transferId: transfer.transferId,
      ok: true,
      message,
      fallbackSavedPath: targetPath,
      sha256Verified: verified,
    });
  }
}
