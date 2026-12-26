import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import {
  buildDelegationFanoutViewModel,
  canStopDelegatedSubagent,
  classifyFanoutStatus,
  formatDelegationGoalSnippet,
  formatDelegationStatusBadge,
  shouldAutoExpandDelegationGroup,
} from "./lunaDelegationFanout.logic.ts";

describe("lunaDelegationFanout.logic", () => {
  it("classifies orchestration statuses accurately", () => {
    expect(classifyFanoutStatus("running")).toBe("active");
    expect(classifyFanoutStatus("waiting")).toBe("active");
    expect(classifyFanoutStatus("completed")).toBe("completed");
    expect(classifyFanoutStatus("failed")).toBe("failed");
    expect(classifyFanoutStatus("pending")).toBe("pending");
    expect(classifyFanoutStatus("cancelled")).toBe("pending");
    expect(classifyFanoutStatus("interrupted")).toBe("pending");
  });

  it("builds straight single edge and deterministic curved multi-edges", () => {
    const singleVm = buildDelegationFanoutViewModel([{ item: { id: "solo" }, status: "running" }], {
      rowPitchPx: 104,
    });
    expect(singleVm.totalCount).toBe(1);
    expect(singleVm.svgHeight).toBe(104);
    expect(singleVm.hubY).toBe(52);
    expect(singleVm.edges[0]?.path).toBe("M 12 52 L 44 52");

    const activeVm = buildDelegationFanoutViewModel([
      { item: { id: "a" }, status: "completed" },
      { item: { id: "b" }, status: "running" },
      { item: { id: "c" }, status: "pending" },
    ]);

    expect(activeVm.totalCount).toBe(3);
    expect(activeVm.completedCount).toBe(1);
    expect(activeVm.activeCount).toBe(1);
    expect(activeVm.pendingCount).toBe(1);
    expect(activeVm.isActive).toBe(true);
    expect(activeVm.svgHeight).toBe(120);
    expect(activeVm.hubY).toBe(60);
    expect(activeVm.edges.map((e) => e.targetY)).toEqual([20, 60, 100]);
    expect(activeVm.edges[0]?.path).toContain("M 12 60 C");

    const settledVm = buildDelegationFanoutViewModel([
      { item: { id: "a" }, status: "completed" },
      { item: { id: "b" }, status: "failed" },
      { item: { id: "c" }, status: "cancelled" },
    ]);
    expect(settledVm.isActive).toBe(false);
    expect(settledVm.completedCount).toBe(1);
    expect(settledVm.failedCount).toBe(1);
  });

  it("auto-expands active delegation groups unless user explicitly overrides", () => {
    expect(shouldAutoExpandDelegationGroup({ isActive: true, explicitUserChoice: null })).toBe(
      true,
    );
    expect(shouldAutoExpandDelegationGroup({ isActive: false, explicitUserChoice: null })).toBe(
      false,
    );
    expect(shouldAutoExpandDelegationGroup({ isActive: true, explicitUserChoice: false })).toBe(
      false,
    );
    expect(shouldAutoExpandDelegationGroup({ isActive: false, explicitUserChoice: true })).toBe(
      true,
    );
  });

  it("formats delegation goals, status badges, and stoppable checks cleanly", () => {
    expect(formatDelegationGoalSnippet("[Role: review]\n检查缓存与状态流\n补充边界用例")).toBe(
      "检查缓存与状态流 · 补充边界用例",
    );
    expect(formatDelegationStatusBadge("running")).toEqual({ label: "运行中", variant: "info" });
    expect(formatDelegationStatusBadge("failed")).toEqual({
      label: "失败",
      variant: "destructive",
    });

    expect(
      canStopDelegatedSubagent({
        origin: "app_owned",
        driver: ProviderDriverKind.make("codex"),
        runId: null,
        nativeTaskRef: null,
        startedAt: "2026-12-04T00:00:00.000Z" as never,
        status: "running",
      }),
    ).toBe(true);
    expect(
      canStopDelegatedSubagent({
        origin: "app_owned",
        driver: ProviderDriverKind.make("codex"),
        runId: null,
        nativeTaskRef: null,
        startedAt: "2026-12-04T00:00:00.000Z" as never,
        status: "completed",
      }),
    ).toBe(false);
  });
});
