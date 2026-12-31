import {
  authenticateUserBearerOrSession,
  type HttpContext,
  parseJsonBody,
  sendJson,
} from "../authRoutes.ts";
import type { ConnectConfig } from "../config.ts";
import type { MintKeyPair } from "../crypto.ts";
import type { ConnectDatabase, UserRow } from "../db.ts";
import type { DeskSignalingHub } from "./signaling.ts";
import type { DeskStore } from "./store.ts";

function requireAdmin(input: {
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
  if (user.role !== "admin") {
    sendJson(input.ctx.res, 403, { error: "forbidden", message: "需要超级管理员权限。" });
    return null;
  }
  return user;
}

export async function handleAdminDeskRoute(input: {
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

  if (!path.startsWith("/api/admin/desk/")) {
    return false;
  }

  const admin = requireAdmin({ ctx, config, mintKeys, db });
  if (!admin) return true;
  const sourceIp = ctx.req.socket.remoteAddress ?? null;

  if (method === "GET" && path === "/api/admin/desk/overview") {
    sendJson(res, 200, {
      policy: deskStore.getPolicy(),
      relayConfigured: Boolean(
        config.deskTurn && config.deskTurn.urls.length > 0 && config.deskTurn.secret,
      ),
      hosts: deskStore.listAllHosts(),
      activeSessions: deskStore.listActiveSessions(),
      recentSessions: deskStore.listRecentSessions(50),
    });
    return true;
  }

  if (method === "PATCH" && path === "/api/admin/desk/policy") {
    const body = parseJsonBody(ctx.body) ?? {};
    const patch: Record<string, unknown> = {};
    if (typeof body.globalEnabled === "boolean") patch.globalEnabled = body.globalEnabled;
    if (typeof body.reportWindowTitles === "boolean") {
      patch.reportWindowTitles = body.reportWindowTitles;
    }
    if (typeof body.maxSessionDurationSec === "number") {
      patch.maxSessionDurationSec = body.maxSessionDurationSec;
    }
    if (typeof body.maxSessionsPerDevice === "number") {
      patch.maxSessionsPerDevice = body.maxSessionsPerDevice;
    }
    if (typeof body.maxSessionsPerUser === "number") {
      patch.maxSessionsPerUser = body.maxSessionsPerUser;
    }
    if (typeof body.confirmTimeoutSec === "number") {
      patch.confirmTimeoutSec = body.confirmTimeoutSec;
    }
    if (typeof body.minHelperVersion === "string") {
      patch.minHelperVersion = body.minHelperVersion;
    }
    const nextPolicy = deskStore.updatePolicy(patch);
    deskStore.appendAudit({
      userId: admin.id,
      environmentId: null,
      sessionId: null,
      event: "policy.changed",
      sourceIp,
      detail: patch,
    });
    sendJson(res, 200, { policy: nextPolicy });
    return true;
  }

  const closeMatch = /^\/api\/admin\/desk\/sessions\/([^/]+)\/close$/u.exec(path);
  if (method === "POST" && closeMatch) {
    const sessionId = decodeURIComponent(closeMatch[1]!);
    const session = deskStore.getSession(sessionId);
    if (!session) {
      sendJson(res, 404, { error: "session_not_found" });
      return true;
    }
    deskStore.updateSessionState(sessionId, {
      state: "closed",
      endedAt: Date.now(),
      endReason: "closed_by_admin",
    });
    deskStore.appendAudit({
      userId: admin.id,
      environmentId: session.environmentId,
      sessionId,
      event: "session.closed",
      sourceIp,
      detail: { reason: "closed_by_admin" },
    });
    signalingHub.closeSession(sessionId, "closed_by_admin");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "GET" && path === "/api/admin/desk/audit") {
    const limitRaw = Number(url.searchParams.get("limit"));
    const entries = deskStore.queryAudit({
      limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 200,
    });
    sendJson(res, 200, { entries });
    return true;
  }

  sendJson(res, 404, { error: "not_found" });
  return true;
}
