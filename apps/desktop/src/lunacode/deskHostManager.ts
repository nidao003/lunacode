// oxlint-disable-next-line effecttsgo/node-builtin-import -- Manages local desk host socket, config JSON, and LaunchAgent plist.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Probes executable binary and reads/writes LaunchAgent plist.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Atomic JSON config persistence.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pure path helpers shared with unit tests.
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { makeIpcMethod } from "../ipc/DesktopIpc.ts";
import { findWinDeskHelperBinary, WindowsDeskHostController } from "./windowsDeskHost.ts";

export const DESK_LAUNCH_AGENT_LABEL = "com.nidao003.lunacode.deskhost";

const LUNA_DESK_GET_STATUS_CHANNEL = "luna:desk-get-status";
const LUNA_DESK_SET_CONFIG_CHANNEL = "luna:desk-set-config";
const LUNA_DESK_RESTART_CHANNEL = "luna:desk-restart";
const LUNA_DESK_RESPOND_CONSENT_CHANNEL = "luna:desk-respond-consent";
const LUNA_DESK_SYNC_CONNECT_CHANNEL = "luna:desk-sync-connect";
const LUNA_DESK_PERMISSION_ACTION_CHANNEL = "luna:desk-permission-action";

export const LunaDeskPermissionActionPayloadSchema = Schema.Struct({
  action: Schema.Literals([
    "request-screen",
    "request-accessibility",
    "open-screen-settings",
    "open-accessibility-settings",
    "reveal-binary",
  ]),
});

export const LunaDeskHostConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  preauthorized: Schema.Boolean,
  launchAgentEnabled: Schema.Boolean,
  terminalLogTailEnabled: Schema.Boolean,
});
export type LunaDeskHostConfig = typeof LunaDeskHostConfigSchema.Type;

const DEFAULT_LUNA_DESK_HOST_CONFIG: LunaDeskHostConfig = {
  enabled: false,
  preauthorized: false,
  launchAgentEnabled: false,
  terminalLogTailEnabled: false,
};

export const LunaDeskHostStatusSchema = Schema.Struct({
  supported: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  running: Schema.Boolean,
  connectConfigured: Schema.Boolean,
  state: Schema.String,
  reasonCode: Schema.NullOr(Schema.String),
  permScreen: Schema.Boolean,
  permAccessibility: Schema.Boolean,
  displayCount: Schema.Number,
  config: LunaDeskHostConfigSchema,
  socketPath: Schema.String,
  logPath: Schema.String,
});
export type LunaDeskHostStatus = typeof LunaDeskHostStatusSchema.Type;

export const LunaDeskConsentPayloadSchema = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  action: Schema.Literals(["session", "preauthorize", "enable"]),
});

export const LunaDeskSyncConnectPayloadSchema = Schema.Struct({
  connectUrl: Schema.String,
  environmentId: Schema.String,
  bearerToken: Schema.String,
});

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildDeskLaunchAgentPlist(input: {
  readonly binaryPath: string;
  readonly socketPath: string;
  readonly logPath: string;
  readonly enabled: boolean;
  readonly terminalLogTailEnabled?: boolean;
}): string {
  const args = [input.binaryPath, "--ipc-socket", input.socketPath];
  if (input.enabled) {
    args.push("--enabled");
  }
  if (input.terminalLogTailEnabled) {
    args.push("--terminal-log-tail");
  }
  const argsXml = args.map((arg) => `      <string>${escapeXml(arg)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${DESK_LAUNCH_AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${argsXml}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${escapeXml(input.logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(input.logPath)}</string>
  </dict>
</plist>
`;
}

export function resolveDeskHostPaths(homeDir = NodeOS.homedir()): {
  readonly stateDir: string;
  readonly configPath: string;
  readonly socketPath: string;
  readonly logPath: string;
  readonly launchAgentPath: string;
} {
  const stateDir = NodePath.join(homeDir, ".t3", "userdata", "lunacode");
  return {
    stateDir,
    configPath: NodePath.join(stateDir, "desk-host.json"),
    socketPath: NodePath.join(stateDir, "desk-host.sock"),
    logPath: NodePath.join(homeDir, "Library", "Logs", "LunaCodeDesk", "desk-host.log"),
    launchAgentPath: NodePath.join(
      homeDir,
      "Library",
      "LaunchAgents",
      `${DESK_LAUNCH_AGENT_LABEL}.plist`,
    ),
  };
}

export function mergeDeskHostConfig(raw: unknown): LunaDeskHostConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_LUNA_DESK_HOST_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : false,
    preauthorized: typeof obj.preauthorized === "boolean" ? obj.preauthorized : false,
    launchAgentEnabled:
      typeof obj.launchAgentEnabled === "boolean" ? obj.launchAgentEnabled : false,
    terminalLogTailEnabled:
      typeof obj.terminalLogTailEnabled === "boolean" ? obj.terminalLogTailEnabled : false,
  };
}

