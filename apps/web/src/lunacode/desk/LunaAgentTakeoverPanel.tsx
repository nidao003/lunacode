import type {
  DeskActionResultMessage,
  DeskCatalogWindow,
  DeskControlMessage,
  DeskWindowThumbnailMessage,
} from "@t3tools/shared/lunaDeskProtocol";
import {
  LockIcon,
  MicIcon,
  MicOffIcon,
  PaperclipIcon,
  RefreshCwIcon,
  SearchIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  type DeskDeviceSummary,
  type DeskRemoteWindow,
  formatDeskTaskState,
  recordDeskAgentAudit,
  setDeskDeviceMuted,
} from "./deskApi";
import { getDeskAppMonogram, getWindowBadgeClasses, matchesDeskWindowQuery } from "./deskUiMeta";
import type { DeskFileTransferState } from "./useLunaDeskSession";

interface LunaAgentTakeoverPanelProps {
  readonly device: DeskDeviceSummary;
  readonly sessionId: string | null;
  readonly selectedWindowId: string | null;
  readonly catalogWindows?: ReadonlyArray<DeskCatalogWindow>;
  readonly fileTransfer: DeskFileTransferState | null;
  readonly lastActionResult: DeskActionResultMessage | null;
  readonly windowThumbnails: Readonly<Record<string, DeskWindowThumbnailMessage>>;
  readonly onSetThumbnailsSubscribed: (enabled: boolean) => void;
  readonly onSelectWindow: (win: DeskRemoteWindow) => void;
  readonly onSelectCatalogWindow?: (win: DeskCatalogWindow) => void;
  readonly onRefreshCatalog?: () => boolean;
  readonly onSendTextInput?: (
    text: string,
    options?: { readonly sendEnter?: boolean; readonly windowId?: string },
  ) => boolean;
  readonly onAdjustWindowZoom?: (direction: "in" | "out" | "reset", windowId?: string) => boolean;
  readonly onSendControl: (msg: DeskControlMessage) => boolean;
  readonly onSendFile: (input: {
    readonly windowId: string;
    readonly file: File;
    readonly kind: "image" | "file";
  }) => Promise<boolean>;
  readonly onCancelFileTransfer: () => void;
  readonly onDeviceUpdated: () => void;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function LunaAgentTakeoverPanel(props: LunaAgentTakeoverPanelProps) {
  const {
    device,
    sessionId,
    selectedWindowId,
    catalogWindows = [],
    fileTransfer,
    lastActionResult,
    windowThumbnails,
    onSetThumbnailsSubscribed,
    onSelectWindow,
    onSelectCatalogWindow,
    onRefreshCatalog,
    onSendTextInput,
    onAdjustWindowZoom,
    onSendControl,
    onSendFile,
    onCancelFileTransfer,
    onDeviceUpdated,
  } = props;

  const [draft, setDraft] = useState("");
  const [sendAfterInject, setSendAfterInject] = useState(false);
  const [listening, setListening] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [windowViewStyle, setWindowViewStyle] = useState<"wall" | "list">("wall");
  const [panelTab, setPanelTab] = useState<"agent" | "all">("agent");
  const [catalogQuery, setCatalogQuery] = useState("");
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const shouldSubscribeThumbs =
    panelTab === "agent" && windowViewStyle === "wall" && device.windows.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes host thumbnail capture subscription with wall view visibility.
  useEffect(() => {
    onSetThumbnailsSubscribed(shouldSubscribeThumbs);
    return () => {
      onSetThumbnailsSubscribed(false);
    };
  }, [onSetThumbnailsSubscribed, shouldSubscribeThumbs]);

  const selectedWindow =
    device.windows.find((w) => w.windowId === selectedWindowId) ?? device.windows[0] ?? null;
  const selectedCatalogWindow = catalogWindows.find((w) => w.windowId === selectedWindowId) ?? null;

  const pendingApprovals = device.windows.filter((w) => w.state === "awaiting-approval");
  const filteredCatalog = catalogWindows.filter((win) =>
    matchesDeskWindowQuery(
      {
        appName: win.appName,
        windowTitle: win.windowTitle,
        ...(win.bundleId ? { bundleId: win.bundleId } : {}),
      },
      catalogQuery,
    ),
  );
  const groupedCatalog = (() => {
    const map = new Map<string, DeskCatalogWindow[]>();
    for (const win of filteredCatalog) {
      const bucket = map.get(win.appName);
      if (bucket) bucket.push(win);
      else map.set(win.appName, [win]);
    }
    return Array.from(map.entries()).map(([appName, windows]) => ({ appName, windows }));
  })();

  const startVoiceDraft = () => {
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
      setFeedback("当前环境不支持内置语音识别，请直接输入草稿或使用系统听写。");
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const recognition = new ctor();
    recognition.lang = "zh-CN";
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const parts: Array<string> = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const transcript = event.results[i]?.[0]?.transcript?.trim();
        if (transcript) parts.push(transcript);
      }
      if (parts.length > 0) {
        setDraft((prev) => (prev ? `${prev} ${parts.join(" ")}` : parts.join(" ")));
        setFeedback("已转为可编辑草稿，确认无误后再点「注入输入框」。");
      }
    };
    recognition.onerror = () => {
      setListening(false);
      setFeedback("语音识别失败，请改用键盘输入。");
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const handleInjectText = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (selectedWindow && (!selectedCatalogWindow || selectedCatalogWindow.isAgent)) {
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
            ? "已发送注入并回车（本次单次生效）。"
            : "已粘贴进目标窗口输入框（未自动发送，请确认后发送）。"
          : "控制通道尚未连接，草稿已保留在本地。",
      );
      setSendAfterInject(false);
      return;
    }
    if (onSendTextInput) {
      const targetId = selectedCatalogWindow?.windowId ?? selectedWindowId ?? undefined;
      const sent = onSendTextInput(trimmed, {
        sendEnter: sendAfterInject,
        ...(targetId ? { windowId: targetId } : {}),
      });
      setFeedback(
        sent
          ? sendAfterInject
            ? "已发送到当前焦点并回车。"
            : "已粘贴到目标窗口焦点。"
          : "控制通道尚未连接，草稿已保留在本地。",
      );
      setSendAfterInject(false);
      return;
    }
    setFeedback("请先选择一个目标窗口。");
  };

  const handleApprovalDecision = (win: DeskRemoteWindow, decision: "approve" | "reject") => {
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
        ? `已向 ${win.appName} 发送「${decision === "approve" ? "批准" : "拒绝"}」指令，等待状态回读确认。`
        : "控制通道未就绪，请先连接或看画面手动操作。",
    );
  };

  const handleFalsePositive = (win: DeskRemoteWindow) => {
    onSendControl({
      type: "agent.false_positive",
      windowId: win.windowId,
      appId: win.appId,
      reportedState: win.state,
    });
    setFeedback(`已标记 ${win.appName} 本次为误报，本机检测阈值已提高。`);
  };

  const handleToggleMute = async () => {
    try {
      await setDeskDeviceMuted(device.environmentId, !device.notificationsMuted);
      onDeviceUpdated();
      setFeedback(
        device.notificationsMuted ? "已恢复此设备 AI 窗口通知。" : "已静音此设备 AI 窗口通知。",
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "切换静音状态失败");
    }
  };

  const dispatchFileUpload = async (file: File) => {
    if (!selectedWindow) {
      setFeedback("请先选择一个目标 AI 窗口。");
      return;
    }
    const kind: "image" | "file" = file.type.startsWith("image/") ? "image" : "file";
    const ok = await onSendFile({
      windowId: selectedWindow.windowId,
      file,
      kind,
    });
    if (sessionId) {
      void recordDeskAgentAudit(sessionId, {
        event: "agent.injected",
        appId: selectedWindow.appId,
        injectionKind: kind,
        sizeBytes: file.size,
        sentEnter: false,
      }).catch(() => undefined);
    }
    setFeedback(
      ok
        ? `已开始通过 desk-file 分片发送「${file.name}」（SHA-256 校验）。`
        : "文件通道未就绪，请先建立远程连接。",
    );
  };

  const transferPercent =
    fileTransfer && fileTransfer.totalChunks > 0
      ? Math.min(100, Math.round((fileTransfer.receivedChunks / fileTransfer.totalChunks) * 100))
      : fileTransfer?.status === "completed"
        ? 100
        : 0;

  return (
    <div data-luna-agent-takeover="true" className="flex h-full flex-col gap-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="text-sm font-semibold text-foreground">AI 桌面窗口接手</div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-3xs text-muted-foreground">
            <span className={pendingApprovals.length > 0 ? "text-warning-foreground" : ""}>
              待审批 {pendingApprovals.length}
            </span>
            <span>·</span>
            <span>共 {device.windows.length} 窗</span>
          </div>
        </div>
        <Button size="xs" variant="outline" onClick={() => void handleToggleMute()}>
          {device.notificationsMuted ? "取消静音" : "免打扰"}
        </Button>
      </div>

      {pendingApprovals.map((win) => (
        <div
          key={`approval-${win.windowId}`}
          data-luna-approval-card="true"
          className="space-y-2 rounded-xl border border-warning/40 bg-warning-surface p-3 shadow-composer"
        >
          <div className="flex items-center gap-2">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-warning/30 bg-card text-3xs font-semibold text-warning-foreground">
              {getDeskAppMonogram(win.appId, win.appName)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold text-foreground">
                {win.appName} · 待本人审批
              </div>
              <div className="truncate text-3xs text-warning-foreground">
                {win.reason ?? "请看画面确认"}
              </div>
            </div>
          </div>
          <div className="text-2xs text-muted-foreground">
            {win.windowTitle ? win.windowTitle : "未开启标题上报，请点击「看画面」核对当前请求。"}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="default"
              onClick={() => handleApprovalDecision(win, "approve")}
            >
              批准
            </Button>
            <Button
              size="xs"
              variant="destructive"
              onClick={() => handleApprovalDecision(win, "reject")}
            >
              拒绝
            </Button>
            <Button size="xs" variant="outline" onClick={() => onSelectWindow(win)}>
              看画面
            </Button>
            <Button size="xs" variant="ghost" onClick={() => handleFalsePositive(win)}>
              标记误报
            </Button>
          </div>
        </div>
      ))}

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center rounded-lg border border-border bg-secondary/60 p-0.5 text-2xs">
            <button
              type="button"
              onClick={() => setPanelTab("agent")}
              className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                panelTab === "agent"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              AI 窗口（{device.windows.length}）
            </button>
            <button
              type="button"
              onClick={() => {
                setPanelTab("all");
                onRefreshCatalog?.();
              }}
              className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                panelTab === "all"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              全部 App（{catalogWindows.length}）
            </button>
          </div>
          {panelTab === "agent" ? (
            <div className="flex items-center rounded-lg border border-border bg-secondary/60 p-0.5 text-2xs">
              <button
                type="button"
                onClick={() => setWindowViewStyle("wall")}
                className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                  windowViewStyle === "wall"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                缩略墙
              </button>
              <button
                type="button"
                onClick={() => setWindowViewStyle("list")}
                className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                  windowViewStyle === "list"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                列表
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              {onAdjustWindowZoom ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onAdjustWindowZoom("out", selectedWindowId ?? undefined)}
                  >
                    <ZoomOutIcon className="size-3" />
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onAdjustWindowZoom("in", selectedWindowId ?? undefined)}
                  >
                    <ZoomInIcon className="size-3" />
                  </Button>
                </>
              ) : null}
              <Button size="xs" variant="outline" onClick={() => onRefreshCatalog?.()}>
                <RefreshCwIcon className="size-3" />
              </Button>
            </div>
          )}
        </div>

        {panelTab === "all" ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                type="text"
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
                placeholder="搜应用或窗口（支持拼音如 bwl / wx / zd）"
                className="min-w-0 flex-1 bg-transparent text-2xs text-foreground placeholder:text-muted-foreground outline-none"
              />
            </div>
            {groupedCatalog.length === 0 ? (
              <div className="rounded-xl border border-border bg-background/60 p-4 text-center text-2xs text-muted-foreground">
                暂无匹配的运行中应用窗口。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {groupedCatalog.map((group) => (
                  <div
                    key={group.appName}
                    className="overflow-hidden rounded-xl border border-border bg-background"
                  >
                    <div className="flex items-center gap-2 border-b border-border bg-secondary/40 px-2.5 py-1.5">
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-card text-4xs font-semibold text-foreground">
                        {getDeskAppMonogram(group.windows[0]?.appId ?? "generic", group.appName)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-2xs font-semibold text-foreground">
                        {group.appName}
                      </span>
                      <span className="text-3xs text-muted-foreground">
                        {group.windows.length} 窗
                      </span>
                    </div>
                    <div className="divide-y divide-border">
                      {group.windows.map((win) => {
                        const active = selectedWindowId === win.windowId;
                        return (
                          <button
                            key={win.windowId}
                            type="button"
                            onClick={() => {
                              const matchedAgent = device.windows.find(
                                (a) => a.windowId === win.windowId,
                              );
                              if (matchedAgent) onSelectWindow(matchedAgent);
                              else onSelectCatalogWindow?.(win);
                            }}
                            className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${
                              active ? "bg-primary/10" : "hover:bg-muted/40"
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate text-2xs text-foreground">
                              {win.windowTitle || win.appName}
                            </span>
                            {active ? (
                              <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary">
                                当前
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : device.windows.length === 0 ? (
          <div className="rounded-xl border border-border bg-background/60 p-4 text-center text-2xs text-muted-foreground">
            暂未检测到运行中的桌面 AI 窗口。
          </div>
        ) : windowViewStyle === "wall" ? (
          <div className="grid grid-cols-2 gap-2" data-luna-thumb-wall="true">
            {device.windows.map((win) => {
              const active = selectedWindow?.windowId === win.windowId;
              const thumb = windowThumbnails[win.windowId];
              const isApproval = win.state === "awaiting-approval";
              return (
                <button
                  key={win.windowId}
                  type="button"
                  data-luna-thumb-card={win.windowId}
                  onClick={() => onSelectWindow(win)}
                  className={`flex flex-col overflow-hidden rounded-xl border text-left transition-colors ${
                    active
                      ? "border-primary bg-secondary ring-1 ring-primary/40"
                      : isApproval
                        ? "border-warning/50 bg-warning-surface"
                        : "border-border bg-background hover:bg-muted/40"
                  }`}
                >
                  <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-black/85">
                    {thumb && !win.isMinimized ? (
                      <img
                        src={`data:image/jpeg;base64,${thumb.base64}`}
                        alt={`${win.appName} 实时缩略图`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="px-2 text-center text-3xs text-white/55">
                        {win.isMinimized ? "已最小化，可能停帧" : "等待缩略图…"}
                      </span>
                    )}
                    <span
                      className={`absolute right-1.5 top-1.5 rounded-full border px-1.5 py-0 text-3xs font-medium backdrop-blur-md ${getWindowBadgeClasses(win.state)}`}
                    >
                      {formatDeskTaskState(win.state, win.confidence)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 p-2">
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary text-4xs font-semibold text-foreground">
                      {getDeskAppMonogram(win.appId, win.appName)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-2xs font-medium text-foreground">
                        {win.appName}
                      </div>
                      <div className="truncate text-3xs text-muted-foreground">
                        {win.windowTitle || `窗口 #${win.windowId}`}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-background divide-y divide-border">
            {device.windows.map((win) => {
              const active = selectedWindow?.windowId === win.windowId;
              return (
                <button
                  key={win.windowId}
                  type="button"
                  onClick={() => onSelectWindow(win)}
                  className={`flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors ${
                    active ? "bg-secondary" : "hover:bg-muted/40"
                  }`}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-3xs font-semibold text-foreground">
                    {getDeskAppMonogram(win.appId, win.appName)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">
                      {win.appName}
                      {win.isMinimized ? "（已最小化）" : ""}
                    </div>
                    <div className="truncate text-3xs text-muted-foreground">
                      {win.windowTitle || `窗口 #${win.windowId}`}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-3xs font-medium ${getWindowBadgeClasses(win.state)}`}
                  >
                    {formatDeskTaskState(win.state, win.confidence)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <div className="rounded-2xl border border-border bg-background p-2.5 shadow-composer">
          <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
            <span className="truncate text-3xs font-medium text-muted-foreground">
              {selectedWindow
                ? `目标：${selectedWindow.appName} · ${selectedWindow.windowTitle || `#${selectedWindow.windowId}`}`
                : "请先选择目标 AI 窗口"}
            </span>
          </div>
          <textarea
            rows={3}
            aria-label="可编辑接手草稿"
            placeholder="输入内容、语音转写或粘贴截图。确认后才注入目标输入框，默认不自动发送。"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              for (let i = 0; i < items.length; i += 1) {
                const item = items[i];
                if (item && item.type.startsWith("image/")) {
                  const file = item.getAsFile();
                  if (file) {
                    e.preventDefault();
                    void dispatchFileUpload(file);
                    return;
                  }
                }
              }
            }}
            className="w-full resize-none bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-border/70 pt-2">
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant={listening ? "destructive" : "ghost"}
                onClick={startVoiceDraft}
              >
                {listening ? <MicOffIcon className="size-3" /> : <MicIcon className="size-3" />}
                {listening ? "停止语音" : "语音转草稿"}
              </Button>
              <label className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-secondary/50 px-2 text-2xs text-foreground transition-colors hover:bg-secondary">
                <PaperclipIcon className="size-3" />
                <span>发送文件/截图</span>
                <input
                  type="file"
                  aria-label="发送文件或截图"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      void dispatchFileUpload(file);
                    }
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="flex cursor-pointer items-center gap-1 rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-3xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={sendAfterInject}
                  onChange={(e) => setSendAfterInject(e.target.checked)}
                />
                <span>带回车</span>
              </label>
              <Button
                size="xs"
                variant="default"
                disabled={
                  (!selectedWindow && !selectedCatalogWindow && !onSendTextInput) || !draft.trim()
                }
                onClick={handleInjectText}
              >
                注入输入框
              </Button>
            </div>
          </div>
        </div>

        {fileTransfer ? (
          <div
            data-luna-file-transfer="true"
            className="space-y-1.5 rounded-xl border border-border bg-secondary/40 p-2.5 text-2xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-foreground">{fileTransfer.fileName}</span>
              <span className="shrink-0 font-mono text-muted-foreground">
                {fileTransfer.status === "hashing"
                  ? "校验中"
                  : fileTransfer.status === "uploading"
                    ? `${transferPercent}%`
                    : fileTransfer.status === "completed"
                      ? fileTransfer.sha256Verified
                        ? "已完成 ✓"
                        : "已完成"
                      : fileTransfer.status === "cancelled"
                        ? "已取消"
                        : "失败"}
              </span>
            </div>
            {fileTransfer.status === "uploading" || fileTransfer.status === "hashing" ? (
              <div className="flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${transferPercent}%` }}
                  />
                </div>
                <Button size="xs" variant="ghost" onClick={onCancelFileTransfer}>
                  取消
                </Button>
              </div>
            ) : null}
            {fileTransfer.message ? (
              <div className="break-all text-muted-foreground">{fileTransfer.message}</div>
            ) : null}
          </div>
        ) : null}

        {lastActionResult ? (
          <div
            data-luna-action-result="true"
            className={`rounded-xl border px-2.5 py-2 text-2xs ${
              lastActionResult.ok
                ? "border-border bg-secondary/40 text-foreground"
                : "border-destructive/40 bg-destructive/10 text-destructive"
            }`}
          >
            <div className="font-medium">
              {lastActionResult.method === "ax-press"
                ? "执行方式：AX 按钮直点"
                : lastActionResult.method === "shortcut"
                  ? "执行方式：快捷键"
                  : lastActionResult.method === "file"
                    ? "执行方式：安全落盘"
                    : "执行方式：剪贴板粘贴"}
              {lastActionResult.verified === true
                ? " · 已回读确认"
                : lastActionResult.verified === false
                  ? " · 仍待核对"
                  : ""}
            </div>
            <div className="mt-0.5 text-muted-foreground">{lastActionResult.message}</div>
          </div>
        ) : null}

        {feedback ? (
          <div className="text-2xs text-muted-foreground" role="status">
            {feedback}
          </div>
        ) : null}

        <div className="flex items-center justify-center gap-1 text-3xs text-muted-foreground">
          <LockIcon className="size-2.5" />
          <span>必须本人确认审批 · 无自动批准路径 · 默认不自动回车</span>
        </div>
      </div>
    </div>
  );
}
