import {
  computeMultiDisplayBounds,
  computePhoneVirtualDisplaySize,
  type DeskActionResultMessage,
  type DeskCatalogWindow,
  type DeskControlMessage,
  type DeskQualityPreset,
  type DeskViewGeometryMessage,
  type DeskViewMode,
  type DeskVirtualDisplayStateMessage,
  type DeskWindowThumbnailMessage,
  mapViewerPointToLogical,
} from "@t3tools/shared/lunaDeskProtocol";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ClipboardCopyIcon,
  CornerDownLeftIcon,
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
  PinIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TypeIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { observeResize } from "~/lib/observeResize";
import {
  type DeskDeviceSummary,
  type DeskRemoteWindow,
  formatDeskReason,
  formatDeskTaskState,
  recordDeskAgentAudit,
  setDeskDeviceMuted,
} from "./deskApi";
import { getDeskAppMonogram, getWindowBadgeClasses, matchesDeskWindowQuery } from "./deskUiMeta";
import { LunaMoonWatermark } from "./LunaMoonWatermark";
import type {
  DeskClientPhase,
  DeskFileTransferState,
  DeskRemoteClipboard,
  DeskStatsSnapshot,
} from "./useLunaDeskSession";

type MobileSheet = "none" | "ime" | "keyboard" | "windows" | "voice" | "files" | "more";
type PadSubMode = "combo" | "keys" | "pad";
type WindowsTab = "agent" | "all" | "displays";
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

interface TapRipple {
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

interface LunaNativeWindow extends Window {
  __lunaNativeBridge?: boolean;
  __lunaNativeFrameResizes?: boolean;
  __lunaKeyboardHeight?: number;
  __lunaNativeImeOpen?: boolean;
  __lunaOnNativeKeyboard?: (height: number, duration: number) => void;
  __lunaOnNativeLayout?: (height: number, imeActive: boolean) => void;
  __lunaOnNativeImeClosed?: (openVirtualPad: boolean) => void;
  __lunaNativeSendText?: (text: string, sendEnter: boolean) => void;
  __lunaNativeSendKey?: (code: string, modifiers: ReadonlyArray<"ctrl" | "meta">) => void;
  __lunaMobileSafeInsets?: { readonly top?: number; readonly bottom?: number };
  SpeechRecognition?: new () => SpeechRecognitionInstance;
  webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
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
  readonly virtualDisplay: DeskVirtualDisplayStateMessage | null;
  readonly catalogWindows: ReadonlyArray<DeskCatalogWindow>;
  readonly windowThumbnails: Readonly<Record<string, DeskWindowThumbnailMessage>>;
  readonly onSetThumbnailsSubscribed: (enabled: boolean) => void;
  readonly onSelectWindow: (win: DeskRemoteWindow) => void;
  readonly onSendControl: (msg: DeskControlMessage) => boolean;
  readonly onSendTextInput: (
    text: string,
    options?: { readonly sendEnter?: boolean; readonly windowId?: string },
  ) => boolean;
  readonly onSetVirtualDisplay: (input: {
    readonly enabled: boolean;
    readonly width?: number;
    readonly height?: number;
    readonly orientation?: "portrait" | "landscape";
    readonly fitWindowId?: string;
  }) => boolean;
  readonly onFitWindow: (windowId: string) => boolean;
  readonly onAdjustWindowZoom: (direction: "in" | "out" | "reset", windowId?: string) => boolean;
  readonly onRefreshCatalog: () => boolean;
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

const PINNED_APPS_STORAGE_KEY = "luna.desk.pinnedApps.v1";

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

const IME_QUICK_KEYS: ReadonlyArray<{
  readonly label: string;
  readonly code: string;
  readonly modifiers?: ReadonlyArray<ModKey>;
}> = [
  { label: "Esc", code: "Escape" },
  { label: "Tab", code: "Tab" },
  { label: "Ctrl+C", code: "KeyC", modifiers: ["ctrl"] },
  { label: "↑", code: "ArrowUp" },
  { label: "↓", code: "ArrowDown" },
  { label: "⌫", code: "Backspace" },
  { label: "↵", code: "Enter" },
];

function readPinnedApps(): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PINNED_APPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function savePinnedApps(apps: ReadonlyArray<string>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PINNED_APPS_STORAGE_KEY, JSON.stringify(apps));
  } catch {
    // ignore storage quota errors
  }
}

