import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { loadConnectConfig } from "../src/config.ts";
import { sha256Base64Url } from "../src/crypto.ts";
import { buildTurnRestCredential, issueTurnCredentials } from "../src/desk/turn.ts";
import { DeskStore } from "../src/desk/store.ts";
import { buildMergedAgentActivityAggregate } from "../src/pushDispatcher.ts";
import { startConnectServer, type ConnectServerInstance } from "../src/server.ts";
import { createWebSocketFrameDecoder, encodeWebSocketFrame } from "../src/tunnelProtocol.ts";

function randomAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = NodeNet.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as NodeNet.AddressInfo;
      srv.close(() => resolve(addr.port));
    });
  });
}

async function createTestServer(overrides: Record<string, string> = {}): Promise<{
  readonly instance: ConnectServerInstance;
  readonly tmpDir: string;
}> {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lunacode-desk-test-"));
  const port = await randomAvailablePort();
  const config = loadConnectConfig({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: tmpDir,
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    ALLOW_REGISTRATION: "true",
    ADMIN_EMAIL: "admin@example.com",
    ADMIN_PASSWORD: "admin-password-123",
    DESK_TURN_URLS:
      "stun:turn.example.com:3478,turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp",
    DESK_TURN_SECRET: "super-secret-turn-key",
    DESK_TURN_REALM: "turn.example.com",
    ...overrides,
  });
  const instance = await startConnectServer(config);
  return { instance, tmpDir };
}

async function apiJson(
  baseUrl: string,
  path: string,
  init: RequestInit = {},
): Promise<{ readonly status: number; readonly data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, init);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function loginAndRegister(
  baseUrl: string,
  email: string,
  password: string,
): Promise<{ readonly token: string; readonly userId: string }> {
  await apiJson(baseUrl, "/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, displayName: email.split("@")[0] }),
  });
  const login = await apiJson(baseUrl, "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  NodeAssert.equal(login.status, 200);
  const token = String(login.data.accessToken ?? login.data.sessionToken ?? "");
  NodeAssert.ok(token.length > 0, "Expected login token");
  const user = login.data.user as { id: string };
  return { token, userId: user.id };
}

function seedEnvironment(
  instance: ConnectServerInstance,
  userId: string,
  envId: string,
  label: string,
): void {
  const now = "2026-01-01T00:00:00.000Z";
  instance.db.db
    .prepare(
      `INSERT INTO environments (
         environment_id, user_id, label, environment_public_key, environment_credential_hash,
         provider_kind, http_base_url, ws_base_url, linked_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'manual', 'http://127.0.0.1:3773', 'ws://127.0.0.1:3773', ?, ?)`,
    )
    .run(envId, userId, label, `pk-${envId}`, sha256Base64Url(`cred-${envId}`), now, now);
}

interface TestWsClient {
  readonly sendJson: (obj: unknown) => void;
  readonly nextMessage: (timeoutMs?: number) => Promise<Record<string, unknown>>;
  readonly waitClose: (timeoutMs?: number) => Promise<number | null>;
  readonly close: () => void;
}

function connectSignalWs(input: {
  readonly port: number;
  readonly token: string;
  readonly sessionId: string;
}): Promise<{ readonly statusCode: number; readonly client?: TestWsClient }> {
  return new Promise((resolve) => {
    const key = NodeCrypto.randomBytes(16).toString("base64");
    const req = NodeHttp.request({
      host: "127.0.0.1",
      port: input.port,
      path: `/_desk/signal?session_id=${encodeURIComponent(input.sessionId)}&token=${encodeURIComponent(input.token)}`,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
      },
    });
    req.once("response", (res) => {
      resolve({ statusCode: res.statusCode ?? 0 });
    });
    req.once("upgrade", (_res, socket, head) => {
      const queue: Array<Record<string, unknown>> = [];
      const waiters: Array<(msg: Record<string, unknown>) => void> = [];
      let closeCode: number | null = null;
      let closed = false;
      const closeWaiters: Array<(code: number | null) => void> = [];

      const decoder = createWebSocketFrameDecoder((frame) => {
        if (frame.opcode === 0x08) {
          closeCode = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : null;
          closed = true;
          for (const w of closeWaiters.splice(0)) w(closeCode);
          return;
        }
        if (frame.opcode === 0x01) {
          const parsed = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
          const waiter = waiters.shift();
          if (waiter) waiter(parsed);
          else queue.push(parsed);
        }
      });

      socket.on("data", (chunk: Buffer) => decoder(chunk));
      socket.on("close", () => {
        closed = true;
        for (const w of closeWaiters.splice(0)) w(closeCode);
      });
      if (head.length > 0) decoder(head);

      resolve({
        statusCode: 101,
        client: {
          sendJson(obj) {
            socket.write(
              encodeWebSocketFrame({
                opcode: 0x01,
                payload: Buffer.from(JSON.stringify(obj), "utf8"),
                mask: true,
              }),
            );
          },
          nextMessage(timeoutMs = 2_000) {
            const existing = queue.shift();
            if (existing) return Promise.resolve(existing);
            return new Promise((resMsg, rejMsg) => {
              // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Bounds real loopback WebSocket message wait.
              const t = setTimeout(() => rejMsg(new Error("WS message timeout")), timeoutMs);
              waiters.push((m) => {
                clearTimeout(t);
                resMsg(m);
              });
            });
          },
          waitClose(timeoutMs = 2_000) {
            if (closed) return Promise.resolve(closeCode);
            return new Promise((resClose) => {
              // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Bounds real loopback WebSocket close wait.
              const t = setTimeout(() => resClose(closeCode), timeoutMs);
              closeWaiters.push((c) => {
                clearTimeout(t);
                resClose(c);
              });
            });
          },
          close() {
            try {
              socket.write(
                encodeWebSocketFrame({
                  opcode: 0x08,
                  payload: Buffer.alloc(0),
                  mask: true,
                }),
              );
            } catch {
              // ignore already closed socket
            }
            socket.end();
            socket.destroy();
          },
        },
      });
    });
    req.end();
  });
}

