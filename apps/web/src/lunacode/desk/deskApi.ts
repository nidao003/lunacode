import type {
  DeskAgentAppId,
  DeskAgentTaskState,
  DeskConnectionType,
  DeskDisplayInfo,
  DeskHostReasonCode,
  DeskHostState,
  DeskSessionState,
  DeskSignalConfidence,
  DeskViewerKind,
} from "@t3tools/shared/lunaDeskProtocol";

import { resolveLunaAuthUrl } from "~/cloud/publicConfig";
import { getLunaAccessToken } from "../cloudAuth";

export interface DeskRemoteWindow {
  readonly windowId: string;
  readonly appId: DeskAgentAppId;
  readonly appName: string;
  readonly windowTitle: string;
  readonly state: DeskAgentTaskState;
  readonly confidence: DeskSignalConfidence;
  readonly reason: string | null;
  readonly isMinimized: boolean;
  readonly updatedAt: number;
}

export interface DeskDeviceSummary {
  readonly environmentId: string;
  readonly label: string;
  readonly online: boolean;
  readonly deskEnabled: boolean;
  readonly preauthorized: boolean;
  readonly helperVersion: string | null;
  readonly protocolVersion: string;
  readonly permScreen: boolean;
  readonly permAccessibility: boolean;
  readonly state: DeskHostState;
  readonly reasonCode: DeskHostReasonCode | string | null;
  readonly notificationsMuted: boolean;
  readonly mutedApps: ReadonlyArray<string>;
  readonly displays: ReadonlyArray<DeskDisplayInfo>;
  readonly windows: ReadonlyArray<DeskRemoteWindow>;
  readonly activeSessionCount: number;
  readonly lastHeartbeatAt: number | null;
}

export interface DeskDevicesResponse {
  readonly globalEnabled: boolean;
  readonly reportWindowTitles: boolean;
  readonly relayConfigured: boolean;
  readonly devices: ReadonlyArray<DeskDeviceSummary>;
}

export interface DeskSessionInfo {
  readonly sessionId: string;
  readonly environmentId: string;
  readonly viewerKind: DeskViewerKind;
  readonly viewerLabel: string | null;
  readonly state: DeskSessionState;
  readonly policy: "confirm" | "preauthorized";
  readonly connectionType: DeskConnectionType;
  readonly targetWindowId: string | null;
  readonly startedAt: number;
  readonly approvedAt: number | null;
  readonly endedAt: number | null;
  readonly expiresAt: number;
  readonly durationSec: number | null;
  readonly bytesUp: number;
  readonly bytesDown: number;
  readonly endReason: string | null;
}

export interface DeskIceServer {
  readonly urls: ReadonlyArray<string>;
  readonly username?: string;
  readonly credential?: string;
}

export interface DeskTurnCredentials {
  readonly iceServers: ReadonlyArray<DeskIceServer>;
  readonly ttlSec: number;
  readonly expiresAtMs: number;
  readonly relayConfigured: boolean;
}

export interface DeskCreateSessionResponse {
  readonly session: DeskSessionInfo;
  readonly viewerSignalToken: string;
  readonly hostSignalToken: string;
  readonly turnCredentials: DeskTurnCredentials | null;
  readonly confirmTimeoutSec: number;
}

export interface DeskAuditEntry {
  readonly id: number;
  readonly ts: number;
  readonly environmentId: string | null;
  readonly sessionId: string | null;
  readonly event: string;
  readonly detailJson: string | null;
}

const HOST_STATE_LABELS: Record<DeskHostState, string> = {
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

const REASON_LABELS: Record<string, string> = {
  PERM_SCREEN_MISSING: "缺少「屏幕录制」权限，请先在 macOS 系统设置中授权。",
  PERM_ACCESSIBILITY_MISSING: "缺少「辅助功能」权限，无法注入键鼠与读取窗口。",
  DISPLAY_LOCKED: "目标 Mac 处于锁屏/登录界面，普通进程无法采集画面；请解锁或使用 RustDesk 兜底。",
  HEADLESS_NO_DISPLAY: "未检测到活跃显示器，无头 Mac mini 请插入 HDMI 欺骗头或启用虚拟显示器。",
  HOST_OFFLINE: "设备离线或 desk helper 未运行。",
  DESK_DISABLED: "远程桌面尚未开启（需先在 /admin 全局启用并在目标机确认开启）。",
  HELPER_OUTDATED: "目标机 helper 版本过低，请先升级。",
};

const TASK_STATE_LABELS: Record<DeskAgentTaskState, string> = {
  running: "运行中",
  asking: "等待回复",
  "awaiting-approval": "待审批",
  done: "已完成",
  "idle-unknown": "空闲/未知",
};

export function formatDeskHostState(state: DeskHostState): string {
  return HOST_STATE_LABELS[state] ?? state;
}

export function formatDeskReason(reasonCode: string | null | undefined): string {
  if (!reasonCode) return "";
  return REASON_LABELS[reasonCode] ?? reasonCode;
}

export function formatDeskTaskState(
  state: DeskAgentTaskState,
  confidence: DeskSignalConfidence,
): string {
  const base = TASK_STATE_LABELS[state] ?? state;
  if (confidence === "weak" && (state === "asking" || state === "done")) {
    return `疑似${base}`;
  }
  return base;
}

export function buildDeskSignalWsUrl(input: {
  readonly serverUrl: string;
  readonly sessionId: string;
  readonly signalToken: string;
}): string {
  const parsed = new URL(input.serverUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = "/_desk/signal";
  parsed.search = "";
  parsed.searchParams.set("session_id", input.sessionId);
  parsed.searchParams.set("token", input.signalToken);
  return parsed.toString();
}

export function resolveEffectiveDeskServerUrl(): string | null {
  const configured = resolveLunaAuthUrl();
  if (configured) return configured;
  if (typeof window !== "undefined" && window.location.origin) {
    return window.location.origin;
  }
  return null;
}

export function isElectronDeskClient(): boolean {
  return typeof window !== "undefined" && "lunaDesktopBridge" in window;
}

function readInjectedMobileDeskToken(): string | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as { readonly __lunaMobileDeskToken?: unknown }).__lunaMobileDeskToken;
  return typeof candidate === "string" && candidate.trim().length > 0 ? candidate.trim() : null;
}