function findDeskHostBinary(platform: NodeJS.Platform): string | null {
  if (platform !== "darwin") return null;
  const resourcesPath = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const candidates = [
    resourcesPath ? NodePath.join(resourcesPath, "desk-host", "luna-desk-host") : "",
    NodePath.resolve(process.cwd(), "native/macos-desk-host/.build/release/luna-desk-host"),
    NodePath.resolve(process.cwd(), "native/macos-desk-host/.build/debug/luna-desk-host"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function readDeskHostConfig(configPath: string): Promise<LunaDeskHostConfig> {
  try {
    const raw = await NodeFSP.readFile(configPath, "utf8");
    return mergeDeskHostConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_LUNA_DESK_HOST_CONFIG };
  }
}

async function writeDeskHostConfigAtomic(
  configPath: string,
  config: LunaDeskHostConfig,
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmpPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await NodeFSP.rename(tmpPath, configPath);
}

function queryHostSocket(
  socketPath: string,
  command: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const socket = NodeNet.createConnection(socketPath);
    let data = "";
    socket.setTimeout(1500, () => {
      socket.destroy();
      resolve(null);
    });
    socket.once("connect", () => {
      socket.write(`${JSON.stringify(command)}\n`);
    });
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    socket.once("end", () => {
      try {
        resolve(JSON.parse(data.trim()) as Record<string, unknown>);
      } catch {
        resolve(null);
      }
    });
    socket.once("error", () => {
      resolve(null);
    });
  });
}

let managedChild: NodeChildProcess.ChildProcess | null = null;
let windowsHostController: WindowsDeskHostController | null = null;
// Strictly in Electron main-process memory; never persisted to disk.
let cachedConnectPayload: {
  readonly connectUrl: string;
  readonly environmentId: string;
  readonly bearerToken: string;
} | null = null;

function getWindowsHostController(): WindowsDeskHostController {
  if (!windowsHostController) {
    const paths = resolveDeskHostPaths();
    const winLogPath = NodePath.join(paths.stateDir, "desk-host-win.log");
    windowsHostController = new WindowsDeskHostController(paths.stateDir, winLogPath);
  }
  return windowsHostController;
}

async function syncCachedConnectWithRetry(socketPath: string): Promise<boolean> {
  const payload = cachedConnectPayload;
  if (!payload) return false;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const resp = await queryHostSocket(socketPath, {
      cmd: "configure-connect",
      connectUrl: payload.connectUrl,
      environmentId: payload.environmentId,
      bearerToken: payload.bearerToken,
    });
    if (resp !== null && resp.ok === true) {
      return true;
    }
    await Effect.runPromise(Effect.sleep("250 millis"));
  }
  return false;
}

async function ensureDeskHostRunning(
  binaryPath: string,
  socketPath: string,
  enabled: boolean,
  terminalLogTailEnabled: boolean,
): Promise<void> {
  const existing = await queryHostSocket(socketPath, { cmd: "status" });
  if (existing !== null) {
    return;
  }
  if (managedChild && !managedChild.killed && managedChild.exitCode === null) {
    return;
  }
  const args = ["--ipc-socket", socketPath];
  if (enabled) args.push("--enabled");
  if (terminalLogTailEnabled) args.push("--terminal-log-tail");
  managedChild = NodeChildProcess.spawn(binaryPath, args, {
    stdio: "ignore",
  });
  managedChild.once("exit", () => {
    managedChild = null;
  });
}

