import {
  authenticateUserBearerOrSession,
  type HttpContext,
  parseJsonBody,
  sendJson,
} from "../authRoutes.ts";
import type { ConnectConfig } from "../config.ts";
import { type MintKeyPair, randomUuid } from "../crypto.ts";
import type { ConnectDatabase, UserRow } from "../db.ts";
import {
  buildMergedAgentActivityAggregate,
  dispatchDeskNotification,
  dispatchLiveActivityAggregate,
} from "../pushDispatcher.ts";
import {
  compareSemver,
  DESK_PROTOCOL_VERSION,
  type DeskAgentAppId,
  type DeskAgentTaskState,
  type DeskHostState,
  type DeskSignalConfidence,
  type DeskViewerKind,
  VALID_AGENT_APP_IDS,
  VALID_AGENT_TASK_STATES,
  VALID_HOST_STATES,
} from "./protocol.ts";
import type { DeskSignalingHub } from "./signaling.ts";
import type { DeskHostRow, DeskSessionRow, DeskStore } from "./store.ts";
import { issueTurnCredentials } from "./turn.ts";

const ALERT_TASK_STATES = new Set<DeskAgentTaskState>(["asking", "awaiting-approval", "done"]);

function sourceIpOf(ctx: HttpContext): string | null {
  const fwd = ctx.req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0]!.trim();
  }
  return ctx.req.socket.remoteAddress ?? null;
}

function parseJsonArraySafe(raw: string): Array<unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function serializeHostSummary(input: {
  readonly environmentId: string;
  readonly label: string;
  readonly host: DeskHostRow | null;
  readonly windows: ReadonlyArray<{
    readonly windowId: string;
    readonly appId: string;
    readonly appName: string;
    readonly windowTitle: string;
    readonly state: string;
    readonly confidence: string;
    readonly reason: string | null;
    readonly isMinimized: boolean;
    readonly updatedAt: number;
  }>;
  readonly activeSessionCount: number;
  readonly globalEnabled: boolean;
  readonly reportWindowTitles: boolean;
}) {
  const host = input.host;
  const stale =
    host?.lastHeartbeatAt !== null &&
    host?.lastHeartbeatAt !== undefined &&
    Date.now() - host.lastHeartbeatAt > 90_000;
  const effectiveState: DeskHostState = !input.globalEnabled
    ? "disabled"
    : !host || !host.deskEnabled
      ? "disabled"
      : stale
        ? "idle"
        : host.state;
  return {
    environmentId: input.environmentId,
    label: input.label,
    online: host !== null && host.lastHeartbeatAt !== null && !stale,
    deskEnabled: host?.deskEnabled ?? false,
    preauthorized: host?.preauthorized ?? false,
    helperVersion: host?.helperVersion ?? null,
    protocolVersion: host?.protocolVersion ?? DESK_PROTOCOL_VERSION,
    permScreen: host?.permScreen ?? false,
    permAccessibility: host?.permAccessibility ?? false,
    state: effectiveState,
    reasonCode: !input.globalEnabled
      ? "DESK_DISABLED"
      : !host || !host.deskEnabled
        ? "DESK_DISABLED"
        : stale
          ? "HOST_OFFLINE"
          : (host.reasonCode ?? null),
    notificationsMuted: host?.notificationsMuted ?? false,
    mutedApps: host ? (parseJsonArraySafe(host.mutedAppsJson) as Array<string>) : [],
    displays: host ? parseJsonArraySafe(host.displaysJson) : [],
    windows: input.windows.map((w) => ({
      ...w,
      windowTitle: input.reportWindowTitles ? w.windowTitle : "",
    })),
    activeSessionCount: input.activeSessionCount,
    lastHeartbeatAt: host?.lastHeartbeatAt ?? null,
  };
}

function serializeSession(session: DeskSessionRow) {
  return {
    sessionId: session.sessionId,
    environmentId: session.environmentId,
    viewerKind: session.viewerKind,
    viewerLabel: session.viewerLabel,
    state: session.state,
    policy: session.policy,
    connectionType: session.connectionType,
    targetWindowId: session.targetWindowId,
    startedAt: session.startedAt,
    approvedAt: session.approvedAt,
    endedAt: session.endedAt,
    expiresAt: session.expiresAt,
    durationSec: session.durationSec,
    bytesUp: session.bytesUp,
    bytesDown: session.bytesDown,
    endReason: session.endReason,
  };
}

