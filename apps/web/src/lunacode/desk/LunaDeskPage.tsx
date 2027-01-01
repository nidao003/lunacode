import { useAtomValue } from "@effect/atom-react";
import { useSearch } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  FolderSearchIcon,
  LockIcon,
  MonitorIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { useIsClientHostEnvironment } from "~/state/clientHostEnvironment";
import { hostEnvironmentIdAtom, localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  type DeskDeviceSummary,
  type DeskDevicesResponse,
  type DeskRemoteWindow,
  fetchDeskDevices,
  formatDeskHostState,
  formatDeskReason,
  formatDeskTaskState,
} from "./deskApi";
import {
  getDeskAppMonogram,
  getWindowBadgeClasses,
  groupWindowsByLifecycle,
  isCurrentDeskDevice,
} from "./deskUiMeta";
import { LunaAgentTakeoverPanel } from "./LunaAgentTakeoverPanel";
import { LunaDeskMobileStage } from "./LunaDeskMobileStage";
import { LunaDeskViewer } from "./LunaDeskViewer";
import { LunaMoonWatermark } from "./LunaMoonWatermark";
import { useLunaDeskSession } from "./useLunaDeskSession";

function canConnectDevice(globalEnabled: boolean, device: DeskDeviceSummary): boolean {
  return (
    globalEnabled &&
    device.deskEnabled &&
    device.state !== "locked" &&
    device.state !== "no-permission" &&
    device.state !== "disabled"
  );
}

interface LocalDeskPermissionBridge {
  readonly restartDeskHost?: () => Promise<unknown>;
  readonly deskPermissionAction?: (payload: {
    readonly action:
      | "request-screen"
      | "request-accessibility"
      | "open-screen-settings"
      | "open-accessibility-settings"
      | "reveal-binary";
  }) => Promise<boolean>;
}

function getLocalDeskPermissionBridge(): LocalDeskPermissionBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as { readonly lunaDesktopBridge?: LocalDeskPermissionBridge })
    .lunaDesktopBridge;
  return candidate?.deskPermissionAction ? candidate : null;
}

function postCloseToNativeHost() {
  if (typeof window === "undefined") return;
  const rn = (window as { readonly ReactNativeWebView?: { postMessage?: (msg: string) => void } })
    .ReactNativeWebView;
  if (rn?.postMessage) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- ReactNativeWebView.postMessage accepts only a single string argument.
    rn.postMessage(JSON.stringify({ type: "desk.close" }));
  }
}

