import { describe, expect, it } from "vite-plus/test";
import { buildComposerSendCardOptions } from "./lunaComposerSendCard.logic.ts";

describe("buildComposerSendCardOptions", () => {
  it("returns empty when there is no sendable content", () => {
    expect(
      buildComposerSendCardOptions({
        isRunning: true,
        canSteer: true,
        canInterrupt: true,
        followUpBehavior: "steer",
        hasSendableContent: false,
        isMac: true,
      }),
    ).toEqual([]);
  });

  it("offers send and compact toggle when idle", () => {
    const options = buildComposerSendCardOptions({
      isRunning: false,
      canSteer: true,
      canInterrupt: false,
      followUpBehavior: "steer",
      hasSendableContent: true,
      isMac: true,
      compactTokens: "42k",
      keepFullHistory: false,
    });
    expect(options.map((o) => o.id)).toEqual(["send", "toggle-compact"]);
    expect(options[0]?.label).toBe("压缩并发送");
    expect(options[1]?.label).toBe("改为保留完整历史");
  });

  it("orders steer before queue when running with steer default, and omits steer when disabled", () => {
    const steerFirst = buildComposerSendCardOptions({
      isRunning: true,
      canSteer: true,
      canInterrupt: true,
      followUpBehavior: "steer",
      hasSendableContent: true,
      isMac: true,
      alternateShortcutLabel: "⌘↵",
    });
    expect(steerFirst.map((o) => o.id)).toEqual(["steer", "queue", "restart", "interrupt"]);
    expect(steerFirst[0]?.primary).toBe(true);
    expect(steerFirst[1]?.shortcut).toBe("⌘↵");
    expect(steerFirst[3]?.tone).toBe("destructive");

    const noSteer = buildComposerSendCardOptions({
      isRunning: true,
      canSteer: false,
      canInterrupt: false,
      followUpBehavior: "steer",
      hasSendableContent: true,
      isMac: false,
    });
    expect(noSteer.map((o) => o.id)).toEqual(["queue", "restart"]);
  });

  it("includes send-new-thread option with platform shortcut when enabled", () => {
    const mac = buildComposerSendCardOptions({
      isRunning: true,
      canSteer: true,
      canInterrupt: false,
      followUpBehavior: "steer",
      hasSendableContent: true,
      isMac: true,
      canSendToNewThread: true,
    });
    const macOption = mac.find((o) => o.id === "send-new-thread");
    expect(macOption).toMatchObject({
      id: "send-new-thread",
      label: "发到新会话",
      shortcut: "⌘⇧↩",
    });

    const linux = buildComposerSendCardOptions({
      isRunning: false,
      canSteer: true,
      canInterrupt: false,
      followUpBehavior: "steer",
      hasSendableContent: true,
      isMac: false,
      canSendToNewThread: true,
    });
    const linuxOption = linux.find((o) => o.id === "send-new-thread");
    expect(linuxOption?.shortcut).toBe("Ctrl+Shift+↩");
  });
});
