import { describe, expect, it } from "vite-plus/test";
import { resolveSidebarStatusRing } from "./lunaSidebarStatusRing.logic.ts";

describe("resolveSidebarStatusRing", () => {
  it("maps working and preparing statuses to animated working ring without row breathing", () => {
    expect(resolveSidebarStatusRing({ status: "working", isUnread: false, isWoke: false })).toEqual(
      {
        variant: "working",
        breatheRow: false,
        tone: "info",
      },
    );
    expect(
      resolveSidebarStatusRing({ status: "preparing", isUnread: false, isWoke: false }),
    ).toEqual({
      variant: "working",
      breatheRow: false,
      tone: "info",
    });
  });

  it("enables row breathing highlight only on approval, input, and guest request states", () => {
    expect(
      resolveSidebarStatusRing({ status: "approval", isUnread: false, isWoke: false }),
    ).toEqual({
      variant: "attention",
      breatheRow: true,
      tone: "warning",
    });
    expect(resolveSidebarStatusRing({ status: "input", isUnread: false, isWoke: false })).toEqual({
      variant: "input",
      breatheRow: true,
      tone: "indigo",
    });
    expect(resolveSidebarStatusRing({ status: "request", isUnread: false, isWoke: false })).toEqual(
      {
        variant: "input",
        breatheRow: true,
        tone: "indigo",
      },
    );
  });

  it("maps failed, limited, unread/woke, and idle states", () => {
    expect(resolveSidebarStatusRing({ status: "failed", isUnread: false, isWoke: false })).toEqual({
      variant: "failed",
      breatheRow: false,
      tone: "destructive",
    });
    expect(resolveSidebarStatusRing({ status: "limited", isUnread: false, isWoke: false })).toEqual(
      {
        variant: "failed",
        breatheRow: false,
        tone: "warning",
      },
    );
    expect(resolveSidebarStatusRing({ status: "ready", isUnread: true, isWoke: false })).toEqual({
      variant: "unread",
      breatheRow: false,
      tone: "primary",
    });
    expect(resolveSidebarStatusRing({ status: "ready", isUnread: false, isWoke: true })).toEqual({
      variant: "unread",
      breatheRow: false,
      tone: "primary",
    });
    expect(resolveSidebarStatusRing({ status: "ready", isUnread: false, isWoke: false })).toEqual({
      variant: "none",
      breatheRow: false,
      tone: "none",
    });
  });
});