async function readCurrentDeskHostStatus(platform: NodeJS.Platform): Promise<LunaDeskHostStatus> {
  const paths = resolveDeskHostPaths();
  const config = await readDeskHostConfig(paths.configPath);
  if (platform === "win32") {
    const controller = getWindowsHostController();
    if (config.enabled && !controller.getStatus().running) {
      await controller.applyConfig(config);
      if (cachedConnectPayload !== null) {
        await controller.syncConnect(cachedConnectPayload);
      }
    }
    const winStatus = controller.getStatus();
    return {
      supported: true,
      binaryPath: winStatus.binaryPath ?? findWinDeskHelperBinary(),
      running: winStatus.running,
      connectConfigured: winStatus.connectConfigured,
      state: winStatus.state,
      reasonCode: winStatus.reasonCode,
      permScreen: true,
      permAccessibility: true,
      displayCount: winStatus.displayCount,
      config,
      socketPath: "",
      logPath: NodePath.join(paths.stateDir, "desk-host-win.log"),
    };
  }
  const binaryPath = findDeskHostBinary(platform);
  if (platform !== "darwin") {
    return {
      supported: false,
      binaryPath: null,
      running: false,
      connectConfigured: false,
      state: "disabled",
      reasonCode: "DESK_DISABLED",
      permScreen: false,
      permAccessibility: false,
      displayCount: 0,
      config,
      socketPath: paths.socketPath,
      logPath: paths.logPath,
    };
  }
  let ipcResp = await queryHostSocket(paths.socketPath, { cmd: "status" });
  if (
    config.enabled &&
    ipcResp !== null &&
    ipcResp.connectConfigured !== true &&
    cachedConnectPayload !== null
  ) {
    await syncCachedConnectWithRetry(paths.socketPath);
    ipcResp = await queryHostSocket(paths.socketPath, { cmd: "status" });
  }
  const perms =
    ipcResp?.permissions && typeof ipcResp.permissions === "object"
      ? (ipcResp.permissions as { screenRecording?: boolean; accessibility?: boolean })
      : null;
  return {
    supported: true,
    binaryPath,
    running: ipcResp !== null,
    connectConfigured: Boolean(ipcResp?.connectConfigured),
    state:
      typeof ipcResp?.state === "string" ? ipcResp.state : config.enabled ? "idle" : "disabled",
    reasonCode:
      typeof ipcResp?.reasonCode === "string"
        ? ipcResp.reasonCode
        : config.enabled
          ? "HOST_OFFLINE"
          : "DESK_DISABLED",
    permScreen: Boolean(perms?.screenRecording),
    permAccessibility: Boolean(perms?.accessibility),
    displayCount: typeof ipcResp?.displayCount === "number" ? ipcResp.displayCount : 0,
    config,
    socketPath: paths.socketPath,
    logPath: paths.logPath,
  };
}

export const getLunaDeskHostStatusIpc = makeIpcMethod({
  channel: LUNA_DESK_GET_STATUS_CHANNEL,
  payload: Schema.Void,
  result: LunaDeskHostStatusSchema,
  handler: Effect.fn("desktop.ipc.lunacode.deskGetStatus")(function* () {
    const platform = yield* HostProcess.Platform;
    return yield* Effect.promise(() => readCurrentDeskHostStatus(platform));
  }),
});

