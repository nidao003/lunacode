import {
  createMonotonicSeqGuard,
  DESK_DATA_CHANNELS,
  DESK_LIMITS,
  DESK_PROTOCOL_VERSION,
  type DeskActionResultMessage,
  type DeskCatalogWindow,
  type DeskConnectionType,
  type DeskControlMessage,
  type DeskFileControlMessage,
  type DeskQualityPreset,
  type DeskSignalingEnvelope,
  type DeskViewGeometryMessage,
  type DeskViewMode,
  type DeskVirtualDisplayStateMessage,
  type DeskWindowThumbnailMessage,
  encodeDeskFileChunk,
  isValidDeskEnvelope,
  parseDeskClipboardPayload,
  validateDeskSdpWhitelist,
} from "@t3tools/shared/lunaDeskProtocol";
import { useEffect, useRef, useState } from "react";

import {
  buildDeskSignalWsUrl,
  closeDeskSession,
  createDeskSession,
  type DeskSessionInfo,
  type DeskTurnCredentials,
  refreshDeskTurnCredentials,
  resolveEffectiveDeskServerUrl,
} from "./deskApi";
import { DeskAudioPlayer } from "./deskAudioPlayer";

export type DeskClientPhase =
  | "idle"
  | "requesting"
  | "waiting-consent"
  | "connecting"
  | "reconnecting"
  | "live"
  | "ended"
  | "error";

export interface DeskStatsSnapshot {
  readonly connectionType: DeskConnectionType;
  readonly rttMs: number | null;
  readonly fps: number | null;
  readonly kbps: number | null;
}

export interface DeskFileTransferState {
  readonly transferId: string;
  readonly fileName: string;
  readonly status: "hashing" | "uploading" | "completed" | "error" | "cancelled";
  readonly receivedChunks: number;
  readonly totalChunks: number;
  readonly sha256Verified?: boolean;
  readonly message?: string;
  readonly fallbackSavedPath?: string;
}

export type DeskRemoteClipboard =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly url: string; readonly blob: Blob };

export interface UseLunaDeskSessionResult {
  readonly phase: DeskClientPhase;
  readonly session: DeskSessionInfo | null;
  readonly error: string | null;
  readonly stats: DeskStatsSnapshot;
  readonly remoteStream: MediaStream | null;
  readonly clipboardFeedback: string | null;
  readonly remoteClipboard: DeskRemoteClipboard | null;
  readonly fileTransfer: DeskFileTransferState | null;
  readonly lastActionResult: DeskActionResultMessage | null;
  readonly viewGeometry: DeskViewGeometryMessage | null;
  readonly virtualDisplay: DeskVirtualDisplayStateMessage | null;
  readonly catalogWindows: ReadonlyArray<DeskCatalogWindow>;
  readonly windowThumbnails: Readonly<Record<string, DeskWindowThumbnailMessage>>;
  readonly connect: (environmentId: string, windowId?: string) => Promise<void>;
  readonly disconnect: () => Promise<void>;
  readonly triggerIceRestart: () => Promise<void>;
  readonly sendControl: (msg: DeskControlMessage) => boolean;
  readonly sendTextInput: (
    text: string,
    options?: { readonly sendEnter?: boolean; readonly windowId?: string },
  ) => boolean;
  readonly setVirtualDisplay: (input: {
    readonly enabled: boolean;
    readonly width?: number;
    readonly height?: number;
    readonly orientation?: "portrait" | "landscape";
    readonly fitWindowId?: string;
  }) => boolean;
  readonly fitWindowToVirtualDisplay: (windowId: string) => boolean;
  readonly adjustWindowZoom: (direction: "in" | "out" | "reset", windowId?: string) => boolean;
  readonly requestWindowsCatalog: () => boolean;
  readonly sendClipboardText: (text: string) => boolean;
  readonly sendClipboardImage: (blob: Blob) => Promise<boolean>;
  readonly sendFileToWindow: (input: {
    readonly windowId: string;
    readonly file: File;
    readonly kind: "image" | "file";
  }) => Promise<boolean>;
  readonly cancelFileTransfer: () => void;
  readonly setThumbnailsSubscribed: (
    enabled: boolean,
    options?: { readonly intervalMs?: number; readonly maxWidth?: number },
  ) => void;
  readonly selectView: (
    mode: DeskViewMode,
    target?: { displayId?: string; windowId?: string },
  ) => void;
  readonly setQuality: (preset: DeskQualityPreset) => void;
  readonly setAudioEnabled: (enabled: boolean) => void;
}

const WS_BACKOFF_SCHEDULE_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const WS_MAX_RECONNECT_ELAPSED_MS = 30_000;

