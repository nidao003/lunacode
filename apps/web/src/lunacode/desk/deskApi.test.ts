import { describe, expect, it } from "@effect/vitest";

import {
  buildDeskSignalWsUrl,
  formatDeskHostState,
  formatDeskReason,
  formatDeskTaskState,
} from "./deskApi.ts";
import { isCurrentDeskDevice, matchesDeskWindowQuery, toPinyinInitials } from "./deskUiMeta.ts";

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

  it("identifies only the matching local device id as current device", () => {
    expect(isCurrentDeskDevice("env-local", "env-local")).toBe(true);
    expect(isCurrentDeskDevice("env-remote", "env-local")).toBe(false);
    expect(isCurrentDeskDevice("env-local", null)).toBe(false);
  });

  it("matches Chinese app names and titles by pinyin initials (Snug App Library style)", () => {
    expect(toPinyinInitials("备忘录")).toBe("bwl");
    expect(toPinyinInitials("终端")).toBe("zd");
    expect(
      matchesDeskWindowQuery(
        { appName: "备忘录", windowTitle: "会议记录", bundleId: "com.apple.Notes" },
        "bwl",
      ),
    ).toBe(true);
    expect(
      matchesDeskWindowQuery(
        { appName: "微信", windowTitle: "文件传输助手", bundleId: "com.tencent.xinWeChat" },
        "wx",
      ),
    ).toBe(true);
    expect(
      matchesDeskWindowQuery(
        { appName: "Cursor", windowTitle: "t3code", bundleId: "com.todesktop.230313mzl4w4u92" },
        "cur",
      ),
    ).toBe(true);
    expect(
      matchesDeskWindowQuery(
        { appName: "终端", windowTitle: "zsh", bundleId: "com.apple.Terminal" },
        "xyz",
      ),
    ).toBe(false);
  });
});
