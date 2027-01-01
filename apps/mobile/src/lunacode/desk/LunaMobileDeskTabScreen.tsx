import { useCallback, useEffect, useState } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useWorkspaceTabs } from "../../features/layout/workspace/WorkspaceTabsContext";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { useMobileCloudAuth } from "../cloudAuth";
import {
  fetchMobileDeskDevices,
  formatMobileDeskState,
  formatMobileDeskTask,
  type MobileDeskDevice,
  type MobileDeskDevicesResponse,
  sortDeskWindowsForAttention,
} from "./mobileDeskApi";

const GESTURE_GUIDE_ITEMS = [
  {
    icon: "circle.inset.filled" as const,
    title: "轻点",
    detail: "左键点击 · 双击执行双击",
  },
  {
    icon: "clock" as const,
    title: "长按 / 双指轻点",
    detail: "右键菜单",
  },
  {
    icon: "slider.horizontal.3" as const,
    title: "单指滑动",
    detail: "触摸模式流畅滚屏（带惯性）· 触控板模式移动指针",
  },
  {
    icon: "keyboard" as const,
    title: "手机输入法 / 键鼠分栏",
    detail: "画面自动缩进上半屏，绝不遮挡底部输入框",
  },
  {
    icon: "arrow.up.left.and.arrow.down.right" as const,
    title: "双指捏合 / 手机适配屏",
    detail: "缩放画面或一键建立无黑边 HiDPI 竖屏虚拟屏",
  },
] as const;

function appMonogram(appId: string, appName: string): string {
  const combined = `${appId} ${appName}`.toLowerCase();
  if (combined.includes("antigravity")) return "AG";
  if (combined.includes("claude")) return "CL";
  if (combined.includes("cursor")) return "CU";
  if (combined.includes("codex")) return "CX";
  if (combined.includes("terminal") || combined.includes("ghostty") || combined.includes("iterm")) {
    return "TM";
  }
  const clean = appName.trim() || appId.trim();
  return clean ? clean.slice(0, 2).toUpperCase() : "AI";
}

