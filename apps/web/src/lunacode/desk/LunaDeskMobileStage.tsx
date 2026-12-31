import {
  computeMultiDisplayBounds,
  type DeskActionResultMessage,
  type DeskControlMessage,
  type DeskQualityPreset,
  type DeskViewGeometryMessage,
  type DeskViewMode,
  type DeskWindowThumbnailMessage,
  mapViewerPointToLogical,
} from "@t3tools/shared/lunaDeskProtocol";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ClipboardCopyIcon,
  EyeIcon,
  EyeOffIcon,
  FileUpIcon,
  ImageUpIcon,
  KeyboardIcon,
  LayoutGridIcon,
  LockIcon,
  MicIcon,
  MicOffIcon,
  MonitorIcon,
  PaperclipIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  type DeskDeviceSummary,
  type DeskRemoteWindow,
  formatDeskReason,
  formatDeskTaskState,
  recordDeskAgentAudit,
  setDeskDeviceMuted,
} from "./deskApi";
import { getDeskAppMonogram, getWindowBadgeClasses } from "./deskUiMeta";
import { LunaMoonWatermark } from "./LunaMoonWatermark";
import type {
  DeskClientPhase,
  DeskFileTransferState,
  DeskRemoteClipboard,
  DeskStatsSnapshot,
} from "./useLunaDeskSession";

type MobileSheet = "none" | "windows" | "keyboard" | "voice" | "files" | "more";
type ModKey = "meta" | "ctrl" | "alt" | "shift";

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export interface LunaDeskMobileStageProps {
  readonly device: DeskDeviceSummary;
  readonly sessionId: string | null;
  readonly selectedWindowId: string | null;
  readonly initialTouchMode?: "trackpad" | "direct";
  readonly phase: DeskClientPhase;
  readonly error: string | null;
  readonly stats: DeskStatsSnapshot;
  readonly remoteStream: MediaStream | null;
  readonly clipboardFeedback: string | null;
  readonly remoteClipboard: DeskRemoteClipboard | null;
  readonly fileTransfer: DeskFileTransferState | null;
  readonly lastActionResult: DeskActionResultMessage | null;
  readonly viewGeometry: DeskViewGeometryMessage | null;
  readonly windowThumbnails: Readonly<Record<string, DeskWindowThumbnailMessage>>;
  readonly onSetThumbnailsSubscribed: (enabled: boolean) => void;
  readonly onSelectWindow: (win: DeskRemoteWindow) => void;
  readonly onSendControl: (msg: DeskControlMessage) => boolean;
  readonly onSendClipboardText: (text: string) => boolean;
  readonly onSendClipboardImage: (blob: Blob) => Promise<boolean>;
  readonly onSendFile: (input: {
    readonly windowId: string;
    readonly file: File;
    readonly kind: "image" | "file";
  }) => Promise<boolean>;
  readonly onCancelFileTransfer: () => void;
  readonly onSelectView: (
    mode: DeskViewMode,
    target?: { displayId?: string; windowId?: string },
  ) => void;
  readonly onSetQuality: (preset: DeskQualityPreset) => void;
  readonly onSetAudio: (enabled: boolean) => void;
  readonly onReconnect: () => void;
  readonly onDisconnect: () => void;
  readonly onDeviceUpdated: () => void;
}

const KEY_CODE_MAP: Readonly<Record<string, string>> = {
  Tab: "Tab",
  Esc: "Escape",
  Enter: "Enter",
  "⌫": "Backspace",
  space: "Space",
  "↑": "ArrowUp",
  "↓": "ArrowDown",
  "←": "ArrowLeft",
  "→": "ArrowRight",
  "-": "Minus",
  "=": "Equal",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "`": "Backquote",
  Home: "Home",
  End: "End",
  Del: "Delete",
};

function domCodeForKey(label: string): string {
  const mapped = KEY_CODE_MAP[label];
  if (mapped) return mapped;
  if (/^F\d{1,2}$/u.test(label)) return label;
  if (/^[a-zA-Z]$/u.test(label)) return `Key${label.toUpperCase()}`;
  if (/^\d$/u.test(label)) return `Digit${label}`;
  return label;
}

const COMPACT_ROWS: ReadonlyArray<ReadonlyArray<string>> = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["Tab", "q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["中/英", "a", "s", "d", "f", "g", "h", "j", "k", "l", ";"],
  ["⇧", "z", "x", "c", "v", "b", "n", "m", ",", ".", "⌫"],
  ["Fn", "⌘", "space", "←", "→", "Enter"],
];

const EXTENDED_ROWS: ReadonlyArray<ReadonlyArray<string>> = [
  ["Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"],
  ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "⌫"],
  ["[", "]", "\\", ";", "'", ",", ".", "/", "Home", "End", "Del"],
  ["ABC", "⌃", "⌥", "⌘", "⇧", "←", "↑", "↓", "→", "Enter"],
];

const QUICK_CLI_KEYS: ReadonlyArray<{
  readonly label: string;
  readonly code: string;
  readonly modifiers?: ReadonlyArray<ModKey>;
}> = [
  { label: "Esc", code: "Escape" },
  { label: "Tab", code: "Tab" },
  { label: "Ctrl+C", code: "KeyC", modifiers: ["ctrl"] },
  { label: "Cmd+V", code: "KeyV", modifiers: ["meta"] },
  { label: "↑", code: "ArrowUp" },
  { label: "↓", code: "ArrowDown" },
  { label: "←", code: "ArrowLeft" },
  { label: "→", code: "ArrowRight" },
];