function requireUser(input: {
  readonly ctx: HttpContext;
  readonly config: ConnectConfig;
  readonly mintKeys: MintKeyPair;
  readonly db: ConnectDatabase;
}): UserRow | null {
  const user = authenticateUserBearerOrSession({
    req: input.ctx.req,
    config: input.config,
    mintKeys: input.mintKeys,
    db: input.db,
  });
  if (!user) {
    sendJson(input.ctx.res, 401, { error: "unauthenticated", message: "请先登录。" });
    return null;
  }
  return user;
}

export async function handleDeskRoute(input: {
  readonly ctx: HttpContext;
  readonly config: ConnectConfig;
  readonly mintKeys: MintKeyPair;
  readonly db: ConnectDatabase;
  readonly deskStore: DeskStore;
  readonly signalingHub: DeskSignalingHub;
}): Promise<boolean> {
  const { ctx, config, mintKeys, db, deskStore, signalingHub } = input;
  const { res, url } = ctx;
  const method = ctx.req.method ?? "GET";
  const path = url.pathname;

  if (!path.startsWith("/api/desk/")) {
    return false;
  }

  const user = requireUser({ ctx, config, mintKeys, db });
  if (!user) return true;
  const sourceIp = sourceIpOf(ctx);
  const policy = deskStore.getPolicy();

  if (method === "GET" && path === "/api/desk/devices") {
    const envs = db.listEnvironmentsForUser(user.id);
    const devices = envs.map((env) => {
      const host = deskStore.getHost(env.environmentId, user.id);
      const windows = deskStore.listAgentWindows(env.environmentId, user.id);
      return serializeHostSummary({
        environmentId: env.environmentId,
        label: env.label,
        host,
        windows,
        activeSessionCount: deskStore.countActiveSessionsForDevice(env.environmentId, user.id),
        globalEnabled: policy.globalEnabled,
        reportWindowTitles: policy.reportWindowTitles,
      });
    });
    sendJson(res, 200, {
      globalEnabled: policy.globalEnabled,
      reportWindowTitles: policy.reportWindowTitles,
      relayConfigured: Boolean(
        config.deskTurn && config.deskTurn.urls.length > 0 && config.deskTurn.secret,
      ),
      devices,
    });
    return true;
  }

  const deviceMatch =
    /^\/api\/desk\/devices\/([^/]+)\/(enable|disable|preauthorize|revoke|mute|heartbeat)$/u.exec(
      path,
    );
  if (method === "POST" && deviceMatch) {
    const envId = decodeURIComponent(deviceMatch[1]!);
    const action = deviceMatch[2]!;
    const env = db.getEnvironment(envId, user.id);
    if (!env || env.revokedAt !== null) {
      sendJson(res, 404, { error: "device_not_found", message: "未找到该绑定设备。" });
      return true;
    }

    const body = parseJsonBody(ctx.body) ?? {};

    if (action === "enable") {
      if (body.localConfirmed !== true) {
        sendJson(res, 400, {
          error: "local_confirmation_required",
          message: "首次启用远程桌面必须在本机完成确认。",
        });
        return true;
      }
      const helperVersion =
        typeof body.helperVersion === "string" && body.helperVersion.trim()
          ? body.helperVersion.trim()
          : null;
      const host = deskStore.upsertHost({
        environmentId: envId,
        userId: user.id,
        deskEnabled: true,
        helperVersion,
        protocolVersion: DESK_PROTOCOL_VERSION,
        state: "idle",
        reasonCode: null,
      });
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId: null,
        event: "device.enabled",
        sourceIp,
        detail: { helperVersion },
      });
      sendJson(res, 200, {
        ok: true,
        host: serializeHostSummary({
          environmentId: envId,
          label: env.label,
          host,
          windows: deskStore.listAgentWindows(envId, user.id),
          activeSessionCount: deskStore.countActiveSessionsForDevice(envId, user.id),
          globalEnabled: policy.globalEnabled,
          reportWindowTitles: policy.reportWindowTitles,
        }),
      });
      return true;
    }

    if (action === "disable" || action === "revoke") {
      const now = Date.now();
      const active = deskStore.listActiveSessionsForDevice(envId, user.id);
      for (const s of active) {
        deskStore.updateSessionState(s.sessionId, {
          state: "closed",
          endedAt: now,
          endReason: action === "revoke" ? "device_revoked" : "device_disabled",
        });
        signalingHub.closeSession(
          s.sessionId,
          action === "revoke" ? "device_revoked" : "device_disabled",
        );
      }
      const host = deskStore.upsertHost({
        environmentId: envId,
        userId: user.id,
        deskEnabled: false,
        ...(action === "revoke" ? { preauthorized: false } : {}),
        state: "disabled",
        reasonCode: "DESK_DISABLED",
      });
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId: null,
        event: action === "revoke" ? "device.revoked" : "device.disabled",
        sourceIp,
        detail: { closedSessions: active.length },
      });
      sendJson(res, 200, {
        ok: true,
        closedSessions: active.length,
        host: serializeHostSummary({
          environmentId: envId,
          label: env.label,
          host,
          windows: deskStore.listAgentWindows(envId, user.id),
          activeSessionCount: 0,
          globalEnabled: policy.globalEnabled,
          reportWindowTitles: policy.reportWindowTitles,
        }),
      });
      return true;
    }

    if (action === "preauthorize") {
      const next = body.enabled === true;
      if (next && body.confirmed !== true) {
        sendJson(res, 400, {
          error: "confirmation_required",
          message: "开启预授权免连接确认必须经过本机二次确认。",
        });
        return true;
      }
      const host = deskStore.upsertHost({
        environmentId: envId,
        userId: user.id,
        preauthorized: next,
      });
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId: null,
        event: next ? "device.preauthorized_on" : "device.preauthorized_off",
        sourceIp,
      });
      sendJson(res, 200, { ok: true, preauthorized: host.preauthorized });
      return true;
    }

    if (action === "mute") {
      const notificationsMuted = typeof body.muted === "boolean" ? body.muted : undefined;
      const mutedApps = Array.isArray(body.mutedApps)
        ? body.mutedApps.filter(
            (item): item is string => typeof item === "string" && VALID_AGENT_APP_IDS.has(item),
          )
        : undefined;
      const host = deskStore.upsertHost({
        environmentId: envId,
        userId: user.id,
        ...(notificationsMuted !== undefined ? { notificationsMuted } : {}),
        ...(mutedApps !== undefined ? { mutedAppsJson: JSON.stringify(mutedApps) } : {}),
      });
      sendJson(res, 200, {
        ok: true,
        notificationsMuted: host.notificationsMuted,
        mutedApps: parseJsonArraySafe(host.mutedAppsJson),
      });
      return true;
    }

    if (action === "heartbeat") {
      const now = Date.now();
      const rawState = typeof body.state === "string" ? body.state : "idle";
      const state: DeskHostState = VALID_HOST_STATES.has(rawState)
        ? (rawState as DeskHostState)
        : "idle";
      const displaysJson = Array.isArray(body.displays) ? JSON.stringify(body.displays) : undefined;
      const rawWindows = Array.isArray(body.windows) ? body.windows : [];
      const sanitizedWindows = rawWindows
        .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === "object"))
        .slice(0, 64)
        .map((w) => {
          const rawAppId = typeof w.appId === "string" ? w.appId : "generic";
          const appId: DeskAgentAppId = VALID_AGENT_APP_IDS.has(rawAppId)
            ? (rawAppId as DeskAgentAppId)
            : "generic";
          const rawTaskState = typeof w.state === "string" ? w.state : "idle-unknown";
          const taskState: DeskAgentTaskState = VALID_AGENT_TASK_STATES.has(rawTaskState)
            ? (rawTaskState as DeskAgentTaskState)
            : "idle-unknown";
          const confidence: DeskSignalConfidence = w.confidence === "strong" ? "strong" : "weak";
          const windowTitle = policy.reportWindowTitles
            ? String(w.windowTitle ?? w.title ?? "").slice(0, 200)
            : "";
          return {
            windowId: String(w.windowId ?? "").slice(0, 128),
            appId,
            appName: String(w.appName ?? appId).slice(0, 80),
            windowTitle,
            state: taskState,
            confidence,
            reason: typeof w.reason === "string" ? w.reason.slice(0, 120) : null,
            isMinimized: w.isMinimized === true,
            updatedAt: now,
          };
        })
        .filter((w) => w.windowId.length > 0);

      const host = deskStore.upsertHost({
        environmentId: envId,
        userId: user.id,
        ...(typeof body.helperVersion === "string" ? { helperVersion: body.helperVersion } : {}),
        ...(typeof body.protocolVersion === "string"
          ? { protocolVersion: body.protocolVersion }
          : {}),
        ...(displaysJson !== undefined ? { displaysJson } : {}),
        ...(typeof body.permScreen === "boolean" ? { permScreen: body.permScreen } : {}),
        ...(typeof body.permAccessibility === "boolean"
          ? { permAccessibility: body.permAccessibility }
          : {}),
        state,
        reasonCode: typeof body.reasonCode === "string" ? body.reasonCode : null,
        lastHeartbeatAt: now,
        nowMs: now,
      });

      const transitions = deskStore.replaceAgentWindows(envId, user.id, sanitizedWindows);
      const mutedApps = new Set(
        (parseJsonArraySafe(host.mutedAppsJson) as Array<string>).map(String),
      );
      let anyWindowTransition = false;
      for (const { window, previousState } of transitions) {
        if (window.state === previousState) continue;
        anyWindowTransition = true;
        deskStore.appendAudit({
          userId: user.id,
          environmentId: envId,
          sessionId: null,
          event: "agent.state_changed",
          sourceIp,
          detail: {
            appId: window.appId,
            windowId: window.windowId,
            state: window.state,
            confidence: window.confidence,
          },
        });
        if (
          ALERT_TASK_STATES.has(window.state) &&
          !host.notificationsMuted &&
          !mutedApps.has(window.appId)
        ) {
          const stateLabel =
            window.state === "awaiting-approval"
              ? "待审批"
              : window.state === "asking"
                ? "等待回复"
                : "已完成";
          const prefix = window.confidence === "weak" ? "疑似" : "";
          const title = `${env.label} · ${window.appName} ${prefix}${stateLabel}`;
          const bodyText =
            policy.reportWindowTitles && window.windowTitle
              ? `${window.windowTitle}${window.reason ? `（${window.reason}）` : ""}`
              : `${window.appName} 状态变化${window.reason ? `（${window.reason}）` : ""}`;
          void dispatchDeskNotification({
            config,
            db,
            userId: user.id,
            title: title.slice(0, 120),
            body: bodyText.slice(0, 200),
            urgent: window.state === "awaiting-approval" || window.state === "asking",
            data: {
              kind: "desk_agent_state",
              environmentId: envId,
              windowId: window.windowId,
              appId: window.appId,
              state: window.state,
              deepLink: `/desk?env=${encodeURIComponent(envId)}&window=${encodeURIComponent(window.windowId)}`,
            },
          }).catch(() => undefined);
        }
      }

      if (anyWindowTransition) {
        const merged = buildMergedAgentActivityAggregate({
          activities: db.listAgentActivitiesForUser(user.id),
          deskWindows: policy.globalEnabled ? deskStore.listAgentWindowsForUser(user.id) : [],
          reportWindowTitles: policy.reportWindowTitles,
        });
        void dispatchLiveActivityAggregate({
          config,
          db,
          userId: user.id,
          aggregate: merged,
        }).catch(() => undefined);
      }

      const activeSessions = deskStore.listActiveSessionsForDevice(envId, user.id).map((s) => {
        const hostSignalToken = signalingHub.mintSignalToken({
          sessionId: s.sessionId,
          userId: user.id,
          environmentId: envId,
          role: "host",
          ttlSec: policy.maxSessionDurationSec,
        });
        const turnCredentials =
          s.state === "pending"
            ? null
            : issueTurnCredentials({
                turn: config.deskTurn ?? null,
                sessionId: s.sessionId,
                role: "host",
                sessionExpiresAtMs: s.expiresAt,
                nowMs: now,
              });
        return {
          sessionId: s.sessionId,
          state: s.state,
          policy: s.policy,
          viewerKind: s.viewerKind,
          viewerLabel: s.viewerLabel,
          targetWindowId: s.targetWindowId,
          expiresAt: s.expiresAt,
          hostSignalToken,
          turnCredentials,
        };
      });

      sendJson(res, 200, {
        ok: true,
        serverTime: now,
        reportWindowTitles: policy.reportWindowTitles,
        activeSessions,
      });
      return true;
    }
  }

  if (method === "POST" && path === "/api/desk/sessions") {
    const body = parseJsonBody(ctx.body) ?? {};
    const envId = typeof body.environmentId === "string" ? body.environmentId.trim() : "";
    if (!envId) {
      sendJson(res, 400, { error: "invalid_request", message: "缺少 environmentId。" });
      return true;
    }
    if (!policy.globalEnabled) {
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId: null,
        event: "quota.rejected",
        sourceIp,
        detail: { reason: "global_disabled" },
      });
      sendJson(res, 403, {
        error: "desk_disabled",
        message: "远程桌面全局开关尚未在 /admin 开启。",
      });
      return true;
    }

    const env = db.getEnvironment(envId, user.id);
    if (!env || env.revokedAt !== null) {
      sendJson(res, 404, { error: "device_not_found", message: "未找到该绑定设备。" });
      return true;
    }
    const host = deskStore.getHost(envId, user.id);
    if (!host || !host.deskEnabled) {
      sendJson(res, 403, { error: "device_desk_disabled", message: "该设备尚未启用远程桌面。" });
      return true;
    }
    if (host.helperVersion && compareSemver(host.helperVersion, policy.minHelperVersion) < 0) {
      sendJson(res, 426, {
        error: "helper_outdated",
        message: `该设备 helper 版本 (${host.helperVersion}) 低于最低要求 (${policy.minHelperVersion})，请先升级。`,
      });
      return true;
    }

    const now = Date.now();
    // Reap orphaned non-pending sessions so closing a mobile tab without /close never locks reconnects.
    // Fresh pending sessions stay protected while waiting for local host confirmation.
    const existingForDevice = deskStore.listActiveSessionsForDevice(envId, user.id);
    for (const s of existingForDevice) {
      const noConnectedPeer = !signalingHub.hasConnectedPeer(s.sessionId);
      const orphanedAfterJoin =
        s.state !== "pending" &&
        noConnectedPeer &&
        (now - s.startedAt > 15_000 || s.state === "live" || s.state === "approved");
      const staleUnjoined =
        s.state !== "pending" &&
        s.state !== "live" &&
        now - s.startedAt > 15_000 &&
        !signalingHub.hasConnectedHost(s.sessionId);
      if (orphanedAfterJoin || staleUnjoined) {
        deskStore.updateSessionState(s.sessionId, {
          state: "closed",
          endedAt: now,
          endReason: "superseded_stale_session",
        });
        deskStore.appendAudit({
          userId: user.id,
          environmentId: envId,
          sessionId: s.sessionId,
          event: "session.closed",
          sourceIp,
          detail: { reason: "superseded_stale_session" },
        });
        signalingHub.closeSession(s.sessionId, "superseded_stale_session");
      }
    }

    const activeForDevice = deskStore.countActiveSessionsForDevice(envId, user.id);
    if (activeForDevice >= policy.maxSessionsPerDevice) {
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId: null,
        event: "quota.rejected",
        sourceIp,
        detail: {
          reason: "device_session_limit",
          activeForDevice,
          limit: policy.maxSessionsPerDevice,
        },
      });
      sendJson(res, 429, {
        error: "device_quota_exceeded",
        message: `该设备已达到并发会话上限（${policy.maxSessionsPerDevice}）。`,
      });
      return true;
    }

    const activeForUser = deskStore.countActiveSessionsForUser(user.id);
    if (activeForUser >= policy.maxSessionsPerUser) {
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId: null,
        event: "quota.rejected",
        sourceIp,
        detail: { reason: "user_session_limit", activeForUser, limit: policy.maxSessionsPerUser },
      });
      sendJson(res, 429, {
        error: "user_quota_exceeded",
        message: `当前账号已达到并发会话上限（${policy.maxSessionsPerUser}）。`,
      });
      return true;
    }

    const viewerKind: DeskViewerKind =
      body.viewerKind === "desktop" || body.viewerKind === "mobile" ? body.viewerKind : "web";
    const viewerLabel =
      typeof body.viewerLabel === "string" && body.viewerLabel.trim()
        ? body.viewerLabel.trim().slice(0, 80)
        : viewerKind;
    const targetWindowId =
      typeof body.windowId === "string" && body.windowId.trim()
        ? body.windowId.trim().slice(0, 128)
        : null;
    const sessionPolicy = host.preauthorized ? "preauthorized" : "confirm";
    const expiresAt = now + policy.maxSessionDurationSec * 1_000;
    const sessionId = randomUuid();

    const session = deskStore.createSession({
      sessionId,
      userId: user.id,
      environmentId: envId,
      viewerKind,
      viewerLabel,
      sourceIp,
      policy: sessionPolicy,
      state: sessionPolicy === "preauthorized" ? "approved" : "pending",
      targetWindowId,
      startedAt: now,
      approvedAt: sessionPolicy === "preauthorized" ? now : null,
      expiresAt,
    });

    deskStore.appendAudit({
      userId: user.id,
      environmentId: envId,
      sessionId,
      event: "session.requested",
      sourceIp,
      detail: { viewerKind, policy: sessionPolicy, hasTargetWindow: targetWindowId !== null },
    });

    if (session.state === "pending") {
      signalingHub.scheduleConfirmTimeout(sessionId, policy.confirmTimeoutSec);
    } else {
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId,
        event: "session.approved",
        sourceIp,
        detail: { policy: "preauthorized" },
      });
    }

    const viewerSignalToken = signalingHub.mintSignalToken({
      sessionId,
      userId: user.id,
      environmentId: envId,
      role: "viewer",
      ttlSec: policy.maxSessionDurationSec,
    });
    const hostSignalToken = signalingHub.mintSignalToken({
      sessionId,
      userId: user.id,
      environmentId: envId,
      role: "host",
      ttlSec: policy.maxSessionDurationSec,
    });
    const turnCredentials =
      session.state === "approved"
        ? issueTurnCredentials({
            turn: config.deskTurn ?? null,
            sessionId,
            role: "viewer",
            sessionExpiresAtMs: expiresAt,
            nowMs: now,
          })
        : null;
    if (turnCredentials) {
      deskStore.appendAudit({
        userId: user.id,
        environmentId: envId,
        sessionId,
        event: "turn.issued",
        sourceIp,
        detail: {
          role: "viewer",
          ttlSec: turnCredentials.ttlSec,
          relayConfigured: turnCredentials.relayConfigured,
        },
      });
    }

    sendJson(res, 201, {
      session: serializeSession(session),
      viewerSignalToken,
      hostSignalToken,
      turnCredentials,
      confirmTimeoutSec: policy.confirmTimeoutSec,
    });
    return true;
  }

  const sessionMatch =
    /^\/api\/desk\/sessions\/([^/]+)(?:\/(approve|reject|close|turn-credentials|agent-audit))?$/u.exec(
      path,
    );
  if (sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]!);
    const action = sessionMatch[2] ?? "";
    const session = deskStore.getSession(sessionId);
    if (!session || session.userId !== user.id) {
      sendJson(res, 404, { error: "session_not_found", message: "未找到该远程会话。" });
      return true;
    }

    if (method === "GET" && action === "") {
      sendJson(res, 200, { session: serializeSession(session) });
      return true;
    }

    if (method === "POST" && action === "approve") {
      if (session.state !== "pending") {
        sendJson(res, 409, { error: "invalid_state", message: "当前会话不在待确认状态。" });
        return true;
      }
      signalingHub.clearConfirmTimeout(sessionId);
      const now = Date.now();
      const updated = deskStore.updateSessionState(sessionId, {
        state: "approved",
        approvedAt: now,
      })!;
      deskStore.appendAudit({
        userId: user.id,
        environmentId: session.environmentId,
        sessionId,
        event: "session.approved",
        sourceIp,
        detail: { policy: "confirm" },
      });
      const turnCredentials = issueTurnCredentials({
        turn: config.deskTurn ?? null,
        sessionId,
        role: "viewer",
        sessionExpiresAtMs: session.expiresAt,
        nowMs: now,
      });
      deskStore.appendAudit({
        userId: user.id,
        environmentId: session.environmentId,
        sessionId,
        event: "turn.issued",
        sourceIp,
        detail: {
          role: "viewer",
          ttlSec: turnCredentials.ttlSec,
          relayConfigured: turnCredentials.relayConfigured,
        },
      });
      signalingHub.broadcastSystemEnvelope(sessionId, "session.approved", {
        approvedAt: now,
      });
      sendJson(res, 200, { session: serializeSession(updated), turnCredentials });
      return true;
    }

    if (method === "POST" && action === "reject") {
      if (session.state !== "pending") {
        sendJson(res, 409, { error: "invalid_state", message: "当前会话不在待确认状态。" });
        return true;
      }
      signalingHub.clearConfirmTimeout(sessionId);
      const updated = deskStore.updateSessionState(sessionId, {
        state: "rejected",
        endedAt: Date.now(),
        endReason: "rejected_by_host",
      })!;
      deskStore.appendAudit({
        userId: user.id,
        environmentId: session.environmentId,
        sessionId,
        event: "session.rejected",
        sourceIp,
      });
      signalingHub.broadcastSystemEnvelope(sessionId, "session.rejected", {
        reason: "rejected_by_host",
      });
      signalingHub.closeSession(sessionId, "rejected_by_host");
      sendJson(res, 200, { session: serializeSession(updated) });
      return true;
    }

    if (method === "POST" && action === "close") {
      const body = parseJsonBody(ctx.body) ?? {};
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 64)
          : "closed_by_user";
      const updated = deskStore.updateSessionState(sessionId, {
        state: "closed",
        endedAt: Date.now(),
        endReason: reason,
      })!;
      deskStore.appendAudit({
        userId: user.id,
        environmentId: session.environmentId,
        sessionId,
        event: "session.closed",
        sourceIp,
        detail: { reason },
      });
      signalingHub.closeSession(sessionId, reason);
      sendJson(res, 200, { session: serializeSession(updated) });
      return true;
    }

    if (method === "POST" && action === "turn-credentials") {
      if (
        session.state === "closed" ||
        session.state === "rejected" ||
        session.state === "expired"
      ) {
        sendJson(res, 409, { error: "session_ended", message: "会话已结束，无法续签凭证。" });
        return true;
      }
      const body = parseJsonBody(ctx.body) ?? {};
      const role = body.role === "host" ? "host" : "viewer";
      const turnCredentials = issueTurnCredentials({
        turn: config.deskTurn ?? null,
        sessionId,
        role,
        sessionExpiresAtMs: session.expiresAt,
      });
      deskStore.appendAudit({
        userId: user.id,
        environmentId: session.environmentId,
        sessionId,
        event: "turn.issued",
        sourceIp,
        detail: {
          role,
          ttlSec: turnCredentials.ttlSec,
          relayConfigured: turnCredentials.relayConfigured,
        },
      });
      sendJson(res, 200, { turnCredentials });
      return true;
    }

    if (method === "POST" && action === "agent-audit") {
      const body = parseJsonBody(ctx.body) ?? {};
      const kind = body.event === "agent.approval" ? "agent.approval" : "agent.injected";
      // Strip content strictly: only metadata counts/decisions are allowed in audit detail.
      const detail: Record<string, unknown> =
        kind === "agent.approval"
          ? {
              appId: typeof body.appId === "string" ? body.appId.slice(0, 40) : "generic",
              decision: body.decision === "approve" ? "approve" : "reject",
              ok: body.ok === true,
              autoApproved: false,
            }
          : {
              appId: typeof body.appId === "string" ? body.appId.slice(0, 40) : "generic",
              injectionKind:
                body.injectionKind === "image" || body.injectionKind === "file"
                  ? body.injectionKind
                  : "text",
              charCount:
                typeof body.charCount === "number" && Number.isFinite(body.charCount)
                  ? Math.max(0, Math.floor(body.charCount))
                  : 0,
              sizeBytes:
                typeof body.sizeBytes === "number" && Number.isFinite(body.sizeBytes)
                  ? Math.max(0, Math.floor(body.sizeBytes))
                  : 0,
              sentEnter: body.sentEnter === true,
            };
      deskStore.appendAudit({
        userId: user.id,
        environmentId: session.environmentId,
        sessionId,
        event: kind,
        sourceIp,
        detail,
      });
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  if (method === "GET" && path === "/api/desk/audit") {
    const envId = url.searchParams.get("environment_id")?.trim() || undefined;
    const fromRaw = Number(url.searchParams.get("from"));
    const toRaw = Number(url.searchParams.get("to"));
    const entries = deskStore.queryAudit({
      userId: user.id,
      ...(envId ? { environmentId: envId } : {}),
      ...(Number.isFinite(fromRaw) && fromRaw > 0 ? { fromTs: fromRaw } : {}),
      ...(Number.isFinite(toRaw) && toRaw > 0 ? { toTs: toRaw } : {}),
      limit: 200,
    });
    sendJson(res, 200, { entries });
    return true;
  }

  sendJson(res, 404, { error: "not_found" });
  return true;
}
