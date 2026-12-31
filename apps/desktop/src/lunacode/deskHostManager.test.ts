import { describe, expect, it } from "@effect/vitest";

import {
  buildDeskLaunchAgentPlist,
  DESK_LAUNCH_AGENT_LABEL,
  LunaDeskHostStatusSchema,
  mergeDeskHostConfig,
  resolveDeskHostPaths,
} from "./deskHostManager.ts";
import * as Schema from "effect/Schema";

describe("deskHostManager", () => {
  it("resolves isolated paths under ~/.t3/userdata/lunacode without touching statev2.sqlite", () => {
    const paths = resolveDeskHostPaths("/Users/demo");
    expect(paths.configPath).toBe("/Users/demo/.t3/userdata/lunacode/desk-host.json");
    expect(paths.socketPath).toBe("/Users/demo/.t3/userdata/lunacode/desk-host.sock");
    expect(paths.launchAgentPath).toBe(
      `/Users/demo/Library/LaunchAgents/${DESK_LAUNCH_AGENT_LABEL}.plist`,
    );
    expect(paths.configPath.includes("statev2.sqlite")).toBe(false);
  });

  it("defaults invalid or missing config fields conservatively to false", () => {
    expect(mergeDeskHostConfig(null)).toEqual({
      enabled: false,
      preauthorized: false,
      launchAgentEnabled: false,
      terminalLogTailEnabled: false,
    });
    expect(
      mergeDeskHostConfig({ enabled: true, preauthorized: "yes", terminalLogTailEnabled: false }),
    ).toEqual({
      enabled: true,
      preauthorized: false,
      launchAgentEnabled: false,
      terminalLogTailEnabled: false,
    });
  });

  it("builds valid XML LaunchAgent plist with escaped paths", () => {
    const plist = buildDeskLaunchAgentPlist({
      binaryPath: "/Applications/LunaCode & Test.app/luna-desk-host",
      socketPath: "/tmp/desk.sock",
      logPath: "/tmp/desk.log",
      enabled: true,
      terminalLogTailEnabled: true,
    });
    expect(plist).toContain(`<string>${DESK_LAUNCH_AGENT_LABEL}</string>`);
    expect(plist).toContain("LunaCode &amp; Test.app");
    expect(plist).toContain("<string>--enabled</string>");
    expect(plist).toContain("<string>--terminal-log-tail</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
  });

  it("decodes connectConfigured as a required boolean in host status schema", () => {
    const decode = Schema.decodeUnknownSync(LunaDeskHostStatusSchema);
    const decoded = decode({
      supported: true,
      binaryPath: "/Applications/LunaCode.app/Contents/Resources/desk-host/luna-desk-host",
      running: true,
      connectConfigured: true,
      state: "idle",
      reasonCode: null,
      permScreen: true,
      permAccessibility: true,
      displayCount: 1,
      config: {
        enabled: true,
        preauthorized: true,
        launchAgentEnabled: true,
        terminalLogTailEnabled: false,
      },
      socketPath: "/tmp/desk.sock",
      logPath: "/tmp/desk.log",
    });
    expect(decoded.connectConfigured).toBe(true);
    expect(() =>
      decode({
        supported: true,
        binaryPath: null,
        running: false,
        state: "disabled",
        reasonCode: null,
        permScreen: false,
        permAccessibility: false,
        displayCount: 0,
        config: {
          enabled: false,
          preauthorized: false,
          launchAgentEnabled: false,
          terminalLogTailEnabled: false,
        },
        socketPath: "/tmp/desk.sock",
        logPath: "/tmp/desk.log",
      }),
    ).toThrow();
  });
});
