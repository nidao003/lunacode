export const DESK_PROTOCOL_VERSION = "desk/1" as const;

export const DESK_DATA_CHANNELS = {
  control: "desk-control",
  clipboard: "desk-clipboard",
  file: "desk-file",
  audio: "desk-audio",
  thumbs: "desk-thumbs",
  stats: "desk-stats",
} as const;

export const DESK_LIMITS = {
  maxClipboardTextBytes: 1_048_576,
  maxClipboardImageBytes: 10_485_760,
  fileChunkBytes: 65_536,
  maxFileTransferBytes: 104_857_600,
  fileBackpressureHighWaterBytes: 1_048_576,
  fileBackpressureLowWaterBytes: 262_144,
  audioSampleRate: 24_000,
  audioChannels: 1,
  audioFrameSamples: 480,
  maxThumbnailBytes: 49_152,
  defaultThumbnailIntervalMs: 2_500,
  defaultThumbnailMaxWidth: 320,
  defaultConfirmTimeoutSec: 60,
  defaultMaxSessionDurationSec: 28_800,
  defaultMaxSessionsPerDevice: 1,
  defaultMaxSessionsPerUser: 3,
  turnCredentialMaxTtlSec: 3_600,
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

export type DeskQualityPreset = "smooth" | "balanced" | "crisp";

export type DeskViewMode = "display" | "window" | "multi";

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

export interface DeskDisplayInfo {
  readonly id: string;
  readonly name: string;
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly isPrimary: boolean;
}

export interface DeskMultiDisplayBounds {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
  readonly displayCount: number;
}

export function computeMultiDisplayBounds(
  displays: ReadonlyArray<DeskDisplayInfo>,
): DeskMultiDisplayBounds {
  if (displays.length === 0) {
    return { minX: 0, minY: 0, width: 0, height: 0, displayCount: 0 };
  }
  const sorted = [...displays].sort((a, b) => {
    const dx = (a.x ?? 0) - (b.x ?? 0);
    if (dx !== 0) return dx;
    const dy = (a.y ?? 0) - (b.y ?? 0);
    if (dy !== 0) return dy;
    return a.id.localeCompare(b.id);
  });
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const d of sorted) {
    const x = d.x ?? 0;
    const y = d.y ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + Math.max(0, d.width));
    maxY = Math.max(maxY, y + Math.max(0, d.height));
  }
  return {
    minX,
    minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
    displayCount: sorted.length,
  };
}

export interface DeskWindowInfo {
  readonly windowId: string;
  readonly appId: DeskAgentAppId;
  readonly appName: string;
  readonly bundleId?: string;
  readonly title: string;
  readonly displayId?: string;
  readonly width: number;
  readonly height: number;
  readonly isMinimized: boolean;
}

export interface DeskAgentWindowStatus extends DeskWindowInfo {
  readonly state: DeskAgentTaskState;
  readonly confidence: DeskSignalConfidence;
  readonly reason?: string;
  readonly approvalSummary?: string;
  readonly updatedAt: number;
}

export interface DeskAgentApprovalAction {
  readonly id: string;
  readonly kind: "approve" | "reject";
  readonly label: string;
}

export interface DeskAgentInjectionPayload {
  readonly windowId: string;
  readonly kind: "text" | "image" | "file";
  readonly text?: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly sendAfterInject?: boolean;
}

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

