import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadDelegationsOverview } from "./lunaThreadDelegations.logic";

function makeSubagent(input: {
  readonly id: string;
  readonly status: OrchestrationV2Subagent["status"];
  readonly updatedAtIso: string;
}): OrchestrationV2Subagent {
  const updatedAt = DateTime.makeUnsafe(input.updatedAtIso);
  return {
    id: NodeId.make(input.id),
    threadId: ThreadId.make("thread-parent"),
    runId: null,
    parentNodeId: NodeId.make("root-node"),
    origin: "app_owned",
    createdBy: "user",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: ThreadId.make(`child-${input.id}`),
    nativeTaskRef: null,
    prompt: `Task ${input.id}`,
    title: `Agent ${input.id}`,
    model: "gpt-5",
    status: input.status,
    result: null,
    startedAt: updatedAt,
    completedAt: null,
    updatedAt,
  };
}

describe("buildThreadDelegationsOverview", () => {
  it("orders active delegations first then most recent, and summarizes counts", () => {
    const overview = buildThreadDelegationsOverview([
      makeSubagent({
        id: "done-new",
        status: "completed",
        updatedAtIso: "2026-12-04T10:05:00.000Z",
      }),
      makeSubagent({
        id: "run-old",
        status: "running",
        updatedAtIso: "2026-12-04T10:01:00.000Z",
      }),
      makeSubagent({
        id: "fail-1",
        status: "failed",
        updatedAtIso: "2026-12-04T10:03:00.000Z",
      }),
      makeSubagent({
        id: "wait-new",
        status: "waiting",
        updatedAtIso: "2026-12-04T10:06:00.000Z",
      }),
    ]);

    expect(overview.total).toBe(4);
    expect(overview.runningCount).toBe(2);
    expect(overview.completedCount).toBe(1);
    expect(overview.failedCount).toBe(1);
    expect(overview.ordered.map((agent) => agent.id)).toEqual([
      "wait-new",
      "run-old",
      "done-new",
      "fail-1",
    ]);
    expect(overview.hiddenCount).toBe(0);
  });

  it("caps default visible delegations at 4 while surfacing focused entry", () => {
    const agents = [
      makeSubagent({ id: "s1", status: "completed", updatedAtIso: "2026-12-04T10:05:00.000Z" }),
      makeSubagent({ id: "s2", status: "completed", updatedAtIso: "2026-12-04T10:04:00.000Z" }),
      makeSubagent({ id: "s3", status: "completed", updatedAtIso: "2026-12-04T10:03:00.000Z" }),
      makeSubagent({ id: "s4", status: "completed", updatedAtIso: "2026-12-04T10:02:00.000Z" }),
      makeSubagent({ id: "s5-oldest", status: "failed", updatedAtIso: "2026-12-04T10:01:00.000Z" }),
    ];

    const capped = buildThreadDelegationsOverview(agents, { focusedSubagentId: "s5-oldest" });
    expect(capped.visible.map((agent) => agent.id)).toEqual(["s1", "s2", "s3", "s5-oldest"]);
    expect(capped.hiddenCount).toBe(1);

    const expanded = buildThreadDelegationsOverview(agents, {
      focusedSubagentId: "s5-oldest",
      showAll: true,
    });
    expect(expanded.visible).toHaveLength(5);
    expect(expanded.hiddenCount).toBe(0);
  });
});
