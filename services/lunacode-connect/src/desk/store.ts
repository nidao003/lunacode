import type * as NodeSqlite from "node:sqlite";

import type { ConnectDatabase } from "../db.ts";
import {
  DESK_LIMITS,
  type DeskAgentAppId,
  type DeskAgentTaskState,
  type DeskConnectionType,
  type DeskHostState,
  type DeskSessionState,
  type DeskSignalConfidence,
  type DeskViewerKind,
} from "./protocol.ts";

export interface DeskPolicy {
  readonly globalEnabled: boolean;
  readonly maxSessionDurationSec: number;
  readonly maxSessionsPerDevice: number;
  readonly maxSessionsPerUser: number;
  readonly confirmTimeoutSec: number;
  readonly reportWindowTitles: boolean;
  readonly minHelperVersion: string;
}

export interface DeskHostRow {
  readonly environmentId: string;
  readonly userId: string;
  readonly deskEnabled: boolean;
  readonly preauthorized: boolean;
  readonly helperVersion: string | null;
  readonly protocolVersion: string | null;
  readonly displaysJson: string;
  readonly windowsJson: string;
  readonly permScreen: boolean;
  readonly permAccessibility: boolean;
  readonly state: DeskHostState;
  readonly reasonCode: string | null;
  readonly notificationsMuted: boolean;
  readonly mutedAppsJson: string;
  readonly lastHeartbeatAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DeskSessionRow {
  readonly sessionId: string;
  readonly userId: string;
  readonly environmentId: string;
  readonly viewerKind: DeskViewerKind;
  readonly viewerLabel: string | null;
  readonly sourceIp: string | null;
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

export interface DeskAgentWindowRow {
  readonly environmentId: string;
  readonly userId: string;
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

export interface DeskAuditRow {
  readonly id: number;
  readonly ts: number;
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly sessionId: string | null;
  readonly event: string;
  readonly sourceIp: string | null;
  readonly detailJson: string | null;
}

const ACTIVE_SESSION_STATES_SQL = "('pending','approved','connecting','live')";

export function migrateDeskTables(db: NodeSqlite.DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_hosts (
      environment_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      desk_enabled INTEGER NOT NULL DEFAULT 0,
      preauthorized INTEGER NOT NULL DEFAULT 0,
      helper_version TEXT,
      protocol_version TEXT,
      displays_json TEXT NOT NULL DEFAULT '[]',
      windows_json TEXT NOT NULL DEFAULT '[]',
      perm_screen INTEGER NOT NULL DEFAULT 0,
      perm_accessibility INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'disabled',
      reason_code TEXT,
      notifications_muted INTEGER NOT NULL DEFAULT 0,
      muted_apps_json TEXT NOT NULL DEFAULT '[]',
      last_heartbeat_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (environment_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS desk_sessions (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      viewer_kind TEXT NOT NULL,
      viewer_label TEXT,
      source_ip TEXT,
      state TEXT NOT NULL,
      policy TEXT NOT NULL,
      connection_type TEXT NOT NULL DEFAULT 'unknown',
      target_window_id TEXT,
      started_at INTEGER NOT NULL,
      approved_at INTEGER,
      ended_at INTEGER,
      expires_at INTEGER NOT NULL,
      duration_sec INTEGER,
      bytes_up INTEGER NOT NULL DEFAULT 0,
      bytes_down INTEGER NOT NULL DEFAULT 0,
      end_reason TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_desk_sessions_user_started
      ON desk_sessions(user_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_desk_sessions_env_state
      ON desk_sessions(environment_id, user_id, state);

    CREATE TABLE IF NOT EXISTS desk_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      user_id TEXT,
      environment_id TEXT,
      session_id TEXT,
      event TEXT NOT NULL,
      source_ip TEXT,
      detail_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_desk_audit_session
      ON desk_audit(session_id);
    CREATE INDEX IF NOT EXISTS idx_desk_audit_ts
      ON desk_audit(ts DESC);

    CREATE TABLE IF NOT EXISTS desk_agent_windows (
      environment_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      window_id TEXT NOT NULL,
      app_id TEXT NOT NULL,
      app_name TEXT NOT NULL,
      window_title TEXT NOT NULL,
      state TEXT NOT NULL,
      confidence TEXT NOT NULL,
      reason TEXT,
      is_minimized INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (environment_id, user_id, window_id)
    );
  `);
}

function parseIntSetting(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function mapHostRow(row: Record<string, unknown>): DeskHostRow {
  return {
    environmentId: String(row.environment_id),
    userId: String(row.user_id),
    deskEnabled: Number(row.desk_enabled) === 1,
    preauthorized: Number(row.preauthorized) === 1,
    helperVersion: row.helper_version === null ? null : String(row.helper_version),
    protocolVersion: row.protocol_version === null ? null : String(row.protocol_version),
    displaysJson: String(row.displays_json ?? "[]"),
    windowsJson: String(row.windows_json ?? "[]"),
    permScreen: Number(row.perm_screen) === 1,
    permAccessibility: Number(row.perm_accessibility) === 1,
    state: String(row.state) as DeskHostState,
    reasonCode: row.reason_code === null ? null : String(row.reason_code),
    notificationsMuted: Number(row.notifications_muted) === 1,
    mutedAppsJson: String(row.muted_apps_json ?? "[]"),
    lastHeartbeatAt: row.last_heartbeat_at === null ? null : Number(row.last_heartbeat_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapSessionRow(row: Record<string, unknown>): DeskSessionRow {
  return {
    sessionId: String(row.session_id),
    userId: String(row.user_id),
    environmentId: String(row.environment_id),
    viewerKind: String(row.viewer_kind) as DeskViewerKind,
    viewerLabel: row.viewer_label === null ? null : String(row.viewer_label),
    sourceIp: row.source_ip === null ? null : String(row.source_ip),
    state: String(row.state) as DeskSessionState,
    policy: String(row.policy) === "preauthorized" ? "preauthorized" : "confirm",
    connectionType: String(row.connection_type ?? "unknown") as DeskConnectionType,
    targetWindowId: row.target_window_id === null ? null : String(row.target_window_id),
    startedAt: Number(row.started_at),
    approvedAt: row.approved_at === null ? null : Number(row.approved_at),
    endedAt: row.ended_at === null ? null : Number(row.ended_at),
    expiresAt: Number(row.expires_at),
    durationSec: row.duration_sec === null ? null : Number(row.duration_sec),
    bytesUp: Number(row.bytes_up ?? 0),
    bytesDown: Number(row.bytes_down ?? 0),
    endReason: row.end_reason === null ? null : String(row.end_reason),
  };
}

function mapWindowRow(row: Record<string, unknown>): DeskAgentWindowRow {
  return {
    environmentId: String(row.environment_id),
    userId: String(row.user_id),
    windowId: String(row.window_id),
    appId: String(row.app_id) as DeskAgentAppId,
    appName: String(row.app_name),
    windowTitle: String(row.window_title),
    state: String(row.state) as DeskAgentTaskState,
    confidence: String(row.confidence) === "strong" ? "strong" : "weak",
    reason: row.reason === null ? null : String(row.reason),
    isMinimized: Number(row.is_minimized) === 1,
    updatedAt: Number(row.updated_at),
  };
}

function mapAuditRow(row: Record<string, unknown>): DeskAuditRow {
  return {
    id: Number(row.id),
    ts: Number(row.ts),
    userId: row.user_id === null ? null : String(row.user_id),
    environmentId: row.environment_id === null ? null : String(row.environment_id),
    sessionId: row.session_id === null ? null : String(row.session_id),
    event: String(row.event),
    sourceIp: row.source_ip === null ? null : String(row.source_ip),
    detailJson: row.detail_json === null ? null : String(row.detail_json),
  };
}

export class DeskStore {
  private readonly connectDb: ConnectDatabase;

  constructor(connectDb: ConnectDatabase) {
    this.connectDb = connectDb;
  }

  getPolicy(): DeskPolicy {
    const rawEnabled = this.connectDb.getSetting("desk_global_enabled")?.trim().toLowerCase();
    const rawTitles = this.connectDb.getSetting("desk_report_window_titles")?.trim().toLowerCase();
    return {
      globalEnabled: rawEnabled === "true" || rawEnabled === "1",
      maxSessionDurationSec: parseIntSetting(
        this.connectDb.getSetting("desk_max_session_duration_sec"),
        DESK_LIMITS.defaultMaxSessionDurationSec,
        60,
        86_400,
      ),
      maxSessionsPerDevice: parseIntSetting(
        this.connectDb.getSetting("desk_max_sessions_per_device"),
        DESK_LIMITS.defaultMaxSessionsPerDevice,
        1,
        16,
      ),
      maxSessionsPerUser: parseIntSetting(
        this.connectDb.getSetting("desk_max_sessions_per_user"),
        DESK_LIMITS.defaultMaxSessionsPerUser,
        1,
        32,
      ),
      confirmTimeoutSec: parseIntSetting(
        this.connectDb.getSetting("desk_confirm_timeout_sec"),
        DESK_LIMITS.defaultConfirmTimeoutSec,
        10,
        300,
      ),
      reportWindowTitles: rawTitles !== "false" && rawTitles !== "0",
      minHelperVersion: this.connectDb.getSetting("desk_min_helper_version")?.trim() || "0.1.0",
    };
  }

  updatePolicy(patch: Partial<DeskPolicy>): DeskPolicy {
    if (patch.globalEnabled !== undefined) {
      this.connectDb.setSetting("desk_global_enabled", patch.globalEnabled ? "true" : "false");
    }
    if (patch.maxSessionDurationSec !== undefined) {
      this.connectDb.setSetting(
        "desk_max_session_duration_sec",
        String(Math.max(60, Math.min(86_400, Math.floor(patch.maxSessionDurationSec)))),
      );
    }
    if (patch.maxSessionsPerDevice !== undefined) {
      this.connectDb.setSetting(
        "desk_max_sessions_per_device",
        String(Math.max(1, Math.min(16, Math.floor(patch.maxSessionsPerDevice)))),
      );
    }
    if (patch.maxSessionsPerUser !== undefined) {
      this.connectDb.setSetting(
        "desk_max_sessions_per_user",
        String(Math.max(1, Math.min(32, Math.floor(patch.maxSessionsPerUser)))),
      );
    }
    if (patch.confirmTimeoutSec !== undefined) {
      this.connectDb.setSetting(
        "desk_confirm_timeout_sec",
        String(Math.max(10, Math.min(300, Math.floor(patch.confirmTimeoutSec)))),
      );
    }
    if (patch.reportWindowTitles !== undefined) {
      this.connectDb.setSetting(
        "desk_report_window_titles",
        patch.reportWindowTitles ? "true" : "false",
      );
    }
    if (patch.minHelperVersion !== undefined) {
      this.connectDb.setSetting(
        "desk_min_helper_version",
        patch.minHelperVersion.trim() || "0.1.0",
      );
    }
    return this.getPolicy();
  }

  getHost(environmentId: string, userId: string): DeskHostRow | null {
    const row = this.connectDb.db
      .prepare("SELECT * FROM desk_hosts WHERE environment_id = ? AND user_id = ? LIMIT 1")
      .get(environmentId, userId) as Record<string, unknown> | undefined;
    return row ? mapHostRow(row) : null;
  }

  listAllHosts(): ReadonlyArray<DeskHostRow> {
    const rows = this.connectDb.db
      .prepare("SELECT * FROM desk_hosts ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapHostRow);
  }

  upsertHost(input: {
    readonly environmentId: string;
    readonly userId: string;
    readonly deskEnabled?: boolean;
    readonly preauthorized?: boolean;
    readonly helperVersion?: string | null;
    readonly protocolVersion?: string | null;
    readonly displaysJson?: string;
    readonly windowsJson?: string;
    readonly permScreen?: boolean;
    readonly permAccessibility?: boolean;
    readonly state?: DeskHostState;
    readonly reasonCode?: string | null;
    readonly notificationsMuted?: boolean;
    readonly mutedAppsJson?: string;
    readonly lastHeartbeatAt?: number | null;
    readonly nowMs?: number;
  }): DeskHostRow {
    const now = input.nowMs ?? Date.now();
    const existing = this.getHost(input.environmentId, input.userId);
    const deskEnabled = input.deskEnabled ?? existing?.deskEnabled ?? false;
    const preauthorized = input.preauthorized ?? existing?.preauthorized ?? false;
    const helperVersion =
      input.helperVersion !== undefined ? input.helperVersion : (existing?.helperVersion ?? null);
    const protocolVersion =
      input.protocolVersion !== undefined
        ? input.protocolVersion
        : (existing?.protocolVersion ?? null);
    const displaysJson = input.displaysJson ?? existing?.displaysJson ?? "[]";
    const windowsJson = input.windowsJson ?? existing?.windowsJson ?? "[]";
    const permScreen = input.permScreen ?? existing?.permScreen ?? false;
    const permAccessibility = input.permAccessibility ?? existing?.permAccessibility ?? false;
    const state = input.state ?? existing?.state ?? (deskEnabled ? "idle" : "disabled");
    const reasonCode =
      input.reasonCode !== undefined ? input.reasonCode : (existing?.reasonCode ?? null);
    const notificationsMuted = input.notificationsMuted ?? existing?.notificationsMuted ?? false;
    const mutedAppsJson = input.mutedAppsJson ?? existing?.mutedAppsJson ?? "[]";
    const lastHeartbeatAt =
      input.lastHeartbeatAt !== undefined
        ? input.lastHeartbeatAt
        : (existing?.lastHeartbeatAt ?? null);
    const createdAt = existing?.createdAt ?? now;

    this.connectDb.db
      .prepare(
        `INSERT INTO desk_hosts (
           environment_id, user_id, desk_enabled, preauthorized,
           helper_version, protocol_version, displays_json, windows_json,
           perm_screen, perm_accessibility, state, reason_code,
           notifications_muted, muted_apps_json, last_heartbeat_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(environment_id, user_id) DO UPDATE SET
           desk_enabled = excluded.desk_enabled,
           preauthorized = excluded.preauthorized,
           helper_version = excluded.helper_version,
           protocol_version = excluded.protocol_version,
           displays_json = excluded.displays_json,
           windows_json = excluded.windows_json,
           perm_screen = excluded.perm_screen,
           perm_accessibility = excluded.perm_accessibility,
           state = excluded.state,
           reason_code = excluded.reason_code,
           notifications_muted = excluded.notifications_muted,
           muted_apps_json = excluded.muted_apps_json,
           last_heartbeat_at = excluded.last_heartbeat_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.environmentId,
        input.userId,
        deskEnabled ? 1 : 0,
        preauthorized ? 1 : 0,
        helperVersion,
        protocolVersion,
        displaysJson,
        windowsJson,
        permScreen ? 1 : 0,
        permAccessibility ? 1 : 0,
        state,
        reasonCode,
        notificationsMuted ? 1 : 0,
        mutedAppsJson,
        lastHeartbeatAt,
        createdAt,
        now,
      );
    return this.getHost(input.environmentId, input.userId)!;
  }

  replaceAgentWindows(
    environmentId: string,
    userId: string,
    windows: ReadonlyArray<{
      readonly windowId: string;
      readonly appId: DeskAgentAppId;
      readonly appName: string;
      readonly windowTitle: string;
      readonly state: DeskAgentTaskState;
      readonly confidence: DeskSignalConfidence;
      readonly reason: string | null;
      readonly isMinimized: boolean;
      readonly updatedAt: number;
    }>,
  ): ReadonlyArray<{
    readonly window: DeskAgentWindowRow;
    readonly previousState: DeskAgentTaskState | null;
  }> {
    const existingRows = this.listAgentWindows(environmentId, userId);
    const prevByWindowId = new Map(existingRows.map((w) => [w.windowId, w]));
    const transitions: Array<{
      readonly window: DeskAgentWindowRow;
      readonly previousState: DeskAgentTaskState | null;
    }> = [];

    const db = this.connectDb.db;
    db.prepare("DELETE FROM desk_agent_windows WHERE environment_id = ? AND user_id = ?").run(
      environmentId,
      userId,
    );
    const insertStmt = db.prepare(
      `INSERT INTO desk_agent_windows (
         environment_id, user_id, window_id, app_id, app_name,
         window_title, state, confidence, reason, is_minimized, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const w of windows) {
      insertStmt.run(
        environmentId,
        userId,
        w.windowId,
        w.appId,
        w.appName,
        w.windowTitle,
        w.state,
        w.confidence,
        w.reason,
        w.isMinimized ? 1 : 0,
        w.updatedAt,
      );
      transitions.push({
        window: {
          environmentId,
          userId,
          ...w,
        },
        previousState: prevByWindowId.get(w.windowId)?.state ?? null,
      });
    }
    return transitions;
  }

  listAgentWindows(environmentId: string, userId: string): ReadonlyArray<DeskAgentWindowRow> {
    const rows = this.connectDb.db
      .prepare(
        "SELECT * FROM desk_agent_windows WHERE environment_id = ? AND user_id = ? ORDER BY updated_at DESC",
      )
      .all(environmentId, userId) as Array<Record<string, unknown>>;
    return rows.map(mapWindowRow);
  }

  /** Lists non-muted desk AI windows across enabled hosts owned by the given user. */
  listAgentWindowsForUser(userId: string): ReadonlyArray<
    DeskAgentWindowRow & {
      readonly hostLabel: string;
    }
  > {
    const rows = this.connectDb.db
      .prepare(
        `SELECT w.*, h.muted_apps_json, COALESCE(e.label, w.environment_id) AS host_label
         FROM desk_agent_windows w
         INNER JOIN desk_hosts h
           ON h.environment_id = w.environment_id AND h.user_id = w.user_id
         LEFT JOIN environments e
           ON e.environment_id = w.environment_id AND e.user_id = w.user_id
         WHERE w.user_id = ? AND h.desk_enabled = 1 AND h.notifications_muted = 0
         ORDER BY w.updated_at DESC`,
      )
      .all(userId) as Array<Record<string, unknown>>;

    const out: Array<DeskAgentWindowRow & { readonly hostLabel: string }> = [];
    for (const row of rows) {
      let mutedApps: ReadonlyArray<string> = [];
      try {
        const parsed: unknown = JSON.parse(String(row.muted_apps_json ?? "[]"));
        if (Array.isArray(parsed)) {
          mutedApps = parsed.filter((item): item is string => typeof item === "string");
        }
      } catch {
        mutedApps = [];
      }
      const mapped = mapWindowRow(row);
      if (mutedApps.includes(mapped.appId)) continue;
      out.push({
        ...mapped,
        hostLabel: String(row.host_label ?? mapped.environmentId),
      });
    }
    return out;
  }

  countActiveSessionsForDevice(environmentId: string, userId: string): number {
    const row = this.connectDb.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM desk_sessions
         WHERE environment_id = ? AND user_id = ? AND state IN ${ACTIVE_SESSION_STATES_SQL}`,
      )
      .get(environmentId, userId) as { cnt: number };
    return Number(row.cnt);
  }

  countActiveSessionsForUser(userId: string): number {
    const row = this.connectDb.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM desk_sessions
         WHERE user_id = ? AND state IN ${ACTIVE_SESSION_STATES_SQL}`,
      )
      .get(userId) as { cnt: number };
    return Number(row.cnt);
  }

  listActiveSessionsForDevice(
    environmentId: string,
    userId: string,
  ): ReadonlyArray<DeskSessionRow> {
    const rows = this.connectDb.db
      .prepare(
        `SELECT * FROM desk_sessions
         WHERE environment_id = ? AND user_id = ? AND state IN ${ACTIVE_SESSION_STATES_SQL}
         ORDER BY started_at DESC`,
      )
      .all(environmentId, userId) as Array<Record<string, unknown>>;
    return rows.map(mapSessionRow);
  }

  listActiveSessions(): ReadonlyArray<DeskSessionRow> {
    const rows = this.connectDb.db
      .prepare(
        `SELECT * FROM desk_sessions
         WHERE state IN ${ACTIVE_SESSION_STATES_SQL}
         ORDER BY started_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapSessionRow);
  }

  listRecentSessions(limit = 50): ReadonlyArray<DeskSessionRow> {
    const rows = this.connectDb.db
      .prepare("SELECT * FROM desk_sessions ORDER BY started_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
    return rows.map(mapSessionRow);
  }

  createSession(input: {
    readonly sessionId: string;
    readonly userId: string;
    readonly environmentId: string;
    readonly viewerKind: DeskViewerKind;
    readonly viewerLabel: string | null;
    readonly sourceIp: string | null;
    readonly policy: "confirm" | "preauthorized";
    readonly state: DeskSessionState;
    readonly targetWindowId: string | null;
    readonly startedAt: number;
    readonly approvedAt: number | null;
    readonly expiresAt: number;
  }): DeskSessionRow {
    this.connectDb.db
      .prepare(
        `INSERT INTO desk_sessions (
           session_id, user_id, environment_id, viewer_kind, viewer_label,
           source_ip, state, policy, connection_type, target_window_id,
           started_at, approved_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId,
        input.userId,
        input.environmentId,
        input.viewerKind,
        input.viewerLabel,
        input.sourceIp,
        input.state,
        input.policy,
        input.targetWindowId,
        input.startedAt,
        input.approvedAt,
        input.expiresAt,
      );
    return this.getSession(input.sessionId)!;
  }

  getSession(sessionId: string): DeskSessionRow | null {
    const row = this.connectDb.db
      .prepare("SELECT * FROM desk_sessions WHERE session_id = ? LIMIT 1")
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? mapSessionRow(row) : null;
  }

  updateSessionState(
    sessionId: string,
    patch: {
      readonly state: DeskSessionState;
      readonly approvedAt?: number | null;
      readonly endedAt?: number | null;
      readonly endReason?: string | null;
      readonly connectionType?: DeskConnectionType;
      readonly bytesUp?: number;
      readonly bytesDown?: number;
    },
  ): DeskSessionRow | null {
    const existing = this.getSession(sessionId);
    if (!existing) return null;
    const endedAt = patch.endedAt !== undefined ? patch.endedAt : existing.endedAt;
    const durationSec =
      endedAt !== null
        ? Math.max(0, Math.floor((endedAt - existing.startedAt) / 1_000))
        : existing.durationSec;
    this.connectDb.db
      .prepare(
        `UPDATE desk_sessions SET
           state = ?,
           approved_at = ?,
           ended_at = ?,
           duration_sec = ?,
           end_reason = ?,
           connection_type = ?,
           bytes_up = ?,
           bytes_down = ?
         WHERE session_id = ?`,
      )
      .run(
        patch.state,
        patch.approvedAt !== undefined ? patch.approvedAt : existing.approvedAt,
        endedAt,
        durationSec,
        patch.endReason !== undefined ? patch.endReason : existing.endReason,
        patch.connectionType ?? existing.connectionType,
        patch.bytesUp ?? existing.bytesUp,
        patch.bytesDown ?? existing.bytesDown,
        sessionId,
      );
    return this.getSession(sessionId);
  }

  // Append-only audit trail: no update or delete methods are exposed.
  appendAudit(input: {
    readonly userId: string | null;
    readonly environmentId: string | null;
    readonly sessionId: string | null;
    readonly event: string;
    readonly sourceIp: string | null;
    readonly detail?: Record<string, unknown>;
    readonly ts?: number;
  }): void {
    const detailJson = input.detail ? JSON.stringify(input.detail) : null;
    this.connectDb.db
      .prepare(
        `INSERT INTO desk_audit (ts, user_id, environment_id, session_id, event, source_ip, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ts ?? Date.now(),
        input.userId,
        input.environmentId,
        input.sessionId,
        input.event,
        input.sourceIp,
        detailJson,
      );
  }

  queryAudit(input: {
    readonly userId?: string;
    readonly environmentId?: string;
    readonly sessionId?: string;
    readonly fromTs?: number;
    readonly toTs?: number;
    readonly limit?: number;
  }): ReadonlyArray<DeskAuditRow> {
    const clauses: Array<string> = [];
    const params: Array<string | number> = [];
    if (input.userId) {
      clauses.push("user_id = ?");
      params.push(input.userId);
    }
    if (input.environmentId) {
      clauses.push("environment_id = ?");
      params.push(input.environmentId);
    }
    if (input.sessionId) {
      clauses.push("session_id = ?");
      params.push(input.sessionId);
    }
    if (input.fromTs !== undefined) {
      clauses.push("ts >= ?");
      params.push(input.fromTs);
    }
    if (input.toTs !== undefined) {
      clauses.push("ts <= ?");
      params.push(input.toTs);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, input.limit ?? 100));
    params.push(limit);
    const rows = this.connectDb.db
      .prepare(`SELECT * FROM desk_audit ${where} ORDER BY ts DESC, id DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(mapAuditRow);
  }
}