export function LunaDeskMobileStage(props: LunaDeskMobileStageProps) {
  const {
    device,
    sessionId,
    selectedWindowId,
    initialTouchMode = "direct",
    phase,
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
    onSetThumbnailsSubscribed,
    onSelectWindow,
    onSendControl,
    onSendTextInput,
    onSetVirtualDisplay,
    onFitWindow,
    onAdjustWindowZoom,
    onRefreshCatalog,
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
  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const imeInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const fullHeightRef = useRef<number>(typeof window !== "undefined" ? window.innerHeight : 844);
  const inertiaRafRef = useRef<number | null>(null);
  const rippleSeqRef = useRef(0);

  const [sheet, setSheet] = useState<MobileSheet>("none");
  const [padSubMode, setPadSubMode] = useState<PadSubMode>("combo");
  const [deckRatio, setDeckRatio] = useState(0.48);
  const [touchMode, setTouchMode] = useState<"trackpad" | "direct">(initialTouchMode);
  const [viewMode, setViewMode] = useState<DeskViewMode>(selectedWindowId ? "window" : "display");
  const [selectedDisplayId, setSelectedDisplayId] = useState<string>(
    device.displays.find((d) => d.isPrimary)?.id ?? device.displays[0]?.id ?? "",
  );
  const [quality, setQuality] = useState<DeskQualityPreset>("balanced");
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [windowViewStyle, setWindowViewStyle] = useState<"wall" | "list">("list");
  const [windowsTab, setWindowsTab] = useState<WindowsTab>("all");
  const [windowQuery, setWindowQuery] = useState("");
  const [pinnedApps, setPinnedApps] = useState<ReadonlyArray<string>>(() => readPinnedApps());
  const [extendedKeys, setExtendedKeys] = useState(false);
  const [activeMods, setActiveMods] = useState<ReadonlyArray<ModKey>>([]);
  const [imeText, setImeText] = useState("");
  const [imeSendEnter, setImeSendEnter] = useState(true);
  const [draft, setDraft] = useState("");
  const [sendAfterInject, setSendAfterInject] = useState(false);
  const [listening, setListening] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly text: string;
    readonly vKey: string;
  } | null>(null);
  const [dismissedVirtualMsg, setDismissedVirtualMsg] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [privacyVeil, setPrivacyVeil] = useState(false);
  const [cursorNorm, setCursorNorm] = useState({ x: 0.5, y: 0.5 });
  const [tapRipples, setTapRipples] = useState<ReadonlyArray<TapRipple>>([]);
  const [nativeKeyboardHeight, setNativeKeyboardHeight] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    return (window as LunaNativeWindow).__lunaKeyboardHeight ?? 0;
  });
  const [stageHeightPx, setStageHeightPx] = useState<number | null>(null);
  const [contentBox, setContentBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const logicalPointRef = useRef({ x: 320, y: 240 });
  const scrollRollerYRef = useRef<number | null>(null);
  const splitDragRef = useRef<{ startY: number; startRatio: number } | null>(null);

  const touchStateRef = useRef<{
    mode: "none" | "single" | "two";
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastTs: number;
    velX: number;
    velY: number;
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
    lastTs: 0,
    velX: 0,
    velY: 0,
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
    lastTapAt: number;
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
    lastTapAt: 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to native React Native Keyboard bridge & browser visualViewport so the stage resizes cleanly above iOS/Android keyboard with zero double-subtraction.
  useEffect(() => {
    const win = window as LunaNativeWindow;
    const recomputeHeight = (nextNativeKb: number) => {
      // When native React Native container already resizes the WebView frame via paddingBottom,
      // 100dvh / 100% inside WebView is already the exact unobscured area above the keyboard.
      if (win.__lunaNativeFrameResizes) {
        setStageHeightPx(null);
        return;
      }
      const innerH = window.innerHeight;
      if (nextNativeKb === 0 && innerH > fullHeightRef.current) {
        fullHeightRef.current = innerH;
      }
      const vvHeight = window.visualViewport?.height ?? innerH;
      if (nextNativeKb > 0) {
        const expected = Math.max(220, fullHeightRef.current - nextNativeKb);
        setStageHeightPx(Math.min(innerH, expected));
      } else if (vvHeight > 0 && innerH - vvHeight > 80) {
        setStageHeightPx(Math.max(220, Math.round(vvHeight)));
      } else {
        setStageHeightPx(null);
      }
    };

    let currentNativeKb = win.__lunaKeyboardHeight ?? 0;
    recomputeHeight(currentNativeKb);

    win.__lunaOnNativeKeyboard = (h: number) => {
      currentNativeKb = Math.max(0, Math.round(h));
      setNativeKeyboardHeight(currentNativeKb);
      recomputeHeight(currentNativeKb);
    };

    win.__lunaOnNativeLayout = (h: number) => {
      currentNativeKb = Math.max(0, Math.round(h));
      setNativeKeyboardHeight(currentNativeKb);
      recomputeHeight(currentNativeKb);
    };

    win.__lunaOnNativeImeClosed = (openVirtualPad: boolean) => {
      setSheet(openVirtualPad ? "keyboard" : "none");
    };

    const onViewportChange = () => {
      if (currentNativeKb === 0 && window.innerHeight > 0) {
        fullHeightRef.current = window.innerHeight;
      }
      recomputeHeight(currentNativeKb);
    };

    window.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("scroll", onViewportChange);
    return () => {
      delete win.__lunaOnNativeKeyboard;
      delete win.__lunaOnNativeLayout;
      delete win.__lunaOnNativeImeClosed;
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("scroll", onViewportChange);
    };
  }, []);

  const virtualDisplayKey = virtualDisplay
    ? `${String(virtualDisplay.enabled)}:${virtualDisplay.displayId ?? ""}:${virtualDisplay.fittedWindowId ?? ""}:${virtualDisplay.message ?? ""}`
    : "";

  const pushFeedback = (text: string | null) => {
    setFeedback(text ? { text, vKey: virtualDisplayKey } : null);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bridges native Sharkode PhoneInputBar text and quick keys directly onto the WebRTC control channel.
  useEffect(() => {
    const win = window as LunaNativeWindow;
    win.__lunaNativeSendText = (text: string, sendEnter: boolean) => {
      const targetId = virtualDisplay?.fittedWindowId ?? selectedWindowId ?? undefined;
      const ok = onSendTextInput(text, {
        sendEnter,
        ...(targetId ? { windowId: targetId } : {}),
      });
      setFeedback({
        text: ok ? (sendEnter ? "已输入并回车" : "已输入到电脑") : "控制通道未就绪，请稍候重试",
        vKey: virtualDisplayKey,
      });
    };
    win.__lunaNativeSendKey = (code: string, modifiers: ReadonlyArray<"ctrl" | "meta">) => {
      const targetId = virtualDisplay?.fittedWindowId ?? selectedWindowId ?? undefined;
      const winOpt = targetId ? { windowId: targetId } : {};
      const modOpt = modifiers.length > 0 ? { modifiers } : {};
      onSendControl({ type: "key.down", code, ...modOpt, ...winOpt });
      onSendControl({ type: "key.up", code, ...modOpt, ...winOpt });
    };
    return () => {
      delete win.__lunaNativeSendText;
      delete win.__lunaNativeSendKey;
    };
  }, [
    onSendControl,
    onSendTextInput,
    selectedWindowId,
    virtualDisplay?.fittedWindowId,
    virtualDisplayKey,
  ]);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-focuses Sharkode-style PhoneInputBar when entering native IME mode so iOS keyboard pops up in one tap.
  useEffect(() => {
    if (sheet !== "ime") return;
    const raf = window.requestAnimationFrame(() => {
      imeInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [sheet]);

  const shouldSubscribeThumbs =
    sheet === "windows" && windowViewStyle === "wall" && device.windows.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to low-FPS host thumbnails only while the mobile thumbnail wall is open.
  useEffect(() => {
    onSetThumbnailsSubscribed(shouldSubscribeThumbs);
    return () => {
      onSetThumbnailsSubscribed(false);
    };
  }, [onSetThumbnailsSubscribed, shouldSubscribeThumbs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stops Web Speech API recognition, inertia RAF, and long-press timers on unmount.
  useEffect(
    () => () => {
      recognitionRef.current?.stop();
      if (inertiaRafRef.current !== null) {
        window.cancelAnimationFrame(inertiaRafRef.current);
      }
      if (touchStateRef.current.longPressTimer !== null) {
        window.clearTimeout(touchStateRef.current.longPressTimer);
      }
      if (padStateRef.current.longPressTimer !== null) {
        window.clearTimeout(padStateRef.current.longPressTimer);
      }
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismisses transient toast banners after 2.6s so status messages never get stuck over the remote screen.
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2600);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismisses virtual display status toast after 2.6s.
  useEffect(() => {
    const msg = virtualDisplay?.message;
    if (!msg) return;
    const timer = window.setTimeout(() => setDismissedVirtualMsg(msg), 2600);
    return () => window.clearTimeout(timer);
  }, [virtualDisplay?.message]);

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
  const activeTargetWindowId = virtualDisplay?.fittedWindowId ?? selectedWindowId ?? undefined;
  const pendingApprovals = device.windows.filter((w) => w.state === "awaiting-approval");
  const topApproval = pendingApprovals[0] ?? null;
  const isVirtualDisplayOn = virtualDisplay?.enabled === true;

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps virtual cursor geometry aligned whenever container size or logical video aspect changes.
  useEffect(() => {
    const syncContentBox = () => {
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
    const raf = window.requestAnimationFrame(syncContentBox);
    const container = videoContainerRef.current;
    const stop = container ? observeResize(container, syncContentBox) : undefined;
    return () => {
      window.cancelAnimationFrame(raf);
      stop?.();
    };
  }, [logicalWidth, logicalHeight]);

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

  const spawnTapRipple = (clientX: number, clientY: number) => {
    const container = videoContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const id = ++rippleSeqRef.current;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    setTapRipples((prev) => [...prev.slice(-3), { id, x, y }]);
    window.setTimeout(() => {
      setTapRipples((prev) => prev.filter((item) => item.id !== id));
    }, 260);
  };

  const stopScrollInertia = () => {
    if (inertiaRafRef.current !== null) {
      window.cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
  };

  const startScrollInertia = (initialVx: number, initialVy: number) => {
    stopScrollInertia();
    let vx = initialVx;
    let vy = initialVy;
    const step = () => {
      vx *= 0.88;
      vy *= 0.88;
      if (Math.hypot(vx, vy) < 1.2) {
        inertiaRafRef.current = null;
        return;
      }
      onSendControl({
        type: "mouse.wheel",
        deltaX: Math.round(vx),
        deltaY: Math.round(vy),
        mode: "pixel",
      });
      inertiaRafRef.current = window.requestAnimationFrame(step);
    };
    inertiaRafRef.current = window.requestAnimationFrame(step);
  };

  const emitClick = (x: number, y: number, button: 0 | 1 | 2 = 0) => {
    const winField = !isVirtualDisplayOn && selectedWindowId ? { windowId: selectedWindowId } : {};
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
      onSendControl({ type: "key.down", code: "InputSourceToggle" });
      onSendControl({ type: "key.up", code: "InputSourceToggle" });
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
    const winOpt = activeTargetWindowId ? { windowId: activeTargetWindowId } : {};
    onSendControl({ type: "key.down", code, ...modOpt, ...winOpt });
    onSendControl({ type: "key.up", code, ...modOpt, ...winOpt });
    if (activeMods.length > 0) setActiveMods([]);
  };

  const handleSubmitImeText = () => {
    const text = imeText;
    if (!text.trim()) return;
    const ok = onSendTextInput(text, {
      sendEnter: imeSendEnter,
      ...(activeTargetWindowId ? { windowId: activeTargetWindowId } : {}),
    });
    if (ok) {
      setImeText("");
      pushFeedback(imeSendEnter ? "已输入并回车" : "已输入到电脑");
      imeInputRef.current?.focus();
    } else {
      pushFeedback("控制通道尚未就绪，请稍候重试");
    }
  };

  const handleTogglePhoneVirtualDisplay = (orientation?: "portrait" | "landscape") => {
    if (isVirtualDisplayOn && (!orientation || virtualDisplay?.orientation === orientation)) {
      onSetVirtualDisplay({ enabled: false });
      setViewMode("display");
      pushFeedback("正在还原窗口并切回物理主屏…");
      return;
    }
    const vw = typeof window !== "undefined" ? window.innerWidth : 402;
    const vh = typeof window !== "undefined" ? fullHeightRef.current || window.innerHeight : 874;
    const spec = computePhoneVirtualDisplaySize({
      viewportWidth: vw,
      viewportHeight: vh,
      ...(orientation ? { orientation } : {}),
    });
    const ok = onSetVirtualDisplay({
      enabled: true,
      width: spec.width,
      height: spec.height,
      orientation: spec.orientation,
      ...(activeTargetWindowId ? { fitWindowId: activeTargetWindowId } : {}),
    });
    if (ok) {
      setTouchMode("direct");
      setViewMode("display");
      pushFeedback(
        `正在开启${spec.orientation === "portrait" ? "竖屏" : "横屏"}手机适配屏并适配当前窗口…`,
      );
    } else {
      pushFeedback("控制通道未就绪，暂无法切换手机适配屏");
    }
  };

  const togglePinnedApp = (appName: string) => {
    setPinnedApps((prev) => {
      const next = prev.includes(appName)
        ? prev.filter((item) => item !== appName)
        : [appName, ...prev];
      savePinnedApps(next);
      return next;
    });
  };

  const toggleVoiceDraft = () => {
    const win = window as LunaNativeWindow;
    const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;

    if (!ctor) {
      pushFeedback("当前环境不支持网页语音识别，请直接点「手机输入法」用 iOS 系统听写。");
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
        pushFeedback("已生成可编辑草稿，确认后再点「发送到电脑」。");
      }
    };
    rec.onerror = () => {
      setListening(false);
      pushFeedback("语音识别失败，请改用「手机输入法」听写输入。");
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleInjectText = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (selectedWindow && !isVirtualDisplayOn) {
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
      pushFeedback(
        sent
          ? sendAfterInject
            ? "已注入并发送回车（单次生效）。"
            : "已粘贴进输入框（未自动发送）。"
          : "控制通道尚未就绪，草稿已保留在本地。",
      );
    } else {
      const sent = onSendTextInput(trimmed, {
        sendEnter: sendAfterInject,
        ...(activeTargetWindowId ? { windowId: activeTargetWindowId } : {}),
      });
      pushFeedback(
        sent
          ? sendAfterInject
            ? "已输入到当前焦点并发送回车。"
            : "已输入到电脑当前焦点。"
          : "控制通道尚未就绪，草稿已保留在本地。",
      );
    }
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
    pushFeedback(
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
      pushFeedback("未能读取手机剪贴板，请在系统提示中允许粘贴。");
    }
  };

  const handleSelectCatalogWindow = (win: DeskCatalogWindow) => {
    if (isVirtualDisplayOn) {
      onFitWindow(win.windowId);
      pushFeedback(`正在将「${win.appName}」铺满手机适配屏…`);
    } else {
      const matchedAgent = device.windows.find((w) => w.windowId === win.windowId);
      if (matchedAgent) {
        setViewMode("window");
        onSelectWindow(matchedAgent);
      } else {
        setViewMode("window");
        onSelectView("window", { windowId: win.windowId });
      }
    }
    setSheet("none");
  };

  const openSheet = (next: MobileSheet) => {
    const win = typeof window !== "undefined" ? (window as LunaNativeWindow) : null;
    if (next === "windows") {
      onRefreshCatalog();
    }
    if (win?.__lunaNativeBridge && win.ReactNativeWebView?.postMessage) {
      if (next === "ime" && sheet !== "ime") {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- ReactNativeWebView.postMessage accepts only a single string argument.
        win.ReactNativeWebView.postMessage(JSON.stringify({ type: "desk.ime.open" }));
      } else if (sheet === "ime" && next !== "ime") {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- ReactNativeWebView.postMessage accepts only a single string argument.
        win.ReactNativeWebView.postMessage(JSON.stringify({ type: "desk.ime.close" }));
      }
    }
    setSheet((prev) => (prev === next ? "none" : next));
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
    typeof window !== "undefined" ? (window as LunaNativeWindow).__lunaMobileSafeInsets : undefined;
  const safeTopPx =
    typeof nativeSafeInsets?.top === "number" ? Math.max(nativeSafeInsets.top, 8) : null;
  const safeBottomPx =
    typeof nativeSafeInsets?.bottom === "number" ? Math.max(nativeSafeInsets.bottom, 0) : null;
  const topInsetCss =
    safeTopPx !== null ? `${safeTopPx}px` : "var(--luna-safe-top, env(safe-area-inset-top, 12px))";
  const bottomInsetCss =
    nativeKeyboardHeight > 0 || stageHeightPx !== null
      ? "4px"
      : safeBottomPx !== null
        ? `${Math.max(safeBottomPx, 6)}px`
        : "max(var(--luna-safe-bottom, env(safe-area-inset-bottom, 0px)), 6px)";

  const signalingReady = phase === "connecting" || phase === "live" || phase === "reconnecting";
  const transportReady = phase === "live" || stats.connectionType !== "unknown";
  const streamReady = phase === "live" && Boolean(remoteStream);
  const isSplitOpen = sheet !== "none";

  // Build Snug-style App Library list (combining full Mac catalog with AI status fallback).
  const effectiveCatalog: ReadonlyArray<DeskCatalogWindow> =
    catalogWindows.length > 0
      ? catalogWindows
      : device.windows.map((w) => ({
          windowId: w.windowId,
          appId: w.appId,
          appName: w.appName,
          windowTitle: w.windowTitle,
          isAgent: true,
          isMinimized: w.isMinimized,
          width: 0,
          height: 0,
        }));

  const filteredCatalog = effectiveCatalog
    .filter((win) =>
      matchesDeskWindowQuery(
        {
          appName: win.appName,
          windowTitle: win.windowTitle,
          ...(win.bundleId ? { bundleId: win.bundleId } : {}),
        },
        windowQuery,
      ),
    )
    .toSorted((a, b) => {
      const aPin = pinnedApps.indexOf(a.appName);
      const bPin = pinnedApps.indexOf(b.appName);
      if (aPin !== -1 && bPin !== -1) return aPin - bPin;
      if (aPin !== -1) return -1;
      if (bPin !== -1) return 1;
      if (a.isAgent !== b.isAgent) return a.isAgent ? -1 : 1;
      return a.appName.localeCompare(b.appName);
    });

  // Group running windows by App (Snug TouchHomeView + TouchAppCard pattern).
  const groupedAppCards = (() => {
    const map = new Map<string, DeskCatalogWindow[]>();
    for (const win of filteredCatalog) {
      const bucket = map.get(win.appName);
      if (bucket) bucket.push(win);
      else map.set(win.appName, [win]);
    }
    const cards = Array.from(map.entries()).map(([appName, windows]) => ({
      appName,
      windows,
      hasActive: windows.some((w) => w.windowId === activeTargetWindowId),
      isPinned: pinnedApps.includes(appName),
    }));
    return cards.toSorted((a, b) => {
      if (a.hasActive !== b.hasActive) return a.hasActive ? -1 : 1;
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return 0;
    });
  })();

  const activeWindowLabel = (() => {
    if (isVirtualDisplayOn) {
      const fitted = effectiveCatalog.find((w) => w.windowId === virtualDisplay?.fittedWindowId);
      return fitted ? `${fitted.appName} · 适配屏` : "手机适配屏";
    }
    if (viewMode === "window" && activeTargetWindowId) {
      const matched = effectiveCatalog.find((w) => w.windowId === activeTargetWindowId);
      if (matched) return matched.appName;
    }
    return viewMode === "multi" ? "多屏拼合" : "整块主屏幕";
  })();

  const filteredAgentWindows = device.windows.filter((win) =>
    matchesDeskWindowQuery({ appName: win.appName, windowTitle: win.windowTitle }, windowQuery),
  );

  const visibleFeedback = feedback && feedback.vKey === virtualDisplayKey ? feedback.text : null;
  const visibleVirtualMsg =
    virtualDisplay?.message && virtualDisplay.message !== dismissedVirtualMsg
      ? virtualDisplay.message
      : null;
  const activeFeedback =
    visibleFeedback ?? visibleVirtualMsg ?? clipboardFeedback ?? lastActionResult?.message ?? null;

  const isResizableDeck =
    sheet === "keyboard" ||
    sheet === "windows" ||
    sheet === "voice" ||
    sheet === "files" ||
    sheet === "more";

  return (
    <div
      className="fixed inset-x-0 top-0 z-50 flex flex-col overflow-hidden bg-black select-none"
      style={{
        height: stageHeightPx !== null ? `${stageHeightPx}px` : "100dvh",
      }}
    >
      {/* Sharkode Flex Top Bar: always unobstructed in normal flow; collapses cleanly during PhoneInputBar IME mode */}
      {sheet !== "ime" ? (
        <div
          className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border/60 bg-card/95 px-2.5 pb-1.5 backdrop-blur-xl"
          style={{ paddingTop: `calc(${topInsetCss} + 4px)` }}
        >
          <button
            type="button"
            aria-label="App 资源库与窗口"
            onClick={() => openSheet("windows")}
            className={`flex h-8 min-w-0 max-w-[46%] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium active:opacity-80 ${
              sheet === "windows"
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-secondary/80 text-foreground"
            }`}
          >
            <span className={`size-2 shrink-0 rounded-full ${statusDotClass}`} />
            <span className="truncate">{activeWindowLabel}</span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-75" />
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label="手机输入法"
              onClick={() => openSheet("ime")}
              className="flex size-8 items-center justify-center rounded-full bg-secondary text-foreground active:opacity-80"
            >
              <TypeIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="虚拟键盘与触控板"
              onClick={() => openSheet("keyboard")}
              className={`flex size-8 items-center justify-center rounded-full ${
                sheet === "keyboard"
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-foreground active:opacity-80"
              }`}
            >
              <KeyboardIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={isVirtualDisplayOn ? "退出手机适配屏并回到主屏" : "手机适配屏"}
              onClick={() => handleTogglePhoneVirtualDisplay()}
              className={`flex h-8 items-center justify-center gap-1 rounded-full ${
                isVirtualDisplayOn
                  ? "bg-primary px-2.5 text-2xs font-medium text-primary-foreground"
                  : "size-8 bg-secondary text-foreground active:opacity-80"
              }`}
            >
              <SmartphoneIcon className="size-3.5 shrink-0" />
              {isVirtualDisplayOn ? <span>退主屏</span> : null}
            </button>
            <button
              type="button"
              aria-label="传送附件"
              onClick={() => openSheet("files")}
              className={`flex size-8 items-center justify-center rounded-full ${
                sheet === "files"
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-foreground active:opacity-80"
              }`}
            >
              <PaperclipIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="更多设置"
              onClick={() => openSheet("more")}
              className={`flex size-8 items-center justify-center rounded-full ${
                sheet === "more"
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-foreground active:opacity-80"
              }`}
            >
              <SlidersHorizontalIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="断开连接"
              onClick={onDisconnect}
              className="flex size-8 items-center justify-center rounded-full bg-destructive text-destructive-foreground active:opacity-80"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div
          className="flex shrink-0 items-center justify-between gap-2 bg-black/95 px-3 pb-1"
          style={{ paddingTop: `calc(${topInsetCss} + 2px)` }}
        >
          <span className="truncate text-2xs text-white/75">
            {device.label} · {activeWindowLabel}
          </span>
          <button
            type="button"
            onClick={() => setSheet("none")}
            className="rounded-full bg-white/12 px-2.5 py-0.5 text-2xs font-medium text-white"
          >
            完成输入
          </button>
        </div>
      )}

      {/* Approval banner in flex flow (never covers remote screen) */}
      {topApproval && sheet !== "ime" ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-warning/40 bg-warning-surface px-3 py-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold text-foreground">
              待审批：{topApproval.appName}
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              {topApproval.windowTitle || `窗口 #${topApproval.windowId}`}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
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

      {/* Empty Virtual Display Prompt in flex flow (Snug guard: never leave user staring at blank wallpaper) */}
      {isVirtualDisplayOn && !virtualDisplay?.fittedWindowId && sheet === "none" ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-primary/30 bg-primary/10 px-3 py-1.5 text-xs">
          <span className="truncate text-foreground">
            手机适配屏已开启，选择一个 App 即可铺满竖屏
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="xs" variant="default" onClick={() => openSheet("windows")}>
              选 App
            </Button>
            <Button size="xs" variant="outline" onClick={() => handleTogglePhoneVirtualDisplay()}>
              退主屏
            </Button>
          </div>
        </div>
      ) : null}

      {/* Upper Remote Video Stage (Sharkode Split Architecture: zero overlap with top bar or bottom deck!) */}
      <div
        ref={videoContainerRef}
        className="relative flex min-h-[120px] flex-1 items-center justify-center overflow-hidden bg-gradient-to-b from-background/20 via-black to-background/20 touch-none"
      >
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
            stopScrollInertia();
            const st = touchStateRef.current;
            if (e.touches.length === 1) {
              const t = e.touches[0]!;
              clearTimer(st);
              st.mode = "single";
              st.startX = t.clientX;
              st.startY = t.clientY;
              st.lastX = t.clientX;
              st.lastY = t.clientY;
              st.lastTs = performance.now();
              st.velX = 0;
              st.velY = 0;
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
                    ...(!isVirtualDisplayOn && selectedWindowId
                      ? { windowId: selectedWindowId }
                      : {}),
                  });
                }
              }
              st.longPressTimer = window.setTimeout(() => {
                if (st.mode === "single" && !st.moved) {
                  st.longPressed = true;
                  const target = logicalPointRef.current;
                  spawnTapRipple(st.startX, st.startY);
                  emitClick(target.x, target.y, 2);
                }
              }, 460);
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
              const now = performance.now();
              const dx = t.clientX - st.lastX;
              const dy = t.clientY - st.lastY;
              const dt = Math.max(8, now - st.lastTs);
              st.lastX = t.clientX;
              st.lastY = t.clientY;
              st.lastTs = now;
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
                  ...(!isVirtualDisplayOn && selectedWindowId
                    ? { windowId: selectedWindowId }
                    : {}),
                });
              } else if (st.moved) {
                // Snug & Sharkode direct-touch model: single-finger drag scrolls page with inertia instead of selecting text.
                if (zoom > 1.05) {
                  setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
                } else {
                  const wheelX = Math.round(dx * 2.2);
                  const wheelY = Math.round(dy * 2.2);
                  st.velX = (wheelX / dt) * 16;
                  st.velY = (wheelY / dt) * 16;
                  if (Math.abs(wheelX) + Math.abs(wheelY) > 0) {
                    onSendControl({
                      type: "mouse.wheel",
                      deltaX: wheelX,
                      deltaY: wheelY,
                      mode: "pixel",
                    });
                  }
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
                  deltaX: Math.round(dMidX * 2),
                  deltaY: Math.round(dMidY * 2),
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
              spawnTapRipple(st.startX, st.startY);
              if (now - st.lastTapAt < 280) {
                emitClick(pt.x, pt.y, 0);
              }
              emitClick(pt.x, pt.y, 0);
              st.lastTapAt = now;
            } else if (
              st.mode === "single" &&
              st.moved &&
              touchMode === "direct" &&
              zoom <= 1.05 &&
              Math.hypot(st.velX, st.velY) > 4
            ) {
              startScrollInertia(st.velX, st.velY);
            } else if (st.mode === "two" && !st.moved) {
              const pt = logicalPointRef.current;
              emitClick(pt.x, pt.y, 2);
            }
            st.mode = "none";
          }}
          className="h-full w-full object-contain outline-none"
        />

        {/* Sharkode Tap Ripple Visual Feedback */}
        {tapRipples.map((r) => (
          <span
            key={r.id}
            aria-hidden="true"
            className="pointer-events-none absolute z-20 size-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black/30 opacity-85"
            style={{ left: `${r.x}px`, top: `${r.y}px` }}
          />
        ))}

        {/* Virtual Trackpad Cursor */}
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

        {/* Zoom Reset Pill */}
        {zoom > 1.05 && !privacyVeil ? (
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="absolute right-3 top-3 z-20 rounded-full border border-white/25 bg-black/70 px-2.5 py-1 text-2xs font-medium text-white backdrop-blur-md"
          >
            {Math.round(zoom * 100)}% · 重置
          </button>
        ) : null}

        {/* Privacy Veil */}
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

        {/* Connecting / Error Overlay */}
        {showOverlay ? (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/70 px-6 backdrop-blur-sm">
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
                <Button size="xs" variant="destructive" onClick={onDisconnect}>
                  返回
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Toast Feedback inside video bottom */}
        {activeFeedback ? (
          <button
            type="button"
            onClick={() => {
              pushFeedback(null);
              if (virtualDisplay?.message) setDismissedVirtualMsg(virtualDisplay.message);
            }}
            className="absolute bottom-2 left-1/2 z-30 max-w-[calc(100vw-32px)] -translate-x-1/2 truncate rounded-full border border-border bg-card/92 px-3 py-1 text-2xs text-foreground shadow-lg backdrop-blur-md"
          >
            {activeFeedback}
          </button>
        ) : null}
      </div>

      {/* Resting Bottom Dock in Flex Flow (NEVER overlaps the video!) */}
      {!isSplitOpen ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-card/95 px-3 pt-2 backdrop-blur-xl"
          style={{ paddingBottom: bottomInsetCss }}
        >
          <button
            type="button"
            onClick={() => openSheet("ime")}
            className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground shadow-xs active:opacity-85"
          >
            <TypeIcon className="size-3.5" />
            <span>手机输入法打字</span>
          </button>
          <button
            type="button"
            onClick={() => openSheet("keyboard")}
            className="flex h-9 items-center gap-1 rounded-full border border-border bg-secondary px-3 text-xs font-medium text-foreground active:opacity-80"
          >
            <KeyboardIcon className="size-3.5" />
            <span>键鼠</span>
          </button>
          <button
            type="button"
            onClick={() => openSheet("windows")}
            className="flex h-9 items-center gap-1 rounded-full border border-border bg-secondary px-3 text-xs font-medium text-foreground active:opacity-80"
          >
            <LayoutGridIcon className="size-3.5" />
            <span>App</span>
          </button>
        </div>
      ) : null}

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

      {/* Sharkode-style Split Resize Bar + Quick Font Zoom (only for resizable lower decks) */}
      {isResizableDeck ? (
        <div
          className="flex h-8 shrink-0 items-center justify-between border-t border-border/80 bg-card/98 px-3 touch-none"
          onTouchStart={(e) => {
            if (e.touches.length !== 1) return;
            splitDragRef.current = {
              startY: e.touches[0]!.clientY,
              startRatio: deckRatio,
            };
          }}
          onTouchMove={(e) => {
            if (!splitDragRef.current || e.touches.length !== 1) return;
            const totalH = stageHeightPx ?? window.innerHeight;
            if (totalH <= 0) return;
            const dy = splitDragRef.current.startY - e.touches[0]!.clientY;
            const next = Math.max(
              0.32,
              Math.min(0.66, splitDragRef.current.startRatio + dy / totalH),
            );
            setDeckRatio(next);
          }}
          onTouchEnd={() => {
            splitDragRef.current = null;
          }}
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="缩小字号"
              onClick={() => onAdjustWindowZoom("out", activeTargetWindowId)}
              className="flex h-6 items-center gap-0.5 rounded-full bg-secondary px-2 text-3xs font-medium text-foreground active:opacity-75"
            >
              <ZoomOutIcon className="size-3" />
              <span>A−</span>
            </button>
            <button
              type="button"
              aria-label="放大字号"
              onClick={() => onAdjustWindowZoom("in", activeTargetWindowId)}
              className="flex h-6 items-center gap-0.5 rounded-full bg-secondary px-2 text-3xs font-medium text-foreground active:opacity-75"
            >
              <ZoomInIcon className="size-3" />
              <span>A+</span>
            </button>
          </div>

          <div className="flex flex-col items-center justify-center py-1">
            <div className="h-1 w-11 rounded-full bg-muted-foreground/40" />
          </div>

          <button
            type="button"
            onClick={() => setSheet("none")}
            className="h-6 rounded-full bg-secondary px-2.5 text-3xs font-medium text-foreground active:opacity-75"
          >
            收起
          </button>
        </div>
      ) : null}

      {/* Lower Interactive Deck (in Flex Flow — NEVER covers the remote video above!) */}
      {/* When running inside iOS/Android native shell, native PhoneInputBar is rendered natively below WebView. */}
      {sheet === "ime" &&
      !(typeof window !== "undefined" && (window as LunaNativeWindow).__lunaNativeBridge) ? (
        <div
          className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-card/98 px-2.5 pt-2 backdrop-blur-xl"
          style={{ paddingBottom: bottomInsetCss }}
        >
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {IME_QUICK_KEYS.map((item) => (
              <button
                key={item.label}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const winOpt = activeTargetWindowId ? { windowId: activeTargetWindowId } : {};
                  onSendControl({
                    type: "key.down",
                    code: item.code,
                    ...(item.modifiers ? { modifiers: item.modifiers } : {}),
                    ...winOpt,
                  });
                  onSendControl({
                    type: "key.up",
                    code: item.code,
                    ...(item.modifiers ? { modifiers: item.modifiers } : {}),
                    ...winOpt,
                  });
                }}
                className="h-7 shrink-0 rounded-full border border-border bg-secondary px-2.5 text-3xs font-medium text-foreground active:bg-card"
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Sharkode PhoneInputBar: sits flush above iOS native Chinese keyboard */}
          <div className="flex items-center gap-1.5 pb-1">
            <button
              type="button"
              aria-label="切换到虚拟键盘与触控板"
              onClick={() => setSheet("keyboard")}
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground active:opacity-80"
            >
              <KeyboardIcon className="size-4" />
            </button>
            <input
              ref={imeInputRef}
              type="text"
              value={imeText}
              onChange={(e) => setImeText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmitImeText();
                }
              }}
              enterKeyHint="send"
              autoComplete="off"
              autoCorrect="on"
              placeholder="直接用手机输入法/语音听写输入到电脑…"
              className="h-10 min-w-0 flex-1 rounded-full border border-border bg-background px-3.5 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary"
            />
            <button
              type="button"
              aria-label={imeSendEnter ? "发送后自动回车：开" : "发送后自动回车：关"}
              onClick={() => setImeSendEnter((v) => !v)}
              className={`flex h-10 shrink-0 items-center gap-0.5 rounded-full border px-2.5 text-2xs font-medium ${
                imeSendEnter
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground"
              }`}
            >
              <CornerDownLeftIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="发送到电脑"
              disabled={!imeText.trim()}
              onClick={handleSubmitImeText}
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
            >
              <ArrowUpIcon className="size-4" />
            </button>
          </div>
        </div>
      ) : null}

      {sheet === "keyboard" ? (
        <div
          className="flex shrink-0 flex-col gap-1.5 overflow-hidden bg-card/98 px-2 pt-1 backdrop-blur-xl"
          style={{
            height: `${Math.round(deckRatio * 100)}%`,
            paddingBottom: bottomInsetCss,
          }}
        >
          {/* Compact Mode Switcher Bar */}
          <div className="flex shrink-0 items-center justify-between gap-1.5">
            <div className="flex items-center rounded-full border border-border bg-secondary/70 p-0.5 text-3xs">
              {(
                [
                  { id: "combo", label: "键+触控" },
                  { id: "keys", label: "纯键盘" },
                  { id: "pad", label: "纯触控板" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPadSubMode(item.id)}
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    padSubMode === item.id
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSheet("ime")}
                className="flex h-6 items-center gap-1 rounded-full bg-primary/15 px-2 text-3xs font-medium text-primary"
              >
                <TypeIcon className="size-3" />
                <span>手机输入法</span>
              </button>
              {padSubMode !== "pad" ? (
                <button
                  type="button"
                  onClick={() => setExtendedKeys((v) => !v)}
                  className="h-6 rounded-full bg-secondary px-2 text-3xs font-medium text-foreground"
                >
                  {extendedKeys ? "ABC" : "Fn"}
                </button>
              ) : null}
            </div>
          </div>

          {/* Quick CLI Strip (in Keys-only mode) */}
          {padSubMode === "keys" ? (
            <div className="flex shrink-0 items-center gap-1 overflow-x-auto">
              {QUICK_CLI_KEYS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    const winOpt = activeTargetWindowId ? { windowId: activeTargetWindowId } : {};
                    onSendControl({
                      type: "key.down",
                      code: item.code,
                      ...(item.modifiers ? { modifiers: item.modifiers } : {}),
                      ...winOpt,
                    });
                    onSendControl({
                      type: "key.up",
                      code: item.code,
                      ...(item.modifiers ? { modifiers: item.modifiers } : {}),
                      ...winOpt,
                    });
                  }}
                  className="h-7 shrink-0 rounded-full border border-border bg-secondary px-2.5 text-3xs font-medium text-foreground active:bg-card"
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}

          {/* Virtual Keyboard Rows (proportional, never clipped) */}
          {padSubMode !== "pad" ? (
            <div className="flex shrink-0 flex-col gap-1">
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
                        className={`flex min-w-0 items-center justify-center rounded-lg border font-medium shadow-xs active:scale-95 ${
                          padSubMode === "keys" ? "h-9 text-xs" : "h-7.5 text-2xs"
                        } ${
                          modActive(key) || isEnter
                            ? "border-primary bg-primary text-primary-foreground"
                            : isUtility
                              ? "border-border bg-secondary text-muted-foreground active:bg-card"
                              : "border-border bg-card text-foreground active:bg-secondary"
                        }`}
                      >
                        <span className="truncate px-0.5">{key}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : null}

          {/* Virtual Trackpad + Mouse Buttons (flex-1 so it ALWAYS fits cleanly with zero overflow!) */}
          {padSubMode !== "keys" ? (
            <>
              <div
                aria-label="虚拟触控板"
                className="relative flex min-h-[58px] flex-1 items-center justify-center overflow-hidden rounded-2xl border border-border bg-secondary/60 shadow-composer inset-shadow-control-highlight touch-none"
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
                    }, 460);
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
                        deltaY: Math.round(dy * 2.5),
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
                      ...(!isVirtualDisplayOn && selectedWindowId
                        ? { windowId: selectedWindowId }
                        : {}),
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
                    const now = Date.now();
                    const pt = logicalPointRef.current;
                    if (now - ps.lastTapAt < 280) {
                      emitClick(pt.x, pt.y, 0);
                    }
                    emitClick(pt.x, pt.y, 0);
                    ps.lastTapAt = now;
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
                  className="h-16 w-28 text-foreground opacity-15"
                />
                <span className="pointer-events-none absolute bottom-1 text-3xs text-muted-foreground">
                  单指移动 · 轻点左键 · 双指滚动
                </span>
              </div>

              <div className="grid shrink-0 grid-cols-[1fr_70px_1fr] gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const pt = logicalPointRef.current;
                    emitClick(pt.x, pt.y, 0);
                  }}
                  className="flex h-8.5 items-center justify-center rounded-xl border border-border bg-card text-xs font-medium text-foreground shadow-xs active:bg-secondary"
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
                        deltaY: Math.round(dy * 3),
                        mode: "pixel",
                      });
                    }
                  }}
                  onTouchEnd={() => {
                    scrollRollerYRef.current = null;
                  }}
                  className="flex h-8.5 flex-col items-center justify-center gap-1 rounded-xl border border-border bg-secondary/80 shadow-xs inset-shadow-control-highlight touch-none"
                >
                  <span className="h-0.5 w-5 rounded-full bg-muted-foreground/45" />
                  <span className="h-0.5 w-7 rounded-full bg-muted-foreground/65" />
                  <span className="h-0.5 w-5 rounded-full bg-muted-foreground/45" />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const pt = logicalPointRef.current;
                    emitClick(pt.x, pt.y, 2);
                  }}
                  className="flex h-8.5 items-center justify-center rounded-xl border border-border bg-card text-xs font-medium text-foreground shadow-xs active:bg-secondary"
                >
                  右键
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {/* Snug-Style App Library & Phone Virtual Display Sheet */}
      {sheet === "windows" ? (
        <div
          className="flex shrink-0 flex-col gap-2.5 overflow-hidden bg-card/98 px-3 pt-1.5 backdrop-blur-xl"
          style={{
            height: `${Math.round(deckRatio * 100)}%`,
            paddingBottom: bottomInsetCss,
          }}
        >
          {/* Snug Phone Virtual Display Bar */}
          <div className="flex shrink-0 items-center justify-between gap-2 rounded-2xl border border-border bg-secondary/50 px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <SmartphoneIcon className="size-3.5 text-primary" />
                <span>手机适配屏（无黑边 HiDPI）</span>
              </div>
              <div className="truncate text-3xs text-muted-foreground">
                {isVirtualDisplayOn
                  ? `已开启 ${virtualDisplay.width ?? 520}×${virtualDisplay.height ?? 1080} · 切换窗口自动铺满并无损归位`
                  : "开启后在 Mac 建立手机比例虚拟屏，所选窗口自动铺满"}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => handleTogglePhoneVirtualDisplay("portrait")}
                className={`rounded-full px-2.5 py-1 text-3xs font-medium ${
                  isVirtualDisplayOn && virtualDisplay?.orientation === "portrait"
                    ? "bg-primary text-primary-foreground"
                    : "bg-card text-foreground border border-border"
                }`}
              >
                竖屏
              </button>
              <button
                type="button"
                onClick={() => handleTogglePhoneVirtualDisplay("landscape")}
                className={`rounded-full px-2.5 py-1 text-3xs font-medium ${
                  isVirtualDisplayOn && virtualDisplay?.orientation === "landscape"
                    ? "bg-primary text-primary-foreground"
                    : "bg-card text-foreground border border-border"
                }`}
              >
                横屏
              </button>
              {isVirtualDisplayOn ? (
                <button
                  type="button"
                  onClick={() => handleTogglePhoneVirtualDisplay()}
                  className="rounded-full bg-destructive/15 px-2 py-1 text-3xs font-medium text-destructive"
                >
                  关闭
                </button>
              ) : null}
            </div>
          </div>

          {/* Search & Tabs */}
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex flex-1 items-center gap-1.5 rounded-xl border border-border bg-background px-2.5 py-1.5">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                type="text"
                value={windowQuery}
                onChange={(e) => setWindowQuery(e.target.value)}
                placeholder="搜应用或窗口（支持拼音如 bwl / wx / zd）"
                className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
              />
              {windowQuery ? (
                <button
                  type="button"
                  onClick={() => setWindowQuery("")}
                  className="text-muted-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              aria-label="刷新窗口列表"
              onClick={() => {
                onRefreshCatalog();
                onDeviceUpdated();
              }}
              className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary text-foreground active:opacity-75"
            >
              <RefreshCwIcon className="size-3.5" />
            </button>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2">
            <div className="flex rounded-xl border border-border bg-secondary/50 p-0.5 text-2xs">
              {(
                [
                  { id: "all", label: `全部 App (${effectiveCatalog.length})` },
                  { id: "agent", label: `AI 窗口 (${device.windows.length})` },
                  { id: "displays", label: `显示器 (${device.displays.length})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setWindowsTab(tab.id)}
                  className={`rounded-lg px-2.5 py-1 font-medium ${
                    windowsTab === tab.id
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {windowsTab === "agent" ? (
              <div className="flex rounded-lg border border-border bg-secondary/40 p-0.5 text-3xs">
                <button
                  type="button"
                  onClick={() => setWindowViewStyle("list")}
                  className={`rounded-md px-2 py-0.5 ${
                    windowViewStyle === "list"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground"
                  }`}
                >
                  列表
                </button>
                <button
                  type="button"
                  onClick={() => setWindowViewStyle("wall")}
                  className={`rounded-md px-2 py-0.5 ${
                    windowViewStyle === "wall"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground"
                  }`}
                >
                  缩略墙
                </button>
              </div>
            ) : null}
          </div>

          {/* Scrollable Window / App List */}
          <div className="min-h-0 flex-1 overflow-y-auto pb-1">
            {windowsTab === "all" ? (
              groupedAppCards.length === 0 ? (
                <div className="rounded-xl border border-border bg-secondary/30 p-4 text-center text-xs text-muted-foreground">
                  没有匹配的应用窗口
                </div>
              ) : (
                <div data-luna-app-library="true" className="flex flex-col gap-2.5">
                  {groupedAppCards.map((card) => (
                    <div
                      key={card.appName}
                      className="overflow-hidden rounded-2xl border border-border bg-secondary/35"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-card/75 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary text-3xs font-semibold text-foreground">
                            {getDeskAppMonogram(card.windows[0]?.appId ?? "generic", card.appName)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-foreground">
                                {card.appName}
                              </span>
                              {card.hasActive ? (
                                <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0 text-3xs font-medium text-primary">
                                  当前 App
                                </span>
                              ) : null}
                            </div>
                            <div className="text-3xs text-muted-foreground">
                              {card.windows.length} 个窗口
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={card.isPinned ? "取消置顶" : "置顶应用"}
                          onClick={() => togglePinnedApp(card.appName)}
                          className={`flex h-7 items-center gap-1 rounded-full px-2.5 text-3xs font-medium ${
                            card.isPinned
                              ? "bg-primary/15 text-primary"
                              : "bg-secondary text-muted-foreground"
                          }`}
                        >
                          <PinIcon className="size-3" />
                          <span>{card.isPinned ? "已置顶" : "置顶"}</span>
                        </button>
                      </div>

                      <div className="divide-y divide-border/70">
                        {card.windows.map((win) => {
                          const isActive = activeTargetWindowId === win.windowId;
                          return (
                            <div key={win.windowId} className={isActive ? "bg-primary/8" : ""}>
                              <button
                                type="button"
                                onClick={() => handleSelectCatalogWindow(win)}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left active:bg-secondary/60"
                              >
                                <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                                  {win.windowTitle || win.appName}
                                </span>
                                {isActive ? (
                                  <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-3xs font-medium text-primary">
                                    正在显示
                                  </span>
                                ) : win.isMinimized ? (
                                  <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-3xs text-muted-foreground">
                                    已最小化
                                  </span>
                                ) : null}
                              </button>
                              {isActive ? (
                                <div className="flex items-center justify-between gap-2 border-t border-border/50 px-3 py-1.5">
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => onAdjustWindowZoom("out", win.windowId)}
                                      className="flex h-7 items-center gap-0.5 rounded-full border border-border bg-card px-2.5 text-3xs font-medium text-foreground"
                                    >
                                      <ZoomOutIcon className="size-3" />
                                      <span>A−</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onAdjustWindowZoom("reset", win.windowId)}
                                      className="h-7 rounded-full border border-border bg-card px-2.5 text-3xs text-muted-foreground"
                                    >
                                      默认
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onAdjustWindowZoom("in", win.windowId)}
                                      className="flex h-7 items-center gap-0.5 rounded-full border border-border bg-card px-2.5 text-3xs font-medium text-foreground"
                                    >
                                      <ZoomInIcon className="size-3" />
                                      <span>A+</span>
                                    </button>
                                  </div>
                                  {isVirtualDisplayOn ? (
                                    <button
                                      type="button"
                                      onClick={() => handleTogglePhoneVirtualDisplay()}
                                      className="h-7 rounded-full bg-secondary px-2.5 text-3xs font-medium text-foreground"
                                    >
                                      还原
                                    </button>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : null}

            {windowsTab === "agent" ? (
              filteredAgentWindows.length === 0 ? (
                <div className="rounded-xl border border-border bg-secondary/30 p-4 text-center text-xs text-muted-foreground">
                  暂未检测到运行中的 AI 桌面窗口
                </div>
              ) : windowViewStyle === "wall" ? (
                <div className="grid grid-cols-2 gap-2">
                  {filteredAgentWindows.map((win) => {
                    const thumb = windowThumbnails[win.windowId];
                    return (
                      <button
                        key={win.windowId}
                        type="button"
                        onClick={() => {
                          if (isVirtualDisplayOn) {
                            onFitWindow(win.windowId);
                          } else {
                            setViewMode("window");
                            onSelectWindow(win);
                          }
                          setSheet("none");
                        }}
                        className={`overflow-hidden rounded-xl border text-left ${
                          activeTargetWindowId === win.windowId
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
                <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-secondary/40">
                  {filteredAgentWindows.map((win) => (
                    <button
                      key={win.windowId}
                      type="button"
                      onClick={() => {
                        if (isVirtualDisplayOn) {
                          onFitWindow(win.windowId);
                        } else {
                          setViewMode("window");
                          onSelectWindow(win);
                        }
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
              )
            ) : null}

            {windowsTab === "displays" ? (
              <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-secondary/40">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("display");
                    if (isVirtualDisplayOn) {
                      onSetVirtualDisplay({ enabled: false });
                      pushFeedback("正在还原窗口并切回物理主屏…");
                    } else {
                      onSelectView(
                        "display",
                        primaryDisplay ? { displayId: primaryDisplay.id } : undefined,
                      );
                    }
                    setSheet("none");
                  }}
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-xs text-foreground active:bg-secondary"
                >
                  <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex-1">
                    {isVirtualDisplayOn ? "退出竖屏 · 回到主物理屏幕" : "查看主物理屏幕"}
                  </span>
                </button>
                {device.displays.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode("multi");
                      onSelectView("multi");
                      setSheet("none");
                    }}
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-xs text-foreground active:bg-secondary"
                  >
                    <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">多屏拼合（{device.displays.length} 屏）</span>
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
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-xs text-foreground active:bg-secondary"
                  >
                    <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {d.name} · {d.width}×{d.height}
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    void setDeskDeviceMuted(device.environmentId, !device.notificationsMuted)
                      .then(() => onDeviceUpdated())
                      .catch(() => undefined);
                  }}
                  className="flex w-full items-center justify-between px-3.5 py-3 text-left text-xs text-foreground active:bg-secondary"
                >
                  <span>设备审批提醒</span>
                  <span className="text-2xs text-muted-foreground">
                    {device.notificationsMuted ? "已免打扰" : "已开启"}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {sheet === "voice" ? (
        <div
          className="relative flex shrink-0 flex-col gap-2.5 overflow-y-auto bg-card/98 p-3.5 backdrop-blur-xl"
          style={{
            height: `${Math.round(deckRatio * 100)}%`,
            paddingBottom: bottomInsetCss,
          }}
        >
          <LunaMoonWatermark
            variant="voice"
            className="pointer-events-none absolute right-2 top-2 h-28 w-44 text-foreground opacity-10"
          />
          <div className="relative flex items-center gap-2 text-xs font-semibold text-foreground">
            <LunaMoonWatermark variant="emblem" className="size-4 text-primary" />
            <span>长文本草稿与语音转写</span>
          </div>
          <div className="relative rounded-2xl border border-border bg-background/90 p-2.5 shadow-composer">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
              placeholder="输入多行草稿或点击下方语音转写，确认后再发送到电脑…"
              className="w-full resize-none bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
            />
          </div>
          <button
            type="button"
            onClick={toggleVoiceDraft}
            className={`relative flex h-10 w-full items-center justify-center gap-2 rounded-full text-xs font-semibold shadow-composer transition-colors ${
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
              <span>输入后发送回车（单次）</span>
            </label>
            <Button size="xs" variant="default" onClick={handleInjectText}>
              发送到电脑
            </Button>
          </div>
          <div className="relative flex items-center justify-center gap-1 text-3xs text-muted-foreground">
            <LockIcon className="size-2.5" />
            <span>支持任意焦点窗口 · 无自动批准路径</span>
          </div>
        </div>
      ) : null}

      {sheet === "files" ? (
        <div
          className="flex shrink-0 flex-col gap-3 overflow-y-auto bg-card/98 p-3.5 backdrop-blur-xl"
          style={{
            height: `${Math.round(deckRatio * 100)}%`,
            paddingBottom: bottomInsetCss,
          }}
        >
          <div>
            <div className="text-sm font-semibold text-foreground">传送附件</div>
            <div className="text-2xs text-muted-foreground">
              {selectedWindow
                ? `${selectedWindow.appName} · ${selectedWindow.windowTitle || `窗口 #${selectedWindow.windowId}`}`
                : "整块屏幕"}
            </div>
          </div>
          <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-secondary/40">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium text-primary active:bg-secondary"
            >
              <FileUpIcon className="size-4" />
              <span>从文件选取</span>
            </button>
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium text-primary active:bg-secondary"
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
                    pushFeedback("已复制目标路径。");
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
        <div
          className="flex shrink-0 flex-col gap-3 overflow-y-auto bg-card/98 p-3.5 backdrop-blur-xl"
          style={{
            height: `${Math.round(deckRatio * 100)}%`,
            paddingBottom: bottomInsetCss,
          }}
        >
          {/* Touch Mode Switch (Direct = Snug native scroll/tap; Trackpad = relative cursor) */}
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">触控手势模式</div>
            <div className="flex rounded-xl border border-border bg-secondary/40 p-1 text-xs">
              <button
                type="button"
                onClick={() => setTouchMode("direct")}
                className={`flex-1 rounded-lg py-1.5 font-medium ${
                  touchMode === "direct"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground"
                }`}
              >
                触摸模式（单指滚屏）
              </button>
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
            </div>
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
              variant={isVirtualDisplayOn ? "default" : "outline"}
              onClick={() => handleTogglePhoneVirtualDisplay()}
            >
              <SmartphoneIcon className="size-3.5" />
              {isVirtualDisplayOn ? "关闭手机适配屏" : "开启手机适配屏"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => openSheet("voice")}>
              <MicIcon className="size-3.5" />
              语音/长草稿
            </Button>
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
              {privacyVeil ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
              {privacyVeil ? "关闭防窥" : "防窥遮罩"}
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
                  } else if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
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
  );
}
