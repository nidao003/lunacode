import "~/index.css";

import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type UsageProviderKind,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  merged: null as MergedUsage | null,
  threads: [] as ReadonlyArray<EnvironmentThreadShell>,
  refresh: vi.fn(async () => {}),
}));

vi.mock(import("~/state/usage"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useUsage: (
      _windowInput: unknown,
      _env: unknown,
      hiddenProviders?: ReadonlySet<UsageProviderKind>,
    ) => {
      const base = testState.merged!;
      const hidden = hiddenProviders ?? new Set<UsageProviderKind>();
      const visibleProviders = base.providers.filter((p) => !hidden.has(p.provider));
      const shownMerged: MergedUsage = {
        ...base,
        providers: visibleProviders,
      };
      return {
        merged: base,
        shown: {
          merged: shownMerged,
          window: { sinceDay: "2026-12-01", untilDay: "2026-12-04", resolution: "day" },
        },
        isPartial: false,
        refresh: testState.refresh,
      } as never;
    },
  };
});

vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useVisibleThreadShells: () => testState.threads,
  };
});

vi.mock(import("~/state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsWithProvidersAtom: Atom.make(new Map()) as never,
    },
  };
});

vi.mock(import("~/hooks/useSettings"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    usePrimarySettings: ((
      selector: (s: { timestampFormat: "locale"; providerInstances: [] }) => unknown,
    ) => selector({ timestampFormat: "locale", providerInstances: [] })) as never,
  };
});

import { act, render } from "../../../test/render";
import { LunaUsageAnalyticsPanel } from "./LunaUsageAnalyticsPanel";
import { LunaUsageOverviewHighlights } from "./LunaUsageOverviewHighlights";

function makeMergedUsage(): MergedUsage {
  return {
    costUsd: 12.5,
    uncachedInputTokens: 20_000,
    cachedInputTokens: 170_000,
    cacheCreationTokens: 10_000,
    outputTokens: 5_000,
    reasoningTokens: 1_200,
    totalTokens: 205_000,
    records: 42,
    sessions: 6,
    providers: [
      {
        provider: "claude",
        costUsd: 9.5,
        totalTokens: 180_000,
        records: 35,
        sessions: 5,
        costShare: 0.76,
        tokenShare: 180_000 / 205_000,
      },
      {
        provider: "codex",
        costUsd: 3.0,
        totalTokens: 25_000,
        records: 7,
        sessions: 1,
        costShare: 0.24,
        tokenShare: 25_000 / 205_000,
      },
    ],
    models: [],
    daily: [
      { day: "2026-12-01", costUsd: 1, totalTokens: 20_000, byProvider: new Map() },
      { day: "2026-12-02", costUsd: 4, totalTokens: 50_000, byProvider: new Map() },
      { day: "2026-12-03", costUsd: 7.5, totalTokens: 135_000, byProvider: new Map() },
    ],
    hourly: [],
    costQuality: {
      providerReportedShare: 1,
      modelPricedShare: 1,
      unpricedShare: 0,
      cacheSavingsUsd: 18.4,
    },
    categoryCost: { input: 2, cacheRead: 4, cacheWrite: 1, output: 5.5, unsplit: 0 },
    speedCost: { standard: 12.5, fast: 0, ultrafast: 0, premium: 0 },
    duplicateSources: [],
    contributingEnvironments: [],
    contractMismatches: [],
  };
}