interface ActiveFileUpload {
  readonly transferId: string;
  readonly bytes: Uint8Array;
  readonly chunkSize: number;
  readonly totalChunks: number;
  readonly fileName: string;
  cancelled: boolean;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return new Blob([out], { type: mimeType });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function waitForBufferedAmountLow(dc: RTCDataChannel): Promise<void> {
  if (dc.bufferedAmount <= DESK_LIMITS.fileBackpressureHighWaterBytes) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    dc.bufferedAmountLowThreshold = DESK_LIMITS.fileBackpressureLowWaterBytes;
    const finish = () => {
      dc.removeEventListener("bufferedamountlow", finish);
      dc.removeEventListener("close", finish);
      resolve();
    };
    dc.addEventListener("bufferedamountlow", finish, { once: true });
    dc.addEventListener("close", finish, { once: true });
  });
}

function generateTransferId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    return bytesToHex(buf);
  }
  return `tx${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;
}

export function useLunaDeskSession(): UseLunaDeskSessionResult {
  const [phase, setPhase] = useState<DeskClientPhase>("idle");
  const [session, setSession] = useState<DeskSessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [clipboardFeedback, setClipboardFeedback] = useState<string | null>(null);
  const [remoteClipboard, setRemoteClipboard] = useState<DeskRemoteClipboard | null>(null);
  const [fileTransfer, setFileTransfer] = useState<DeskFileTransferState | null>(null);
  const [lastActionResult, setLastActionResult] = useState<DeskActionResultMessage | null>(null);
  const [viewGeometry, setViewGeometry] = useState<DeskViewGeometryMessage | null>(null);
  const [virtualDisplay, setVirtualDisplayState] = useState<DeskVirtualDisplayStateMessage | null>(
    null,
  );
  const [catalogWindows, setCatalogWindows] = useState<ReadonlyArray<DeskCatalogWindow>>([]);
  const [windowThumbnails, setWindowThumbnails] = useState<
    Readonly<Record<string, DeskWindowThumbnailMessage>>
  >({});
  const [stats, setStats] = useState<DeskStatsSnapshot>({
    connectionType: "unknown",
    rttMs: null,
    fps: null,
    kbps: null,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const controlDcRef = useRef<RTCDataChannel | null>(null);
  const clipboardDcRef = useRef<RTCDataChannel | null>(null);
  const fileDcRef = useRef<RTCDataChannel | null>(null);
  const audioDcRef = useRef<RTCDataChannel | null>(null);
  const thumbsDcRef = useRef<RTCDataChannel | null>(null);
  const audioPlayerRef = useRef<DeskAudioPlayer | null>(null);
  const seqRef = useRef(0);
  const sessionRef = useRef<DeskSessionInfo | null>(null);
  const statsTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectStartedAtRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const terminalStateRef = useRef(false);
  const lastBytesRef = useRef<{ bytes: number; ts: number } | null>(null);
  const activeUploadRef = useRef<ActiveFileUpload | null>(null);
  const remoteImageUrlRef = useRef<string | null>(null);

  const clearTimers = () => {
    if (statsTimerRef.current !== null) {
      window.clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  };

  const cleanupMedia = () => {
    intentionalCloseRef.current = true;
    clearTimers();
    if (activeUploadRef.current) {
      activeUploadRef.current.cancelled = true;
      activeUploadRef.current = null;
    }
    if (remoteImageUrlRef.current) {
      URL.revokeObjectURL(remoteImageUrlRef.current);
      remoteImageUrlRef.current = null;
    }
    audioPlayerRef.current?.dispose();
    audioPlayerRef.current = null;
    try {
      controlDcRef.current?.close();
      clipboardDcRef.current?.close();
      fileDcRef.current?.close();
      audioDcRef.current?.close();
      thumbsDcRef.current?.close();
      pcRef.current?.close();
      wsRef.current?.close();
    } catch {
      // ignore close races
    }
    controlDcRef.current = null;
    clipboardDcRef.current = null;
    fileDcRef.current = null;
    audioDcRef.current = null;
    thumbsDcRef.current = null;
    pcRef.current = null;
    wsRef.current = null;
    lastBytesRef.current = null;
    reconnectStartedAtRef.current = null;
    reconnectAttemptRef.current = 0;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases PeerConnection, WebSocket, AudioContext, and ObjectURL handles on unmount.
  useEffect(
    () => () => {
      intentionalCloseRef.current = true;
      if (statsTimerRef.current !== null) {
        window.clearInterval(statsTimerRef.current);
        statsTimerRef.current = null;
      }
      if (pingTimerRef.current !== null) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (remoteImageUrlRef.current) {
        URL.revokeObjectURL(remoteImageUrlRef.current);
        remoteImageUrlRef.current = null;
      }
      audioPlayerRef.current?.dispose();
      audioPlayerRef.current = null;
      try {
        controlDcRef.current?.close();
        clipboardDcRef.current?.close();
        fileDcRef.current?.close();
        audioDcRef.current?.close();
        thumbsDcRef.current?.close();
        pcRef.current?.close();
        wsRef.current?.close();
      } catch {
        // ignore close races
      }
      controlDcRef.current = null;
      clipboardDcRef.current = null;
      fileDcRef.current = null;
      audioDcRef.current = null;
      thumbsDcRef.current = null;
      pcRef.current = null;
      wsRef.current = null;
      lastBytesRef.current = null;
    },
    [],
  );

  const sendSignal = (type: DeskSignalingEnvelope["type"], payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    const current = sessionRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !current) return;
    const envelope: DeskSignalingEnvelope = {
      v: DESK_PROTOCOL_VERSION,
      type,
      session_id: current.sessionId,
      seq: seqRef.current++,
      ts: Date.now(),
      payload,
    };
    ws.send(JSON.stringify(envelope));
  };

  const toRtcIceServers = (turn: DeskTurnCredentials | null): RTCIceServer[] =>
    turn?.iceServers
      ? turn.iceServers.map((server) => ({
          urls: [...server.urls],
          ...(server.username !== undefined ? { username: server.username } : {}),
          ...(server.credential !== undefined ? { credential: server.credential } : {}),
        }))
      : [];

  const startStatsPolling = (pc: RTCPeerConnection) => {
    if (statsTimerRef.current !== null) {
      window.clearInterval(statsTimerRef.current);
    }
    statsTimerRef.current = window.setInterval(async () => {
      try {
        const report = await pc.getStats();
        let connectionType: DeskConnectionType = "unknown";
        let rttMs: number | null = null;
        let fps: number | null = null;
        let bytesReceived = 0;

        const candidates = new Map<string, { candidateType?: string; address?: string }>();
        report.forEach((entry) => {
          if (entry.type === "local-candidate" || entry.type === "remote-candidate") {
            candidates.set(entry.id, {
              candidateType: entry.candidateType,
              address: entry.address,
            });
          }
        });

        report.forEach((entry) => {
          if (entry.type === "candidate-pair" && entry.state === "succeeded" && entry.nominated) {
            if (typeof entry.currentRoundTripTime === "number") {
              rttMs = Math.round(entry.currentRoundTripTime * 1000);
            }
            const local = candidates.get(entry.localCandidateId);
            const remote = candidates.get(entry.remoteCandidateId);
            if (local?.candidateType === "relay" || remote?.candidateType === "relay") {
              connectionType = "turn";
            } else if (local?.candidateType === "srflx" || remote?.candidateType === "srflx") {
              connectionType = "p2p";
            } else if (local?.candidateType === "host" && remote?.candidateType === "host") {
              connectionType = "lan";
            }
          }
          if (entry.type === "inbound-rtp" && entry.kind === "video") {
            if (typeof entry.framesPerSecond === "number") {
              fps = Math.round(entry.framesPerSecond);
            }
            if (typeof entry.bytesReceived === "number") {
              bytesReceived = entry.bytesReceived;
            }
          }
        });

        const now = Date.now();
        let kbps: number | null = null;
        if (lastBytesRef.current && bytesReceived >= lastBytesRef.current.bytes) {
          const dt = (now - lastBytesRef.current.ts) / 1000;
          if (dt > 0) {
            kbps = Math.round(((bytesReceived - lastBytesRef.current.bytes) * 8) / 1000 / dt);
          }
        }
        lastBytesRef.current = { bytes: bytesReceived, ts: now };
        setStats({ connectionType, rttMs, fps, kbps });
      } catch {
        // ignore transient stats failure
      }
    }, 2000);
  };

  const pumpFileChunks = async (upload: ActiveFileUpload, startIndex: number) => {
    const dc = fileDcRef.current;
    if (!dc || dc.readyState !== "open") {
      setFileTransfer({
        transferId: upload.transferId,
        fileName: upload.fileName,
        status: "error",
        receivedChunks: startIndex,
        totalChunks: upload.totalChunks,
        message: "文件通道未就绪",
      });
      return;
    }

    setFileTransfer({
      transferId: upload.transferId,
      fileName: upload.fileName,
      status: "uploading",
      receivedChunks: startIndex,
      totalChunks: upload.totalChunks,
    });

    for (let idx = startIndex; idx < upload.totalChunks; idx += 1) {
      if (upload.cancelled || dc.readyState !== "open") {
        return;
      }
      await waitForBufferedAmountLow(dc);
      if (upload.cancelled || dc.readyState !== "open") {
        return;
      }
      const start = idx * upload.chunkSize;
      const end = Math.min(upload.bytes.byteLength, start + upload.chunkSize);
      const frame = encodeDeskFileChunk({
        transferId: upload.transferId,
        chunkIndex: idx,
        payload: upload.bytes.subarray(start, end),
      });
      const copy = new Uint8Array(frame.byteLength);
      copy.set(frame);
      dc.send(copy);
    }
  };

  const handleFileChannelMessage = (data: unknown) => {
    if (typeof data !== "string") return;
    let parsed: DeskFileControlMessage;
    try {
      parsed = JSON.parse(data) as DeskFileControlMessage;
    } catch {
      return;
    }
    const upload = activeUploadRef.current;
    if (parsed.type === "file.resume" && upload && parsed.transferId === upload.transferId) {
      void pumpFileChunks(upload, parsed.nextChunkIndex);
      return;
    }
    if (parsed.type === "file.ack" && upload && parsed.transferId === upload.transferId) {
      setFileTransfer({
        transferId: upload.transferId,
        fileName: upload.fileName,
        status: "uploading",
        receivedChunks: parsed.receivedChunks,
        totalChunks: parsed.totalChunks,
      });
      return;
    }
    if (parsed.type === "file.complete") {
      if (upload && parsed.transferId === upload.transferId) {
        activeUploadRef.current = null;
      }
      setFileTransfer((prev) => ({
        transferId: parsed.transferId,
        fileName: prev?.fileName ?? "file",
        status: parsed.ok ? "completed" : "error",
        receivedChunks: prev?.totalChunks ?? 1,
        totalChunks: prev?.totalChunks ?? 1,
        sha256Verified: parsed.sha256Verified,
        message: parsed.message,
        ...(parsed.fallbackSavedPath !== undefined
          ? { fallbackSavedPath: parsed.fallbackSavedPath }
          : {}),
      }));
      return;
    }
    if (parsed.type === "file.error") {
      if (upload && parsed.transferId === upload.transferId) {
        activeUploadRef.current = null;
      }
      setFileTransfer((prev) => ({
        transferId: parsed.transferId,
        fileName: prev?.fileName ?? "file",
        status: "error",
        receivedChunks: prev?.receivedChunks ?? 0,
        totalChunks: prev?.totalChunks ?? 1,
        message: `传输失败：${parsed.reason}`,
      }));
    }
  };

  const handleClipboardChannelMessage = (data: unknown) => {
    if (typeof data !== "string" || data.length > DESK_LIMITS.maxClipboardImageBytes * 1.4) {
      return;
    }
    const envelope = parseDeskClipboardPayload(data);
    if (!envelope) return;

    if (envelope.kind === "text") {
      if (envelope.text.length > DESK_LIMITS.maxClipboardTextBytes) return;
      if (remoteImageUrlRef.current) {
        URL.revokeObjectURL(remoteImageUrlRef.current);
        remoteImageUrlRef.current = null;
      }
      setRemoteClipboard({ kind: "text", text: envelope.text });
      void navigator.clipboard?.writeText(envelope.text).then(
        () => setClipboardFeedback("已同步被控端文本剪贴板"),
        () => setClipboardFeedback("已收到被控端文本剪贴板，点击可手动复制"),
      );
      return;
    }

    if (envelope.kind === "image") {
      try {
        const blob = base64ToBlob(envelope.base64, envelope.mimeType);
        if (blob.size > DESK_LIMITS.maxClipboardImageBytes) return;
        if (remoteImageUrlRef.current) {
          URL.revokeObjectURL(remoteImageUrlRef.current);
        }
        const url = URL.createObjectURL(blob);
        remoteImageUrlRef.current = url;
        setRemoteClipboard({ kind: "image", url, blob });
        if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
          void navigator.clipboard.write([new ClipboardItem({ [envelope.mimeType]: blob })]).then(
            () => setClipboardFeedback("已同步被控端图片剪贴板"),
            () => setClipboardFeedback("已收到被控端截图，请在预览栏点击复制"),
          );
        } else {
          setClipboardFeedback("已收到被控端截图");
        }
      } catch {
        setClipboardFeedback("解析被控端剪贴板图片失败");
      }
    }
  };

  const bindDataChannel = (dc: RTCDataChannel) => {
    switch (dc.label) {
      case DESK_DATA_CHANNELS.control:
        dc.onmessage = (event) => {
          if (typeof event.data !== "string") return;
          try {
            const parsed = JSON.parse(event.data) as Record<string, unknown>;
            if (parsed.type === "agent.action_result") {
              setLastActionResult(parsed as unknown as DeskActionResultMessage);
            } else if (parsed.type === "view.geometry") {
              setViewGeometry(parsed as unknown as DeskViewGeometryMessage);
            } else if (parsed.type === "virtual_display.state") {
              setVirtualDisplayState(parsed as unknown as DeskVirtualDisplayStateMessage);
            } else if (parsed.type === "windows.catalog" && Array.isArray(parsed.windows)) {
              setCatalogWindows(parsed.windows as ReadonlyArray<DeskCatalogWindow>);
            }
          } catch {
            // ignore malformed control feedback
          }
        };
        controlDcRef.current = dc;
        break;
      case DESK_DATA_CHANNELS.clipboard:
        dc.onmessage = (event) => handleClipboardChannelMessage(event.data);
        clipboardDcRef.current = dc;
        break;
      case DESK_DATA_CHANNELS.file:
        dc.binaryType = "arraybuffer";
        dc.onmessage = (event) => handleFileChannelMessage(event.data);
        fileDcRef.current = dc;
        break;
      case DESK_DATA_CHANNELS.audio:
        dc.binaryType = "arraybuffer";
        dc.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            audioPlayerRef.current?.pushPacket(event.data);
          }
        };
        audioDcRef.current = dc;
        break;
      case DESK_DATA_CHANNELS.thumbs:
        dc.onmessage = (event) => {
          if (typeof event.data !== "string") return;
          try {
            const parsed = JSON.parse(event.data) as Record<string, unknown>;
            if (
              parsed.type === "window.thumbnail" &&
              typeof parsed.windowId === "string" &&
              parsed.mimeType === "image/jpeg" &&
              typeof parsed.base64 === "string"
            ) {
              const thumb = parsed as unknown as DeskWindowThumbnailMessage;
              setWindowThumbnails((prev) => ({
                ...prev,
                [thumb.windowId]: thumb,
              }));
            }
          } catch {
            // ignore malformed thumbnail payload
          }
        };
        thumbsDcRef.current = dc;
        break;
      default:
        break;
    }
  };

  const setupPeerConnection = (turn: DeskTurnCredentials | null) => {
    const pc = new RTCPeerConnection({
      iceServers: toRtcIceServers(turn),
    });
    pcRef.current = pc;

    bindDataChannel(pc.createDataChannel(DESK_DATA_CHANNELS.control, { ordered: true }));
    bindDataChannel(pc.createDataChannel(DESK_DATA_CHANNELS.clipboard, { ordered: true }));
    bindDataChannel(pc.createDataChannel(DESK_DATA_CHANNELS.file, { ordered: true }));
    bindDataChannel(
      pc.createDataChannel(DESK_DATA_CHANNELS.audio, {
        ordered: false,
        maxRetransmits: 0,
      }),
    );
    bindDataChannel(pc.createDataChannel(DESK_DATA_CHANNELS.thumbs, { ordered: true }));
    pc.ondatachannel = (event) => bindDataChannel(event.channel);

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      setRemoteStream(stream);
    };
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
      const st = pc.iceConnectionState;
      if (st === "connected" || st === "completed") {
        setPhase("live");
        sendSignal("state.update", { sessionState: "live" });
      } else if (st === "disconnected") {
        setPhase("reconnecting");
      } else if (st === "failed") {
        setPhase("reconnecting");
        void pc.createOffer({ iceRestart: true }).then((offer) => {
          if (!offer.sdp || !validateDeskSdpWhitelist(offer.sdp).ok) return;
          return pc.setLocalDescription(offer).then(() => {
            sendSignal("ice.restart", { sdp: offer.sdp });
          });
        });
      }
    };
    startStatsPolling(pc);
    return pc;
  };

  const triggerIceRestart = async () => {
    const pc = pcRef.current;
    if (!pc) return;
    setPhase("reconnecting");
    const current = sessionRef.current;
    if (current) {
      const refreshed = await refreshDeskTurnCredentials(current.sessionId).catch(() => null);
      if (refreshed?.turnCredentials.iceServers) {
        pc.setConfiguration({ iceServers: toRtcIceServers(refreshed.turnCredentials) });
      }
    }
    const offer = await pc.createOffer({ iceRestart: true });
    if (!offer.sdp || !validateDeskSdpWhitelist(offer.sdp).ok) return;
    await pc.setLocalDescription(offer);
    sendSignal("ice.restart", { sdp: offer.sdp });
  };

  const connect = async (environmentId: string, windowId?: string) => {
    cleanupMedia();
    intentionalCloseRef.current = false;
    terminalStateRef.current = false;
    setError(null);
    setFileTransfer(null);
    setLastActionResult(null);
    setViewGeometry(null);
    setVirtualDisplayState(null);
    setCatalogWindows([]);
    setWindowThumbnails({});
    setRemoteClipboard(null);
    setPhase("requesting");
    try {
      const serverUrl = resolveEffectiveDeskServerUrl();
      if (!serverUrl) throw new Error("未配置自建 Connect 服务地址");

      const created = await createDeskSession({
        environmentId,
        ...(windowId !== undefined ? { windowId } : {}),
      });
      sessionRef.current = created.session;
      setSession(created.session);
      seqRef.current = 0;

      if (!audioPlayerRef.current) {
        audioPlayerRef.current = new DeskAudioPlayer();
      }

      if (created.session.state === "pending") {
        setPhase("waiting-consent");
      } else {
        setPhase("connecting");
      }

      const wsUrl = buildDeskSignalWsUrl({
        serverUrl,
        sessionId: created.session.sessionId,
        signalToken: created.viewerSignalToken,
      });
      const seqGuard = createMonotonicSeqGuard();
      let activeTurn = created.turnCredentials;
      let offerSent = false;

      const openPeerAndOffer = async () => {
        offerSent = true;
        const pc = setupPeerConnection(activeTurn);
        pc.addTransceiver("video", { direction: "recvonly" });
        const offer = await pc.createOffer();
        if (offer.sdp) {
          const check = validateDeskSdpWhitelist(offer.sdp);
          if (!check.ok) {
            throw new Error(`Offer SDP 未通过白名单检查：${check.reason}`);
          }
        }
        await pc.setLocalDescription(offer);
        sendSignal("sdp.offer", { sdp: offer.sdp ?? "" });
      };

      const startPingLoop = () => {
        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
        }
        pingTimerRef.current = window.setInterval(() => {
          sendSignal("ping", {});
        }, 20_000);
      };

      const openSignalingSocket = (isReconnect: boolean) => {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          reconnectStartedAtRef.current = null;
          reconnectAttemptRef.current = 0;
          startPingLoop();
          if (!isReconnect) {
            if (created.session.state === "approved" && !offerSent) {
              void openPeerAndOffer().catch((err) => {
                setError(err instanceof Error ? err.message : "建立 WebRTC 连接失败");
                setPhase("error");
              });
            }
            return;
          }
          const pc = pcRef.current;
          if (!pc && created.session.state === "approved" && !offerSent) {
            void openPeerAndOffer().catch(() => undefined);
          } else if (
            pc &&
            (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")
          ) {
            void triggerIceRestart().catch(() => undefined);
          }
        };

        ws.onmessage = async (event) => {
          try {
            const raw: unknown = JSON.parse(String(event.data));
            if (!isValidDeskEnvelope(raw)) return;
            if (raw.seq !== 0 && !seqGuard.accept(raw.seq)) return;

            if (raw.type === "session.approved") {
              if (!activeTurn) {
                const refreshed = await refreshDeskTurnCredentials(created.session.sessionId).catch(
                  () => null,
                );
                if (refreshed) {
                  activeTurn = refreshed.turnCredentials;
                }
              }
              setPhase("connecting");
              if (!offerSent) {
                await openPeerAndOffer();
              }
            } else if (raw.type === "session.rejected") {
              terminalStateRef.current = true;
              setError("被控端拒绝了本次远程控制请求。");
              setPhase("ended");
              cleanupMedia();
            } else if (raw.type === "session.expired") {
              terminalStateRef.current = true;
              setError("等待被控端确认超时（60 秒）。");
              setPhase("ended");
              cleanupMedia();
            } else if (raw.type === "session.close") {
              terminalStateRef.current = true;
              setPhase("ended");
              cleanupMedia();
            } else if (raw.type === "sdp.answer" && typeof raw.payload.sdp === "string") {
              if (!validateDeskSdpWhitelist(raw.payload.sdp).ok) {
                terminalStateRef.current = true;
                setError("收到异常 Answer SDP，已拒绝。");
                setPhase("error");
                cleanupMedia();
                return;
              }
              await pcRef.current?.setRemoteDescription({ type: "answer", sdp: raw.payload.sdp });
            } else if (raw.type === "sdp.offer" && typeof raw.payload.sdp === "string") {
              if (!validateDeskSdpWhitelist(raw.payload.sdp).ok) return;
              const pc = pcRef.current ?? setupPeerConnection(activeTurn);
              await pc.setRemoteDescription({ type: "offer", sdp: raw.payload.sdp });
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              sendSignal("sdp.answer", { sdp: answer.sdp ?? "" });
            } else if (
              raw.type === "ice.candidate" &&
              typeof raw.payload.candidate === "string" &&
              pcRef.current
            ) {
              await pcRef.current.addIceCandidate({
                candidate: raw.payload.candidate,
                sdpMid: typeof raw.payload.sdpMid === "string" ? raw.payload.sdpMid : null,
                sdpMLineIndex:
                  typeof raw.payload.sdpMLineIndex === "number" ? raw.payload.sdpMLineIndex : null,
              });
            }
          } catch {
            // ignore malformed signaling packet
          }
        };

        ws.onclose = () => {
          if (wsRef.current !== ws) return;
          if (pingTimerRef.current !== null) {
            window.clearInterval(pingTimerRef.current);
            pingTimerRef.current = null;
          }
          if (intentionalCloseRef.current || terminalStateRef.current) return;

          const now = Date.now();
          const startedAt = reconnectStartedAtRef.current ?? now;
          reconnectStartedAtRef.current = startedAt;
          if (now - startedAt >= WS_MAX_RECONNECT_ELAPSED_MS) {
            setError("信令通道断线超过 30 秒，请手动重连。");
            setPhase("error");
            return;
          }
          const delay =
            WS_BACKOFF_SCHEDULE_MS[
              Math.min(reconnectAttemptRef.current, WS_BACKOFF_SCHEDULE_MS.length - 1)
            ] ?? 15_000;
          reconnectAttemptRef.current += 1;
          setPhase("reconnecting");
          reconnectTimerRef.current = window.setTimeout(() => {
            openSignalingSocket(true);
          }, delay);
        };

        ws.onerror = () => {
          // Let onclose drive exponential backoff reconnection.
        };
      };

      openSignalingSocket(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "发起远程桌面失败");
      setPhase("error");
    }
  };

  const disconnect = async () => {
    const current = sessionRef.current;
    terminalStateRef.current = true;
    sendSignal("session.close", { reason: "closed_by_user" });
    cleanupMedia();
    if (current) {
      await closeDeskSession(current.sessionId).catch(() => undefined);
    }
    sessionRef.current = null;
    setSession(null);
    setRemoteStream(null);
    setFileTransfer(null);
    setViewGeometry(null);
    setVirtualDisplayState(null);
    setCatalogWindows([]);
    setWindowThumbnails({});
    setRemoteClipboard(null);
    setPhase("idle");
  };

  const sendControl = (msg: DeskControlMessage): boolean => {
    const dc = controlDcRef.current;
    if (!dc || dc.readyState !== "open") return false;
    dc.send(JSON.stringify(msg));
    return true;
  };

  const sendTextInput = (
    text: string,
    options?: { readonly sendEnter?: boolean; readonly windowId?: string },
  ): boolean => {
    if (!text) return false;
    return sendControl({
      type: "text.input",
      text,
      ...(options?.sendEnter !== undefined ? { sendEnter: options.sendEnter } : {}),
      ...(options?.windowId !== undefined ? { windowId: options.windowId } : {}),
    });
  };

  const setVirtualDisplay = (input: {
    readonly enabled: boolean;
    readonly width?: number;
    readonly height?: number;
    readonly orientation?: "portrait" | "landscape";
    readonly fitWindowId?: string;
  }): boolean =>
    sendControl({
      type: "virtual_display.set",
      enabled: input.enabled,
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
      ...(input.orientation !== undefined ? { orientation: input.orientation } : {}),
      ...(input.fitWindowId !== undefined ? { fitWindowId: input.fitWindowId } : {}),
    });

  const fitWindowToVirtualDisplay = (windowId: string): boolean =>
    sendControl({ type: "window.fit", windowId });

  const adjustWindowZoom = (direction: "in" | "out" | "reset", windowId?: string): boolean =>
    sendControl({
      type: "window.zoom",
      direction,
      ...(windowId !== undefined ? { windowId } : {}),
    });

  const requestWindowsCatalog = (): boolean => sendControl({ type: "windows.list" });

  const sendClipboardText = (text: string): boolean => {
    if (new TextEncoder().encode(text).length > DESK_LIMITS.maxClipboardTextBytes) {
      setClipboardFeedback("文本超过 1MB 剪贴板上限，已拒绝发送。");
      return false;
    }
    const dc = clipboardDcRef.current;
    if (!dc || dc.readyState !== "open") {
      setClipboardFeedback("剪贴板通道未就绪。");
      return false;
    }
    dc.send(JSON.stringify({ kind: "text", text }));
    setClipboardFeedback("已发送文本到被控端剪贴板");
    return true;
  };

  const sendClipboardImage = async (blob: Blob): Promise<boolean> => {
    if (blob.size > DESK_LIMITS.maxClipboardImageBytes) {
      setClipboardFeedback("图片超过 10MB 剪贴板上限，已拒绝发送。");
      return false;
    }
    const dc = clipboardDcRef.current;
    if (!dc || dc.readyState !== "open") {
      setClipboardFeedback("剪贴板通道未就绪。");
      return false;
    }
    const base64 = arrayBufferToBase64(await blob.arrayBuffer());
    dc.send(JSON.stringify({ kind: "image", mimeType: "image/png", base64 }));
    setClipboardFeedback("已发送图片到被控端剪贴板");
    return true;
  };

  const sendFileToWindow = async (input: {
    readonly windowId: string;
    readonly file: File;
    readonly kind: "image" | "file";
  }): Promise<boolean> => {
    const dc = fileDcRef.current;
    if (!dc || dc.readyState !== "open") {
      setFileTransfer({
        transferId: "offline",
        fileName: input.file.name,
        status: "error",
        receivedChunks: 0,
        totalChunks: 1,
        message: "文件传输通道未就绪",
      });
      return false;
    }
    if (input.file.size > DESK_LIMITS.maxFileTransferBytes) {
      setFileTransfer({
        transferId: "oversize",
        fileName: input.file.name,
        status: "error",
        receivedChunks: 0,
        totalChunks: 1,
        message: "文件超过 100MB 传输上限",
      });
      return false;
    }

    if (activeUploadRef.current) {
      activeUploadRef.current.cancelled = true;
    }

    const transferId = generateTransferId();
    const chunkSize = DESK_LIMITS.fileChunkBytes;
    const totalChunks = input.file.size === 0 ? 0 : Math.ceil(input.file.size / chunkSize);

    setFileTransfer({
      transferId,
      fileName: input.file.name,
      status: "hashing",
      receivedChunks: 0,
      totalChunks,
      message: "正在计算 SHA-256 校验值…",
    });

    const buffer = await input.file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    const sha256 = bytesToHex(new Uint8Array(digest));

    activeUploadRef.current = {
      transferId,
      bytes,
      chunkSize,
      totalChunks,
      fileName: input.file.name,
      cancelled: false,
    };

    const offer: DeskFileControlMessage = {
      type: "file.offer",
      transferId,
      windowId: input.windowId,
      kind: input.kind,
      fileName: input.file.name,
      mimeType: input.file.type || "application/octet-stream",
      sizeBytes: input.file.size,
      sha256,
      chunkSize,
      totalChunks,
    };
    dc.send(JSON.stringify(offer));
    return true;
  };

  const cancelFileTransfer = () => {
    const upload = activeUploadRef.current;
    if (!upload) return;
    upload.cancelled = true;
    activeUploadRef.current = null;
    const dc = fileDcRef.current;
    if (dc && dc.readyState === "open") {
      dc.send(JSON.stringify({ type: "file.cancel", transferId: upload.transferId }));
    }
    setFileTransfer({
      transferId: upload.transferId,
      fileName: upload.fileName,
      status: "cancelled",
      receivedChunks: 0,
      totalChunks: upload.totalChunks,
      message: "已取消传输",
    });
  };

  const setThumbnailsSubscribed = (
    enabled: boolean,
    options?: { readonly intervalMs?: number; readonly maxWidth?: number },
  ) => {
    sendControl({
      type: "thumbnails.subscribe",
      enabled,
      ...(options?.intervalMs !== undefined ? { intervalMs: options.intervalMs } : {}),
      ...(options?.maxWidth !== undefined ? { maxWidth: options.maxWidth } : {}),
    });
  };

  const selectView = (mode: DeskViewMode, target?: { displayId?: string; windowId?: string }) => {
    sendControl({ type: "view.select", mode, ...target });
  };

  const setQuality = (preset: DeskQualityPreset) => {
    sendControl({ type: "quality.set", preset });
  };

  const setAudioEnabled = (enabled: boolean) => {
    if (!audioPlayerRef.current) {
      audioPlayerRef.current = new DeskAudioPlayer();
    }
    if (enabled) {
      audioPlayerRef.current.enable();
    } else {
      audioPlayerRef.current.disable();
    }
    sendControl({ type: "audio.set", enabled });
  };

  return {
    phase,
    session,
    error,
    stats,
    remoteStream,
    clipboardFeedback,
    remoteClipboard,
    fileTransfer,
    lastActionResult,
    viewGeometry,
    virtualDisplay,
    catalogWindows,
    windowThumbnails,
    connect,
    disconnect,
    triggerIceRestart,
    sendControl,
    sendTextInput,
    setVirtualDisplay,
    fitWindowToVirtualDisplay,
    adjustWindowZoom,
    requestWindowsCatalog,
    sendClipboardText,
    sendClipboardImage,
    sendFileToWindow,
    cancelFileTransfer,
    setThumbnailsSubscribed,
    selectView,
    setQuality,
    setAudioEnabled,
  };
}