async function deskFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const serverUrl = resolveEffectiveDeskServerUrl();
  if (!serverUrl) {
    throw new Error("未配置自建 LunaCode Connect 服务地址，请先在设置中登录或填写服务地址。");
  }
  const token = (await getLunaAccessToken()) ?? readInjectedMobileDeskToken();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("authorization", `Bearer ${token}`);
  }
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const res = await fetch(`${serverUrl.replace(/\/+$/u, "")}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) {
    throw new Error("请先访问 /login 登录 LunaCode 账号后再使用远程桌面。");
  }
  if (!res.ok) {
    const msg =
      typeof data.message === "string"
        ? data.message
        : typeof data.error === "string"
          ? data.error
          : `请求失败 (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export async function enableDeskDevice(
  environmentId: string,
  helperVersion = "0.1.0",
): Promise<void> {
  await deskFetch(`/api/desk/devices/${encodeURIComponent(environmentId)}/enable`, {
    method: "POST",
    body: JSON.stringify({ localConfirmed: true, helperVersion }),
  });
}

export async function disableDeskDevice(environmentId: string): Promise<void> {
  await deskFetch(`/api/desk/devices/${encodeURIComponent(environmentId)}/disable`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function setDeskDevicePreauthorized(
  environmentId: string,
  enabled: boolean,
): Promise<void> {
  await deskFetch(`/api/desk/devices/${encodeURIComponent(environmentId)}/preauthorize`, {
    method: "POST",
    body: JSON.stringify({ enabled, confirmed: enabled }),
  });
}

export async function fetchDeskDevices(): Promise<DeskDevicesResponse> {
  return deskFetch<DeskDevicesResponse>("/api/desk/devices");
}

export async function createDeskSession(input: {
  readonly environmentId: string;
  readonly viewerKind?: DeskViewerKind;
  readonly viewerLabel?: string;
  readonly windowId?: string;
}): Promise<DeskCreateSessionResponse> {
  return deskFetch<DeskCreateSessionResponse>("/api/desk/sessions", {
    method: "POST",
    body: JSON.stringify({
      environmentId: input.environmentId,
      viewerKind: input.viewerKind ?? (isElectronDeskClient() ? "desktop" : "web"),
      viewerLabel: input.viewerLabel,
      windowId: input.windowId,
    }),
  });
}

export async function closeDeskSession(
  sessionId: string,
  reason = "closed_by_user",
): Promise<void> {
  await deskFetch(`/api/desk/sessions/${encodeURIComponent(sessionId)}/close`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function refreshDeskTurnCredentials(
  sessionId: string,
): Promise<{ readonly turnCredentials: DeskTurnCredentials }> {
  return deskFetch(`/api/desk/sessions/${encodeURIComponent(sessionId)}/turn-credentials`, {
    method: "POST",
    body: JSON.stringify({ role: "viewer" }),
  });
}

export async function setDeskDeviceMuted(environmentId: string, muted: boolean): Promise<void> {
  await deskFetch(`/api/desk/devices/${encodeURIComponent(environmentId)}/mute`, {
    method: "POST",
    body: JSON.stringify({ muted }),
  });
}

export async function recordDeskAgentAudit(
  sessionId: string,
  payload:
    | {
        readonly event: "agent.injected";
        readonly appId: DeskAgentAppId;
        readonly injectionKind: "text" | "image" | "file";
        readonly charCount?: number;
        readonly sizeBytes?: number;
        readonly sentEnter: boolean;
      }
    | {
        readonly event: "agent.approval";
        readonly appId: DeskAgentAppId;
        readonly decision: "approve" | "reject";
        readonly ok: boolean;
      },
): Promise<void> {
  await deskFetch(`/api/desk/sessions/${encodeURIComponent(sessionId)}/agent-audit`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchDeskAudit(
  environmentId?: string,
): Promise<ReadonlyArray<DeskAuditEntry>> {
  const query = environmentId ? `?environment_id=${encodeURIComponent(environmentId)}` : "";
  const data = await deskFetch<{ readonly entries: ReadonlyArray<DeskAuditEntry> }>(
    `/api/desk/audit${query}`,
  );
  return data.entries;
}
