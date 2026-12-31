import {
  computeMultiDisplayBounds,
  type DeskControlMessage,
  type DeskQualityPreset,
  type DeskViewGeometryMessage,
  type DeskViewMode,
  mapViewerPointToLogical,
} from "@t3tools/shared/lunaDeskProtocol";
import {
  ArrowLeftIcon,
  ClipboardCopyIcon,
  EyeIcon,
  EyeOffIcon,
  KeyboardIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightIcon,
  RefreshCwIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { type DeskDeviceSummary, isElectronDeskClient } from "./deskApi";
import { LunaMoonWatermark } from "./LunaMoonWatermark";
import type { DeskClientPhase, DeskRemoteClipboard, DeskStatsSnapshot } from "./useLunaDeskSession";

interface LunaDeskViewerProps {
  readonly device: DeskDeviceSummary;
  readonly selectedWindowId: string | null;
  readonly phase: DeskClientPhase;
  readonly error: string | null;
  readonly stats: DeskStatsSnapshot;
  readonly remoteStream: MediaStream | null;
  readonly clipboardFeedback: string | null;
  readonly remoteClipboard: DeskRemoteClipboard | null;
  readonly viewGeometry: DeskViewGeometryMessage | null;
  readonly drawerOpen: boolean;
  readonly pendingApprovalCount: number;
  readonly onToggleDrawer: () => void;
  readonly onSendControl: (msg: DeskControlMessage) => boolean;
  readonly onSendClipboardText: (text: string) => boolean;
  readonly onSendClipboardImage: (blob: Blob) => Promise<boolean>;
  readonly onSelectView: (
    mode: DeskViewMode,
    target?: { displayId?: string; windowId?: string },
  ) => void;
  readonly onSetQuality: (preset: DeskQualityPreset) => void;
  readonly onSetAudio: (enabled: boolean) => void;
  readonly onReconnect: () => void;
  readonly onDisconnect: () => void;
}

const VIEW_MODES: ReadonlyArray<{ readonly id: DeskViewMode; readonly label: string }> = [
  { id: "display", label: "整屏" },
  { id: "window", label: "单窗" },
  { id: "multi", label: "多屏" },
];

const QUALITY_PRESETS: ReadonlyArray<{ readonly id: DeskQualityPreset; readonly label: string }> = [
  { id: "smooth", label: "流畅" },
  { id: "balanced", label: "均衡" },
  { id: "crisp", label: "清晰" },
];

const CLI_KEYS: ReadonlyArray<{
  readonly label: string;
  readonly code: string;
  readonly modifiers?: ReadonlyArray<"ctrl" | "meta">;
}> = [
  { label: "Esc", code: "Escape" },
  { label: "Tab", code: "Tab" },
  { label: "Ctrl+C", code: "KeyC", modifiers: ["ctrl"] },
  { label: "↑", code: "ArrowUp" },
  { label: "↓", code: "ArrowDown" },
  { label: "←", code: "ArrowLeft" },
  { label: "→", code: "ArrowRight" },
  { label: "Cmd+V", code: "KeyV", modifiers: ["meta"] },
  { label: "Enter", code: "Enter" },
];

export function LunaDeskViewer(props: LunaDeskViewerProps) {
  const {
    device,
    selectedWindowId,
    phase,
    error,
    stats,
    remoteStream,
    clipboardFeedback,
    remoteClipboard,
    viewGeometry,
    drawerOpen,
    pendingApprovalCount,
    onToggleDrawer,
    onSendControl,
    onSendClipboardText,
    onSendClipboardImage,
    onSelectView,
    onSetQuality,
    onSetAudio,
    onReconnect,
    onDisconnect,
  } = props;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [viewMode, setViewMode] = useState<DeskViewMode>(selectedWindowId ? "window" : "display");
  const [selectedDisplayId, setSelectedDisplayId] = useState<string>(
    device.displays.find((d) => d.isPrimary)?.id ?? device.displays[0]?.id ?? "",
  );
  const [quality, setQuality] = useState<DeskQualityPreset>("balanced");
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [showKeybar, setShowKeybar] = useState(false);
  const [privacyVeil, setPrivacyVeil] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attaches live WebRTC MediaStream to DOM video element and starts playback.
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors browser Fullscreen API transitions into toolbar icon state.
  useEffect(() => {
    const handleFs = () => setIsFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", handleFs);
    return () => document.removeEventListener("fullscreenchange", handleFs);
  }, []);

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

  const sendVirtualKey = (code: string, modifiers?: ReadonlyArray<"ctrl" | "meta">) => {
    onSendControl({ type: "key.down", code, ...(modifiers ? { modifiers } : {}) });
    onSendControl({ type: "key.up", code, ...(modifiers ? { modifiers } : {}) });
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
      // fall through to readText
    }
    try {
      const text = await navigator.clipboard?.readText();
      if (text) onSendClipboardText(text);
    } catch {
      // browser denied clipboard permission
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement === rootRef.current) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void rootRef.current?.requestFullscreen?.().catch(() => undefined);
    }
  };

  const connLabel =
    stats.connectionType === "lan"
      ? "LAN"
      : stats.connectionType === "p2p"
        ? "P2P"
        : stats.connectionType === "turn"
          ? "TURN"
          : "探测中";

  const statusText =
    phase === "waiting-consent"
      ? "等待本机确认（60s）"
      : phase === "connecting"
        ? "正在建连…"
        : phase === "reconnecting"
          ? "正在重连…"
          : phase === "live"
            ? "实时"
            : phase === "ended"
              ? "已结束"
              : phase === "error"
                ? "异常"
                : "就绪";

  const statusDotClass =
    phase === "live"
      ? "bg-success"
      : phase === "error" || phase === "ended"
        ? "bg-destructive"
        : "bg-warning";

  const signalingReady = phase === "connecting" || phase === "live" || phase === "reconnecting";
  const transportReady = phase === "live" || stats.connectionType !== "unknown";
  const streamReady = phase === "live" && Boolean(remoteStream);

  return (
    <div ref={rootRef} className="flex min-h-0 min-w-0 flex-1 flex-col bg-black">
      <div className="flex h-11 shrink-0 items-center gap-2 overflow-x-auto border-b border-border bg-card px-2.5 text-xs">
        <button
          type="button"
          aria-label="返回设备列表"
          onClick={onDisconnect}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ArrowLeftIcon className="size-4" />
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className={`size-2 rounded-full ${statusDotClass}`} />
          <span className="max-w-[140px] truncate font-medium text-foreground">{device.label}</span>
          <span className="text-2xs text-muted-foreground">{statusText}</span>
        </div>

        <div className="h-4 w-px shrink-0 bg-border" />

        {device.displays.length > 1 ? (
          <select
            aria-label="目标显示器"
            value={selectedDisplayId}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedDisplayId(nextId);
              setViewMode("display");
              onSelectView("display", { displayId: nextId });
            }}
            className="h-7 shrink-0 rounded-lg border border-border bg-secondary/60 px-2 text-2xs text-foreground outline-none"
          >
            {device.displays.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        ) : null}

        <div
          role="group"
          aria-label="视图模式"
          className="flex shrink-0 items-center rounded-lg border border-border bg-secondary/60 p-0.5"
        >
          {VIEW_MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setViewMode(item.id);
                onSelectView(
                  item.id,
                  item.id === "multi"
                    ? undefined
                    : item.id === "window" && selectedWindowId
                      ? { windowId: selectedWindowId }
                      : selectedDisplayId
                        ? { displayId: selectedDisplayId }
                        : undefined,
                );
              }}
              className={`rounded-md px-2 py-0.5 text-2xs font-medium transition-colors ${
                viewMode === item.id
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div
          role="group"
          aria-label="画质档位"
          className="flex shrink-0 items-center rounded-lg border border-border bg-secondary/60 p-0.5"
        >
          {QUALITY_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setQuality(item.id);
                onSetQuality(item.id);
              }}
              className={`rounded-md px-2 py-0.5 text-2xs font-medium transition-colors ${
                quality === item.id
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="min-w-2 flex-1" />

        <span className="hidden shrink-0 rounded-full border border-border bg-secondary/50 px-2.5 py-0.5 font-mono text-2xs text-muted-foreground xl:inline">
          {connLabel}
          {stats.rttMs !== null ? ` · ${stats.rttMs}ms` : ""}
          {stats.fps !== null ? ` · ${stats.fps}fps` : ""}
          {stats.kbps !== null ? ` · ${stats.kbps}kbps` : ""}
        </span>

        <button
          type="button"
          aria-label={privacyVeil ? "关闭防窥遮罩" : "开启防窥遮罩"}
          onClick={() => setPrivacyVeil((v) => !v)}
          className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            privacyVeil
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground"
          }`}
        >
          {privacyVeil ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
        </button>

        <button
          type="button"
          aria-label={audioEnabled ? "音频开" : "音频关"}
          onClick={() => {
            const next = !audioEnabled;
            setAudioEnabled(next);
            onSetAudio(next);
          }}
          className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            audioEnabled
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground"
          }`}
        >
          {audioEnabled ? (
            <Volume2Icon className="size-3.5" />
          ) : (
            <VolumeXIcon className="size-3.5" />
          )}
        </button>

        <button
          type="button"
          aria-label="同步剪贴板"
          onClick={() => void syncLocalClipboard()}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ClipboardCopyIcon className="size-3.5" />
        </button>

        <button
          type="button"
          aria-label={showKeybar ? "收起键条" : "展开键条"}
          onClick={() => setShowKeybar((v) => !v)}
          className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            showKeybar
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground"
          }`}
        >
          <KeyboardIcon className="size-3.5" />
        </button>

        <button
          type="button"
          aria-label="AI 窗口面板"
          onClick={onToggleDrawer}
          className={`relative inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            drawerOpen
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground"
          }`}
        >
          <PanelRightIcon className="size-3.5" />
          {pendingApprovalCount > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-warning px-1 text-3xs font-semibold leading-3.5 text-warning-foreground">
              {pendingApprovalCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          aria-label={isFullscreen ? "退出全屏" : "全屏"}
          onClick={toggleFullscreen}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          {isFullscreen ? (
            <Minimize2Icon className="size-3.5" />
          ) : (
            <Maximize2Icon className="size-3.5" />
          )}
        </button>

        <button
          type="button"
          aria-label="重连"
          onClick={onReconnect}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <RefreshCwIcon className="size-3.5" />
        </button>

        <Button size="xs" variant="destructive" onClick={onDisconnect}>
          断开
        </Button>
      </div>

      {clipboardFeedback || remoteClipboard ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card/90 px-3 py-1 text-2xs">
          {remoteClipboard ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                {remoteClipboard.kind === "image" ? (
                  <img
                    src={remoteClipboard.url}
                    alt="被控端剪贴板截图"
                    className="h-6 w-9 rounded border border-border object-cover"
                  />
                ) : null}
                <span className="truncate text-foreground">
                  {remoteClipboard.kind === "text"
                    ? `被控端剪贴板：${remoteClipboard.text}`
                    : "收到被控端剪贴板图片"}
                </span>
              </div>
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
            </>
          ) : (
            <span className="text-muted-foreground">{clipboardFeedback}</span>
          )}
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          tabIndex={0}
          onLoadedMetadata={(e) => {
            void e.currentTarget.play().catch(() => undefined);
          }}
          onContextMenu={(e) => e.preventDefault()}
          onMouseMove={(e) => {
            const pt = mapPointer(e.clientX, e.clientY);
            if (pt?.insideContent) {
              onSendControl({
                type: "mouse.move",
                x: pt.x,
                y: pt.y,
                ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
              });
            }
          }}
          onMouseDown={(e) => {
            const pt = mapPointer(e.clientX, e.clientY);
            if (pt) {
              onSendControl({
                type: "mouse.down",
                x: pt.x,
                y: pt.y,
                button: e.button === 2 ? 2 : e.button === 1 ? 1 : 0,
                ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
              });
            }
          }}
          onMouseUp={(e) => {
            const pt = mapPointer(e.clientX, e.clientY);
            if (pt) {
              onSendControl({
                type: "mouse.up",
                x: pt.x,
                y: pt.y,
                button: e.button === 2 ? 2 : e.button === 1 ? 1 : 0,
                ...(selectedWindowId ? { windowId: selectedWindowId } : {}),
              });
            }
          }}
          onWheel={(e) => {
            onSendControl({
              type: "mouse.wheel",
              deltaX: e.deltaX,
              deltaY: e.deltaY,
              mode: e.deltaMode === 1 ? "line" : "pixel",
            });
          }}
          onKeyDown={(e) => {
            if (e.metaKey && (e.key.toLowerCase() === "w" || e.key.toLowerCase() === "t")) {
              return;
            }
            e.preventDefault();
            const modifiers: Array<"meta" | "ctrl" | "alt" | "shift"> = [];
            if (e.metaKey) modifiers.push("meta");
            if (e.ctrlKey) modifiers.push("ctrl");
            if (e.altKey) modifiers.push("alt");
            if (e.shiftKey) modifiers.push("shift");
            onSendControl({ type: "key.down", code: e.code, key: e.key, modifiers });
          }}
          onKeyUp={(e) => {
            onSendControl({ type: "key.up", code: e.code, key: e.key });
          }}
          className="h-full w-full object-contain outline-none"
        />

        {privacyVeil ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-black/80 backdrop-blur-2xl">
            <LunaMoonWatermark variant="hero" className="h-32 w-48 text-primary opacity-35" />
            <div className="text-sm font-medium text-white">防窥遮罩已开启</div>
            <Button size="xs" variant="outline" onClick={() => setPrivacyVeil(false)}>
              恢复画面
            </Button>
          </div>
        ) : null}

        {!remoteStream || phase !== "live" ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black/65 px-6 backdrop-blur-sm">
            <div className="relative flex w-full max-w-sm flex-col items-center gap-3 overflow-hidden rounded-2xl border border-border/80 bg-card/85 p-6 text-center shadow-2xl backdrop-blur-xl">
              <LunaMoonWatermark
                variant="hero"
                className="absolute -right-8 -top-8 h-32 w-44 text-primary opacity-10"
              />
              <div className="relative flex size-11 items-center justify-center rounded-2xl border border-border bg-secondary text-primary shadow-composer">
                <LunaMoonWatermark variant="emblem" className="size-5" />
              </div>
              <div className="relative flex items-center gap-2 text-sm font-medium text-foreground">
                <span className={`size-2 rounded-full ${statusDotClass}`} />
                <span>{statusText}</span>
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
                  P2P/TURN
                </span>
                <span className="text-muted-foreground">→</span>
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    streamReady
                      ? "border-success/30 bg-success/10 text-success-foreground"
                      : "border-border bg-secondary text-muted-foreground"
                  }`}
                >
                  实时画面
                </span>
              </div>
              {error ? (
                <div className="relative w-full rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
                  {error}
                </div>
              ) : !isElectronDeskClient() ? (
                <div className="relative text-2xs text-muted-foreground">
                  浏览器模式提示：Cmd+W / Cmd+T 由浏览器保留，如需全键捕获请使用 LunaCode 桌面端。
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {showKeybar ? (
        <div
          className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border bg-card px-3 py-1.5"
          data-luna-desk-keybar="true"
        >
          {CLI_KEYS.map((item) => (
            <Button
              key={item.label}
              size="xs"
              variant="outline"
              onClick={() => sendVirtualKey(item.code, item.modifiers)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
