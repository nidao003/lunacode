export type MobileDeskHostState =
  | "disabled"
  | "idle"
  | "waiting-consent"
  | "connecting"
  | "live"
  | "locked"
  | "no-permission"
  | "sleeping"
  | "error";

export type MobileDeskTaskState =
  | "running"
  | "asking"
  | "awaiting-approval"
  | "done"
  | "idle-unknown";

export interface MobileDeskWindow {
  readonly windowId: string;
  readonly appId: string;
  readonly appName: string;
  readonly windowTitle: string;
  readonly state: MobileDeskTaskState;
  readonly confidence: "strong" | "weak";
  readonly reason: string | null;
  readonly isMinimized: boolean;
  readonly updatedAt: number;
}

export interface MobileDeskDevice {
  readonly environmentId: string;
  readonly label: string;
  readonly online: boolean;
  readonly deskEnabled: boolean;
  readonly preauthorized: boolean;
  readonly permScreen: boolean;
  readonly permAccessibility: boolean;
  readonly state: MobileDeskHostState;
  readonly reasonCode: string | null;
  readonly windows: ReadonlyArray<MobileDeskWindow>;
}

export interface MobileDeskDevicesResponse {
  readonly globalEnabled: boolean;
  readonly relayConfigured: boolean;
  readonly devices: ReadonlyArray<MobileDeskDevice>;
}

const HOST_STATE_TEXT: Record<MobileDeskHostState, string> = {
  disabled: "未开启",
  idle: "就绪",
  "waiting-consent": "等待本机确认",
  connecting: "正在建连",
  live: "远程控制中",
  locked: "已锁屏（不可控）",
  "no-permission": "缺少系统权限",
  sleeping: "设备休眠中",
  error: "异常",
};

const TASK_STATE_TEXT: Record<MobileDeskTaskState, string> = {
  "awaiting-approval": "待审批",
  asking: "等待回复",
  running: "运行中",
  done: "已完成",
  "idle-unknown": "空闲/未知",
};

const TASK_PRIORITY: Record<MobileDeskTaskState, number> = {
  "awaiting-approval": 0,
  asking: 1,
  running: 2,
  done: 3,
  "idle-unknown": 4,
};

export function formatMobileDeskState(state: MobileDeskHostState): string {
  return HOST_STATE_TEXT[state] ?? state;
}

export function formatMobileDeskTask(
  state: MobileDeskTaskState,
  confidence: "strong" | "weak",
): string {
  const base = TASK_STATE_TEXT[state] ?? state;
  if (confidence === "weak" && (state === "asking" || state === "done")) {
    return `疑似${base}`;
  }
  return base;
}

// Hermes-safe sort (no Array.prototype.toSorted).
export function sortDeskWindowsForAttention(
  windows: ReadonlyArray<MobileDeskWindow>,
): ReadonlyArray<MobileDeskWindow> {
  return [...windows].sort((a, b) => {
    const rankA = TASK_PRIORITY[a.state] ?? 5;
    const rankB = TASK_PRIORITY[b.state] ?? 5;
    if (rankA !== rankB) return rankA - rankB;
    return b.updatedAt - a.updatedAt;
  });
}

export function parseDeskDeepLink(rawUrl: string): {
  readonly environmentId?: string;
  readonly windowId?: string;
} | null {
  try {
    const normalized = rawUrl.startsWith("/") ? `https://placeholder.local${rawUrl}` : rawUrl;
    const parsed = new URL(normalized);
    const isDeskRoute =
      parsed.hostname === "desk" ||
      parsed.pathname === "/desk" ||
      parsed.pathname.startsWith("/desk/");
    if (!isDeskRoute) return null;
    const envFromPath =
      parsed.hostname === "desk"
        ? decodeURIComponent(parsed.pathname.replace(/^\/+/u, "").split("/")[0] ?? "")
        : parsed.pathname.startsWith("/desk/")
          ? decodeURIComponent(parsed.pathname.slice("/desk/".length).split("/")[0] ?? "")
          : "";
    const environmentId = parsed.searchParams.get("env")?.trim() || envFromPath || undefined;
    const windowId = parsed.searchParams.get("window")?.trim() || undefined;
    return {
      ...(environmentId ? { environmentId } : {}),
      ...(windowId ? { windowId } : {}),
    };
  } catch {
    return null;
  }
}

export function buildMobileDeskWebViewUrl(input: {
  readonly serverUrl: string;
  readonly environmentId?: string;
  readonly windowId?: string;
  readonly touchMode?: "trackpad" | "direct";
}): string {
  const base = input.serverUrl.trim().replace(/\/+$/u, "");
  const url = new URL(`${base}/desk`);
  url.searchParams.set("embed", "mobile");
  if (input.environmentId) {
    url.searchParams.set("env", input.environmentId);
  }
  if (input.windowId) {
    url.searchParams.set("window", input.windowId);
  }
  if (input.touchMode) {
    url.searchParams.set("touch", input.touchMode);
  }
  return url.toString();
}
