import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";

import { type MintKeyPair, signEdDsaJwt, verifyEdDsaJwt } from "../crypto.ts";
import {
  computeWebSocketAccept,
  createWebSocketFrameDecoder,
  encodeWebSocketFrame,
} from "../tunnelProtocol.ts";
import {
  DESK_LIMITS,
  DESK_PROTOCOL_VERSION,
  type DeskConnectionType,
  type DeskSignalingEnvelope,
  isValidDeskEnvelope,
  VALID_CONNECTION_TYPES,
  validateDeskSdpWhitelist,
} from "./protocol.ts";
import type { DeskStore } from "./store.ts";

const DESK_SIGNAL_TYP = "luna-desk-signal+jwt";

export type DeskPeerRole = "host" | "viewer";

interface RoomPeer {
  readonly role: DeskPeerRole;
  readonly socket: NodeStream.Duplex;
  lastSeq: number;
  closed: boolean;
}

interface DeskRoom {
  readonly sessionId: string;
  host: RoomPeer | null;
  viewer: RoomPeer | null;
  pendingForHost: Array<DeskSignalingEnvelope>;
  pendingForViewer: Array<DeskSignalingEnvelope>;
  emptyCleanupTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_PENDING_SIGNAL_QUEUE = 128;
const EMPTY_ROOM_CLEANUP_DELAY_MS = 20_000;

export class DeskSignalingHub {
  private readonly store: DeskStore;
  private readonly mintKeys: MintKeyPair;
  private readonly issuer: string;
  private readonly rooms = new Map<string, DeskRoom>();
  private readonly confirmTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(input: {
    readonly store: DeskStore;
    readonly mintKeys: MintKeyPair;
    readonly issuer: string;
  }) {
    this.store = input.store;
    this.mintKeys = input.mintKeys;
    this.issuer = input.issuer.replace(/\/+$/u, "");
  }

  mintSignalToken(input: {
    readonly sessionId: string;
    readonly userId: string;
    readonly environmentId: string;
    readonly role: DeskPeerRole;
    readonly ttlSec?: number;
  }): string {
    const nowSec = Math.floor(Date.now() / 1_000);
    const ttl = Math.max(
      60,
      Math.min(DESK_LIMITS.defaultMaxSessionDurationSec, input.ttlSec ?? 3_600),
    );
    return signEdDsaJwt({
      typ: DESK_SIGNAL_TYP,
      privateKeyPem: this.mintKeys.privateKeyPem,
      kid: this.mintKeys.kid,
      payload: {
        iss: this.issuer,
        aud: "lunacode-desk-signal",
        sub: input.userId,
        iat: nowSec,
        exp: nowSec + ttl,
        sid: input.sessionId,
        env: input.environmentId,
        role: input.role,
      },
    });
  }

  verifySignalToken(token: string): {
    readonly sessionId: string;
    readonly userId: string;
    readonly environmentId: string;
    readonly role: DeskPeerRole;
  } | null {
    const verified = verifyEdDsaJwt({
      token,
      publicKeyPem: this.mintKeys.publicKeyPem,
      expectedTyp: DESK_SIGNAL_TYP,
      expectedIssuer: this.issuer,
      expectedAudience: "lunacode-desk-signal",
    });
    if (!verified.ok) return null;
    const p = verified.claims;
    if (
      typeof p.sub !== "string" ||
      typeof p.sid !== "string" ||
      typeof p.env !== "string" ||
      (p.role !== "host" && p.role !== "viewer")
    ) {
      return null;
    }
    return {
      userId: p.sub,
      sessionId: p.sid,
      environmentId: p.env,
      role: p.role,
    };
  }