export const setLunaDeskHostConfigIpc = makeIpcMethod({
  channel: LUNA_DESK_SET_CONFIG_CHANNEL,
  payload: LunaDeskHostConfigSchema,
  result: LunaDeskHostStatusSchema,
  handler: Effect.fn("desktop.ipc.lunacode.deskSetConfig")(function* (next: LunaDeskHostConfig) {
    const platform = yield* HostProcess.Platform;
    return yield* Effect.promise(async () => {
      const paths = resolveDeskHostPaths();
      await writeDeskHostConfigAtomic(paths.configPath, next);
      if (platform === "win32") {
        const controller = getWindowsHostController();
        await controller.applyConfig(next);
        if (next.enabled && cachedConnectPayload !== null) {
          await controller.syncConnect(cachedConnectPayload);
        }
        return readCurrentDeskHostStatus(platform);
      }
      const binaryPath = findDeskHostBinary(platform);
      if (platform === "darwin" && binaryPath) {
        if (next.launchAgentEnabled) {
          await NodeFSP.mkdir(NodePath.dirname(paths.launchAgentPath), { recursive: true });
          const plist = buildDeskLaunchAgentPlist({
            binaryPath,
            socketPath: paths.socketPath,
            logPath: paths.logPath,
            enabled: next.enabled,
            terminalLogTailEnabled: next.terminalLogTailEnabled,
          });
          await NodeFSP.writeFile(paths.launchAgentPath, plist, "utf8");
        } else {
          await NodeFSP.rm(paths.launchAgentPath, { force: true });
        }
        if (next.enabled) {
          await ensureDeskHostRunning(
            binaryPath,
            paths.socketPath,
            true,
            next.terminalLogTailEnabled,
          );
        }
        await queryHostSocket(paths.socketPath, {
          cmd: "set-config",
          enabled: next.enabled,
          terminalLogTailEnabled: next.terminalLogTailEnabled,
        });
        if (next.enabled && cachedConnectPayload !== null) {
          await syncCachedConnectWithRetry(paths.socketPath);
        }
      }
      return readCurrentDeskHostStatus(platform);
    });
  }),
});

function kickstartLaunchAgentIfPresent(launchAgentPath: string): void {
  if (!NodeFS.existsSync(launchAgentPath)) return;
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid === null) return;
  try {
    NodeChildProcess.execFileSync(
      "launchctl",
      ["kickstart", "-k", `gui/${uid}/${DESK_LAUNCH_AGENT_LABEL}`],
      { stdio: "ignore", timeout: 3000 },
    );
  } catch {
    // Fall through to managed spawn when LaunchAgent is not bootstrapped.
  }
}

export const restartLunaDeskHostIpc = makeIpcMethod({
  channel: LUNA_DESK_RESTART_CHANNEL,
  payload: Schema.Void,
  result: LunaDeskHostStatusSchema,
  handler: Effect.fn("desktop.ipc.lunacode.deskRestart")(function* () {
    const platform = yield* HostProcess.Platform;
    const paths = resolveDeskHostPaths();
    const config = yield* Effect.promise(() => readDeskHostConfig(paths.configPath));
    const binaryPath = findDeskHostBinary(platform);

    if (platform === "win32") {
      const controller = getWindowsHostController();
      yield* Effect.promise(() => controller.applyConfig(config));
      yield* Effect.promise(() => controller.restart());
      if (config.enabled && cachedConnectPayload !== null) {
        const payload = cachedConnectPayload;
        yield* Effect.promise(() => controller.syncConnect(payload));
      }
      return yield* Effect.promise(() => readCurrentDeskHostStatus(platform));
    }

    // Ask any running helper (including externally started or LaunchAgent instances) to exit cleanly.
    yield* Effect.promise(() => queryHostSocket(paths.socketPath, { cmd: "shutdown" }));
    if (managedChild) {
      managedChild.kill("SIGTERM");
      managedChild = null;
    }

    if (platform === "darwin") {
      if (config.launchAgentEnabled) {
        kickstartLaunchAgentIfPresent(paths.launchAgentPath);
      }
      // Wait briefly for the previous process to exit and release its lock/socket.
      yield* Effect.sleep("450 millis");
      if (binaryPath && config.enabled) {
        yield* Effect.promise(() =>
          ensureDeskHostRunning(binaryPath, paths.socketPath, true, config.terminalLogTailEnabled),
        );
        yield* Effect.sleep("300 millis");
        if (cachedConnectPayload !== null) {
          yield* Effect.promise(() => syncCachedConnectWithRetry(paths.socketPath));
        }
      }
    }
    return yield* Effect.promise(() => readCurrentDeskHostStatus(platform));
  }),
});

