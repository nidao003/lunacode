import "~/index.css";

import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  tab: "now" as "now" | "stats",
  projects: [] as ReadonlyArray<EnvironmentProject>,
  threads: [] as ReadonlyArray<EnvironmentThreadShell>,
  tasks: [] as ReadonlyArray<ScheduledTask>,
  approvals: [] as ReadonlyArray<ThreadPendingApproval>,
  commands: [] as Array<{ readonly type: string; readonly payload: unknown }>,
}));

vi.mock(import("@tanstack/react-router"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSearch: (() => ({ tab: testState.tab })) as never,
    useNavigate: (() => (opts: { search?: { tab?: "now" | "stats" } }) => {
      if (opts.search?.tab) {
        testState.tab = opts.search.tab;
      }
    }) as never,
    Link: (({ children, ...rest }: { children?: React.ReactNode }) => (
      <a href="#mock" {...rest}>
        {children}
      </a>
    )) as never,
  };
});

vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useProjects: () => testState.projects,
    useVisibleThreadShells: () => testState.threads,
  };
});

vi.mock(import("~/state/environments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironments: (() => ({
      environments: [
        {
          environmentId: EnvironmentId.make("env-1"),
          label: "Local",
          connection: { phase: "connected" },
          serverConfig: { providers: [] },
        },
      ],
    })) as never,
  };
});

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      scheduledTasksLive: (() =>
        Atom.make(
          AsyncResult.success({
            tasks: testState.tasks,
            timeZone: "Asia/Shanghai",
          }),
        )) as never,
    },
  };
});

vi.mock(import("~/state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      pendingRequestsAtom: (() =>
        Atom.make({
          approvals: testState.approvals,
          userInputs: [],
        })) as never,
    },
  };
});

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("~/state/use-atom-command"), (() => ({
  useAtomCommand:
    (command: unknown, opts?: { readonly label?: string }) => async (payload: unknown) => {
      testState.commands.push({
        type:
          opts?.label ?? (typeof command === "object" && command !== null ? "command" : "unknown"),
        payload,
      });
      return { _tag: "Success" as const, value: {} };
    },
})) as never);

vi.mock(import("~/hooks/useSettings"), (() => ({
  usePrimarySettings: (
    selector: (s: { timestampFormat: "locale"; providerInstances: [] }) => unknown,
  ) => selector({ timestampFormat: "locale", providerInstances: [] }),
})) as never);

vi.mock(import("~/uiStateStore"), (() => ({
  useUiStateStore: (
    selector: (s: { threadLastVisitedAtById: Record<string, string> }) => unknown,
  ) => selector({ threadLastVisitedAtById: {} }),
})) as never);

vi.mock(import("~/state/presentation"), (() => ({
  environmentPresentations: {
    presentationsWithProvidersAtom: Atom.make(new Map()),
  },
})) as never);

vi.mock(import("~/state/usage"), (() => ({
  useUsage: () => ({
    merged: {
      costUsd: 1,
      uncachedInputTokens: 100,
      cachedInputTokens: 900,
      cacheCreationTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
      totalTokens: 1050,
      records: 2,
      sessions: 1,
      providers: [],
      models: [],
      daily: [],
      hourly: [],
      costQuality: {
        providerReportedShare: 1,
        modelPricedShare: 1,
        unpricedShare: 0,
        cacheSavingsUsd: 0.2,
      },
      categoryCost: { input: 0.1, cacheRead: 0.1, cacheWrite: 0, output: 0.8, unsplit: 0 },
      speedCost: { standard: 1, fast: 0, ultrafast: 0, premium: 0 },
      duplicateSources: [],
      contributingEnvironments: [],
      contractMismatches: [],
    },
    shown: null,
    isPartial: false,
    refresh: async () => {},
  }),
})) as never);

import { act, render } from "../../../test/render";
import { LunaOverviewPage } from "./LunaOverviewPage";

const ENV_ID = EnvironmentId.make("env-1");
const PROJ_ID = ProjectId.make("proj-1");

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    connectionPhase: "connected",
    id: ThreadId.make(id),
    projectId: PROJ_ID,
    title: id,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { relationshipToParent: "root", rootThreadId: ThreadId.make(id) },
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
    createdAt: "2026-12-04T09:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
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
    ...overrides,
  } as EnvironmentThreadShell;
}

describe("LunaOverviewPage", () => {
  it("renders KPI cards, filters sections, submits inline approval and switches to stats tab", async () => {
    testState.tab = "now";
    testState.commands = [];
    testState.projects = [
      {
        environmentId: ENV_ID,
        id: PROJ_ID,
        title: TrimmedNonEmptyString.make("lunacode"),
        workspaceRoot: TrimmedNonEmptyString.make("/repo"),
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      } as EnvironmentProject,
    ];
    testState.threads = [
      makeThread("waiting-thread", { title: "等审批任务", hasPendingApprovals: true }),
      makeThread("running-thread", {
        title: "正在执行",
        runtime: { status: "running", providerName: "Codex" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("unread-thread", {
        title: "已完成未看",
        lastVisitedAt: "2026-12-04T09:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-12-04T11:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
    ];
    testState.tasks = [
      {
        id: ScheduledTaskId.make("task-1"),
        title: "晨间巡检",
        enabled: true,
        projectId: PROJ_ID,
        schedule: { kind: "cron", expression: "0 9 * * *" },
        nextRunAt: "2026-12-05T01:00:00.000Z",
      } as unknown as ScheduledTask,
    ];
    testState.approvals = [
      {
        requestId: RuntimeRequestId.make("req-approve-1"),
        requestKind: "command",
        createdAt: "2026-12-04T10:00:00.000Z",
        detail: "pnpm test",
        responseCapability: "live",
      },
    ];

    await using screen = await render(<LunaOverviewPage />);

    expect(
      screen.container.querySelector('[data-luna-overview-kpi="waiting"]')?.textContent,
    ).toContain("1");
    expect(
      screen.container.querySelector('[data-luna-overview-kpi="running"]')?.textContent,
    ).toContain("1");
    expect(
      screen.container.querySelector('[data-luna-overview-kpi="upcoming"]')?.textContent,
    ).toContain("1");
    expect(
      screen.container.querySelector('[data-luna-overview-kpi="unread"]')?.textContent,
    ).toContain("1");

    // Click Approve inside waiting row.
    const waitingRow = screen.container.querySelector(
      '[data-luna-overview-waiting-row="waiting-thread"]',
    );
    expect(waitingRow).not.toBeNull();
    expect(waitingRow!.textContent).toContain("pnpm test");

    const approveBtn = Array.from(waitingRow!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Approve"),
    );
    expect(approveBtn).toBeDefined();
    await act(() => {
      approveBtn!.click();
    });

    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          input: expect.objectContaining({
            requestId: "req-approve-1",
            decision: "accept",
          }),
        }),
      }),
    );

    // Clicking KPI filters down to waiting section only.
    const waitingKpi = screen.container.querySelector(
      '[data-luna-overview-kpi="waiting"]',
    ) as HTMLButtonElement;
    await act(() => {
      waitingKpi.click();
    });
    expect(screen.container.querySelector('[data-luna-overview-section="running"]')).toBeNull();

    // Switching to stats tab displays usage analytics panel.
    const statsTab = screen.container.querySelector(
      '[data-luna-overview-tab="stats"]',
    ) as HTMLButtonElement;
    await act(() => {
      statsTab.click();
    });
    await screen.rerender(<LunaOverviewPage />);
    expect(
      screen.container.querySelector('[data-luna-usage-analytics-panel="true"]'),
    ).not.toBeNull();
  });
});
