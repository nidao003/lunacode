import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
  listCompactableAutoCompactionDrivers,
  LunaAutoCompactionConfig,
  resolveLunaAutoCompactionForDriver,
  withLunaAutoCompactionDriverOverride,
} from "@t3tools/contracts/lunaAutoCompaction";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_AUTO_COMPACTION_RECORD,
  evaluateAutoCompaction,
  resolveAutoCompactionThreshold,
  type AutoCompactionRecords,
} from "./autoCompactionLogic.ts";

const NOW_MS = Date.parse("2026-12-06T12:00:00.000Z");
const decodeConfig = Schema.decodeSync(LunaAutoCompactionConfig);
const at = (offsetMs = 0) => DateTime.makeUnsafe(NOW_MS + offsetMs);
const threadId = ThreadId.make("auto-compact-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread-1");
const modelSelection = { instanceId, model: "gpt-5.4" };

function makeProvider(
  options: {
    readonly instanceId?: ProviderInstanceId;
    readonly driver?: string;
    readonly supportsCompact?: boolean;
  } = {},
): Pick<ServerProvider, "instanceId" | "driver" | "slashCommands"> {
  return {
    instanceId: options.instanceId ?? instanceId,
    driver: ProviderDriverKind.make(options.driver ?? "codex"),
    slashCommands: options.supportsCompact === false ? [] : [{ name: "compact", description: "" }],
  };
}

function makeRecords(
  overrides: {
    readonly usedTokens?: number;
    readonly maxTokens?: number;
    readonly messageText?: string;
    readonly providerDriver?: string;
    readonly threadIdOverride?: ThreadId;
    readonly runIdOverride?: RunId;
    readonly usageUpdatedOffsetMs?: number;
    readonly afterTokenCount?: number;
  } = {},
): AutoCompactionRecords {
  const effectiveThreadId = overrides.threadIdOverride ?? threadId;
  const effectiveRunId = overrides.runIdOverride ?? runId;
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  const driver = ProviderDriverKind.make(overrides.providerDriver ?? "codex");

  return {
    thread: {
      id: effectiveThreadId,
      projectId: ProjectId.make("project-1"),
      title: "Auto compaction thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: {
        rootThreadId: effectiveThreadId,
        parentThreadId: null,
        relationshipToParent: null,
      },
      forkedFrom: null,
      createdAt: at(-60_000),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: effectiveRunId,
        threadId: effectiveThreadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-60_000),
        startedAt: at(-60_000),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId: effectiveThreadId,
        runId: effectiveRunId,
        nodeId,
        role: "user",
        text: overrides.messageText ?? "Refactor the module",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-60_000),
        updatedAt: at(-60_000),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: effectiveThreadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-60_000),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-60_000),
        completedAt: at(),
        tokenUsage: {
          usedTokens: overrides.usedTokens ?? 360_000,
          ...(overrides.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
          updatedAt: DateTime.formatIso(at(overrides.usageUpdatedOffsetMs ?? 0)),
        },
      },
    ],
    runtimeRequests: [],
    turnItems:
      overrides.afterTokenCount !== undefined
        ? [
            {
              id: TurnItemId.make("compact-item-1"),
              threadId: effectiveThreadId,
              runId: effectiveRunId,
              nodeId,
              providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: "Compacted",
              startedAt: at(-10_000),
              completedAt: at(),
              updatedAt: at(),
              type: "compaction",
              driver,
              beforeTokenCount: 360_000,
              afterTokenCount: overrides.afterTokenCount,
            },
          ]
        : [],
    contextTransfers: [],
  };
}

describe("resolveAutoCompactionThreshold", () => {
  it("caps 1M context windows at thresholdTokens instead of waiting for 80%", () => {
    expect(
      resolveAutoCompactionThreshold({ thresholdPercent: 80, thresholdTokens: 350_000 }, 1_000_000),
    ).toBe(350_000);
  });

  it("uses percentage threshold for smaller context windows", () => {
    expect(
      resolveAutoCompactionThreshold({ thresholdPercent: 80, thresholdTokens: 350_000 }, 200_000),
    ).toBe(160_000);
  });
});

