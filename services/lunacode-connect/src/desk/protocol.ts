export const DESK_PROTOCOL_VERSION = "desk/1" as const;

export const DESK_LIMITS = {
  maxClipboardTextBytes: 1_048_576,
  maxClipboardImageBytes: 10_485_760,
  fileChunkBytes: 65_536,
  maxFileTransferBytes: 104_857_600,
  defaultConfirmTimeoutSec: 60,
  defaultMaxSessionDurationSec: 28_800,
  defaultMaxSessionsPerDevice: 1,
  defaultMaxSessionsPerUser: 3,
  turnCredentialMaxTtlSec: 3_600,
  maxSignalingFrameBytes: 262_144,
} as const;

export type DeskHostState =
  | "disabled"
  | "idle"
  | "waiting-consent"
  | "connecting"
  | "live"
  | "locked"
  | "no-permission"
  | "sleeping"
  | "error";

export type DeskHostReasonCode =
  | "PERM_SCREEN_MISSING"
  | "PERM_ACCESSIBILITY_MISSING"
  | "DISPLAY_LOCKED"
  | "HEADLESS_NO_DISPLAY"
  | "HOST_OFFLINE"
  | "DESK_DISABLED"
  | "HELPER_OUTDATED"
  | "UNKNOWN";

export type DeskSessionState =
  | "pending"
  | "approved"
  | "connecting"
  | "live"
  | "closed"
  | "rejected"
  | "expired";

export type DeskConnectionType = "lan" | "p2p" | "turn" | "unknown";

export type DeskViewerKind = "web" | "desktop" | "mobile";

export type DeskAgentAppId =
  | "codex"
  | "claude-code"
  | "claude-desktop"
  | "antigravity"
  | "cursor"
  | "terminal"
  | "generic";

export type DeskAgentTaskState =
  | "running"
  | "asking"
  | "awaiting-approval"
  | "done"
  | "idle-unknown";

export type DeskSignalConfidence = "strong" | "weak";

export type DeskSignalingMessageType =
  | "session.request"
  | "session.approved"
  | "session.rejected"
  | "session.expired"
  | "sdp.offer"
  | "sdp.answer"
  | "ice.candidate"
  | "ice.restart"
  | "turn.credentials"
  | "state.update"
  | "window.gone"
  | "session.close"
  | "ping"
  | "pong";

const VALID_SIGNALING_TYPES = new Set<string>([
  "session.request",
  "session.approved",
  "session.rejected",
  "session.expired",
  "sdp.offer",
  "sdp.answer",
  "ice.candidate",
  "ice.restart",
  "turn.credentials",
  "state.update",
  "window.gone",
  "session.close",
  "ping",
  "pong",
]);

export const VALID_HOST_STATES = new Set<string>([
  "disabled",
  "idle",
  "waiting-consent",
  "connecting",
  "live",
  "locked",
  "no-permission",
  "sleeping",
  "error",
]);

export const VALID_AGENT_APP_IDS = new Set<string>([
  "codex",
  "claude-code",
  "claude-desktop",
  "antigravity",
  "cursor",
  "terminal",
  "generic",
]);

export const VALID_AGENT_TASK_STATES = new Set<string>([
  "running",
  "asking",
  "awaiting-approval",
  "done",
  "idle-unknown",
]);

export const VALID_CONNECTION_TYPES = new Set<string>(["lan", "p2p", "turn", "unknown"]);

export interface DeskSignalingEnvelope {
  readonly v: typeof DESK_PROTOCOL_VERSION;
  readonly type: DeskSignalingMessageType;
  readonly session_id: string;
  readonly seq: number;
  readonly ts: number;
  readonly payload: Record<string, unknown>;
}

const ALLOWED_MEDIA_KINDS = new Set(["video", "audio", "application"]);

export function validateDeskSdpWhitelist(sdp: string): {
  readonly ok: boolean;
  readonly reason?: string;
} {
  if (typeof sdp !== "string" || sdp.trim().length === 0) {
    return { ok: false, reason: "empty_sdp" };
  }
  const lines = sdp.split(/\r?\n/u);
  let hasMedia = false;
  let hasVideo = false;
  let currentKind: string | null = null;
  const rtpmapByKind: Record<string, Set<string>> = {
    video: new Set(),
    audio: new Set(),
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("m=")) {
      hasMedia = true;
      const kind = line.slice(2).split(/\s+/u)[0]?.toLowerCase() ?? "";
      if (!ALLOWED_MEDIA_KINDS.has(kind)) {
        return { ok: false, reason: `disallowed_media_kind:${kind || "unknown"}` };
      }
      currentKind = kind;
      if (kind === "video") hasVideo = true;
      continue;
    }
    if ((currentKind === "video" || currentKind === "audio") && line.startsWith("a=rtpmap:")) {
      const match = /^a=rtpmap:\d+\s+([^/\s]+)/iu.exec(line);
      if (match?.[1]) {
        rtpmapByKind[currentKind]?.add(match[1].toUpperCase());
      }
    }
  }

  if (!hasMedia) {
    return { ok: false, reason: "missing_media_section" };
  }
  if (hasVideo && !rtpmapByKind.video?.has("H264")) {
    return { ok: false, reason: "video_missing_h264" };
  }
  if ((rtpmapByKind.audio?.size ?? 0) > 0 && !rtpmapByKind.audio?.has("OPUS")) {
    return { ok: false, reason: "audio_missing_opus" };
  }
  return { ok: true };
}

export function isValidDeskEnvelope(raw: unknown): raw is DeskSignalingEnvelope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  return (
    obj.v === DESK_PROTOCOL_VERSION &&
    typeof obj.type === "string" &&
    VALID_SIGNALING_TYPES.has(obj.type) &&
    typeof obj.session_id === "string" &&
    obj.session_id.trim().length > 0 &&
    typeof obj.seq === "number" &&
    Number.isSafeInteger(obj.seq) &&
    obj.seq >= 0 &&
    typeof obj.ts === "number" &&
    Number.isFinite(obj.ts) &&
    typeof obj.payload === "object" &&
    obj.payload !== null &&
    !Array.isArray(obj.payload)
  );
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/iu, "")
      .split("-")[0]!
      .split(".")
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}