NodeTest.test("desk TURN REST credentials use HMAC-SHA1 and cap TTL at 3600s", () => {
  const nowMs = 1_700_000_000_000;
  const creds = issueTurnCredentials({
    turn: {
      urls: ["stun:turn.example.com:3478", "turns:turn.example.com:443?transport=tcp"],
      secret: "test-secret",
      realm: "turn.example.com",
    },
    sessionId: "sid-123",
    role: "viewer",
    sessionExpiresAtMs: nowMs + 10_000 * 1_000,
    nowMs,
  });
  NodeAssert.equal(creds.relayConfigured, true);
  NodeAssert.equal(creds.ttlSec, 3_600);
  const turnServer = creds.iceServers.find((s) => s.username && s.credential);
  NodeAssert.ok(turnServer);
  NodeAssert.equal(
    turnServer.credential,
    buildTurnRestCredential("test-secret", turnServer.username!),
  );
  NodeAssert.ok(turnServer.username!.endsWith(":sid-123:viewer"));
});

NodeTest.test(
  "desk full policy, device controls, signaling, privacy, and authorization flow",
  async () => {
    const { instance, tmpDir } = await createTestServer();
    try {
      const adminLogin = await apiJson(instance.origin, "/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", password: "admin-password-123" }),
      });
      const adminToken = String(adminLogin.data.accessToken ?? adminLogin.data.sessionToken);
      const alice = await loginAndRegister(
        instance.origin,
        "alice@example.com",
        "alice-password-1",
      );
      const bob = await loginAndRegister(instance.origin, "bob@example.com", "bob-password-123");
      seedEnvironment(instance, alice.userId, "env-mac-1", "Taiwan Mac");
      seedEnvironment(instance, bob.userId, "env-bob-1", "Bob Mac");

      const authHeaders = (token: string) => ({
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      });

      // 1. Device enable requires local confirmation
      const enableBad = await apiJson(instance.origin, "/api/desk/devices/env-mac-1/enable", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ localConfirmed: false }),
      });
      NodeAssert.equal(enableBad.status, 400);

      const enableOk = await apiJson(instance.origin, "/api/desk/devices/env-mac-1/enable", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ localConfirmed: true, helperVersion: "0.1.0" }),
      });
      NodeAssert.equal(enableOk.status, 200);

      // 2. Global switch defaults to false => session rejected
      const disabledSession = await apiJson(instance.origin, "/api/desk/sessions", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ environmentId: "env-mac-1", viewerKind: "web" }),
      });
      NodeAssert.equal(disabledSession.status, 403);
      NodeAssert.equal(disabledSession.data.error, "desk_disabled");

      // Admin enables global switch
      const patchPolicy = await apiJson(instance.origin, "/api/admin/desk/policy", {
        method: "PATCH",
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          globalEnabled: true,
          maxSessionsPerDevice: 1,
          maxSessionsPerUser: 2,
          confirmTimeoutSec: 10,
        }),
      });
      NodeAssert.equal(patchPolicy.status, 200);

      // 3. Cross-user authorization blocked
      const bobReadAlice = await apiJson(instance.origin, "/api/desk/devices/env-mac-1/enable", {
        method: "POST",
        headers: authHeaders(bob.token),
        body: JSON.stringify({ localConfirmed: true }),
      });
      NodeAssert.equal(bobReadAlice.status, 404);

      // 4. Confirm flow + quota check
      const pendingRes = await apiJson(instance.origin, "/api/desk/sessions", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ environmentId: "env-mac-1", viewerKind: "web" }),
      });
      NodeAssert.equal(pendingRes.status, 201);
      const s1 = pendingRes.data.session as { sessionId: string; state: string };
      NodeAssert.equal(s1.state, "pending");
      NodeAssert.equal(pendingRes.data.turnCredentials, null);

      // Second concurrent session hits device quota
      const quotaRes = await apiJson(instance.origin, "/api/desk/sessions", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ environmentId: "env-mac-1", viewerKind: "mobile" }),
      });
      NodeAssert.equal(quotaRes.status, 429);

      // Bob cannot view or approve Alice's session
      const bobSessionGet = await apiJson(instance.origin, `/api/desk/sessions/${s1.sessionId}`, {
        headers: authHeaders(bob.token),
      });
      NodeAssert.equal(bobSessionGet.status, 404);

      // Approve session => issues TURN credentials
      const approveRes = await apiJson(
        instance.origin,
        `/api/desk/sessions/${s1.sessionId}/approve`,
        {
          method: "POST",
          headers: authHeaders(alice.token),
          body: JSON.stringify({}),
        },
      );
      NodeAssert.equal(approveRes.status, 200);
      const turnCreds = approveRes.data.turnCredentials as { relayConfigured: boolean };
      NodeAssert.equal(turnCreds.relayConfigured, true);

      // 5. Signaling WS forwarding, SDP validation, and cross-room rejection
      const hostToken = String(pendingRes.data.hostSignalToken);
      const viewerToken = String(pendingRes.data.viewerSignalToken);

      const mismatch = await connectSignalWs({
        port: instance.port,
        token: viewerToken,
        sessionId: "wrong-session",
      });
      NodeAssert.equal(mismatch.statusCode, 403);

      const hostWs = await connectSignalWs({
        port: instance.port,
        token: hostToken,
        sessionId: s1.sessionId,
      });
      const viewerWs = await connectSignalWs({
        port: instance.port,
        token: viewerToken,
        sessionId: s1.sessionId,
      });
      NodeAssert.equal(hostWs.statusCode, 101);
      NodeAssert.equal(viewerWs.statusCode, 101);

      const validSdp =
        "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
      viewerWs.client!.sendJson({
        v: "desk/1",
        type: "sdp.offer",
        session_id: s1.sessionId,
        seq: 1,
        ts: 1_700_000_000_001,
        payload: { sdp: validSdp },
      });
      const receivedOffer = await hostWs.client!.nextMessage();
      NodeAssert.equal(receivedOffer.type, "sdp.offer");

      // Non-monotonic seq rejected
      viewerWs.client!.sendJson({
        v: "desk/1",
        type: "ice.candidate",
        session_id: s1.sessionId,
        seq: 1,
        ts: 1_700_000_000_002,
        payload: { candidate: "candidate:1" },
      });
      const closeCodeSeq = await viewerWs.client!.waitClose();
      NodeAssert.equal(closeCodeSeq, 1008);

      // Bad SDP rejected
      const viewerWs2 = await connectSignalWs({
        port: instance.port,
        token: viewerToken,
        sessionId: s1.sessionId,
      });
      viewerWs2.client!.sendJson({
        v: "desk/1",
        type: "sdp.offer",
        session_id: s1.sessionId,
        seq: 0,
        ts: 1_700_000_000_003,
        payload: { sdp: "v=0\r\nm=message 9 TCP/MSRP *\r\n" },
      });
      const closeCodeSdp = await viewerWs2.client!.waitClose();
      NodeAssert.equal(closeCodeSdp, 1008);

      // 6. Agent window heartbeat + title redaction + content-free audit
      const hb1 = await apiJson(instance.origin, "/api/desk/devices/env-mac-1/heartbeat", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({
          state: "live",
          permScreen: true,
          permAccessibility: true,
          windows: [
            {
              windowId: "w-101",
              appId: "antigravity",
              appName: "Antigravity",
              windowTitle: "SecretRepo - Refactor",
              state: "awaiting-approval",
              confidence: "strong",
              reason: "检测到审批按钮",
            },
          ],
        }),
      });
      NodeAssert.equal(hb1.status, 200);
      const hbSessions = hb1.data.activeSessions as Array<{
        sessionId: string;
        state: string;
        hostSignalToken: string;
        turnCredentials: { relayConfigured: boolean } | null;
      }>;
      NodeAssert.equal(hbSessions.length, 1);
      NodeAssert.equal(hbSessions[0]!.sessionId, s1.sessionId);
      NodeAssert.ok(hbSessions[0]!.hostSignalToken.length > 20);
      NodeAssert.equal(hbSessions[0]!.turnCredentials?.relayConfigured, true);

      // Turn off title reporting in admin
      await apiJson(instance.origin, "/api/admin/desk/policy", {
        method: "PATCH",
        headers: authHeaders(adminToken),
        body: JSON.stringify({ reportWindowTitles: false }),
      });
      const devicesAfter = await apiJson(instance.origin, "/api/desk/devices", {
        headers: authHeaders(alice.token),
      });
      const mac = (
        devicesAfter.data.devices as Array<{ windows: Array<{ windowTitle: string }> }>
      )[0]!;
      NodeAssert.equal(mac.windows[0]!.windowTitle, "");

      // Content-free agent audit strips any extra prompt text
      await apiJson(instance.origin, `/api/desk/sessions/${s1.sessionId}/agent-audit`, {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({
          event: "agent.injected",
          appId: "antigravity",
          injectionKind: "text",
          charCount: 42,
          text: "TOP_SECRET_PROMPT_NEVER_STORE",
          sentEnter: false,
        }),
      });

      // 7. Revoke closes active session & audit contains zero secrets/credentials/content
      const revokeRes = await apiJson(instance.origin, "/api/desk/devices/env-mac-1/revoke", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({}),
      });
      NodeAssert.equal(revokeRes.status, 200);
      NodeAssert.equal(revokeRes.data.closedSessions, 1);
      hostWs.client!.close();

      const auditRes = await apiJson(instance.origin, "/api/desk/audit", {
        headers: authHeaders(alice.token),
      });
      const serializedAudit = JSON.stringify(auditRes.data);
      NodeAssert.ok(!serializedAudit.includes("TOP_SECRET_PROMPT_NEVER_STORE"));
      NodeAssert.ok(!serializedAudit.includes("super-secret-turn-key"));
      const events = new Set(
        (auditRes.data.entries as Array<{ event: string }>).map((e) => e.event),
      );
      NodeAssert.ok(events.has("device.enabled"));
      NodeAssert.ok(events.has("session.requested"));
      NodeAssert.ok(events.has("session.approved"));
      NodeAssert.ok(events.has("turn.issued"));
      NodeAssert.ok(events.has("agent.state_changed"));
      NodeAssert.ok(events.has("agent.injected"));
      NodeAssert.ok(events.has("device.revoked"));
    } finally {
      await instance.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "merged Live Activity includes non-muted desk AI windows and respects title redaction",
  async () => {
    const { instance, tmpDir } = await createTestServer();
    try {
      const alice = await loginAndRegister(
        instance.origin,
        "live@example.com",
        "live-password-123",
      );
      seedEnvironment(instance, alice.userId, "env-live-1", "Office Mac");
      const deskStore = new DeskStore(instance.db);
      deskStore.upsertHost({
        environmentId: "env-live-1",
        userId: alice.userId,
        deskEnabled: true,
        notificationsMuted: false,
        state: "idle",
      });
      // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Live aggregate filters windows within the last 24h.
      const now = Date.now();
      deskStore.replaceAgentWindows("env-live-1", alice.userId, [
        {
          windowId: "w-101",
          appId: "antigravity",
          appName: "Antigravity",
          windowTitle: "PrivateRepo - Deploy",
          state: "awaiting-approval",
          confidence: "strong",
          reason: "检测到审批按钮",
          isMinimized: false,
          updatedAt: now,
        },
        {
          windowId: "w-idle",
          appId: "terminal",
          appName: "终端",
          windowTitle: "zsh",
          state: "idle-unknown",
          confidence: "weak",
          reason: null,
          isMinimized: false,
          updatedAt: now,
        },
      ]);

      const withTitles = buildMergedAgentActivityAggregate({
        activities: [],
        deskWindows: deskStore.listAgentWindowsForUser(alice.userId),
        reportWindowTitles: true,
      });
      NodeAssert.ok(withTitles);
      NodeAssert.equal(withTitles.activities.length, 1);
      NodeAssert.equal(withTitles.activities[0]!.phase, "waiting_for_approval");
      NodeAssert.equal(withTitles.activities[0]!.deepLink, "/desk?env=env-live-1&window=w-101");
      NodeAssert.ok(withTitles.activities[0]!.threadTitle.includes("PrivateRepo - Deploy"));

      const redacted = buildMergedAgentActivityAggregate({
        activities: [],
        deskWindows: deskStore.listAgentWindowsForUser(alice.userId),
        reportWindowTitles: false,
      });
      NodeAssert.ok(redacted);
      NodeAssert.equal(redacted.activities[0]!.threadTitle, "Antigravity");

      // Muted host excludes its windows from Live Activity aggregate
      deskStore.upsertHost({
        environmentId: "env-live-1",
        userId: alice.userId,
        notificationsMuted: true,
      });
      NodeAssert.equal(deskStore.listAgentWindowsForUser(alice.userId).length, 0);
    } finally {
      await instance.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "desk signaling buffers viewer offer/candidates before host joins and reaps disconnected stale sessions",
  async () => {
    const { instance, tmpDir } = await createTestServer();
    try {
      const adminLogin = await apiJson(instance.origin, "/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", password: "admin-password-123" }),
      });
      const adminToken = String(adminLogin.data.accessToken ?? adminLogin.data.sessionToken);
      const alice = await loginAndRegister(
        instance.origin,
        "race@example.com",
        "race-password-123",
      );
      seedEnvironment(instance, alice.userId, "env-race-1", "Race Mac");

      const authHeaders = (token: string) => ({
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      });

      await apiJson(instance.origin, "/api/admin/desk/policy", {
        method: "PATCH",
        headers: authHeaders(adminToken),
        body: JSON.stringify({ globalEnabled: true, maxSessionsPerDevice: 1 }),
      });
      await apiJson(instance.origin, "/api/desk/devices/env-race-1/enable", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ localConfirmed: true, helperVersion: "0.1.0" }),
      });
      await apiJson(instance.origin, "/api/desk/devices/env-race-1/preauthorize", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ enabled: true, confirmed: true }),
      });

      const created1 = await apiJson(instance.origin, "/api/desk/sessions", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ environmentId: "env-race-1", viewerKind: "mobile" }),
      });
      NodeAssert.equal(created1.status, 201);
      const s1 = created1.data.session as { sessionId: string; state: string };
      NodeAssert.equal(s1.state, "approved");

      const viewerWs = await connectSignalWs({
        port: instance.port,
        token: String(created1.data.viewerSignalToken),
        sessionId: s1.sessionId,
      });
      NodeAssert.equal(viewerWs.statusCode, 101);

      const validSdp =
        "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
      viewerWs.client!.sendJson({
        v: "desk/1",
        type: "sdp.offer",
        session_id: s1.sessionId,
        seq: 1,
        ts: 1_700_000_000_001,
        payload: { sdp: validSdp },
      });
      viewerWs.client!.sendJson({
        v: "desk/1",
        type: "ice.candidate",
        session_id: s1.sessionId,
        seq: 2,
        ts: 1_700_000_000_002,
        payload: { candidate: "candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host" },
      });

      // Host joins later (simulating 3s heartbeat polling lag) and must receive both queued envelopes.
      const hostWs = await connectSignalWs({
        port: instance.port,
        token: String(created1.data.hostSignalToken),
        sessionId: s1.sessionId,
      });
      NodeAssert.equal(hostWs.statusCode, 101);
      const msg1 = await hostWs.client!.nextMessage();
      const msg2 = await hostWs.client!.nextMessage();
      NodeAssert.equal(msg1.type, "sdp.offer");
      NodeAssert.equal(msg2.type, "ice.candidate");

      // Disconnect both peers without calling /close; reconnecting must reap the orphaned session instead of 429.
      viewerWs.client!.close();
      hostWs.client!.close();
      await Promise.all([viewerWs.client!.waitClose(), hostWs.client!.waitClose()]);

      const created2 = await apiJson(instance.origin, "/api/desk/sessions", {
        method: "POST",
        headers: authHeaders(alice.token),
        body: JSON.stringify({ environmentId: "env-race-1", viewerKind: "mobile" }),
      });
      NodeAssert.equal(created2.status, 201);
      const s2 = created2.data.session as { sessionId: string };
      NodeAssert.notEqual(s2.sessionId, s1.sessionId);

      const oldSession = instance.db.db
        .prepare("SELECT state, end_reason FROM desk_sessions WHERE session_id = ?")
        .get(s1.sessionId) as { state: string; end_reason: string } | undefined;
      NodeAssert.equal(oldSession?.state, "closed");
      NodeAssert.equal(oldSession?.end_reason, "superseded_stale_session");
    } finally {
      await instance.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);