describe("LunaUsageAnalyticsPanel", () => {
  it("renders cache hit KPI, sparkline and interactive provider isolation donut", async () => {
    testState.merged = makeMergedUsage();
    testState.threads = [
      {
        environmentId: EnvironmentId.make("env-1"),
        connectionPhase: "connected",
        id: ThreadId.make("t-1"),
        projectId: ProjectId.make("p-1"),
        title: "Delegated task",
        providerInstanceId: ProviderInstanceId.make("claude"),
        modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4" },
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        lineage: { relationshipToParent: "subagent", rootThreadId: ThreadId.make("t-root") },
        forkedFrom: null,
        linkOrigin: null,
        delegatedFrom: null,
        workflowRun: null,
        activeProviderThreadId: null,
        latestRun: null,
        runtime: null,
        latestUserMessageAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingBackgroundTasks: [],
        providerInstanceHistory: [],
        goal: null,
        itemCount: 1,
        visibleItemCount: 1,
        createdAt: "2026-12-03T12:00:00.000Z",
        updatedAt: "2026-12-03T12:00:00.000Z",
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        unsettledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        pullRequests: [],
        deletedAt: null,
      } as unknown as EnvironmentThreadShell,
    ];

    await using screen = await render(<LunaUsageAnalyticsPanel embedded />);

    const cacheHit = screen.container.querySelector('[data-luna-cache-hit-rate="true"]');
    expect(cacheHit?.textContent).toMatch(/85(\.0)?%/);
    expect(screen.container.querySelector('svg[aria-label="趋势线"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-luna-donut-chart="Token 构成"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-luna-donut-chart="按 Provider"]')).not.toBeNull();

    const claudeLegend = screen.container.querySelector(
      '[data-luna-donut-legend="claude"]',
    ) as HTMLButtonElement | null;
    expect(claudeLegend).not.toBeNull();

    await act(() => {
      claudeLegend!.click();
    });

    expect(screen.container.textContent).toContain("再次点击恢复全部");
    expect(screen.container.textContent).toContain("查看全部 Provider");
    expect(screen.container.textContent).toContain("估算值 · 非账单");

    // 53-week Token activity heatmap & mode switching
    const heatmap = screen.container.querySelector('[data-luna-activity-heatmap="true"]');
    expect(heatmap).not.toBeNull();
    expect(heatmap?.getAttribute("data-luna-activity-mode")).toBe("daily");

    const weeklyBtn = screen.container.querySelector(
      '[data-luna-activity-mode-btn="weekly"]',
    ) as HTMLButtonElement | null;
    expect(weeklyBtn).not.toBeNull();
    await act(() => {
      weeklyBtn!.click();
    });
    expect(heatmap?.getAttribute("data-luna-activity-mode")).toBe("weekly");

    // Switch into per-Provider Bento mode
    const claudeBentoTab = screen.container.querySelector(
      '[data-luna-usage-bento-tab="claude"]',
    ) as HTMLButtonElement | null;
    expect(claudeBentoTab).not.toBeNull();
    await act(() => {
      claudeBentoTab!.click();
    });

    const bentoCard = screen.container.querySelector('[data-luna-provider-bento="claude"]');
    expect(bentoCard).not.toBeNull();
    expect(bentoCard?.textContent).toContain("近 1 天 Tokens");
    expect(bentoCard?.textContent).toContain("30 天 Tokens");
    expect(bentoCard?.textContent).toContain("53 周累计 Tokens");
    expect(bentoCard?.textContent).toContain("估算值 · 非账单");
  });

  it("calls onChangeHiddenProviders when isolating and restoring in UsagePage highlights", async () => {
    const merged = makeMergedUsage();
    const onChangeHiddenProviders = vi.fn();

    await using screen = await render(
      <LunaUsageOverviewHighlights
        merged={merged}
        metric="tokens"
        hiddenProviders={new Set()}
        onChangeHiddenProviders={onChangeHiddenProviders}
      />,
    );

    const cacheHit = screen.container.querySelector('[data-luna-usage-page-cache-hit="true"]');
    expect(cacheHit?.textContent).toMatch(/85(\.0)?%/);

    const codexBtn = screen.container.querySelector(
      '[data-luna-donut-legend="codex"]',
    ) as HTMLButtonElement | null;
    expect(codexBtn).not.toBeNull();

    await act(() => {
      codexBtn!.click();
    });

    expect(onChangeHiddenProviders).toHaveBeenCalledWith(["claude"]);
  });
});