describe("evaluateAutoCompaction", () => {
  const enabledConfig = {
    ...DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
    enabled: true,
    thresholdPercent: 80,
    thresholdTokens: 350_000,
    minGainPercent: 10,
    maxConsecutiveFailsafe: 2,
    cooldownSeconds: 60,
  };

  it("stays disabled by default (opt-in)", () => {
    const decision = evaluateAutoCompaction({
      config: DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
      records: makeRecords({ usedTokens: 450_000, maxTokens: 1_000_000 }),
      providers: [makeProvider()],
      currentRecord: null,
      nowMs: NOW_MS,
    });
    expect(decision.kind).toBe("noop");
  });

  it("triggers compaction for any provider advertising /compact once threshold is crossed", () => {
    const decision = evaluateAutoCompaction({
      config: enabledConfig,
      records: makeRecords({ usedTokens: 165_000, maxTokens: 200_000 }),
      providers: [makeProvider()],
      currentRecord: null,
      nowMs: NOW_MS,
    });
    expect(decision.kind).toBe("compact");
    if (decision.kind === "compact") {
      expect(decision.usedTokens).toBe(165_000);
      expect(decision.effectiveThreshold).toBe(160_000);
      expect(decision.nextRecord.autoCompactCount).toBe(1);
      expect(decision.nextRecord.pendingVerification?.beforeTokens).toBe(165_000);
    }
  });

  it("skips providers without /compact, discussion threads, and /compact turns", () => {
    expect(
      evaluateAutoCompaction({
        config: enabledConfig,
        records: makeRecords({ usedTokens: 400_000, maxTokens: 1_000_000 }),
        providers: [makeProvider({ supportsCompact: false })],
        currentRecord: null,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("noop");

    expect(
      evaluateAutoCompaction({
        config: enabledConfig,
        records: makeRecords({
          usedTokens: 400_000,
          maxTokens: 1_000_000,
          threadIdOverride: ThreadId.make("luna-disc:room-1:member-a"),
        }),
        providers: [makeProvider()],
        currentRecord: null,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("noop");

    expect(
      evaluateAutoCompaction({
        config: enabledConfig,
        records: makeRecords({
          usedTokens: 400_000,
          maxTokens: 1_000_000,
          messageText: "/compact",
        }),
        providers: [makeProvider()],
        currentRecord: null,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("noop");
  });

  it("trips low_gain fuse when compaction fails to reduce tokens enough", () => {
    const first = evaluateAutoCompaction({
      config: enabledConfig,
      records: makeRecords({ usedTokens: 360_000, maxTokens: 1_000_000 }),
      providers: [makeProvider()],
      currentRecord: EMPTY_AUTO_COMPACTION_RECORD,
      nowMs: NOW_MS - 120_000,
    });
    expect(first.kind).toBe("compact");

    // Next turn finishes with 352K (only ~2.2% reduction, still >= 350K threshold).
    const afterCompact = evaluateAutoCompaction({
      config: enabledConfig,
      records: makeRecords({
        usedTokens: 352_000,
        maxTokens: 1_000_000,
        afterTokenCount: 352_000,
      }),
      providers: [makeProvider()],
      currentRecord: first.nextRecord,
      nowMs: NOW_MS,
    });
    expect(afterCompact.kind).toBe("noop");
    expect(afterCompact.nextRecord.fuseTrippedReason).toBe("low_gain");
  });

  it("trips max_compactions fuse when hitting maxConsecutiveFailsafe", () => {
    const decision = evaluateAutoCompaction({
      config: enabledConfig,
      records: makeRecords({ usedTokens: 380_000, maxTokens: 1_000_000 }),
      providers: [makeProvider()],
      currentRecord: {
        ...EMPTY_AUTO_COMPACTION_RECORD,
        providerThreadId,
        autoCompactCount: 2,
        lastCompactedAtMs: NOW_MS - 120_000,
      },
      nowMs: NOW_MS,
    });
    expect(decision.kind).toBe("trip_fuse");
    if (decision.kind === "trip_fuse") {
      expect(decision.reason).toBe("max_compactions");
    }
  });

  it("respects cooldownSeconds between consecutive auto-compactions", () => {
    const decision = evaluateAutoCompaction({
      config: enabledConfig,
      records: makeRecords({ usedTokens: 380_000, maxTokens: 1_000_000 }),
      providers: [makeProvider()],
      currentRecord: {
        ...EMPTY_AUTO_COMPACTION_RECORD,
        providerThreadId,
        autoCompactCount: 1,
        lastCompactedAtMs: NOW_MS - 15_000,
      },
      nowMs: NOW_MS,
    });
    expect(decision.kind).toBe("noop");
  });

  it("applies per-CLI driver overrides on top of global config", () => {
    const codexDriver = ProviderDriverKind.make("codex");
    const claudeDriver = ProviderDriverKind.make("claudeAgent");

    // Global OFF, Codex override ON with lower 200K ceiling.
    const onlyCodexConfig = withLunaAutoCompactionDriverOverride(
      DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
      codexDriver,
      { enabled: true, thresholdTokens: 200_000 },
    );

    const codexDecision = evaluateAutoCompaction({
      config: onlyCodexConfig,
      records: makeRecords({ usedTokens: 210_000, maxTokens: 1_000_000, providerDriver: "codex" }),
      providers: [makeProvider({ driver: "codex" })],
      currentRecord: null,
      nowMs: NOW_MS,
    });
    expect(codexDecision.kind).toBe("compact");
    if (codexDecision.kind === "compact") {
      expect(codexDecision.effectiveThreshold).toBe(200_000);
    }

    const claudeSkipped = evaluateAutoCompaction({
      config: onlyCodexConfig,
      records: makeRecords({
        usedTokens: 420_000,
        maxTokens: 1_000_000,
        providerDriver: "claudeAgent",
      }),
      providers: [makeProvider({ driver: "claudeAgent" })],
      currentRecord: null,
      nowMs: NOW_MS,
    });
    expect(claudeSkipped.kind).toBe("noop");

    // Global ON, Claude override OFF.
    const claudeMutedConfig = withLunaAutoCompactionDriverOverride(enabledConfig, claudeDriver, {
      enabled: false,
    });
    expect(
      evaluateAutoCompaction({
        config: claudeMutedConfig,
        records: makeRecords({
          usedTokens: 420_000,
          maxTokens: 1_000_000,
          providerDriver: "claudeAgent",
        }),
        providers: [makeProvider({ driver: "claudeAgent" })],
        currentRecord: null,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("noop");
    expect(
      evaluateAutoCompaction({
        config: claudeMutedConfig,
        records: makeRecords({
          usedTokens: 420_000,
          maxTokens: 1_000_000,
          providerDriver: "codex",
        }),
        providers: [makeProvider({ driver: "codex" })],
        currentRecord: null,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("compact");
  });
});

describe("LunaAutoCompaction per-CLI helpers", () => {
  it("merges driver overrides, resets back to global, and round-trips schema", () => {
    const codexDriver = ProviderDriverKind.make("codex");
    const updated = withLunaAutoCompactionDriverOverride(
      DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
      codexDriver,
      { enabled: true, thresholdTokens: 180_000, degradationWarningCompactions: 3 },
    );

    const decoded = decodeConfig(updated);
    expect(resolveLunaAutoCompactionForDriver(decoded, codexDriver)).toEqual({
      enabled: true,
      thresholdPercent: 80,
      thresholdTokens: 180_000,
      minGainPercent: 10,
      maxConsecutiveFailsafe: 2,
      cooldownSeconds: 60,
      degradationWarningCompactions: 3,
    });
    expect(resolveLunaAutoCompactionForDriver(decoded, "claudeAgent").enabled).toBe(false);

    const cleared = withLunaAutoCompactionDriverOverride(decoded, codexDriver, null);
    expect(cleared.driverOverrides).toBeUndefined();
    expect(resolveLunaAutoCompactionForDriver(cleared, codexDriver)).toEqual({
      enabled: false,
      thresholdPercent: 80,
      thresholdTokens: 350_000,
      minGainPercent: 10,
      maxConsecutiveFailsafe: 2,
      cooldownSeconds: 60,
      degradationWarningCompactions: 2,
    });
  });

  it("lists unique compact-capable installed/enabled drivers plus existing overrides", () => {
    const opencodeDriver = ProviderDriverKind.make("opencode");
    const config = withLunaAutoCompactionDriverOverride(
      DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
      opencodeDriver,
      { enabled: false },
    );
    const list = listCompactableAutoCompactionDrivers(
      [
        {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          slashCommands: [{ name: "compact" }],
        },
        {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          installed: true,
          slashCommands: [{ name: "compact" }],
        },
        {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          installed: true,
          slashCommands: [{ name: "compact" }],
        },
        {
          driver: ProviderDriverKind.make("cursor"),
          enabled: true,
          installed: false,
          slashCommands: [{ name: "compact" }],
        },
        {
          driver: ProviderDriverKind.make("grok"),
          enabled: true,
          installed: true,
          slashCommands: [],
        },
      ],
      config,
    );

    expect(list.map((entry) => entry.driver)).toEqual(["claudeAgent", "codex", "opencode"]);
    expect(list.find((entry) => entry.driver === "opencode")?.hasOverride).toBe(true);
    expect(list.find((entry) => entry.driver === "codex")?.hasOverride).toBe(false);
  });
});
