import { describe, expect, it } from "@effect/vitest";

import {
  buildDeskSignalWsUrl,
  formatDeskHostState,
  formatDeskReason,
  formatDeskTaskState,
} from "./deskApi.ts";

describe("deskApi", () => {
  it("builds wss signaling URL matching server /_desk/signal contract", () => {
    expect(
      buildDeskSignalWsUrl({
        serverUrl: "https://connect.example.com:8443/",
        sessionId: "sess-1",
        signalToken: "tok-abc",
      }),
    ).toBe("wss://connect.example.com:8443/_desk/signal?session_id=sess-1&token=tok-abc");
  });

  it("formats all six explicit host states and weak confidence labels", () => {
    expect(formatDeskHostState("locked")).toContain("锁屏");
    expect(formatDeskHostState("no-permission")).toContain("权限");
    expect(formatDeskHostState("sleeping")).toContain("休眠");
    expect(formatDeskReason("HEADLESS_NO_DISPLAY")).toContain("HDMI");
    expect(formatDeskTaskState("asking", "weak")).toBe("疑似等待回复");
    expect(formatDeskTaskState("awaiting-approval", "strong")).toBe("待审批");
  });
});