export const deskPermissionActionIpc = makeIpcMethod({
  channel: LUNA_DESK_PERMISSION_ACTION_CHANNEL,
  payload: LunaDeskPermissionActionPayloadSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.lunacode.deskPermissionAction")(function* (payload) {
    const platform = yield* HostProcess.Platform;
    return yield* Effect.promise(async () => {
      if (platform !== "darwin") return false;
      const paths = resolveDeskHostPaths();
      const binaryPath = findDeskHostBinary(platform);

      if (payload.action === "reveal-binary") {
        if (!binaryPath) return false;
        Electron.shell.showItemInFolder(binaryPath);
        return true;
      }

      if (payload.action === "request-screen") {
        const config = await readDeskHostConfig(paths.configPath);
        if (binaryPath) {
          await ensureDeskHostRunning(
            binaryPath,
            paths.socketPath,
            config.enabled,
            config.terminalLogTailEnabled,
          );
        }
        await queryHostSocket(paths.socketPath, { cmd: "request-permission", target: "screen" });
        await Electron.shell
          .openExternal(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
          )
          .catch(() => undefined);
        return true;
      }

      if (payload.action === "request-accessibility") {
        const config = await readDeskHostConfig(paths.configPath);
        if (binaryPath) {
          await ensureDeskHostRunning(
            binaryPath,
            paths.socketPath,
            config.enabled,
            config.terminalLogTailEnabled,
          );
        }
        await queryHostSocket(paths.socketPath, {
          cmd: "request-permission",
          target: "accessibility",
        });
        await Electron.shell
          .openExternal(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
          )
          .catch(() => undefined);
        return true;
      }

      if (payload.action === "open-screen-settings") {
        await Electron.shell.openExternal(
          "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        );
        return true;
      }

      if (payload.action === "open-accessibility-settings") {
        await Electron.shell.openExternal(
          "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        );
        return true;
      }

      return false;
    });
  }),
});

export const respondLunaDeskConsentIpc = makeIpcMethod({
  channel: LUNA_DESK_RESPOND_CONSENT_CHANNEL,
  payload: LunaDeskConsentPayloadSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.lunacode.deskRespondConsent")(function* (payload) {
    return yield* Effect.promise(async () => {
      const confirmLabel =
        payload.action === "preauthorize"
          ? "确认开启预授权"
          : payload.action === "enable"
            ? "确认启用远程桌面"
            : "允许连接";
      const result = await Electron.dialog.showMessageBox({
        type: "question",
        buttons: ["取消", confirmLabel],
        defaultId: 0,
        cancelId: 0,
        title: payload.title,
        message: payload.title,
        detail: payload.detail,
        noLink: true,
      });
      return result.response === 1;
    });
  }),
});

export const syncLunaDeskHostConnectIpc = makeIpcMethod({
  channel: LUNA_DESK_SYNC_CONNECT_CHANNEL,
  payload: LunaDeskSyncConnectPayloadSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.lunacode.deskSyncConnect")(function* (payload) {
    const platform = yield* HostProcess.Platform;
    return yield* Effect.promise(async () => {
      cachedConnectPayload = payload;
      const paths = resolveDeskHostPaths();
      const config = await readDeskHostConfig(paths.configPath);
      if (platform === "win32") {
        const controller = getWindowsHostController();
        await controller.applyConfig(config);
        return controller.syncConnect(payload);
      }
      const binaryPath = findDeskHostBinary(platform);
      if (platform === "darwin" && binaryPath && config.enabled) {
        await ensureDeskHostRunning(
          binaryPath,
          paths.socketPath,
          true,
          config.terminalLogTailEnabled,
        );
      }
      // Passed strictly in memory over 0600 local Unix socket; never persisted to disk.
      return syncCachedConnectWithRetry(paths.socketPath);
    });
  }),
});
