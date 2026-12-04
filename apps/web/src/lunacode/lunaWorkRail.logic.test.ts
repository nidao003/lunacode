import { describe, expect, it } from "vite-plus/test";
import type { WorkLogEntry } from "../session-logic.ts";
import {
  computeWorkGroupDurationMs,
  computeWorkRailProgress,
  formatWorkGroupMeta,
} from "./lunaWorkRail.logic.ts";

function makeEntry(
  id: string,
  createdAt: string,
  overrides: Partial<WorkLogEntry> = {},
): WorkLogEntry {
  return {
    id,
    createdAt,
    label: `Step ${id}`,
    tone: "tool",
    ...overrides,
  };
}

describe("lunaWorkRail.logic", () => {
  it("computes duration across entries and suppresses sub-second jitter", () => {
    const subSecond = [
      makeEntry("a", "2026-12-04T10:00:00.000Z"),
      makeEntry("b", "2026-12-04T10:00:00.500Z"),
    ];
    expect(computeWorkGroupDurationMs(subSecond)).toBeUndefined();

    const multiStep = [
      makeEntry("a", "2026-12-04T10:00:00.000Z"),
      makeEntry("b", "2026-12-04T10:01:08.000Z"),
    ];
    expect(computeWorkGroupDurationMs(multiStep)).toBe(68_000);
  });

  it("formats step counts and duration compactly", () => {
    expect(formatWorkGroupMeta(1)).toBeNull();
    expect(formatWorkGroupMeta(1, 5_000)).toBe("5s");
    expect(formatWorkGroupMeta(4)).toBe("4 步");
    expect(formatWorkGroupMeta(4, 12_400)).toBe("4 步 · 12s");
    expect(formatWorkGroupMeta(7, 120_000)).toBe("7 步 · 2m");
    expect(formatWorkGroupMeta(7, 68_000)).toBe("7 步 · 1m 8s");
  });

  it("computes work rail completion ratio and failure flag", () => {
    expect(computeWorkRailProgress([])).toEqual({
      total: 0,
      completed: 0,
      hasFailure: false,
      ratio: 0,
    });

    const running = [
      makeEntry("1", "2026-12-04T10:00:00.000Z", { toolLifecycleStatus: "completed" }),
      makeEntry("2", "2026-12-04T10:00:02.000Z", { toolLifecycleStatus: "inProgress" }),
    ];
    expect(computeWorkRailProgress(running)).toEqual({
      total: 2,
      completed: 1,
      hasFailure: false,
      ratio: 0.5,
    });

    const failed = [
      makeEntry("1", "2026-12-04T10:00:00.000Z", { toolLifecycleStatus: "completed" }),
      makeEntry("2", "2026-12-04T10:00:02.000Z", { tone: "error", toolLifecycleStatus: "failed" }),
    ];
    expect(computeWorkRailProgress(failed)).toEqual({
      total: 2,
      completed: 2,
      hasFailure: true,
      ratio: 1,
    });
  });
});
