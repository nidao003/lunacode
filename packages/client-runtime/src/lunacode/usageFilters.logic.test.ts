import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  USAGE_CONTRACT_VERSION,
  USAGE_UNATTRIBUTED_PROJECT,
  UsageDay,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import type { LunaAccountInstanceSummary } from "./multiAccount.logic.ts";
import {
  buildUsageAccountOptions,
  buildUsageProjectOptions,
  resolveSelectedProjectFilter,
  resolveSelectedSourcePaths,
} from "./usageFilters.logic.ts";

function makeAccountSummary(
  id: string,
  driver: string,
  displayName: string,
  email: string | null = null,
): LunaAccountInstanceSummary {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(driver),
    displayName,
    enabled: true,
    authStatus: "authenticated",
    authStateKind: "authenticated",
    authLabel: displayName,
    accountEmail: email,
    authTypeLabel: null,
    versionLabel: null,
    accentColor: null,
    hasDuplicateDisplayName: false,
    isolationKind: "isolated",
    isolationDetail: "",
    quotaBadges: [],
    usageCheckedAt: null,
  };
}

describe("usageFilters.logic", () => {
  it("maps source instanceIds to readable account options including shared directories", () => {
    const accounts = buildUsageAccountOptions({
      environments: [
        {
          environmentId: EnvironmentId.make("local"),
          label: "Local",
          summary: {
            contractVersion: USAGE_CONTRACT_VERSION,
            readAt: "2026-12-07T00:00:00Z",
            timeZone: "UTC",
            sinceDay: "2026-12-01" as UsageDay,
            untilDay: "2026-12-07" as UsageDay,
            buckets: [],
            sources: [
              {
                fingerprint: {
                  hostId: "mac",
                  provider: "claude",
                  resolvedHomePath: "/Users/me/.claude-work/projects",
                  volumeId: "1:1",
                },
                status: "ok",
                scannedFiles: 2,
                skippedFiles: 0,
                malformedRecords: 0,
                distinctSessions: 3,
                message: null,
                instanceIds: [ProviderInstanceId.make("claude-work")],
              },
              {
                fingerprint: {
                  hostId: "mac",
                  provider: "codex",
                  resolvedHomePath: "/Users/me/.codex/sessions",
                  volumeId: "1:1",
                },
                status: "ok",
                scannedFiles: 1,
                skippedFiles: 0,
                malformedRecords: 0,
                distinctSessions: 2,
                message: null,
                instanceIds: [
                  ProviderInstanceId.make("codex"),
                  ProviderInstanceId.make("codex-alt"),
                ],
              },
            ],
            pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 1 },
            scanDurationMs: 1,
          },
        },
      ],
      accountSummaries: [
        makeAccountSummary("claude-work", "claudeAgent", "Work", "work@example.com"),
        makeAccountSummary("codex", "codex", "Codex"),
        makeAccountSummary("codex-alt", "codex", "Alt"),
      ],
      maskEmails: true,
    });

    expect(accounts).toHaveLength(2);
    expect(accounts[0]?.isShared).toBe(true);
    expect(accounts[0]?.label).toBe("Codex · 共享目录 (Codex / Alt)");
    expect(accounts[1]?.isShared).toBe(false);
    expect(accounts[1]?.label).toBe("Claude Code · Work");
    expect(accounts[1]?.detail).toBe("wor***@example.com");

    expect(resolveSelectedSourcePaths(new Set([accounts[1]!.key]), accounts)).toEqual([
      "/Users/me/.claude-work/projects",
    ]);
  });

  it("groups subdirectories and worktrees under registered projects and keeps unattributed last", () => {
    const options = buildUsageProjectOptions({
      mergedProjects: [
        {
          cwd: "/Users/me/repos/t3code",
          costUsd: 12,
          cacheSavingsUsd: 2,
          totalTokens: 1000,
          tokens: {
            uncachedInputTokens: 200,
            cachedInputTokens: 600,
            cacheCreationTokens: 0,
            outputTokens: 200,
            reasoningTokens: 0,
          },
          records: 4,
          sessions: 2,
          providers: ["claude"],
          sourcePaths: ["/Users/me/.claude/projects"],
          costShare: 0.4,
          tokenShare: 0.5,
        },
        {
          cwd: "/Users/me/.t3/worktrees/t3code/feat-usage",
          costUsd: 8,
          cacheSavingsUsd: 1,
          totalTokens: 500,
          tokens: {
            uncachedInputTokens: 100,
            cachedInputTokens: 300,
            cacheCreationTokens: 0,
            outputTokens: 100,
            reasoningTokens: 0,
          },
          records: 2,
          sessions: 1,
          providers: ["codex"],
          sourcePaths: ["/Users/me/.codex/sessions"],
          costShare: 0.25,
          tokenShare: 0.25,
        },
        {
          cwd: USAGE_UNATTRIBUTED_PROJECT,
          costUsd: 30,
          cacheSavingsUsd: 0,
          totalTokens: 500,
          tokens: {
            uncachedInputTokens: 400,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 100,
            reasoningTokens: 0,
          },
          records: 1,
          sessions: 1,
          providers: ["antigravity"],
          sourcePaths: [],
          costShare: 0.35,
          tokenShare: 0.25,
        },
      ],
      registeredProjects: [{ workspaceRoot: "/Users/me/repos/t3code", title: "LunaCode" }],
    });

    expect(options.map((o) => [o.label, o.costUsd, o.isRegistered, o.isUnattributed])).toEqual([
      ["LunaCode", 20, true, false],
      ["未归属项目 / 其他", 30, false, true],
    ]);
    expect(resolveSelectedProjectFilter(new Set([options[0]!.key]), options)).toEqual([
      "/Users/me/.t3/worktrees/t3code/feat-usage",
      "/Users/me/repos/t3code",
    ]);
  });
});