export function LunaDeskPage() {
  const search = useSearch({ strict: false }) as {
    env?: string;
    window?: string;
    embed?: "mobile";
    touch?: "trackpad" | "direct";
  };
  const isMobileEmbed = search.embed === "mobile";
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const isLocalHost = useIsClientHostEnvironment(localEnvironmentId);
  const isDesktopRenderer = typeof window !== "undefined" && window.desktopBridge !== undefined;
  const currentDeviceId = isMobileEmbed
    ? null
    : isLocalHost
      ? localEnvironmentId
      : isDesktopRenderer
        ? hostEnvironmentId
        : null;
  const isSelf = (envId: string) => isCurrentDeskDevice(envId, currentDeviceId);

  const [data, setData] = useState<DeskDevicesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(search.env ?? null);
  const [selectedWindowId, setSelectedWindowId] = useState<string | null>(search.window ?? null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [isNarrowViewport, setIsNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 768,
  );
  const autoConnectedRef = useRef(false);
  const desk = useLunaDeskSession();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks narrow viewport breakpoint to switch between desktop slim toolbar and mobile stage.
  useEffect(() => {
    const onResize = () => setIsNarrowViewport(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const loadDevices = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await fetchDeskDevices();
      setData(next);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "加载远程桌面设备失败");
    } finally {
      setLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches remote devices from self-hosted Connect API on mount.
  useEffect(() => {
    let active = true;
    void fetchDeskDevices()
      .then((next) => {
        if (active) {
          setData(next);
          setLoadError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setLoadError(err instanceof Error ? err.message : "加载远程桌面设备失败");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-connects once when entering via /desk?env=... deep link.
  useEffect(() => {
    if (autoConnectedRef.current || !search.env || !data || !data.globalEnabled) return;
    if (desk.phase !== "idle") return;
    const target = data.devices.find((d) => d.environmentId === search.env);
    if (
      !target ||
      isCurrentDeskDevice(target.environmentId, currentDeviceId) ||
      !canConnectDevice(data.globalEnabled, target)
    ) {
      return;
    }
    autoConnectedRef.current = true;
    void desk.connect(target.environmentId, search.window);
  }, [currentDeviceId, data, desk, search.env, search.window]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refreshes AI window statuses silently every 8s during active sessions.
  useEffect(() => {
    if (desk.phase !== "live" && desk.phase !== "connecting" && desk.phase !== "reconnecting") {
      return;
    }
    const timer = window.setInterval(() => {
      void fetchDeskDevices()
        .then((next) => setData(next))
        .catch(() => undefined);
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [desk.phase]);

  const activeDevice: DeskDeviceSummary | null =
    data?.devices.find((d) => d.environmentId === activeDeviceId) ?? null;

  const handleOpenDevice = (device: DeskDeviceSummary, win?: DeskRemoteWindow) => {
    if (isSelf(device.environmentId)) return;
    setActiveDeviceId(device.environmentId);
    setSelectedWindowId(win?.windowId ?? null);
    void desk.connect(device.environmentId, win?.windowId);
  };

  const handleSelectWindow = (win: DeskRemoteWindow) => {
    setSelectedWindowId(win.windowId);
    desk.selectView("window", { windowId: win.windowId });
  };

  const handleDisconnectSession = () => {
    void desk.disconnect();
    setActiveDeviceId(null);
    if (isMobileEmbed) {
      postCloseToNativeHost();
    }
  };

  if (isMobileEmbed && (!activeDevice || desk.phase === "idle")) {
    const fallbackLabel = activeDevice?.label ?? search.env ?? "远程设备";
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center bg-black px-6 text-center">
        <div className="relative flex w-full max-w-xs flex-col items-center gap-3 overflow-hidden rounded-3xl border border-border/70 bg-card/85 p-6 shadow-2xl backdrop-blur-xl">
          <LunaMoonWatermark
            variant="hero"
            className="absolute -right-8 -top-8 h-32 w-40 text-primary opacity-10"
          />
          <div className="relative flex size-12 items-center justify-center rounded-2xl border border-border bg-secondary text-primary shadow-composer">
            <LunaMoonWatermark variant="emblem" className="size-6" />
          </div>
          <div className="relative text-sm font-medium text-foreground">
            {loading
              ? `正在连接 ${fallbackLabel}…`
              : loadError
                ? loadError
                : data && !data.globalEnabled
                  ? "远程桌面全局开关当前为关闭状态，请先在 /admin 开启。"
                  : activeDevice
                    ? formatDeskReason(activeDevice.reasonCode) ||
                      formatDeskHostState(activeDevice.state)
                    : "未找到目标被控设备"}
          </div>
          <div className="relative flex items-center gap-2 pt-1">
            {activeDevice && canConnectDevice(Boolean(data?.globalEnabled), activeDevice) ? (
              <Button size="xs" variant="default" onClick={() => handleOpenDevice(activeDevice)}>
                重新连接
              </Button>
            ) : (
              <Button size="xs" variant="outline" onClick={() => void loadDevices()}>
                刷新
              </Button>
            )}
            <Button size="xs" variant="destructive" onClick={postCloseToNativeHost}>
              返回
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (activeDevice && desk.phase !== "idle") {
    if (isMobileEmbed || isNarrowViewport) {
      return (
        <LunaDeskMobileStage
          device={activeDevice}
          sessionId={desk.session?.sessionId ?? null}
          selectedWindowId={selectedWindowId}
          initialTouchMode={search.touch ?? "trackpad"}
          phase={desk.phase}
          error={desk.error}
          stats={desk.stats}
          remoteStream={desk.remoteStream}
          clipboardFeedback={desk.clipboardFeedback}
          remoteClipboard={desk.remoteClipboard}
          fileTransfer={desk.fileTransfer}
          lastActionResult={desk.lastActionResult}
          viewGeometry={desk.viewGeometry}
          virtualDisplay={desk.virtualDisplay}
          catalogWindows={desk.catalogWindows}
          windowThumbnails={desk.windowThumbnails}
          onSetThumbnailsSubscribed={desk.setThumbnailsSubscribed}
          onSelectWindow={handleSelectWindow}
          onSendControl={desk.sendControl}
          onSendTextInput={desk.sendTextInput}
          onSetVirtualDisplay={desk.setVirtualDisplay}
          onFitWindow={desk.fitWindowToVirtualDisplay}
          onAdjustWindowZoom={desk.adjustWindowZoom}
          onRefreshCatalog={desk.requestWindowsCatalog}
          onSendClipboardText={desk.sendClipboardText}
          onSendClipboardImage={desk.sendClipboardImage}
          onSendFile={desk.sendFileToWindow}
          onCancelFileTransfer={desk.cancelFileTransfer}
          onSelectView={desk.selectView}
          onSetQuality={desk.setQuality}
          onSetAudio={desk.setAudioEnabled}
          onReconnect={() => void desk.triggerIceRestart()}
          onDisconnect={handleDisconnectSession}
          onDeviceUpdated={() => void loadDevices()}
        />
      );
    }

    const pendingApprovalCount = activeDevice.windows.filter(
      (w) => w.state === "awaiting-approval",
    ).length;

    return (
      <div className="flex h-dvh min-h-0 flex-1 overflow-hidden bg-black">
        <LunaDeskViewer
          device={activeDevice}
          selectedWindowId={selectedWindowId}
          phase={desk.phase}
          error={desk.error}
          stats={desk.stats}
          remoteStream={desk.remoteStream}
          clipboardFeedback={desk.clipboardFeedback}
          remoteClipboard={desk.remoteClipboard}
          viewGeometry={desk.viewGeometry}
          drawerOpen={drawerOpen}
          pendingApprovalCount={pendingApprovalCount}
          onToggleDrawer={() => setDrawerOpen((v) => !v)}
          onSendControl={desk.sendControl}
          onSendClipboardText={desk.sendClipboardText}
          onSendClipboardImage={desk.sendClipboardImage}
          onSelectView={desk.selectView}
          onSetQuality={desk.setQuality}
          onSetAudio={desk.setAudioEnabled}
          onReconnect={() => void desk.triggerIceRestart()}
          onDisconnect={handleDisconnectSession}
        />
        {drawerOpen ? (
          <aside className="flex h-full w-[348px] shrink-0 flex-col overflow-auto border-l border-border bg-card p-3">
            <LunaAgentTakeoverPanel
              device={activeDevice}
              sessionId={desk.session?.sessionId ?? null}
              selectedWindowId={selectedWindowId}
              catalogWindows={desk.catalogWindows}
              fileTransfer={desk.fileTransfer}
              lastActionResult={desk.lastActionResult}
              windowThumbnails={desk.windowThumbnails}
              onSetThumbnailsSubscribed={desk.setThumbnailsSubscribed}
              onSelectWindow={handleSelectWindow}
              onSelectCatalogWindow={(win) => {
                setSelectedWindowId(win.windowId);
                desk.selectView("window", { windowId: win.windowId });
              }}
              onRefreshCatalog={desk.requestWindowsCatalog}
              onSendTextInput={desk.sendTextInput}
              onAdjustWindowZoom={desk.adjustWindowZoom}
              onSendControl={desk.sendControl}
              onSendFile={desk.sendFileToWindow}
              onCancelFileTransfer={desk.cancelFileTransfer}
              onDeviceUpdated={() => void loadDevices()}
            />
          </aside>
        ) : null}
      </div>
    );
  }

  const devices = data?.devices ?? [];
  const localPermissionBridge = getLocalDeskPermissionBridge();
  const selfDeviceMissingPerms =
    localPermissionBridge && currentDeviceId
      ? (devices.find(
          (d) =>
            isCurrentDeskDevice(d.environmentId, currentDeviceId) &&
            d.deskEnabled &&
            (!d.permScreen || !d.permAccessibility),
        ) ?? null)
      : null;
  const onlineReadyCount = devices.filter((d) =>
    canConnectDevice(Boolean(data?.globalEnabled), d),
  ).length;
  const allWindows = devices.flatMap((device) =>
    device.windows.map((window) => ({ device, window })),
  );
  const needsInputItems = allWindows.filter(
    ({ window: win }) => win.state === "awaiting-approval" || win.state === "asking",
  );
  const lifecycleGroups = groupWindowsByLifecycle(allWindows, (item) => item.window.state);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <header className="relative overflow-hidden rounded-2xl border border-border bg-card px-5 py-4 shadow-composer">
        <LunaMoonWatermark
          variant="hero"
          className="absolute -right-6 -top-8 h-36 w-52 text-primary opacity-10"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl border border-border bg-secondary text-primary shadow-composer inset-shadow-control-highlight">
              <LunaMoonWatermark variant="emblem" className="size-6" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-semibold tracking-tight text-foreground">远程桌面</h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-2xs font-medium text-foreground">
                  <span
                    className={`size-1.5 rounded-full ${
                      loadError
                        ? "bg-destructive"
                        : onlineReadyCount > 0
                          ? "bg-success"
                          : "bg-warning"
                    }`}
                  />
                  {onlineReadyCount > 0 ? `在线 · ${onlineReadyCount} 台就绪` : "暂无在线设备"}
                </span>
                {needsInputItems.length > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning-surface px-2.5 py-0.5 text-2xs font-medium text-warning-foreground">
                    待审批 {needsInputItems.length}
                  </span>
                ) : null}
                <span className="inline-flex items-center rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-2xs text-muted-foreground">
                  {data?.relayConfigured ? "TURN 中继已就绪" : "局域网直连"}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                原生 WebRTC 实时控屏 · AI 桌面窗口接手
              </p>
            </div>
          </div>
          <Button size="xs" variant="outline" onClick={() => void loadDevices()}>
            <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "刷新中…" : "刷新"}
          </Button>
        </div>
      </header>

      {selfDeviceMissingPerms && localPermissionBridge ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-warning/45 bg-warning-surface px-4 py-3 text-xs text-foreground shadow-composer">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                本机缺少{" "}
                {[
                  !selfDeviceMissingPerms.permScreen ? "屏幕录制" : null,
                  !selfDeviceMissingPerms.permAccessibility ? "辅助功能" : null,
                ]
                  .filter(Boolean)
                  .join(" / ")}{" "}
                权限，手机暂无法连接本机
              </div>
              <div className="text-2xs text-muted-foreground">
                点击下方按钮打开系统设置勾选 <code>luna-desk-host</code>，勾选后点「重启
                Helper」立即生效。
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!selfDeviceMissingPerms.permScreen ? (
              <Button
                size="xs"
                variant="default"
                onClick={() =>
                  void localPermissionBridge.deskPermissionAction?.({ action: "request-screen" })
                }
              >
                <ExternalLinkIcon className="size-3" />
                授权屏幕录制
              </Button>
            ) : null}
            {!selfDeviceMissingPerms.permAccessibility ? (
              <Button
                size="xs"
                variant="default"
                onClick={() =>
                  void localPermissionBridge.deskPermissionAction?.({
                    action: "request-accessibility",
                  })
                }
              >
                <ExternalLinkIcon className="size-3" />
                授权辅助功能
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void localPermissionBridge.deskPermissionAction?.({ action: "reveal-binary" })
              }
            >
              <FolderSearchIcon className="size-3" />
              定位 Helper
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                void localPermissionBridge.restartDeskHost?.().finally(() => {
                  window.setTimeout(() => void loadDevices(), 1200);
                });
              }}
            >
              <RefreshCwIcon className="size-3" />
              重启 Helper
            </Button>
          </div>
        </div>
      ) : null}

      {data && !data.globalEnabled ? (
        <div className="rounded-xl border border-warning/40 bg-warning-surface px-4 py-3 text-xs text-foreground">
          远程桌面全局开关当前为关闭状态，请先在 Connect 的 <code>/admin</code> 控制台开启。
        </div>
      ) : null}

      {loadError ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
          {loadError}
        </div>
      ) : null}

      {needsInputItems.length > 0 ? (
        <section className="space-y-2.5">
          <div className="flex items-center gap-2 px-1">
            <span className="size-2 rounded-full bg-warning" />
            <h2 className="text-xs font-semibold text-foreground">
              待你确认 · {needsInputItems.length}
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {needsInputItems.map(({ device, window: win }) => {
              const self = isSelf(device.environmentId);
              const ready = canConnectDevice(Boolean(data?.globalEnabled), device);
              return (
                <div
                  key={`priority-${device.environmentId}:${win.windowId}`}
                  className="flex items-center gap-3 rounded-2xl border border-warning/40 bg-warning-surface px-4 py-3 shadow-composer"
                >
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-warning/30 bg-card text-xs font-semibold text-warning-foreground">
                    {getDeskAppMonogram(win.appId, win.appName)}
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {win.appName} · {device.label}
                      </span>
                      {self ? (
                        <span className="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0 text-3xs font-medium text-primary">
                          本机
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate text-2xs text-muted-foreground">
                      {win.windowTitle || `窗口 #${win.windowId}`}
                    </div>
                    {win.reason ? (
                      <div className="truncate text-2xs text-warning-foreground">{win.reason}</div>
                    ) : null}
                  </div>
                  {self ? (
                    <span className="shrink-0 rounded-full border border-border bg-secondary/70 px-2.5 py-1 text-2xs text-muted-foreground">
                      本机直接处理
                    </span>
                  ) : (
                    <Button
                      size="xs"
                      variant="default"
                      disabled={!ready}
                      onClick={() => handleOpenDevice(device, win)}
                    >
                      立即接手
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              我的设备
            </h2>
            <span className="text-2xs text-muted-foreground">{devices.length} 台</span>
          </div>
          {devices.length === 0 && !loading ? (
            <div className="rounded-2xl border border-border bg-card p-8 text-center text-xs text-muted-foreground shadow-composer">
              暂无已绑定设备。请先在 macOS 桌面端登录自建 Connect 账号并启用远程桌面。
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {devices.map((device) => {
                const reasonText = formatDeskReason(device.reasonCode);
                const self = isSelf(device.environmentId);
                const ready = canConnectDevice(Boolean(data?.globalEnabled), device);
                const primaryDisplay =
                  device.displays.find((d) => d.isPrimary) ?? device.displays[0] ?? null;
                const missingPermLabels: string[] = [];
                if (!device.permScreen) missingPermLabels.push("屏幕录制");
                if (!device.permAccessibility) missingPermLabels.push("辅助功能");
                const dotColor =
                  !device.deskEnabled || !device.online
                    ? "bg-muted-foreground"
                    : ready
                      ? "bg-success"
                      : "bg-warning";
                return (
                  <button
                    key={device.environmentId}
                    type="button"
                    disabled={!ready || self}
                    onClick={() => handleOpenDevice(device)}
                    className={`group flex w-full items-center gap-3.5 rounded-2xl border border-border bg-card px-4 py-3.5 text-left shadow-composer transition-colors ${
                      self
                        ? "cursor-default"
                        : ready
                          ? "hover:border-primary/40 hover:bg-muted/30"
                          : "cursor-not-allowed opacity-65"
                    }`}
                  >
                    <div className="relative flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary text-foreground">
                      <MonitorIcon
                        className={`size-5 text-muted-foreground ${
                          self ? "" : "group-hover:text-foreground"
                        }`}
                      />
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border-2 border-card ${dotColor}`}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {device.label}
                        </span>
                        {self ? (
                          <span className="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-3xs font-medium text-primary">
                            当前设备
                          </span>
                        ) : null}
                        <span className="shrink-0 rounded-full border border-border bg-secondary px-2 py-0.5 text-3xs text-muted-foreground">
                          {formatDeskHostState(device.state)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                        {device.displays.length > 1 ? (
                          <span className="rounded-md bg-secondary/70 px-1.5 py-0.5">
                            {device.displays.length} 屏
                          </span>
                        ) : primaryDisplay ? (
                          <span className="rounded-md bg-secondary/70 px-1.5 py-0.5 font-mono text-3xs">
                            {primaryDisplay.width}×{primaryDisplay.height}
                          </span>
                        ) : null}
                        <span className="rounded-md bg-secondary/70 px-1.5 py-0.5">
                          {device.windows.length} 个 AI 窗口
                        </span>
                        <span className="rounded-md bg-secondary/70 px-1.5 py-0.5">
                          {device.preauthorized ? "免确认" : "需确认"}
                        </span>
                        {missingPermLabels.length > 0 ? (
                          <span className="rounded-md border border-warning/40 bg-warning-surface px-1.5 py-0.5 text-warning-foreground">
                            缺 {missingPermLabels.join(" / ")}
                          </span>
                        ) : null}
                      </div>
                      {reasonText ? (
                        <div className="truncate text-2xs text-warning-foreground">
                          {reasonText}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {self ? (
                        <span className="rounded-full border border-border bg-secondary/70 px-2.5 py-1 text-2xs text-muted-foreground">
                          本机 · 不可自连
                        </span>
                      ) : ready ? (
                        <>
                          <span className="rounded-full border border-border bg-secondary px-2.5 py-1 text-2xs font-medium text-foreground transition-colors group-hover:border-primary group-hover:bg-primary group-hover:text-primary-foreground">
                            连接
                          </span>
                          <ChevronRightIcon className="size-4 text-muted-foreground group-hover:text-foreground" />
                        </>
                      ) : (
                        <ChevronRightIcon className="size-4 text-muted-foreground" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              AI 窗口收件箱
            </h2>
            <span className="text-2xs text-muted-foreground">{allWindows.length} 项</span>
          </div>
          {allWindows.length === 0 ? (
            <div className="rounded-2xl border border-border bg-card p-8 text-center text-xs text-muted-foreground shadow-composer">
              暂未检测到可接手的桌面 AI 窗口
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {lifecycleGroups.map((group) => (
                <div
                  key={group.bucket}
                  className="overflow-hidden rounded-2xl border border-border bg-card shadow-composer"
                >
                  <div className="flex items-center justify-between border-b border-border bg-secondary/40 px-3.5 py-2">
                    <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {group.label}
                    </span>
                    <span className="text-3xs text-muted-foreground">{group.items.length}</span>
                  </div>
                  <div className="divide-y divide-border">
                    {group.items.map(({ device, window: win }) => {
                      const self = isSelf(device.environmentId);
                      const ready = canConnectDevice(Boolean(data?.globalEnabled), device);
                      return (
                        <button
                          key={`${device.environmentId}:${win.windowId}`}
                          type="button"
                          disabled={!ready || self}
                          onClick={() => handleOpenDevice(device, win)}
                          className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors ${
                            self
                              ? "cursor-default"
                              : ready
                                ? "hover:bg-muted/40"
                                : "cursor-not-allowed opacity-60"
                          }`}
                        >
                          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-3xs font-semibold text-foreground">
                            {getDeskAppMonogram(win.appId, win.appName)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-foreground">
                                {win.appName} · {device.label}
                              </span>
                              {self ? (
                                <span className="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0 text-3xs font-medium text-primary">
                                  本机
                                </span>
                              ) : null}
                            </div>
                            <div className="truncate text-2xs text-muted-foreground">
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
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <footer className="flex items-center justify-center gap-1.5 pt-1 text-2xs text-muted-foreground">
        <LunaMoonWatermark variant="emblem" className="size-3.5 text-primary" />
        <LockIcon className="size-3" />
        <span>LunaCode 端到端 WebRTC 加密 · 画面与对话不落盘、不上报后台</span>
      </footer>
    </div>
  );
}
