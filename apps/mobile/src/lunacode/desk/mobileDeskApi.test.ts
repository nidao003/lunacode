import { describe, expect, it } from "@effect/vitest";

import {
  buildMobileDeskWebViewUrl,
  formatMobileDeskState,
  formatMobileDeskTask,
  parseDeskDeepLink,
  sortDeskWindowsForAttention,
} from "./mobileDeskLogic.ts";

describe("mobileDeskLogic", () => {
  it("parses desk deep links from custom scheme and relative paths", () => {
    expect(parseDeskDeepLink("t3code://desk/env-1?window=w-9")).toEqual({
      environmentId: "env-1",
      windowId: "w-9",
    });
    expect(parseDeskDeepLink("t3code://desk?env=env-3&window=w-11")).toEqual({
      environmentId: "env-3",
      windowId: "w-11",
    });
    expect(parseDeskDeepLink("/desk?env=env-2&window=w-4")).toEqual({
      environmentId: "env-2",
      windowId: "w-4",
    });
    expect(parseDeskDeepLink("/settings/general")).toBeNull();
  });

  it("builds same-origin WebView URL preserving embed, env, window, and touch query params", () => {
    expect(
      buildMobileDeskWebViewUrl({
        serverUrl: "https://connect.example.com:8443/",
        environmentId: "env-1",
        windowId: "w-7",
        touchMode: "trackpad",
      }),
    ).toBe(
      "https://connect.example.com:8443/desk?embed=mobile&env=env-1&window=w-7&touch=trackpad",
    );
  });

  it("sorts awaiting-approval and asking windows ahead of running/done (Hermes-safe)", () => {
    const sorted = sortDeskWindowsForAttention([
      {
        windowId: "w-done",
        appId: "cursor",
        appName: "Cursor",
        windowTitle: "Done",
        state: "done",
        confidence: "weak",
        reason: null,
        isMinimized: false,
        updatedAt: 300,
      },
      {
        windowId: "w-ask",
        appId: "codex",
        appName: "Codex",
        windowTitle: "Ask",
        state: "asking",
        confidence: "weak",
        reason: null,
        isMinimized: false,
        updatedAt: 100,
      },
      {
        windowId: "w-app",
        appId: "antigravity",
        appName: "Antigravity",
        windowTitle: "Approve",
        state: "awaiting-approval",
        confidence: "strong",
        reason: null,
        isMinimized: false,
        updatedAt: 50,
      },
    ]);
    expect(sorted.map((w) => w.windowId)).toEqual(["w-app", "w-ask", "w-done"]);
    expect(formatMobileDeskState("locked")).toContain("锁屏");
    expect(formatMobileDeskTask("asking", "weak")).toBe("疑似等待回复");
  });
});