export function LunaDeskMobileStage(props: LunaDeskMobileStageProps) {
  const {
    device,
    sessionId,
    selectedWindowId,
    initialTouchMode = "trackpad",
    phase,
    error,
    stats,
    remoteStream,
    clipboardFeedback,
    remoteClipboard,
    fileTransfer,
    lastActionResult,
    viewGeometry,
    windowThumbnails,
    onSetThumbnailsSubscribed,
    onSelectWindow,
    onSendControl,
    onSendClipboardText,
    onSendClipboardImage,
    onSendFile,
    onCancelFileTransfer,
    onSelectView,
    onSetQuality,
    onSetAudio,
    onReconnect,
    onDisconnect,
    onDeviceUpdated,
  } = props;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const [pillCollapsed, setPillCollapsed] = useState(false);
  const [sheet, setSheet] = useState<MobileSheet>("none");
  const [touchMode, setTouchMode] = useState<"trackpad" | "direct">(initialTouchMode);
  const [viewMode, setViewMode] = useState<DeskViewMode>(selectedWindowId ? "window" : "display");
  const [selectedDisplayId, setSelectedDisplayId] = useState<string>(
    device.displays.find((d) => d.isPrimary)?.id ?? device.displays[0]?.id ?? "",
  );
  const [quality, setQuality] = useState<DeskQualityPreset>("balanced");
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [windowViewStyle, setWindowViewStyle] = useState<"wall" | "list">("wall");
  const [extendedKeys, setExtendedKeys] = useState(false);
  const [activeMods, setActiveMods] = useState<ReadonlyArray<ModKey>>([]);
  const [draft, setDraft] = useState("");
  const [sendAfterInject, setSendAfterInject] = useState(false);
  const [listening, setListening] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [privacyVeil, setPrivacyVeil] = useState(false);
  const [cursorNorm, setCursorNorm] = useState({ x: 0.5, y: 0.5 });
  const [contentBox, setContentBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const logicalPointRef = useRef({ x: 320, y: 240 });
  const scrollRollerYRef = useRef<number | null>(null);
  const touchStateRef = useRef<{
    mode: "none" | "single" | "two";
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startDist: number;
    startZoom: number;
    midX: number;
    midY: number;
    moved: boolean;
    longPressed: boolean;
    longPressTimer: number | null;
    lastTapAt: number;
  }>({
    mode: "none",
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startDist: 0,
    startZoom: 1,
    midX: 0,
    midY: 0,
    moved: false,
    longPressed: false,
    longPressTimer: null,
    lastTapAt: 0,
  });
  const padStateRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
    longPressed: boolean;
    longPressTimer: number | null;
    midY: number;
    twoFinger: boolean;
    twoMoved: boolean;
  }>({
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
    longPressed: false,
    longPressTimer: null,
    midY: 0,
    twoFinger: false,
    twoMoved: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attaches live WebRTC MediaStream to DOM video element and starts playback for iOS WKWebView.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== remoteStream) {
      el.srcObject = remoteStream;
    }
    if (remoteStream) {
      void el.play().catch(() => undefined);
    }
  }, [remoteStream]);

  const shouldSubscribeThumbs =
    sheet === "windows" && windowViewStyle === "wall" && device.windows.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to low-FPS host thumbnails only while the mobile thumbnail wall sheet is open.
  useEffect(() => {
    onSetThumbnailsSubscribed(shouldSubscribeThumbs);
    return () => {
      onSetThumbnailsSubscribed(false);
    };
  }, [onSetThumbnailsSubscribed, shouldSubscribeThumbs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stops Web Speech API recognition and pending long-press timers on unmount.
  useEffect(
    () => () => {
      recognitionRef.current?.stop();
      if (touchStateRef.current.longPressTimer !== null) {
        window.clearTimeout(touchStateRef.current.longPressTimer);
      }
      if (padStateRef.current.longPressTimer !== null) {
        window.clearTimeout(padStateRef.current.longPressTimer);
      }
    },
    [],
  );

  const primaryDisplay =
    device.displays.find((d) => d.id === selectedDisplayId) ??
    device.displays.find((d) => d.isPrimary) ??
    device.displays[0];
  const multiBounds = computeMultiDisplayBounds(device.displays);
  const logicalWidth =
    viewGeometry && viewGeometry.logicalWidth > 0
      ? viewGeometry.logicalWidth
      : viewMode === "multi" && multiBounds.width > 0
        ? multiBounds.width
        : (primaryDisplay?.width ?? 1440);
  const logicalHeight =
    viewGeometry && viewGeometry.logicalHeight > 0
      ? viewGeometry.logicalHeight
      : viewMode === "multi" && multiBounds.height > 0
        ? multiBounds.height
        : (primaryDisplay?.height ?? 900);

  const selectedWindow =
    device.windows.find((w) => w.windowId === selectedWindowId) ?? device.windows[0] ?? null;
  const pendingApprovals = device.windows.filter((w) => w.state === "awaiting-approval");
  const topApproval = pendingApprovals[0] ?? null;

  const connLabel =
    stats.connectionType === "lan"
      ? "LAN"
      : stats.connectionType === "p2p"
        ? "P2P"
        : stats.connectionType === "turn"
          ? "TURN"
          : "探测中";

  const statusText =
    phase === "requesting"
      ? "正在发起连接…"
      : phase === "waiting-consent"
        ? "等待被控端本机确认…"
        : phase === "connecting"
          ? "正在建立画面通道…"
          : phase === "reconnecting"
            ? "网络波动，正在重连…"
            : phase === "live"
              ? "已连接"
              : phase === "ended"
                ? "会话已结束"
                : phase === "error"
                  ? "连接异常"
                  : "准备就绪";

  const statusDotClass =
    phase === "live"
      ? "bg-success"
      : phase === "error" || phase === "ended"
        ? "bg-destructive"
        : "bg-warning";

  const mapPointer = (clientX: number, clientY: number) => {
    const el = videoRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return mapViewerPointToLogical({
      clientX,
      clientY,
      rectLeft: rect.left,
      rectTop: rect.top,
      rectWidth: rect.width,
      rectHeight: rect.height,
      videoWidth: el.videoWidth || logicalWidth,
      videoHeight: el.videoHeight || logicalHeight,
      logicalWidth,
      logicalHeight,
    });
  };

  const clampPoint = (x: number, y: number) => ({
    x: Math.max(0, Math.min(logicalWidth, x)),
    y: Math.max(0, Math.min(logicalHeight, y)),
  });

  const updateCursorNorm = (pt: { x: number; y: number }) => {
    setCursorNorm({
      x: logicalWidth > 0 ? Math.max(0, Math.min(1, pt.x / logicalWidth)) : 0.5,
      y: logicalHeight > 0 ? Math.max(0, Math.min(1, pt.y / logicalHeight)) : 0.5,
    });
  };

  const measureVideoContentBox = () => {
    const el = videoRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = el.videoWidth || logicalWidth;
    const vh = el.videoHeight || logicalHeight;
    if (rect.width <= 0 || rect.height <= 0 || vw <= 0 || vh <= 0) return;
    const scale = Math.min(rect.width / vw, rect.height / vh);
    const width = vw * scale;
    const height = vh * scale;
    setContentBox({
      left: (rect.width - width) / 2,
      top: (rect.height - height) / 2,
      width,
      height,
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs letterboxed video rect into state for the virtual trackpad cursor overlay.
  useEffect(() => {
    const onResize = () => {
      const el = videoRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = el.videoWidth || logicalWidth;
      const vh = el.videoHeight || logicalHeight;
      if (rect.width <= 0 || rect.height <= 0 || vw <= 0 || vh <= 0) return;
      const scale = Math.min(rect.width / vw, rect.height / vh);
      const width = vw * scale;
      const height = vh * scale;
      setContentBox({
        left: (rect.width - width) / 2,
        top: (rect.height - height) / 2,
        width,
        height,
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [logicalWidth, logicalHeight]);

  const emitClick = (x: number, y: number, button: 0 | 1 | 2 = 0) => {
    const winField = selectedWindowId ? { windowId: selectedWindowId } : {};
    onSendControl({ type: "mouse.down", x, y, button, ...winField });
    onSendControl({ type: "mouse.up", x, y, button, ...winField });
  };

  const clearTimer = (ref: { longPressTimer: number | null }) => {
    if (ref.longPressTimer !== null) {
      window.clearTimeout(ref.longPressTimer);
      ref.longPressTimer = null;
    }
  };

  const sendVirtualKey = (rawLabel: string) => {
    if (rawLabel === "Fn" || rawLabel === "ABC") {
      setExtendedKeys((prev) => !prev);
      return;
    }
    if (rawLabel === "中/英") {
      onSendControl({ type: "key.down", code: "Space", modifiers: ["ctrl"] });
      onSendControl({ type: "key.up", code: "Space", modifiers: ["ctrl"] });
      return;
    }
    if (rawLabel === "⌘" || rawLabel === "⌃" || rawLabel === "⌥" || rawLabel === "⇧") {
      const mod: ModKey =
        rawLabel === "⌘" ? "meta" : rawLabel === "⌃" ? "ctrl" : rawLabel === "⌥" ? "alt" : "shift";
      setActiveMods((prev) =>
        prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod],
      );
      return;
    }
    const isUpperLetter = /^[A-Z]$/u.test(rawLabel);
    const hasShift = activeMods.includes("shift");
    const effectiveMods: ModKey[] =
      isUpperLetter && !hasShift ? [...activeMods, "shift"] : [...activeMods];
    const code = domCodeForKey(rawLabel);
    const modOpt = effectiveMods.length > 0 ? { modifiers: effectiveMods } : {};
    onSendControl({ type: "key.down", code, ...modOpt });
    onSendControl({ type: "key.up", code, ...modOpt });
    if (activeMods.length > 0) setActiveMods([]);
  };

  const toggleVoiceDraft = () => {
    const ctor =
      (
        window as {
          SpeechRecognition?: new () => SpeechRecognitionInstance;
          webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
        }
      ).SpeechRecognition ??
      (
        window as {
          webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
        }
      ).webkitSpeechRecognition;

    if (!ctor) {
      setFeedback("当前 WebView 不支持网页语音识别，可直接点文本框使用 iOS 系统听写。");
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new ctor();
    rec.lang = "zh-CN";
    rec.interimResults = false;
    rec.onresult = (event) => {
      const parts: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const text = event.results[i]?.[0]?.transcript?.trim();
        if (text) parts.push(text);
      }
      if (parts.length > 0) {
        setDraft((prev) => (prev ? `${prev} ${parts.join(" ")}` : parts.join(" ")));
        setFeedback("已生成可编辑草稿，确认后再点「注入到输入框」。");
      }
    };
    rec.onerror = () => {
      setListening(false);
      setFeedback("语音识别失败，请改用键盘或系统听写输入。");
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleInjectText = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!selectedWindow) {
      setFeedback("请先在「窗口」面板选择目标 AI 窗口。");
      return;
    }
    const sent = onSendControl({
      type: "agent.inject",
      payload: {
        windowId: selectedWindow.windowId,
        kind: "text",
        text: trimmed,
        sendAfterInject,
      },
    });
    if (sessionId) {
      void recordDeskAgentAudit(sessionId, {
        event: "agent.injected",
        appId: selectedWindow.appId,
        injectionKind: "text",
        charCount: trimmed.length,
        sentEnter: sendAfterInject,
      }).catch(() => undefined);
    }
    setFeedback(
      sent
        ? sendAfterInject
          ? "已注入并发送回车（单次生效）。"
          : "已粘贴进输入框（未自动发送）。"
        : "控制通道尚未就绪，草稿已保留在本地。",
    );
    setSendAfterInject(false);
  };

  const handleApproval = (win: DeskRemoteWindow, decision: "approve" | "reject") => {
    const ok = onSendControl({
      type: "agent.approval",
      windowId: win.windowId,
      decision,
    });
    if (sessionId) {
      void recordDeskAgentAudit(sessionId, {
        event: "agent.approval",
        appId: win.appId,
        decision,
        ok,
      }).catch(() => undefined);
    }
    setFeedback(
      ok
        ? decision === "approve"
          ? "已发送批准指令，等待状态回读…"
          : "已发送拒绝指令，等待状态回读…"
        : "控制通道未连接，无法执行审批。",
    );
  };

  const handlePickFile = async (kind: "file" | "image", file: File | undefined) => {
    if (!file) return;
    const targetId = selectedWindow?.windowId ?? device.windows[0]?.windowId ?? "display";
    await onSendFile({ windowId: targetId, file, kind });
    if (sessionId && selectedWindow) {
      void recordDeskAgentAudit(sessionId, {
        event: "agent.injected",
        appId: selectedWindow.appId,
        injectionKind: kind,
        sizeBytes: file.size,
        sentEnter: false,
      }).catch(() => undefined);
    }
  };

  const syncLocalClipboard = async () => {
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          if (item.types.includes("image/png")) {
            const blob = await item.getType("image/png");
            await onSendClipboardImage(blob);
            return;
          }
        }
      }
    } catch {
      // fall through
    }
    try {
      const text = await navigator.clipboard?.readText();
      if (text) onSendClipboardText(text);
    } catch {
      setFeedback("未能读取手机剪贴板，请在系统提示中允许粘贴。");
    }
  };

  const handleClose = () => {
    onDisconnect();
  };

  const modActive = (key: string) =>
    (key === "⌘" && activeMods.includes("meta")) ||
    (key === "⌃" && activeMods.includes("ctrl")) ||
    (key === "⌥" && activeMods.includes("alt")) ||
    (key === "⇧" && activeMods.includes("shift"));

  const keyFlex = (key: string) => {
    if (key === "space") return 4.2;
    if (key === "Enter" || key === "⇧") return 1.75;
    if (key === "中/英" || key === "Tab" || key === "⌫" || key === "Fn" || key === "ABC")
      return 1.45;
    if (key === "⌘" || key === "⌃" || key === "⌥" || key === "Esc") return 1.25;
    return 1;
  };

  const showOverlay = !remoteStream || phase !== "live";
  const reasonText = formatDeskReason(device.reasonCode);
  const nativeSafeInsets =
    typeof window !== "undefined"
      ? (
          window as {
            readonly __lunaMobileSafeInsets?: {
              readonly top?: number;
              readonly bottom?: number;
            };
          }
        ).__lunaMobileSafeInsets
      : undefined;
  const pillTopStyle =
    typeof nativeSafeInsets?.top === "number"
      ? `${Math.max(nativeSafeInsets.top, 12) + 8}px`
      : "calc(var(--luna-safe-top, env(safe-area-inset-top, 12px)) + 8px)";
  const sheetBottomStyle =
    typeof nativeSafeInsets?.bottom === "number"
      ? `${Math.max(nativeSafeInsets.bottom, 0) + 8}px`
      : "calc(var(--luna-safe-bottom, env(safe-area-inset-bottom, 0px)) + 8px)";
  const signalingReady = phase === "connecting" || phase === "live" || phase === "reconnecting";
  const transportReady = phase === "live" || stats.connectionType !== "unknown";
  const streamReady = phase === "live" && Boolean(remoteStream);

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-black select-none">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black touch-none">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(e) => {
            measureVideoContentBox();
            void e.currentTarget.play().catch(() => undefined);
          }}
          style={
            zoom > 1.01
              ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }
              : undefined
          }
          onTouchStart={(e) => {
            const st = touchStateRef.current;
            if (e.touches.length === 1) {
              const t = e.touches[0]!;
              clearTimer(st);
              st.mode = "single";
              st.startX = t.clientX;
              st.startY = t.clientY;
              st.lastX = t.clientX;
              st.lastY = t.clientY;
              st.moved = false;
              st.longPressed = false;
              if (touchMode === "direct") {
                const pt = mapPointer(t.clientX, t.clientY);
                if (pt) {
                  logicalPointRef.current = { x: pt.x, y: pt.y };
                  onSendControl({
                    type: "mouse.move",
                    x: pt.x,
                    y: pt.y,
                    ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
                  });
                }
              }
              st.longPressTimer = window.setTimeout(() => {
                if (st.mode === "single" && !st.moved) {
                  st.longPressed = true;
                  const target = logicalPointRef.current;
                  emitClick(target.x, target.y, 2);
                }
              }, 500);
            } else if (e.touches.length === 2) {
              clearTimer(st);
              const a = e.touches[0]!;
              const b = e.touches[1]!;
              st.mode = "two";
              st.moved = false;
              st.startDist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
              st.startZoom = zoom;
              st.midX = (a.clientX + b.clientX) / 2;
              st.midY = (a.clientY + b.clientY) / 2;
            }
          }}
          onTouchMove={(e) => {
            const st = touchStateRef.current;
            if (st.mode === "single" && e.touches.length === 1) {
              const t = e.touches[0]!;
              const dx = t.clientX - st.lastX;
              const dy = t.clientY - st.lastY;
              st.lastX = t.clientX;
              st.lastY = t.clientY;
              if (Math.hypot(t.clientX - st.startX, t.clientY - st.startY) > 6) {
                st.moved = true;
                clearTimer(st);
              }
              if (touchMode === "trackpad") {
                const sensitivity = 1.45 / Math.max(1, zoom);
                const next = clampPoint(
                  logicalPointRef.current.x + dx * sensitivity,
                  logicalPointRef.current.y + dy * sensitivity,
                );
                logicalPointRef.current = next;
                updateCursorNorm(next);
                onSendControl({
                  type: "mouse.move",
                  x: next.x,
                  y: next.y,
                  ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
                });
              } else {
                const pt = mapPointer(t.clientX, t.clientY);
                if (pt?.insideContent) {
                  logicalPointRef.current = { x: pt.x, y: pt.y };
                  onSendControl({
                    type: "mouse.move",
                    x: pt.x,
                    y: pt.y,
                    ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
                  });
                }
              }
            } else if (st.mode === "two" && e.touches.length === 2) {
              const a = e.touches[0]!;
              const b = e.touches[1]!;
              const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
              const midX = (a.clientX + b.clientX) / 2;
              const midY = (a.clientY + b.clientY) / 2;
              const dMidX = midX - st.midX;
              const dMidY = midY - st.midY;
              st.midX = midX;
              st.midY = midY;
              if (Math.abs(dMidX) + Math.abs(dMidY) > 2) st.moved = true;

              if (st.startDist > 0 && Math.abs(dist - st.startDist) > 12) {
                st.moved = true;
                const nextZoom = Math.max(1, Math.min(4, st.startZoom * (dist / st.startDist)));
                setZoom(nextZoom);
                if (nextZoom <= 1.01) setPan({ x: 0, y: 0 });
                else setPan((prev) => ({ x: prev.x + dMidX, y: prev.y + dMidY }));
              } else if (Math.abs(dMidX) + Math.abs(dMidY) > 1) {
                onSendControl({
                  type: "mouse.wheel",
                  deltaX: dMidX * 2,
                  deltaY: dMidY * 2,
                  mode: "pixel",
                });
              }
            }
          }}
          onTouchEnd={() => {
            const st = touchStateRef.current;
            clearTimer(st);
            if (st.mode === "single" && !st.moved && !st.longPressed) {
              const now = Date.now();
              const pt = logicalPointRef.current;
              if (now - st.lastTapAt < 280) {
                emitClick(pt.x, pt.y, 0);
              }
              emitClick(pt.x, pt.y, 0);
              st.lastTapAt = now;
            } else if (st.mode === "two" && !st.moved) {
              const pt = logicalPointRef.current;
              emitClick(pt.x, pt.y, 2);
            }
            st.mode = "none";
          }}
          className="h-full w-full object-contain outline-none"
        />

        {touchMode === "trackpad" && !showOverlay && contentBox && !privacyVeil ? (
          <svg
            aria-hidden="true"
            data-luna-virtual-cursor="true"
            viewBox="0 0 20 20"
            className="pointer-events-none absolute z-20 size-5 drop-shadow"
            style={{
              left: `${contentBox.left + cursorNorm.x * contentBox.width}px`,
              top: `${contentBox.top + cursorNorm.y * contentBox.height}px`,
            }}
          >
            <path
              d="M3 2.5L16.5 9.8L10.2 11.4L7.8 17.5L3 2.5Z"
              className="fill-white stroke-black"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
        ) : null}

        {privacyVeil ? (
          <button
            type="button"
            onClick={() => setPrivacyVeil(false)}
            className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/85 px-6 text-center backdrop-blur-2xl"
          >
            <LunaMoonWatermark variant="hero" className="h-32 w-44 text-primary opacity-35" />
            <span className="text-sm font-medium text-white">防窥遮罩已开启</span>
            <span className="rounded-full border border-white/25 bg-white/10 px-3 py-1 text-2xs text-white/90">
              轻触恢复画面
            </span>
          </button>
        ) : null}

        {showOverlay ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 px-6 backdrop-blur-sm">
            <div className="relative flex w-full max-w-xs flex-col items-center gap-3 overflow-hidden rounded-3xl border border-border/80 bg-card/85 p-6 text-center shadow-2xl backdrop-blur-xl">
              <LunaMoonWatermark
                variant="hero"
                className="absolute -right-8 -top-8 h-32 w-44 text-primary opacity-10"
              />
              <div className="relative flex size-11 items-center justify-center rounded-2xl border border-border bg-secondary text-primary shadow-composer">
                <LunaMoonWatermark variant="emblem" className="size-5" />
              </div>
              <div className="relative flex items-center gap-2 text-sm font-medium text-foreground">
                <span className={`size-2 rounded-full ${statusDotClass}`} />
                <span>
                  {device.label} · {statusText}
                </span>
              </div>
              <div className="relative flex items-center gap-1.5 text-3xs">
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    signalingReady
                      ? "border-success/30 bg-success/10 text-success-foreground"
                      : "border-border bg-secondary text-muted-foreground"
                  }`}
                >
                  信令
                </span>
                <span className="text-muted-foreground">→</span>
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    transportReady
                      ? "border-success/30 bg-success/10 text-success-foreground"
                      : "border-border bg-secondary text-muted-foreground"
                  }`}
                >
                  传输
                </span>
                <span className="text-muted-foreground">→</span>
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    streamReady
                      ? "border-success/30 bg-success/10 text-success-foreground"
                      : "border-border bg-secondary text-muted-foreground"
                  }`}
                >
                  画面
                </span>
              </div>
              <div className="relative font-mono text-2xs text-muted-foreground">
                {connLabel}
                {stats.rttMs !== null ? ` · ${stats.rttMs}ms` : ""}
                {stats.fps !== null ? ` · ${stats.fps}fps` : ""}
                {stats.kbps !== null ? ` · ${stats.kbps}kbps` : ""}
              </div>
              {error ? (
                <div className="relative w-full rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </div>
              ) : reasonText ? (
                <div className="relative text-xs text-warning-foreground">{reasonText}</div>
              ) : null}
              <div className="relative mt-1 flex items-center gap-2">
                <Button size="xs" variant="outline" onClick={onReconnect}>
                  重连
                </Button>
                <Button size="xs" variant="destructive" onClick={handleClose}>
                  返回
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Top floating collapsible pill (RemoteFerry SessionView pattern) */}
      <div
        className="pointer-events-none fixed inset-x-0 z-50 flex flex-col items-center gap-2 px-2"
        style={{ top: pillTopStyle }}
      >
        {pillCollapsed ? (
          <button
            type="button"
            aria-label="展开控制栏"
            onClick={() => setPillCollapsed(false)}
            className="pointer-events-auto flex h-10 items-center gap-2 rounded-full border border-border/80 bg-card/90 px-3.5 text-xs font-medium text-foreground shadow-2xl backdrop-blur-xl inset-shadow-control-highlight"
          >
            <span className={`size-2 rounded-full ${statusDotClass}`} />
            <span className="max-w-[140px] truncate">{device.label}</span>
            {privacyVeil ? <EyeOffIcon className="size-3.5 text-primary" /> : null}
            <span className="font-mono text-2xs text-muted-foreground">
              {connLabel}
              {stats.rttMs !== null ? ` ${stats.rttMs}ms` : ""}
            </span>
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          </button>
        ) : (
          <div className="pointer-events-auto flex max-w-[calc(100vw-16px)] items-center gap-1 overflow-x-auto rounded-full border border-border/80 bg-card/90 px-1.5 py-1 shadow-2xl backdrop-blur-xl inset-shadow-control-highlight">
            <button
              type="button"
              aria-label="收起控制栏"
              onClick={() => setPillCollapsed(true)}
              className="flex size-10 shrink-0 items-center justify-center rounded-xl text-foreground active:bg-secondary"
            >
              <ChevronUpIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label="窗口与显示器"
              onClick={() => setSheet((s) => (s === "windows" ? "none" : "windows"))}
              className={`relative flex size-10 shrink-0 items-center justify-center rounded-xl ${
                sheet === "windows"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground active:bg-secondary"
              }`}
            >
              <LayoutGridIcon className="size-4" />
              {device.windows.length > 0 ? (
                <span className="absolute right-1 top-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs font-semibold leading-4 text-primary-foreground">
                  {pendingApprovals.length > 0 ? pendingApprovals.length : device.windows.length}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              aria-label="键盘与触控板"
              onClick={() => setSheet((s) => (s === "keyboard" ? "none" : "keyboard"))}
              className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${
                sheet === "keyboard"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground active:bg-secondary"
              }`}
            >
              <KeyboardIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label="语音与文字草稿"
              onClick={() => setSheet((s) => (s === "voice" ? "none" : "voice"))}
              className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${
                sheet === "voice"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground active:bg-secondary"
              }`}
            >
              <MicIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label="传送附件"
              onClick={() => setSheet((s) => (s === "files" ? "none" : "files"))}
              className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${
                sheet === "files"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground active:bg-secondary"
              }`}
            >
              <PaperclipIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label="更多设置"
              onClick={() => setSheet((s) => (s === "more" ? "none" : "more"))}
              className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${
                sheet === "more"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground active:bg-secondary"
              }`}
            >
              <SlidersHorizontalIcon className="size-4" />
            </button>
            <div className="mx-0.5 h-6 w-px shrink-0 bg-border" />
            <button
              type="button"
              aria-label="断开连接"
              onClick={handleClose}
              className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-destructive text-destructive-foreground active:opacity-80"
            >
              <XIcon className="size-4" />
            </button>
          </div>
        )}

        {/* Approval banner (Alma / Sharkode safety boundary: never auto-approves) */}
        {topApproval ? (
          <div className="pointer-events-auto flex w-full max-w-md flex-col gap-2 rounded-2xl border border-warning/50 bg-card/95 p-3 shadow-xl backdrop-blur-md">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-foreground">
                  待审批：{topApproval.appName}
                </div>
                <div className="truncate text-2xs text-muted-foreground">
                  {topApproval.windowTitle || `窗口 #${topApproval.windowId}`}
                </div>
                {topApproval.reason ? (
                  <div className="text-2xs text-warning-foreground">{topApproval.reason}</div>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setViewMode("window");
                  onSelectWindow(topApproval);
                }}
              >
                看画面
              </Button>
              <Button
                size="xs"
                variant="destructive"
                onClick={() => handleApproval(topApproval, "reject")}
              >
                拒绝
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() => handleApproval(topApproval, "approve")}
              >
                批准
              </Button>
            </div>
          </div>
        ) : null}

        {feedback || clipboardFeedback || lastActionResult ? (
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="pointer-events-auto max-w-[calc(100vw-32px)] truncate rounded-full border border-border bg-card/90 px-3 py-1 text-2xs text-foreground shadow backdrop-blur-md"
          >
            {feedback ?? clipboardFeedback ?? lastActionResult?.message}
          </button>
        ) : null}
      </div>

      {/* Hidden pickers for Attachments sheet */}
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          void handlePickFile("file", e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handlePickFile("image", e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {/* Bottom Interactive Sheets */}
      {sheet !== "none" ? (
        <div
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[54dvh] flex-col overflow-hidden rounded-t-3xl border-t border-border bg-card/95 shadow-2xl backdrop-blur-xl"
          style={{
            paddingBottom: sheetBottomStyle,
          }}
        >
          {sheet === "keyboard" ? (
            <div className="flex flex-col gap-2 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSheet("voice")}
                    className="flex h-7 items-center gap-1 rounded-full bg-secondary px-2.5 text-2xs font-medium text-foreground"
                  >
                    <MicIcon className="size-3" />
                    草稿
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheet("files")}
                    className="flex size-7 items-center justify-center rounded-full bg-secondary text-foreground"
                    aria-label="传送附件"
                  >
                    <PaperclipIcon className="size-3.5" />
                  </button>
                </div>
                <div className="h-1 w-10 rounded-full bg-border" />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setExtendedKeys((v) => !v)}
                    className="h-7 rounded-full bg-secondary px-2.5 text-2xs font-medium text-foreground"
                  >
                    {extendedKeys ? "ABC" : "Fn"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheet("none")}
                    className="h-7 rounded-full bg-secondary px-2.5 text-2xs font-medium text-foreground"
                  >
                    收起
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {QUICK_CLI_KEYS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      onSendControl({
                        type: "key.down",
                        code: item.code,
                        ...(item.modifiers ? { modifiers: item.modifiers } : {}),
                      });
                      onSendControl({
                        type: "key.up",
                        code: item.code,
                        ...(item.modifiers ? { modifiers: item.modifiers } : {}),
                      });
                    }}
                    className="h-7 shrink-0 rounded-full border border-border bg-card px-2.5 text-3xs font-medium text-foreground shadow-xs active:bg-secondary"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-1">
                {(extendedKeys ? EXTENDED_ROWS : COMPACT_ROWS).map((row) => (
                  <div key={row.join("-")} className="flex items-center gap-1">
                    {row.map((key) => {
                      const isUtility =
                        key === "中/英" ||
                        key === "Tab" ||
                        key === "⌫" ||
                        key === "Fn" ||
                        key === "ABC" ||
                        key === "⇧" ||
                        key === "⌘" ||
                        key === "⌃" ||
                        key === "⌥" ||
                        key === "Esc";
                      const isEnter = key === "Enter";
                      return (
                        <button
                          key={`${row[0]}-${key}`}
                          type="button"
                          onClick={() => sendVirtualKey(key)}
                          style={{ flex: keyFlex(key) }}
                          className={`flex h-9 min-w-0 items-center justify-center rounded-lg border text-xs font-medium shadow-xs active:scale-95 ${
                            modActive(key) || isEnter
                              ? "border-primary bg-primary text-primary-foreground"
                              : isUtility
                                ? "border-border bg-secondary text-muted-foreground active:bg-card"
                                : "border-border bg-card text-foreground active:bg-secondary"
                          }`}
                        >
                          <span className="truncate px-0.5 text-2xs">{key}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>

              <div
                aria-label="虚拟触控板"
                className="relative flex h-28 items-center justify-center overflow-hidden rounded-2xl border border-border bg-secondary/60 shadow-composer inset-shadow-control-highlight touch-none"
                onTouchStart={(e) => {
                  const ps = padStateRef.current;
                  clearTimer(ps);
                  if (e.touches.length === 1) {
                    const t = e.touches[0]!;
                    ps.twoFinger = false;
                    ps.startX = t.clientX;
                    ps.startY = t.clientY;
                    ps.lastX = t.clientX;
                    ps.lastY = t.clientY;
                    ps.moved = false;
                    ps.longPressed = false;
                    ps.longPressTimer = window.setTimeout(() => {
                      if (!ps.moved && !ps.twoFinger) {
                        ps.longPressed = true;
                        const pt = logicalPointRef.current;
                        emitClick(pt.x, pt.y, 2);
                      }
                    }, 500);
                  } else if (e.touches.length === 2) {
                    ps.twoFinger = true;
                    ps.twoMoved = false;
                    ps.midY = (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2;
                  }
                }}
                onTouchMove={(e) => {
                  const ps = padStateRef.current;
                  if (ps.twoFinger && e.touches.length === 2) {
                    const midY = (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2;
                    const dy = midY - ps.midY;
                    ps.midY = midY;
                    if (Math.abs(dy) > 1) {
                      ps.twoMoved = true;
                      onSendControl({
                        type: "mouse.wheel",
                        deltaX: 0,
                        deltaY: dy * 2.5,
                        mode: "pixel",
                      });
                    }
                  } else if (!ps.twoFinger && e.touches.length === 1) {
                    const t = e.touches[0]!;
                    const dx = t.clientX - ps.lastX;
                    const dy = t.clientY - ps.lastY;
                    ps.lastX = t.clientX;
                    ps.lastY = t.clientY;
                    if (Math.hypot(t.clientX - ps.startX, t.clientY - ps.startY) > 4) {
                      ps.moved = true;
                      clearTimer(ps);
                    }
                    const next = clampPoint(
                      logicalPointRef.current.x + dx * 1.8,
                      logicalPointRef.current.y + dy * 1.8,
                    );
                    logicalPointRef.current = next;
                    updateCursorNorm(next);
                    onSendControl({
                      type: "mouse.move",
                      x: next.x,
                      y: next.y,
                      ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
                    });
                  }
                }}
                onTouchEnd={() => {
                  const ps = padStateRef.current;
                  clearTimer(ps);
                  if (ps.twoFinger) {
                    if (!ps.twoMoved) {
                      const pt = logicalPointRef.current;
                      emitClick(pt.x, pt.y, 2);
                    }
                  } else if (!ps.moved && !ps.longPressed) {
                    const pt = logicalPointRef.current;
                    emitClick(pt.x, pt.y, 0);
                  }
                  ps.twoFinger = false;
                }}
              >
                <span className="pointer-events-none absolute left-2 top-2 h-2 w-2 rounded-tl border-l border-t border-foreground/20" />
                <span className="pointer-events-none absolute right-2 top-2 h-2 w-2 rounded-tr border-r border-t border-foreground/20" />
                <span className="pointer-events-none absolute bottom-2 left-2 h-2 w-2 rounded-bl border-b border-l border-foreground/20" />
                <span className="pointer-events-none absolute bottom-2 right-2 h-2 w-2 rounded-br border-b border-r border-foreground/20" />
                <LunaMoonWatermark
                  variant="trackpad"
                  className="h-24 w-40 text-foreground opacity-15"
                />
                <span className="pointer-events-none absolute bottom-1.5 text-3xs text-muted-foreground">
                  单指移动 · 双指滚动 · 长按右键
                </span>
              </div>

              <div className="grid grid-cols-[1fr_76px_1fr] gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const pt = logicalPointRef.current;
                    emitClick(pt.x, pt.y, 0);
                  }}
                  className="flex h-10 items-center justify-center rounded-xl border border-border bg-card text-xs font-medium text-foreground shadow-xs active:bg-secondary"
                >
                  左键
                </button>
                <div
                  role="slider"
                  aria-label="滚轮滑块"
                  aria-valuemin={-100}
                  aria-valuemax={100}
                  aria-valuenow={0}
                  tabIndex={0}
                  onTouchStart={(e) => {
                    if (e.touches.length === 1) {
                      scrollRollerYRef.current = e.touches[0]!.clientY;
                    }
                  }}
                  onTouchMove={(e) => {
                    if (e.touches.length !== 1 || scrollRollerYRef.current === null) return;
                    const y = e.touches[0]!.clientY;
                    const dy = y - scrollRollerYRef.current;
                    scrollRollerYRef.current = y;
                    if (Math.abs(dy) > 0.5) {
                      onSendControl({
                        type: "mouse.wheel",
                        deltaX: 0,
                        deltaY: dy * 3,
                        mode: "pixel",
                      });
                    }
                  }}
                  onTouchEnd={() => {
                    scrollRollerYRef.current = null;
                  }}
                  className="flex h-10 flex-col items-center justify-center gap-1 rounded-xl border border-border bg-secondary/80 shadow-xs inset-shadow-control-highlight touch-none"
                >
                  <span className="h-0.5 w-6 rounded-full bg-muted-foreground/45" />
                  <span className="h-0.5 w-8 rounded-full bg-muted-foreground/65" />
                  <span className="h-0.5 w-6 rounded-full bg-muted-foreground/45" />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const pt = logicalPointRef.current;
                    emitClick(pt.x, pt.y, 2);
                  }}
                  className="flex h-10 items-center justify-center rounded-xl border border-border bg-card text-xs font-medium text-foreground shadow-xs active:bg-secondary"
                >
                  右键
                </button>
              </div>
            </div>
          ) : null}

          {sheet === "voice" ? (
            <div className="relative flex flex-col gap-3 overflow-auto p-4">
              <LunaMoonWatermark
                variant="voice"
                className="absolute right-2 top-2 h-36 w-52 text-foreground opacity-10"
              />
              <div className="relative flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <LunaMoonWatermark variant="emblem" className="size-4 text-primary" />
                  <span className="text-sm font-semibold text-foreground">语音与文字草稿</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSheet("none")}
                  className="rounded-full bg-secondary px-3 py-1 text-2xs font-medium text-foreground"
                >
                  收起
                </button>
              </div>
              <div className="relative flex items-center gap-2 rounded-xl border border-border bg-secondary/50 px-3 py-2 text-2xs">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-3xs font-semibold text-foreground">
                  {selectedWindow
                    ? getDeskAppMonogram(selectedWindow.appId, selectedWindow.appName)
                    : "AI"}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {selectedWindow
                    ? `${selectedWindow.appName} · ${selectedWindow.windowTitle || `#${selectedWindow.windowId}`}`
                    : "请在窗口列表选择目标 AI 窗口"}
                </span>
              </div>
              <div className="relative rounded-2xl border border-border bg-background/90 p-3 shadow-composer">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={3}
                  placeholder="说一句或直接输入要发给 AI 窗口的草稿，确认后再注入…"
                  className="w-full resize-none bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
                />
              </div>
              <button
                type="button"
                onClick={toggleVoiceDraft}
                className={`relative flex h-12 w-full items-center justify-center gap-2 rounded-full text-sm font-semibold shadow-composer transition-colors ${
                  listening
                    ? "bg-destructive text-destructive-foreground"
                    : "bg-primary text-primary-foreground"
                }`}
              >
                {listening ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
                <span>{listening ? "点击停止录音" : "点击说话转草稿"}</span>
              </button>
              <div className="relative flex items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 py-1 text-2xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={sendAfterInject}
                    onChange={(e) => setSendAfterInject(e.target.checked)}
                  />
                  <span>注入后发送回车（单次）</span>
                </label>
                <Button size="xs" variant="default" onClick={handleInjectText}>
                  注入到输入框
                </Button>
              </div>
              <div className="relative flex items-center justify-center gap-1 text-3xs text-muted-foreground">
                <LockIcon className="size-2.5" />
                <span>无自动批准路径 · 草稿仅在点击注入后发送</span>
              </div>
            </div>
          ) : null}

          {sheet === "windows" ? (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-foreground">切换窗口与显示器</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      void setDeskDeviceMuted(device.environmentId, !device.notificationsMuted)
                        .then(() => onDeviceUpdated())
                        .catch(() => undefined);
                    }}
                    className="rounded-full bg-secondary px-2.5 py-1 text-2xs text-foreground"
                  >
                    {device.notificationsMuted ? "已免打扰" : "免打扰"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheet("none")}
                    className="rounded-full bg-secondary px-2.5 py-1 text-2xs text-foreground"
                  >
                    收起
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-border bg-secondary/40 divide-y divide-border">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("display");
                    onSelectView(
                      "display",
                      primaryDisplay ? { displayId: primaryDisplay.id } : undefined,
                    );
                    setSheet("none");
                  }}
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-sm text-foreground active:bg-secondary"
                >
                  <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex-1">查看主屏幕</span>
                  {viewMode === "display" ? (
                    <span className="text-2xs font-medium text-primary">当前</span>
                  ) : null}
                </button>
                {device.displays.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode("multi");
                      onSelectView("multi");
                      setSheet("none");
                    }}
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-sm text-foreground active:bg-secondary"
                  >
                    <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">多屏拼合（{device.displays.length} 屏）</span>
                    {viewMode === "multi" ? (
                      <span className="text-2xs font-medium text-primary">当前</span>
                    ) : null}
                  </button>
                ) : null}
                {device.displays.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      setSelectedDisplayId(d.id);
                      setViewMode("display");
                      onSelectView("display", { displayId: d.id });
                      setSheet("none");
                    }}
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-sm text-foreground active:bg-secondary"
                  >
                    <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {d.name} · {d.width}×{d.height}
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={onDeviceUpdated}
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-sm text-foreground active:bg-secondary"
                >
                  <RefreshCwIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span>刷新窗口列表</span>
                </button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    AI 桌面窗口（{device.windows.length}）
                  </span>
                  <div className="flex rounded-lg border border-border bg-secondary/40 p-0.5 text-2xs">
                    <button
                      type="button"
                      onClick={() => setWindowViewStyle("wall")}
                      className={`rounded-md px-2 py-0.5 ${
                        windowViewStyle === "wall"
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground"
                      }`}
                    >
                      缩略墙
                    </button>
                    <button
                      type="button"
                      onClick={() => setWindowViewStyle("list")}
                      className={`rounded-md px-2 py-0.5 ${
                        windowViewStyle === "list"
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground"
                      }`}
                    >
                      列表
                    </button>
                  </div>
                </div>

                {device.windows.length === 0 ? (
                  <div className="rounded-xl border border-border bg-secondary/30 p-3 text-center text-xs text-muted-foreground">
                    暂未检测到运行中的 AI 桌面窗口
                  </div>
                ) : windowViewStyle === "wall" ? (
                  <div className="grid grid-cols-2 gap-2">
                    {device.windows.map((win) => {
                      const thumb = windowThumbnails[win.windowId];
                      return (
                        <button
                          key={win.windowId}
                          type="button"
                          onClick={() => {
                            setViewMode("window");
                            onSelectWindow(win);
                            setSheet("none");
                          }}
                          className={`overflow-hidden rounded-xl border text-left ${
                            selectedWindow?.windowId === win.windowId
                              ? "border-primary bg-primary/10"
                              : "border-border bg-secondary/40"
                          }`}
                        >
                          <div className="flex aspect-video items-center justify-center bg-black/80">
                            {thumb ? (
                              <img
                                src={`data:${thumb.mimeType};base64,${thumb.base64}`}
                                alt={win.windowTitle || win.appName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="text-3xs text-white/50">等待缩略图…</span>
                            )}
                          </div>
                          <div className="space-y-0.5 p-2">
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-2xs font-medium text-foreground">
                                {win.appName}
                              </span>
                              <span
                                className={`shrink-0 rounded-full border px-1.5 text-3xs ${getWindowBadgeClasses(win.state)}`}
                              >
                                {formatDeskTaskState(win.state, win.confidence)}
                              </span>
                            </div>
                            <div className="truncate text-3xs text-muted-foreground">
                              {win.windowTitle || `窗口 #${win.windowId}`}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-2xl border border-border bg-secondary/40 divide-y divide-border">
                    {device.windows.map((win) => (
                      <button
                        key={win.windowId}
                        type="button"
                        onClick={() => {
                          setViewMode("window");
                          onSelectWindow(win);
                          setSheet("none");
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left active:bg-secondary"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-foreground">
                            {win.appName}
                          </div>
                          <div className="truncate text-2xs text-muted-foreground">
                            {win.windowTitle || `窗口 #${win.windowId}`}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-2xs ${getWindowBadgeClasses(win.state)}`}
                        >
                          {formatDeskTaskState(win.state, win.confidence)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {sheet === "files" ? (
            <div className="flex flex-col gap-3 overflow-auto p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-semibold text-foreground">传送附件</div>
                  <div className="text-2xs text-muted-foreground">
                    {selectedWindow
                      ? `${selectedWindow.appName} · ${selectedWindow.windowTitle || `窗口 #${selectedWindow.windowId}`}`
                      : "整块主屏幕"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSheet("none")}
                  className="rounded-full bg-secondary px-3 py-1 text-2xs font-medium text-foreground"
                >
                  收起
                </button>
              </div>
              <div className="overflow-hidden rounded-2xl border border-border bg-secondary/40 divide-y divide-border">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-sm font-medium text-primary active:bg-secondary"
                >
                  <FileUpIcon className="size-4" />
                  <span>从文件选取</span>
                </button>
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-sm font-medium text-primary active:bg-secondary"
                >
                  <ImageUpIcon className="size-4" />
                  <span>从照片选取</span>
                </button>
              </div>
              {fileTransfer ? (
                <div className="space-y-1.5 rounded-2xl border border-border bg-secondary/40 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">
                      {fileTransfer.fileName}
                    </span>
                    {fileTransfer.status === "uploading" ? (
                      <Button size="xs" variant="outline" onClick={onCancelFileTransfer}>
                        取消
                      </Button>
                    ) : null}
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    {fileTransfer.message ??
                      `${fileTransfer.status} · ${fileTransfer.receivedChunks}/${fileTransfer.totalChunks}`}
                  </div>
                  {fileTransfer.fallbackSavedPath ? (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(fileTransfer.fallbackSavedPath!);
                        setFeedback("已复制目标路径。");
                      }}
                      className="text-2xs font-medium text-primary"
                    >
                      复制路径：{fileTransfer.fallbackSavedPath}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {sheet === "more" ? (
            <div className="flex flex-col gap-3 overflow-auto p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-foreground">画面与连接设置</span>
                <button
                  type="button"
                  onClick={() => setSheet("none")}
                  className="rounded-full bg-secondary px-3 py-1 text-2xs font-medium text-foreground"
                >
                  收起
                </button>
              </div>
              <div className="flex rounded-xl border border-border bg-secondary/40 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setTouchMode("trackpad")}
                  className={`flex-1 rounded-lg py-1.5 font-medium ${
                    touchMode === "trackpad"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground"
                  }`}
                >
                  触控板模式
                </button>
                <button
                  type="button"
                  onClick={() => setTouchMode("direct")}
                  className={`flex-1 rounded-lg py-1.5 font-medium ${
                    touchMode === "direct"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground"
                  }`}
                >
                  直接触摸
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: "smooth", label: "流畅 720p" },
                    { id: "balanced", label: "均衡 1080p" },
                    { id: "crisp", label: "清晰原生" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setQuality(item.id);
                      onSetQuality(item.id);
                    }}
                    className={`rounded-xl border py-2 text-xs font-medium ${
                      quality === item.id
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-secondary/40 text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const next = !audioEnabled;
                    setAudioEnabled(next);
                    onSetAudio(next);
                  }}
                >
                  {audioEnabled ? (
                    <Volume2Icon className="size-3.5" />
                  ) : (
                    <VolumeXIcon className="size-3.5" />
                  )}
                  {audioEnabled ? "音频开" : "音频关"}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void syncLocalClipboard()}>
                  <ClipboardCopyIcon className="size-3.5" />
                  同步剪贴板
                </Button>
                <Button
                  size="sm"
                  variant={privacyVeil ? "default" : "outline"}
                  onClick={() => {
                    setPrivacyVeil((v) => !v);
                    setSheet("none");
                  }}
                >
                  {privacyVeil ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                  {privacyVeil ? "关闭防窥" : "防窥遮罩"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  重置缩放 100%
                </Button>
                <Button size="sm" variant="outline" onClick={onReconnect}>
                  <RefreshCwIcon className="size-3.5" />
                  重连
                </Button>
              </div>
              {remoteClipboard ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 p-2.5 text-2xs">
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {remoteClipboard.kind === "text"
                      ? `剪贴板：${remoteClipboard.text}`
                      : "收到被控端剪贴板图片"}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (remoteClipboard.kind === "text") {
                        void navigator.clipboard?.writeText(remoteClipboard.text);
                      } else if (
                        typeof ClipboardItem !== "undefined" &&
                        navigator.clipboard?.write
                      ) {
                        void navigator.clipboard
                          .write([new ClipboardItem({ "image/png": remoteClipboard.blob })])
                          .catch(() => undefined);
                      }
                    }}
                  >
                    复制
                  </Button>
                </div>
              ) : null}
              <div className="text-center font-mono text-2xs text-muted-foreground">
                {connLabel}
                {stats.rttMs !== null ? ` · ${stats.rttMs}ms` : ""}
                {stats.fps !== null ? ` · ${stats.fps}fps` : ""}
                {stats.kbps !== null ? ` · ${stats.kbps}kbps` : ""}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