  scheduleConfirmTimeout(sessionId: string, timeoutSec: number): void {
    this.clearConfirmTimeout(sessionId);
    const timer = setTimeout(
      () => {
        this.confirmTimers.delete(sessionId);
        const session = this.store.getSession(sessionId);
        if (!session || session.state !== "pending") return;
        const now = Date.now();
        this.store.updateSessionState(sessionId, {
          state: "expired",
          endedAt: now,
          endReason: "confirm_timeout",
        });
        this.store.appendAudit({
          userId: session.userId,
          environmentId: session.environmentId,
          sessionId,
          event: "session.expired",
          sourceIp: session.sourceIp,
          detail: { reason: "confirm_timeout" },
        });
        this.broadcastSystemEnvelope(sessionId, "session.expired", { reason: "confirm_timeout" });
        this.closeRoom(sessionId, 1000, "Session confirmation expired");
      },
      Math.max(100, timeoutSec * 1_000),
    );
    timer.unref?.();
    this.confirmTimers.set(sessionId, timer);
  }

  clearConfirmTimeout(sessionId: string): void {
    const timer = this.confirmTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.confirmTimers.delete(sessionId);
    }
  }

  broadcastSystemEnvelope(
    sessionId: string,
    type: DeskSignalingEnvelope["type"],
    payload: Record<string, unknown>,
  ): void {
    const room = this.rooms.get(sessionId);
    if (!room) return;
    const envelope: DeskSignalingEnvelope = {
      v: DESK_PROTOCOL_VERSION,
      type,
      session_id: sessionId,
      seq: 0,
      ts: Date.now(),
      payload,
    };
    if (room.host && !room.host.closed) {
      this.sendJsonFrame(room.host.socket, envelope);
    }
    if (room.viewer && !room.viewer.closed) {
      this.sendJsonFrame(room.viewer.socket, envelope);
    }
  }

  closeSession(sessionId: string, reason = "closed"): void {
    this.clearConfirmTimeout(sessionId);
    this.broadcastSystemEnvelope(sessionId, "session.close", { reason });
    this.closeRoom(sessionId, 1000, reason);
  }

  hasConnectedPeer(sessionId: string): boolean {
    const room = this.rooms.get(sessionId);
    if (!room) return false;
    return Boolean((room.host && !room.host.closed) || (room.viewer && !room.viewer.closed));
  }

  hasConnectedHost(sessionId: string): boolean {
    const room = this.rooms.get(sessionId);
    return Boolean(room?.host && !room.host.closed);
  }

  closeAll(): void {
    for (const timer of this.confirmTimers.values()) {
      clearTimeout(timer);
    }
    this.confirmTimers.clear();
    for (const sessionId of Array.from(this.rooms.keys())) {
      this.closeRoom(sessionId, 1001, "Server shutting down");
    }
  }

