import {
  MessageId,
  NodeId,
  ProviderTurnId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_LUNA_TOKEN_POLICY_SETTINGS } from "@t3tools/contracts/lunaTokenPolicy";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveLunaContextTelemetry, evaluateLunaContextHealth } from "./contextTelemetry.ts";
import { buildDeterministicHandoff } from "./handoffBuilder.ts";

describe("contextTelemetry & health advisory", () => {
  it("counts completed compaction turn items even when token counts are omitted", () => {
    const providerThreadId = ProviderThreadId.make("pt-1");
    const telemetry = deriveLunaContextTelemetry({
      providerTurns: [],
      runs: [],
      visibleTurnItems: [
        {
          item: {
            id: TurnItemId.make("c-1"),
            threadId: ThreadId.make("t-1"),
            runId: RunId.make("r-1"),
            nodeId: NodeId.make("n-1"),
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "Compacted",
            startedAt: DateTime.makeUnsafe("2026-12-06T10:00:00.000Z"),
            completedAt: DateTime.makeUnsafe("2026-12-06T10:00:05.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-06T10:00:05.000Z"),
            type: "compaction",
            driver: null,
          },
        },
        {
          item: {
            id: TurnItemId.make("c-2"),
            threadId: ThreadId.make("t-1"),
            runId: RunId.make("r-2"),
            nodeId: NodeId.make("n-2"),
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "completed",
            title: "Compacted",
            startedAt: DateTime.makeUnsafe("2026-12-06T10:05:00.000Z"),
            completedAt: DateTime.makeUnsafe("2026-12-06T10:05:05.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-06T10:05:05.000Z"),
            type: "compaction",
            driver: null,
            beforeTokenCount: 300_000,
            afterTokenCount: 120_000,
          },
        },
      ],
      messages: [],
      contextWindow: null,
      liveUsage: null,
      model: "gpt-5.4",
      activeProviderThreadId: providerThreadId,
    });

    expect(telemetry.compactionEventsCount).toBe(2);
    expect(telemetry.compactionSavings.count).toBe(1);
    expect(telemetry.compactionSavings.totalSavedTokens).toBe(180_000);

    const advisory = evaluateLunaContextHealth({
      telemetry,
      degradationWarningCompactions: 2,
      threadState: null,
      hasConversation: true,
    });
    expect(advisory.level).toBe("suggest");
    expect(advisory.reason).toBe("repeated_compaction");
    expect(advisory.compactionCount).toBe(2);
  });

  it("prioritizes fuse_tripped advisory over compaction counts", () => {
    const advisory = evaluateLunaContextHealth({
      telemetry: {
        compactionEventsCount: 1,
        usedPercent: 90,
        usedTokens: 360_000,
      },
      degradationWarningCompactions: 2,
      threadState: {
        autoCompactCount: 1,
        fuseTrippedReason: "low_gain",
        fuseTrippedMessage: "压缩后仅减少 2%",
      },
      hasConversation: true,
    });

    expect(advisory.level).toBe("urgent");
    expect(advisory.reason).toBe("fuse_tripped");
    expect(advisory.description).toContain("2%");
  });
});

describe("buildDeterministicHandoff", () => {
  it("includes compaction provenance and failed command error tail within maxChars", () => {
    const result = buildDeterministicHandoff({
      threadTitle: "Refactor context engine",
      branch: "lunacode",
      model: "claude-opus-4-6",
      compactionCount: 3,
      messages: [
        { id: MessageId.make("m1"), role: "user", text: "Fix auto compaction" },
        { id: MessageId.make("m2"), role: "assistant", text: "Updated store and service." },
      ],
      visibleTurnItems: [
        {
          item: {
            id: TurnItemId.make("cmd-1"),
            threadId: ThreadId.make("t-1"),
            runId: RunId.make("r-1"),
            nodeId: NodeId.make("n-1"),
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "Run tests",
            startedAt: DateTime.makeUnsafe("2026-12-06T10:00:00.000Z"),
            completedAt: DateTime.makeUnsafe("2026-12-06T10:00:05.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-06T10:00:05.000Z"),
            type: "command_execution",
            input: "vp test run foo.test.ts",
            output: "line 1\nFAIL foo.test.ts\nAssertionError: expected 1 to be 2",
            exitCode: 1,
          },
        },
      ],
    });

    expect(result.markdown).toContain("已历次压缩 3 次");
    expect(result.markdown).toContain("AssertionError: expected 1 to be 2");
    expect(result.charCount).toBeLessThanOrEqual(3000);
  });
});