function deviceInitials(label: string): string {
  const cleaned = label.trim();
  if (!cleaned) return "PC";
  const parts = cleaned.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function deviceStatusTone(device: MobileDeskDevice): "online" | "warn" | "offline" {
  if (!device.deskEnabled || !device.online) return "offline";
  if (
    device.state === "locked" ||
    device.state === "no-permission" ||
    device.state === "sleeping" ||
    device.state === "error"
  ) {
    return "warn";
  }
  return "online";
}

function canConnectDevice(globalEnabled: boolean, device: MobileDeskDevice): boolean {
  return (
    globalEnabled &&
    device.deskEnabled &&
    device.state !== "locked" &&
    device.state !== "no-permission" &&
    device.state !== "disabled"
  );
}

/** Alma inbox-first mobile hierarchy + Sharkode tactile controls + LunaCode native tokens. */
export function LunaMobileDeskTabScreen(props: { readonly standalone?: boolean } = {}) {
  const standalone = props.standalone === true;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const workspace = useWorkspaceTabs();
  const { colors } = useControlTheme();
  const { themeAppearance } = useAppearancePreferences();
  const auth = useMobileCloudAuth();

  const [data, setData] = useState<MobileDeskDevicesResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [touchMode, setTouchMode] = useState<"trackpad" | "direct">("direct");

  const loadDevices = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const token = await auth.getToken();
      if (!token) {
        setData(null);
        setError("请先在「设置 → LunaCode 账号」登录自建 Connect 服务。");
        return;
      }
      const next = await fetchMobileDeskDevices(token);
      setData(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载远程桌面列表失败");
    } finally {
      setRefreshing(false);
    }
  }, [auth]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches remote desk hosts and AI window statuses when the Desk tab opens.
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const token = await auth.getToken();
        if (!token) {
          if (active) {
            setData(null);
            setError("请先在「设置 → LunaCode 账号」登录自建 Connect 服务。");
          }
          return;
        }
        const next = await fetchMobileDeskDevices(token);
        if (active) {
          setData(next);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "加载远程桌面列表失败");
      }
    })();
    return () => {
      active = false;
    };
  }, [auth]);

  const openSession = (environmentId: string, windowId?: string) => {
    (
      navigation.navigate as (
        name: string,
        params: {
          readonly env: string;
          readonly window?: string;
          readonly touch: "trackpad" | "direct";
        },
      ) => void
    )("LunaDesk", {
      env: environmentId,
      ...(windowId ? { window: windowId } : {}),
      touch: touchMode,
    });
  };

  const devices = data?.devices ?? [];
  const onlineReadyCount = devices.filter((d) =>
    canConnectDevice(Boolean(data?.globalEnabled), d),
  ).length;
  const flatWindows = sortDeskWindowsForAttention(
    devices
      .flatMap((owner) => owner.windows.map((win) => ({ owner, win })))
      .map((item) => item.win),
  );
  const windowItems = flatWindows.map((win) => ({
    win,
    owner: devices.find((d) => d.windows.some((item) => item.windowId === win.windowId)),
  }));
  const pendingApprovalItems = windowItems.filter(
    ({ win }) => win.state === "awaiting-approval" || win.state === "asking",
  );
  const otherWindowItems = windowItems.filter(
    ({ win }) => win.state !== "awaiting-approval" && win.state !== "asking",
  );

  const isDark = themeAppearance === "dark";
  const topPadding = !standalone && Platform.OS === "android" ? insets.top + 12 : 12;
  const bottomPadding = Math.max(workspace?.bottomClearance ?? 24, insets.bottom + 24) + 12;
  const iconTint = colors["--color-icon"] ?? colors["--color-foreground"] ?? "#888888";
  const mutedTint = colors["--color-icon-muted"] ?? colors["--color-foreground-muted"] ?? "#888888";
  const primaryTint = colors["--color-primary-text"] ?? colors["--color-primary"] ?? "#1b4ed8";
  const onlineDotColor = isDark ? "#34d399" : "#059669";
  const warnDotColor = colors["--color-warning-foreground"] ?? (isDark ? "#fbbf24" : "#bb4d00");
  const dangerDotColor = colors["--color-danger-foreground"] ?? (isDark ? "#f87171" : "#c10007");
  const offlineDotColor = colors["--color-icon-muted"] ?? "#71717b";

  const statusText = error
    ? "未就绪"
    : !data
      ? "正在连接 Connect…"
      : !data.globalEnabled
        ? "全局开关未开启"
        : onlineReadyCount > 0
          ? `在线 · ${onlineReadyCount} 台就绪`
          : "暂无在线被控端";

  const statusDotColor = error
    ? dangerDotColor
    : !data || !data.globalEnabled
      ? warnDotColor
      : onlineReadyCount > 0
        ? onlineDotColor
        : offlineDotColor;

  return (
    <View className="flex-1 bg-screen">
      <ScrollView
        className="flex-1 bg-screen"
        contentInsetAdjustmentBehavior={standalone ? "never" : "automatic"}
        automaticallyAdjustsScrollIndicatorInsets={!standalone}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: topPadding,
          paddingBottom: bottomPadding,
          gap: 16,
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void loadDevices()} />
        }
      >
        <View className="gap-3 rounded-2xl border border-border-subtle bg-card p-4">
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-row items-center gap-3 min-w-0 flex-1">
              <View className="size-10 items-center justify-center rounded-2xl bg-update">
                <SymbolView name="moon" size={18} tintColor={primaryTint} />
              </View>
              <View className="min-w-0 flex-1 gap-0.5">
                <View className="flex-row items-center gap-2">
                  <View
                    className="size-2 rounded-full"
                    style={{ backgroundColor: statusDotColor }}
                  />
                  <Text className="text-sm font-t3-semibold text-foreground" numberOfLines={1}>
                    {statusText}
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  <Text className="text-2xs text-foreground-muted">
                    {data?.relayConfigured ? "TURN 中继已就绪" : "局域网直连"}
                  </Text>
                  {pendingApprovalItems.length > 0 ? (
                    <Text className="text-2xs font-t3-medium text-warning-foreground">
                      · {pendingApprovalItems.length} 项待审批
                    </Text>
                  ) : null}
                </View>
              </View>
            </View>
            <View className="flex-row items-center gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="手势说明"
                onPress={() => setGuideOpen(true)}
                className="size-8 items-center justify-center rounded-full border border-border-subtle bg-secondary active:opacity-75"
              >
                <SymbolView name="info.circle" size={16} tintColor={iconTint} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="刷新设备列表"
                onPress={() => void loadDevices()}
                className="size-8 items-center justify-center rounded-full border border-border-subtle bg-secondary active:opacity-75"
              >
                <SymbolView name="arrow.clockwise" size={15} tintColor={iconTint} />
              </Pressable>
            </View>
          </View>

          <View className="flex-row rounded-xl border border-border-subtle bg-grouped-card p-1">
            <Pressable
              accessibilityRole="button"
              onPress={() => setTouchMode("direct")}
              className={`flex-1 items-center rounded-lg py-1.5 ${
                touchMode === "direct" ? "bg-card" : ""
              }`}
            >
              <Text
                className={`text-xs font-t3-semibold ${
                  touchMode === "direct" ? "text-foreground" : "text-foreground-muted"
                }`}
              >
                触摸模式
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setTouchMode("trackpad")}
              className={`flex-1 items-center rounded-lg py-1.5 ${
                touchMode === "trackpad" ? "bg-card" : ""
              }`}
            >
              <Text
                className={`text-xs font-t3-semibold ${
                  touchMode === "trackpad" ? "text-foreground" : "text-foreground-muted"
                }`}
              >
                触控板模式
              </Text>
            </Pressable>
          </View>
        </View>

        {error ? (
          <View className="rounded-2xl border border-danger-border bg-danger p-3.5">
            <Text className="text-xs text-danger-foreground">{error}</Text>
          </View>
        ) : null}

        {data && !data.globalEnabled ? (
          <View className="rounded-2xl border border-warning-border bg-warning p-3.5">
            <Text className="text-xs text-warning-foreground">
              远程桌面全局开关当前为关闭状态，请先在 Connect 的 /admin 控制台开启。
            </Text>
          </View>
        ) : null}

        {pendingApprovalItems.length > 0 ? (
          <View className="gap-2">
            <View className="flex-row items-center gap-1.5 px-1">
              <View className="size-2 rounded-full bg-warning-foreground" />
              <Text className="text-2xs font-t3-semibold uppercase tracking-wide text-foreground">
                待你审批 · {pendingApprovalItems.length}
              </Text>
            </View>
            <View className="gap-2">
              {pendingApprovalItems.map(({ owner, win }) => (
                <Pressable
                  key={`pending-${owner?.environmentId ?? "mac"}:${win.windowId}`}
                  accessibilityRole="button"
                  onPress={() => {
                    if (owner) openSession(owner.environmentId, win.windowId);
                  }}
                  className="gap-2.5 rounded-2xl border border-warning-border bg-warning p-3.5 active:opacity-80"
                >
                  <View className="flex-row items-center gap-3">
                    <View className="size-9 items-center justify-center rounded-xl border border-warning-border bg-card">
                      <Text className="text-2xs font-t3-bold text-warning-foreground">
                        {appMonogram(win.appId, win.appName)}
                      </Text>
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-sm font-t3-semibold text-foreground" numberOfLines={1}>
                        {win.appName} · {owner?.label ?? "Mac"}
                      </Text>
                      <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                        {win.windowTitle || `窗口 #${win.windowId}`}
                      </Text>
                    </View>
                    <View className="rounded-full bg-prominent-action px-3 py-1.5">
                      <Text className="text-2xs font-t3-semibold text-prominent-action-foreground">
                        接手审批
                      </Text>
                    </View>
                  </View>
                  {win.reason ? (
                    <Text className="text-2xs text-warning-foreground" numberOfLines={1}>
                      {win.reason}
                    </Text>
                  ) : null}
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}

        {otherWindowItems.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-2xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
              AI 窗口
            </Text>
            <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
              {otherWindowItems.map(({ owner, win }, index) => {
                const isRunning = win.state === "running";
                const isCompleted = win.state === "done";
                return (
                  <Pressable
                    key={`${owner?.environmentId ?? "mac"}:${win.windowId}`}
                    accessibilityRole="button"
                    onPress={() => {
                      if (owner) openSession(owner.environmentId, win.windowId);
                    }}
                    className={`flex-row items-center gap-3 px-3.5 py-3 active:opacity-75 ${
                      index > 0 ? "border-t border-border-subtle" : ""
                    }`}
                  >
                    <View className="size-9 items-center justify-center rounded-xl border border-border-subtle bg-secondary">
                      <Text className="text-2xs font-t3-semibold text-foreground">
                        {appMonogram(win.appId, win.appName)}
                      </Text>
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                        {win.appName} · {owner?.label ?? "Mac"}
                      </Text>
                      <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                        {win.windowTitle || `窗口 #${win.windowId}`}
                      </Text>
                    </View>
                    <View
                      className={`rounded-full px-2.5 py-0.5 ${
                        isRunning
                          ? "bg-update"
                          : isCompleted
                            ? "bg-adaptive-emerald-500-a12-a16"
                            : "bg-secondary border border-border-subtle"
                      }`}
                    >
                      <Text
                        className={`text-2xs font-t3-medium ${
                          isRunning
                            ? "text-update-foreground"
                            : isCompleted
                              ? "text-adaptive-emerald-700-300"
                              : "text-foreground-muted"
                        }`}
                      >
                        {formatMobileDeskTask(win.state, win.confidence)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        <View className="gap-2">
          <View className="flex-row items-center justify-between px-1">
            <Text className="text-2xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
              我的被控设备
            </Text>
            <Text className="text-2xs text-foreground-muted">{devices.length} 台</Text>
          </View>

          {devices.length === 0 ? (
            <View className="items-center gap-2 rounded-2xl border border-border-subtle bg-card px-5 py-7">
              <SymbolView name="desktopcomputer" size={28} tintColor={mutedTint} />
              <Text className="text-sm font-t3-medium text-foreground">暂无已绑定设备</Text>
              <Text className="text-center text-xs text-foreground-muted">
                请先在 Mac 桌面端登录自建 Connect 账号并在设置中启用远程桌面。
              </Text>
            </View>
          ) : (
            <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
              {devices.map((device, index) => {
                const tone = deviceStatusTone(device);
                const ready = canConnectDevice(Boolean(data?.globalEnabled), device);
                const dotColor =
                  tone === "online"
                    ? onlineDotColor
                    : tone === "warn"
                      ? warnDotColor
                      : offlineDotColor;
                const meta = [
                  formatMobileDeskState(device.state),
                  `${device.windows.length} 个 AI 窗口`,
                  device.preauthorized ? "免确认" : "需确认",
                ].join(" · ");
                return (
                  <Pressable
                    key={device.environmentId}
                    accessibilityRole="button"
                    disabled={!ready}
                    onPress={() => openSession(device.environmentId)}
                    className={`flex-row items-center gap-3 px-3.5 py-3.5 ${
                      index > 0 ? "border-t border-border-subtle" : ""
                    } ${ready ? "active:opacity-75" : "opacity-60"}`}
                  >
                    <View className="relative size-11 items-center justify-center rounded-xl border border-border-subtle bg-secondary">
                      <Text className="text-xs font-t3-semibold text-foreground">
                        {deviceInitials(device.label)}
                      </Text>
                      <View
                        className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-card"
                        style={{ backgroundColor: dotColor }}
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-1">
                      <Text className="text-sm font-t3-semibold text-foreground" numberOfLines={1}>
                        {device.label}
                      </Text>
                      <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                        {meta}
                      </Text>
                      {!device.permScreen || !device.permAccessibility ? (
                        <View className="self-start rounded-md border border-warning-border bg-warning px-1.5 py-0.5">
                          <Text className="text-3xs text-warning-foreground" numberOfLines={1}>
                            缺 {!device.permScreen ? "屏幕录制" : ""}
                            {!device.permScreen && !device.permAccessibility ? " / " : ""}
                            {!device.permAccessibility ? "辅助功能" : ""}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <SymbolView name="chevron.right" size={14} tintColor={mutedTint} />
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        <View className="flex-row items-center justify-center gap-1.5 pt-2">
          <SymbolView name="moon" size={12} tintColor={primaryTint} />
          <SymbolView name="lock" size={12} tintColor={mutedTint} />
          <Text className="text-2xs text-foreground-muted">
            LunaCode 端到端 WebRTC 加密 · 画面与对话不落盘
          </Text>
        </View>
      </ScrollView>

      <Modal
        visible={guideOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setGuideOpen(false)}
      >
        <View
          className="flex-1 bg-screen px-5"
          style={{
            paddingTop: Math.max(insets.top, 20),
            paddingBottom: Math.max(insets.bottom, 24),
          }}
        >
          <View className="gap-1.5 pb-5 pt-2">
            <Text className="text-2xs font-t3-semibold uppercase tracking-widest text-primary-text">
              操作指南 · LUNA DESK
            </Text>
            <Text className="text-2xl font-t3-bold text-foreground">把手机屏幕变成远程触控板</Text>
            <Text className="text-xs leading-5 text-foreground-muted">
              在触控板模式下，手指不必精确压在目标按钮上即可移动指针，搭配底部键盘、三段式鼠标条与语音草稿快速接手
              AI 窗口。
            </Text>
          </View>

          <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
            {GESTURE_GUIDE_ITEMS.map((item, index) => (
              <View
                key={item.title}
                className={`flex-row items-center gap-3.5 px-4 py-3.5 ${
                  index > 0 ? "border-t border-border-subtle" : ""
                }`}
              >
                <View className="size-10 items-center justify-center rounded-xl bg-update">
                  <SymbolView name={item.icon} size={18} tintColor={primaryTint} />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm font-t3-semibold text-foreground">{item.title}</Text>
                  <Text className="text-xs text-foreground-muted">{item.detail}</Text>
                </View>
              </View>
            ))}
          </View>

          <View className="mt-5 flex-row rounded-xl border border-border-subtle bg-grouped-card p-1">
            <Pressable
              accessibilityRole="button"
              onPress={() => setTouchMode("trackpad")}
              className={`flex-1 items-center rounded-lg py-2 ${
                touchMode === "trackpad" ? "bg-card" : ""
              }`}
            >
              <Text
                className={`text-xs font-t3-semibold ${
                  touchMode === "trackpad" ? "text-foreground" : "text-foreground-muted"
                }`}
              >
                触控板模式
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setTouchMode("direct")}
              className={`flex-1 items-center rounded-lg py-2 ${
                touchMode === "direct" ? "bg-card" : ""
              }`}
            >
              <Text
                className={`text-xs font-t3-semibold ${
                  touchMode === "direct" ? "text-foreground" : "text-foreground-muted"
                }`}
              >
                直接触摸
              </Text>
            </Pressable>
          </View>

          <View className="mt-6">
            <Pressable
              accessibilityRole="button"
              onPress={() => setGuideOpen(false)}
              className="items-center rounded-2xl bg-prominent-action py-3.5 active:opacity-85"
            >
              <Text className="text-sm font-t3-semibold text-prominent-action-foreground">
                知道了
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}