  handleUpgrade(req: NodeHttp.IncomingMessage, socket: NodeStream.Duplex, head: Buffer): void {
    const reqUrl = new URL(req.url ?? "/_desk/signal", "http://localhost");
    const authHeader =
      typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
    const token =
      (authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined) ??
      reqUrl.searchParams.get("token")?.trim();
    const requestedSessionId = reqUrl.searchParams.get("session_id")?.trim();
    const wsKey =
      typeof req.headers["sec-websocket-key"] === "string"
        ? req.headers["sec-websocket-key"]
        : undefined;

    if (!token || !wsKey) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const claims = this.verifySignalToken(token);
    if (!claims || (requestedSessionId && requestedSessionId !== claims.sessionId)) {
      this.store.appendAudit({
        userId: claims?.userId ?? null,
        environmentId: claims?.environmentId ?? null,
        sessionId: requestedSessionId ?? claims?.sessionId ?? null,
        event: "auth.failed",
        sourceIp: req.socket.remoteAddress ?? null,
        detail: { reason: "invalid_signal_token_or_room_mismatch" },
      });
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const session = this.store.getSession(claims.sessionId);
    if (
      !session ||
      session.userId !== claims.userId ||
      session.environmentId !== claims.environmentId ||
      session.state === "closed" ||
      session.state === "rejected" ||
      session.state === "expired"
    ) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = computeWebSocketAccept(wsKey);
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );

    const peer: RoomPeer = {
      role: claims.role,
      socket,
      lastSeq: -1,
      closed: false,
    };

    let room = this.rooms.get(claims.sessionId);
    if (!room) {
      room = {
        sessionId: claims.sessionId,
        host: null,
        viewer: null,
        pendingForHost: [],
        pendingForViewer: [],
        emptyCleanupTimer: null,
      };
      this.rooms.set(claims.sessionId, room);
    }
    if (room.emptyCleanupTimer) {
      clearTimeout(room.emptyCleanupTimer);
      room.emptyCleanupTimer = null;
    }
    const previousPeer = claims.role === "host" ? room.host : room.viewer;
    if (previousPeer && !previousPeer.closed) {
      this.closePeer(previousPeer, 1000, "Replaced by reconnection");
    }
    if (claims.role === "host") {
      room.host = peer;
      const queued = room.pendingForHost.splice(0);
      for (const env of queued) {
        this.sendJsonFrame(socket, env);
      }
    } else {
      room.viewer = peer;
      const queued = room.pendingForViewer.splice(0);
      for (const env of queued) {
        this.sendJsonFrame(socket, env);
      }
    }

    const sourceIp = req.socket.remoteAddress ?? null;
    const decoder = createWebSocketFrameDecoder((frame) => {
      if (peer.closed) return;
      if (frame.opcode === 0x08) {
        this.detachPeer(claims.sessionId, peer);
        return;
      }
      if (frame.opcode === 0x09) {
        this.safeWrite(socket, encodeWebSocketFrame({ opcode: 0x0a, payload: frame.payload }));
        return;
      }
      if (frame.opcode === 0x0a) return;
      if (frame.opcode !== 0x01 && frame.opcode !== 0x02) return;
      if (frame.payload.length > DESK_LIMITS.maxSignalingFrameBytes) {
        this.closePeer(peer, 1009, "Frame too large");
        this.detachPeer(claims.sessionId, peer);
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(frame.payload.toString("utf8"));
      } catch {
        this.closePeer(peer, 1003, "Invalid JSON");
        this.detachPeer(claims.sessionId, peer);
        return;
      }

      if (!isValidDeskEnvelope(parsed)) {
        const version =
          parsed && typeof parsed === "object" && "v" in parsed
            ? String((parsed as { v: unknown }).v)
            : "unknown";
        this.store.appendAudit({
          userId: claims.userId,
          environmentId: claims.environmentId,
          sessionId: claims.sessionId,
          event: "auth.failed",
          sourceIp,
          detail: { reason: "invalid_envelope", version },
        });
        this.closePeer(peer, 1008, `Unsupported desk protocol version: ${version}`);
        this.detachPeer(claims.sessionId, peer);
        return;
      }

      if (parsed.session_id !== claims.sessionId) {
        this.store.appendAudit({
          userId: claims.userId,
          environmentId: claims.environmentId,
          sessionId: claims.sessionId,
          event: "auth.failed",
          sourceIp,
          detail: { reason: "cross_room_message" },
        });
        this.closePeer(peer, 1008, "Cross-room signaling rejected");
        this.detachPeer(claims.sessionId, peer);
        return;
      }

      if (parsed.seq <= peer.lastSeq) {
        this.closePeer(peer, 1008, "Non-monotonic seq");
        this.detachPeer(claims.sessionId, peer);
        return;
      }
      peer.lastSeq = parsed.seq;

      if (parsed.type === "sdp.offer" || parsed.type === "sdp.answer") {
        const sdp = typeof parsed.payload.sdp === "string" ? parsed.payload.sdp : "";
        const check = validateDeskSdpWhitelist(sdp);
        if (!check.ok) {
          this.store.appendAudit({
            userId: claims.userId,
            environmentId: claims.environmentId,
            sessionId: claims.sessionId,
            event: "auth.failed",
            sourceIp,
            detail: { reason: "rejected_sdp", sdpError: check.reason ?? "invalid" },
          });
          this.closePeer(peer, 1008, `Rejected SDP: ${check.reason ?? "invalid"}`);
          this.detachPeer(claims.sessionId, peer);
          return;
        }
      }

      if (parsed.type === "ping") {
        this.sendJsonFrame(socket, {
          v: DESK_PROTOCOL_VERSION,
          type: "pong",
          session_id: claims.sessionId,
          seq: parsed.seq,
          ts: Date.now(),
          payload: {},
        });
        return;
      }

      if (parsed.type === "state.update") {
        this.recordStateUpdate(claims.sessionId, parsed.payload);
      }

      if (parsed.type === "session.close") {
        const reason =
          typeof parsed.payload.reason === "string" ? parsed.payload.reason : "peer_closed";
        this.store.updateSessionState(claims.sessionId, {
          state: "closed",
          endedAt: Date.now(),
          endReason: reason,
        });
        this.store.appendAudit({
          userId: claims.userId,
          environmentId: claims.environmentId,
          sessionId: claims.sessionId,
          event: "session.closed",
          sourceIp,
          detail: { reason, by: claims.role },
        });
        this.closeSession(claims.sessionId, reason);
        return;
      }

      const activeRoom = this.rooms.get(claims.sessionId);
      if (!activeRoom) return;
      const target = claims.role === "host" ? activeRoom.viewer : activeRoom.host;
      if (target && !target.closed) {
        this.sendJsonFrame(target.socket, parsed);
      } else if (
        parsed.type === "sdp.offer" ||
        parsed.type === "sdp.answer" ||
        parsed.type === "ice.candidate" ||
        parsed.type === "ice.restart" ||
        parsed.type === "state.update" ||
        parsed.type === "window.gone"
      ) {
        const queue =
          claims.role === "viewer" ? activeRoom.pendingForHost : activeRoom.pendingForViewer;
        if (parsed.type === "sdp.offer" || parsed.type === "sdp.answer") {
          for (let i = queue.length - 1; i >= 0; i -= 1) {
            if (queue[i]?.type === parsed.type) {
              queue.splice(i, 1);
            }
          }
        }
        queue.push(parsed);
        while (queue.length > MAX_PENDING_SIGNAL_QUEUE) {
          const idx = queue.findIndex((item) => item.type === "ice.candidate");
          if (idx >= 0) queue.splice(idx, 1);
          else queue.shift();
        }
      }
    });

    socket.on("data", (chunk: Buffer) => {
      try {
        decoder(chunk);
      } catch {
        this.closePeer(peer, 1002, "Protocol error");
        this.detachPeer(claims.sessionId, peer);
      }
    });
    socket.on("end", () => {
      this.detachPeer(claims.sessionId, peer);
      socket.destroy();
    });
    socket.on("close", () => this.detachPeer(claims.sessionId, peer));
    socket.on("error", () => this.detachPeer(claims.sessionId, peer));

    if (head.length > 0) {
      try {
        decoder(head);
      } catch {
        this.closePeer(peer, 1002, "Protocol error");
        this.detachPeer(claims.sessionId, peer);
      }
    }
  }