describe("cacheDiagnostics & prefixExposure", () => {
  it("suppresses lowHitRateWarning on turn 1 cold cache and alerts from turn 2 onward", () => {
    const providerThreadId = ProviderThreadId.make("pt-diag");
    const makeTurn = (ordinal: number) => ({
      id: ProviderTurnId.make(`pturn-${ordinal}`),
      providerThreadId,
      runAttemptId: null,
      ordinal,
      status: "completed" as const,
      startedAt: DateTime.makeUnsafe("2026-12-06T10:00:00.000Z"),
      completedAt: DateTime.makeUnsafe("2026-12-06T10:00:10.000Z"),
      model: "claude-opus-4-7",
      tokenUsage: undefined,
      turnTokenUsage: {
        usageStatus: "complete" as const,
        usageScope: "main_agent" as const,
        hasSubagents: false,
        inputTokens: 10_000,
        cachedInputTokens: 2_000,
        cacheCreationTokens: 8_000,
        cacheCreation5mTokens: 3_000,
        cacheCreation1hTokens: 5_000,
        outputTokens: 500,
      },
    });

    const singleTurn = deriveLunaContextTelemetry({
      providerTurns: [makeTurn(1)],
      runs: [],
      visibleTurnItems: [],
      messages: [],
      contextWindow: null,
      liveUsage: null,
      model: "claude-opus-4-7",
      activeProviderThreadId: providerThreadId,
      isSubagentThread: true,
      providerDriver: "claudeAgent",
      tokenPolicy: DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
    });

    expect(singleTurn.cacheDiagnostics?.totalCacheCreationTokens).toBe(8_000);
    expect(singleTurn.cacheDiagnostics?.cacheCreation5mTokens).toBe(3_000);
    expect(singleTurn.cacheDiagnostics?.cacheCreation1hTokens).toBe(5_000);
    expect(singleTurn.cacheDiagnostics?.subagent1hWriteWarning).toBe(true);
    expect(singleTurn.cacheDiagnostics?.lowHitRateWarning).toBe(false);
    expect(singleTurn.cacheDiagnostics?.estimatedCacheSavingsUsd).toBeGreaterThan(0);
    expect(singleTurn.prefixExposure?.deferredModeActive).toBe(true);
    expect(singleTurn.prefixExposure?.deferredUnbilledEstimateTokens).toBeGreaterThan(0);

    // Claude Opus 4.7 uses Opus 4.x pricing ($5 input, $0.5 cached, $25 output) + 1.25x 5m / 2.0x 1h write tiers.
    expect(singleTurn.estimatedApiCost.label).toBe("Claude Opus 4.x");
    expect(singleTurn.estimatedApiCost.inputPerM).toBe(5);
    const expectedMinUsd =
      (3_000 * 5 * 1.25 + 5_000 * 5 * 2.0 + 2_000 * 0.5 + 500 * 25) / 1_000_000;
    expect(singleTurn.estimatedApiCost.minUsd).toBeCloseTo(expectedMinUsd, 8);

    const twoTurns = deriveLunaContextTelemetry({
      providerTurns: [makeTurn(1), makeTurn(2)],
      runs: [],
      visibleTurnItems: [],
      messages: [],
      contextWindow: null,
      liveUsage: null,
      model: "claude-opus-4-7",
      activeProviderThreadId: providerThreadId,
      isSubagentThread: true,
      providerDriver: "claudeAgent",
      tokenPolicy: DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
    });
    expect(twoTurns.cacheDiagnostics?.lowHitRateWarning).toBe(true);
  });
});