const VALID_SIGNALING_TYPES: ReadonlySet<string> = new Set<DeskSignalingMessageType>([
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

export interface DeskSignalingEnvelope {
  readonly v: typeof DESK_PROTOCOL_VERSION;
  readonly type: DeskSignalingMessageType;
  readonly session_id: string;
  readonly seq: number;
  readonly ts: number;
  readonly payload: Record<string, unknown>;
}

export type DeskControlMessage =
  | {
      readonly type: "mouse.move" | "mouse.down" | "mouse.up";
      readonly x: number;
      readonly y: number;
      readonly button?: 0 | 1 | 2;
      readonly windowId?: string;
    }
  | {
      readonly type: "mouse.wheel";
      readonly deltaX: number;
      readonly deltaY: number;
      readonly mode: "pixel" | "line";
    }
  | {
      readonly type: "key.down" | "key.up";
      readonly code: string;
      readonly key?: string;
      readonly modifiers?: ReadonlyArray<"meta" | "ctrl" | "alt" | "shift">;
      readonly windowId?: string;
    }
  | {
      readonly type: "text.input";
      readonly text: string;
      readonly sendEnter?: boolean;
      readonly windowId?: string;
    }
  | {
      readonly type: "virtual_display.set";
      readonly enabled: boolean;
      readonly width?: number;
      readonly height?: number;
      readonly orientation?: "portrait" | "landscape";
      readonly fitWindowId?: string;
    }
  | {
      readonly type: "window.fit";
      readonly windowId: string;
    }
  | {
      readonly type: "window.zoom";
      readonly direction: "in" | "out" | "reset";
      readonly windowId?: string;
    }
  | {
      readonly type: "windows.list";
    }
  | {
      readonly type: "quality.set";
      readonly preset: DeskQualityPreset;
    }
  | {
      readonly type: "view.select";
      readonly mode: DeskViewMode;
      readonly displayId?: string;
      readonly windowId?: string;
    }
  | {
      readonly type: "audio.set";
      readonly enabled: boolean;
    }
  | {
      readonly type: "agent.inject";
      readonly payload: DeskAgentInjectionPayload;
    }
  | {
      readonly type: "agent.approval";
      readonly windowId: string;
      readonly decision: "approve" | "reject";
    }
  | {
      readonly type: "agent.false_positive";
      readonly windowId: string;
      readonly appId: DeskAgentAppId;
      readonly reportedState: DeskAgentTaskState;
    }
  | {
      readonly type: "thumbnails.subscribe";
      readonly enabled: boolean;
      readonly intervalMs?: number;
      readonly maxWidth?: number;
    };

export interface DeskSdpValidationResult {
  readonly ok: boolean;
  readonly reason?: string;
}

const ALLOWED_MEDIA_KINDS = new Set(["video", "audio", "application"]);

export function validateDeskSdpWhitelist(sdp: string): DeskSdpValidationResult {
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

export function sanitizeDeskFileName(raw: string): string {
  const withoutNulls = raw.replace(/\0/gu, "");
  // Drop both POSIX and Windows separators so callers cannot escape the target directory.
  const segments = withoutNulls.split(/[/\\]+/u);
  const lastSegment = segments[segments.length - 1] ?? "";
  let cleaned = lastSegment.replaceAll(/[\x00-\x1f\x7f]/gu, "").trim();
  while (cleaned.startsWith(".")) {
    cleaned = cleaned.slice(1).trim();
  }
  cleaned = cleaned.replaceAll("..", "_").replaceAll(/[<>:"|?*]/gu, "_");
  if (!cleaned || cleaned === "_") {
    return "download.bin";
  }
  return cleaned.length > 180 ? cleaned.slice(0, 180) : cleaned;
}

export interface DeskPointMappingInput {
  readonly clientX: number;
  readonly clientY: number;
  readonly rectLeft: number;
  readonly rectTop: number;
  readonly rectWidth: number;
  readonly rectHeight: number;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
}

export interface DeskLogicalPoint {
  readonly x: number;
  readonly y: number;
  readonly insideContent: boolean;
}

export function mapViewerPointToLogical(input: DeskPointMappingInput): DeskLogicalPoint {
  const {
    clientX,
    clientY,
    rectLeft,
    rectTop,
    rectWidth,
    rectHeight,
    videoWidth,
    videoHeight,
    logicalWidth,
    logicalHeight,
  } = input;

  if (
    rectWidth <= 0 ||
    rectHeight <= 0 ||
    videoWidth <= 0 ||
    videoHeight <= 0 ||
    logicalWidth <= 0 ||
    logicalHeight <= 0
  ) {
    return { x: 0, y: 0, insideContent: false };
  }

  const containerAspect = rectWidth / rectHeight;
  const videoAspect = videoWidth / videoHeight;

  let contentWidth = rectWidth;
  let contentHeight = rectHeight;
  let offsetX = 0;
  let offsetY = 0;

  if (containerAspect > videoAspect) {
    contentWidth = rectHeight * videoAspect;
    offsetX = (rectWidth - contentWidth) / 2;
  } else if (containerAspect < videoAspect) {
    contentHeight = rectWidth / videoAspect;
    offsetY = (rectHeight - contentHeight) / 2;
  }

  const relX = clientX - rectLeft - offsetX;
  const relY = clientY - rectTop - offsetY;
  const insideContent = relX >= 0 && relX <= contentWidth && relY >= 0 && relY <= contentHeight;

  const normX = Math.max(0, Math.min(1, relX / contentWidth));
  const normY = Math.max(0, Math.min(1, relY / contentHeight));

  return {
    x: normX * logicalWidth,
    y: normY * logicalHeight,
    insideContent,
  };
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

export type DeskFileControlMessage =
  | {
      readonly type: "file.offer";
      readonly transferId: string;
      readonly windowId: string;
      readonly kind: "image" | "file";
      readonly fileName: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly sha256: string;
      readonly chunkSize: number;
      readonly totalChunks: number;
    }
  | {
      readonly type: "file.resume";
      readonly transferId: string;
      readonly nextChunkIndex: number;
    }
  | {
      readonly type: "file.ack";
      readonly transferId: string;
      readonly receivedChunks: number;
      readonly totalChunks: number;
    }
  | {
      readonly type: "file.complete";
      readonly transferId: string;
      readonly ok: boolean;
      readonly message: string;
      readonly fallbackSavedPath?: string;
      readonly sha256Verified: boolean;
    }
  | {
      readonly type: "file.error";
      readonly transferId: string;
      readonly reason: string;
    }
  | {
      readonly type: "file.cancel";
      readonly transferId: string;
    };

export type DeskClipboardEnvelope =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly mimeType: "image/png"; readonly base64: string };

export interface DeskActionResultMessage {
  readonly type: "agent.action_result";
  readonly windowId: string;
  readonly action: "approval" | "inject";
  readonly decision?: "approve" | "reject";
  readonly method: "ax-press" | "shortcut" | "clipboard" | "file";
  readonly ok: boolean;
  readonly verified?: boolean;
  readonly postState?: DeskAgentTaskState;
  readonly message: string;
}

export interface DeskViewGeometryMessage {
  readonly type: "view.geometry";
  readonly mode: DeskViewMode;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly displayCount: number;
}

export interface DeskVirtualDisplayStateMessage {
  readonly type: "virtual_display.state";
  readonly enabled: boolean;
  readonly displayId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly orientation?: "portrait" | "landscape";
  readonly fittedWindowId?: string;
  readonly message?: string;
}

export interface DeskCatalogWindow {
  readonly windowId: string;
  readonly appId: DeskAgentAppId;
  readonly appName: string;
  readonly bundleId?: string;
  readonly windowTitle: string;
  readonly isAgent: boolean;
  readonly isMinimized: boolean;
  readonly width: number;
  readonly height: number;
}

export interface DeskWindowsCatalogMessage {
  readonly type: "windows.catalog";
  readonly windows: ReadonlyArray<DeskCatalogWindow>;
}

export type DeskHostControlFeedbackMessage =
  | DeskActionResultMessage
  | DeskViewGeometryMessage
  | DeskVirtualDisplayStateMessage
  | DeskWindowsCatalogMessage;

export interface DeskPhoneDisplaySpec {
  readonly width: number;
  readonly height: number;
  readonly orientation: "portrait" | "landscape";
}

function roundEven(value: number): number {
  return Math.max(320, Math.round(value / 2) * 2);
}

/**
 * Computes logical point dimensions for a 2x HiDPI macOS virtual display that
 * matches the mobile screen aspect ratio while staying wide enough for macOS apps.
 */
export function computePhoneVirtualDisplaySize(input: {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly orientation?: "portrait" | "landscape";
}): DeskPhoneDisplaySpec {
  const vw = Math.max(1, input.viewportWidth);
  const vh = Math.max(1, input.viewportHeight);
  const longSide = Math.max(vw, vh);
  const shortSide = Math.min(vw, vh);
  const ratio = Math.min(2.4, Math.max(1.2, longSide / shortSide));
  const orientation = input.orientation ?? (vw > vh ? "landscape" : "portrait");

  if (orientation === "landscape") {
    const targetHeight = 640;
    const width = Math.min(1600, roundEven(targetHeight * ratio));
    return { width, height: roundEven(targetHeight), orientation };
  }
  const targetWidth = 520;
  const height = Math.min(1280, roundEven(targetWidth * ratio));
  return { width: roundEven(targetWidth), height, orientation };
}

export interface DeskWindowThumbnailMessage {
  readonly type: "window.thumbnail";
  readonly windowId: string;
  readonly appId: DeskAgentAppId;
  readonly appName: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: "image/jpeg";
  readonly base64: string;
  readonly capturedAt: number;
}

const FILE_CHUNK_MAGIC = [0x4c, 0x44, 0x46, 0x31] as const; // "LDF1"
const AUDIO_PACKET_MAGIC = [0x4c, 0x41, 0x55, 0x31] as const; // "LAU1"

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export function encodeDeskFileChunk(input: {
  readonly transferId: string;
  readonly chunkIndex: number;
  readonly payload: Uint8Array;
}): Uint8Array {
  const idBytes = utf8Encoder.encode(input.transferId);
  if (idBytes.byteLength === 0 || idBytes.byteLength > 0xffff) {
    throw new RangeError("transferId length out of bounds");
  }
  const totalLen = 4 + 2 + idBytes.byteLength + 4 + input.payload.byteLength;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out.set(FILE_CHUNK_MAGIC, 0);
  view.setUint16(4, idBytes.byteLength, false);
  out.set(idBytes, 6);
  view.setUint32(6 + idBytes.byteLength, input.chunkIndex >>> 0, false);
  out.set(input.payload, 10 + idBytes.byteLength);
  return out;
}

export function decodeDeskFileChunk(buffer: ArrayBuffer | Uint8Array): {
  readonly transferId: string;
  readonly chunkIndex: number;
  readonly payload: Uint8Array;
} | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 10) return null;
  if (
    bytes[0] !== FILE_CHUNK_MAGIC[0] ||
    bytes[1] !== FILE_CHUNK_MAGIC[1] ||
    bytes[2] !== FILE_CHUNK_MAGIC[2] ||
    bytes[3] !== FILE_CHUNK_MAGIC[3]
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const idLen = view.getUint16(4, false);
  if (idLen === 0 || bytes.byteLength < 10 + idLen) return null;
  const transferId = utf8Decoder.decode(bytes.subarray(6, 6 + idLen));
  const chunkIndex = view.getUint32(6 + idLen, false);
  const payload = bytes.subarray(10 + idLen);
  return { transferId, chunkIndex, payload };
}

export interface DeskAudioPacket {
  readonly sampleRate: number;
  readonly channels: number;
  readonly seq: number;
  readonly flags: number;
  readonly pcmInt16: Int16Array;
}

export function encodeDeskAudioPacket(packet: DeskAudioPacket): Uint8Array {
  const pcmBytesLen = packet.pcmInt16.length * 2;
  const out = new Uint8Array(12 + pcmBytesLen);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out.set(AUDIO_PACKET_MAGIC, 0);
  view.setUint32(4, packet.sampleRate >>> 0, false);
  view.setUint8(8, packet.channels & 0xff);
  view.setUint16(9, packet.seq & 0xffff, false);
  view.setUint8(11, packet.flags & 0xff);
  for (let i = 0; i < packet.pcmInt16.length; i += 1) {
    view.setInt16(12 + i * 2, packet.pcmInt16[i] ?? 0, true);
  }
  return out;
}

export function decodeDeskAudioPacket(buffer: ArrayBuffer | Uint8Array): DeskAudioPacket | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 12) return null;
  if (
    bytes[0] !== AUDIO_PACKET_MAGIC[0] ||
    bytes[1] !== AUDIO_PACKET_MAGIC[1] ||
    bytes[2] !== AUDIO_PACKET_MAGIC[2] ||
    bytes[3] !== AUDIO_PACKET_MAGIC[3]
  ) {
    return null;
  }
  const pcmByteLen = bytes.byteLength - 12;
  if (pcmByteLen % 2 !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleRate = view.getUint32(4, false);
  const channels = view.getUint8(8);
  const seq = view.getUint16(9, false);
  const flags = view.getUint8(11);
  if (sampleRate < 8_000 || sampleRate > 192_000 || channels < 1 || channels > 2) {
    return null;
  }
  const sampleCount = pcmByteLen / 2;
  const pcmInt16 = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    pcmInt16[i] = view.getInt16(12 + i * 2, true);
  }
  return { sampleRate, channels, seq, flags, pcmInt16 };
}

export function parseDeskClipboardPayload(raw: string): DeskClipboardEnvelope | null {
  if (raw.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (obj.kind === "text" && typeof obj.text === "string") {
          return { kind: "text", text: obj.text };
        }
        if (
          obj.kind === "image" &&
          obj.mimeType === "image/png" &&
          typeof obj.base64 === "string"
        ) {
          return { kind: "image", mimeType: "image/png", base64: obj.base64 };
        }
      }
    } catch {
      // fall through to plain text compatibility
    }
  }
  return { kind: "text", text: raw };
}

export function createMonotonicSeqGuard() {
  let lastSeq = -1;
  return {
    accept(seq: number): boolean {
      if (!Number.isSafeInteger(seq) || seq <= lastSeq) {
        return false;
      }
      lastSeq = seq;
      return true;
    },
    current(): number {
      return lastSeq;
    },
  };
}