  private recordStateUpdate(sessionId: string, payload: Record<string, unknown>): void {
    const current = this.store.getSession(sessionId);
    if (
      !current ||
      current.state === "closed" ||
      current.state === "rejected" ||
      current.state === "expired"
    ) {
      return;
    }
    const rawConn =
      typeof payload.connectionType === "string" ? payload.connectionType.toLowerCase() : undefined;
    const connectionType: DeskConnectionType | undefined =
      rawConn && VALID_CONNECTION_TYPES.has(rawConn) ? (rawConn as DeskConnectionType) : undefined;
    const bytesUp =
      typeof payload.bytesUp === "number" &&
      Number.isFinite(payload.bytesUp) &&
      payload.bytesUp >= 0
        ? Math.floor(payload.bytesUp)
        : undefined;
    const bytesDown =
      typeof payload.bytesDown === "number" &&
      Number.isFinite(payload.bytesDown) &&
      payload.bytesDown >= 0
        ? Math.floor(payload.bytesDown)
        : undefined;
    const nextState =
      payload.sessionState === "live"
        ? "live"
        : payload.sessionState === "connecting"
          ? "connecting"
          : current.state;

    const transitionedToLive = current.state !== "live" && nextState === "live";
    this.store.updateSessionState(sessionId, {
      state: nextState,
      ...(connectionType ? { connectionType } : {}),
      ...(bytesUp !== undefined ? { bytesUp } : {}),
      ...(bytesDown !== undefined ? { bytesDown } : {}),
    });
    if (transitionedToLive) {
      this.store.appendAudit({
        userId: current.userId,
        environmentId: current.environmentId,
        sessionId,
        event: "session.established",
        sourceIp: current.sourceIp,
        detail: { connectionType: connectionType ?? current.connectionType },
      });
    }
  }

  private sendJsonFrame(socket: NodeStream.Duplex, value: unknown): void {
    const payload = Buffer.from(JSON.stringify(value), "utf8");
    this.safeWrite(socket, encodeWebSocketFrame({ opcode: 0x01, payload }));
  }

  private safeWrite(socket: NodeStream.Duplex, data: Buffer): void {
    if (socket.destroyed || socket.writableEnded) return;
    try {
      socket.write(data);
    } catch {
      // ignore closed socket race
    }
  }

  private closePeer(peer: RoomPeer, code: number, reason: string): void {
    if (peer.closed) return;
    peer.closed = true;
    try {
      const reasonBuf = Buffer.from(reason.slice(0, 120), "utf8");
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this.safeWrite(peer.socket, encodeWebSocketFrame({ opcode: 0x08, payload }));
      peer.socket.end();
      peer.socket.destroy();
    } catch {
      // ignore close errors
    }
  }

  private detachPeer(sessionId: string, peer: RoomPeer): void {
    peer.closed = true;
    const room = this.rooms.get(sessionId);
    if (!room) return;
    if (room.host === peer) room.host = null;
    if (room.viewer === peer) room.viewer = null;
    if (!room.host && !room.viewer) {
      if (room.emptyCleanupTimer) {
        clearTimeout(room.emptyCleanupTimer);
      }
      const timer = setTimeout(() => {
        const currentRoom = this.rooms.get(sessionId);
        if (!currentRoom || currentRoom.host || currentRoom.viewer) return;
        currentRoom.emptyCleanupTimer = null;
        this.rooms.delete(sessionId);
        const session = this.store.getSession(sessionId);
        if (
          session &&
          session.state !== "closed" &&
          session.state !== "rejected" &&
          session.state !== "expired"
        ) {
          this.store.updateSessionState(sessionId, {
            state: "closed",
            endedAt: Date.now(),
            endReason: "idle_disconnected",
          });
          this.store.appendAudit({
            userId: session.userId,
            environmentId: session.environmentId,
            sessionId,
            event: "session.closed",
            sourceIp: session.sourceIp,
            detail: { reason: "idle_disconnected" },
          });
        }
      }, EMPTY_ROOM_CLEANUP_DELAY_MS);
      timer.unref?.();
      room.emptyCleanupTimer = timer;
    }
  }

  private closeRoom(sessionId: string, code: number, reason: string): void {
    const room = this.rooms.get(sessionId);
    if (!room) return;
    if (room.emptyCleanupTimer) {
      clearTimeout(room.emptyCleanupTimer);
      room.emptyCleanupTimer = null;
    }
    this.rooms.delete(sessionId);
    if (room.host) this.closePeer(room.host, code, reason);
    if (room.viewer) this.closePeer(room.viewer, code, reason);
  }
}
