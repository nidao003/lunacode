import "~/index.css";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import type { LunaTask } from "@t3tools/contracts/lunaTasks";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  search: {} as { new?: string; task?: string },
  navigations: [] as Array<unknown>,
  commands: [] as Array<{ readonly label: string; readonly payload: unknown }>,
  tasks: [] as Array<LunaTask>,
  agents: [] as Array<LunaAgentPreset>,
  squads: [] as Array<LunaSquad>,
}));

vi.mock(import("@tanstack/react-router"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    Link: (({ children, to, ...rest }: { children?: ReactNode; to?: string }) => (
      <a href={typeof to === "string" ? to : "#"} {...(rest as Record<string, unknown>)}>
        {children}
      </a>
    )) as never,
    useSearch: (() => testState.search) as never,
    useNavigate: (() => (opts: { search?: { new?: string; task?: string }; to?: string }) => {
      testState.navigations.push(opts);
      if (opts.search) {
        testState.search = opts.search;
      }
    }) as never,
  };
});

vi.mock(import("~/state/environments"), async (original) => {
  const actual = await original();
  const envId = EnvironmentId.make("env-tasks-1");
  return {
    ...actual,
    usePrimaryEnvironmentId: () => envId,
    useConnectedEnvironmentIds: () => [envId],
  };
});

vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  const envId = EnvironmentId.make("env-tasks-1");
  const projId = ProjectId.make("proj-1");
  return {
    ...actual,
    useProjects: () => [
      {
        id: projId,
        environmentId: envId,
        title: "LunaCore",
        workspaceRoot: "/tmp/lunacore",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        archivedAt: null,
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      },
    ],
  };
});

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const providersAtom = Atom.make([
    {
      instanceId: ProviderInstanceId.make("codex"),
      driverKind: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-04T00:00:00.000Z",
      models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, isDefault: true }],
      slashCommands: [],
      skills: [],
    },
  ]);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom) as never,
      lunaTasks: (() =>
        Atom.make(AsyncResult.success({ directory: "/tmp", tasks: testState.tasks }))) as never,
      lunaAgents: (() =>
        Atom.make(AsyncResult.success({ directory: "/tmp", agents: testState.agents }))) as never,
      lunaSquads: (() =>
        Atom.make(AsyncResult.success({ directory: "/tmp", squads: testState.squads }))) as never,
      createLunaTask: Object.assign(actual.serverEnvironment.createLunaTask, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      updateLunaTask: Object.assign(actual.serverEnvironment.updateLunaTask, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      transitionLunaTask: Object.assign(actual.serverEnvironment.transitionLunaTask, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      startLunaTask: Object.assign(actual.serverEnvironment.startLunaTask, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      deleteLunaTask: Object.assign(actual.serverEnvironment.deleteLunaTask, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
    },
  };
});

vi.mock(import("~/state/use-atom-command"), (() => ({
  useAtomCommand:
    (_command: unknown, opts?: { readonly label?: string }) => async (payload: unknown) => {
      testState.commands.push({ label: opts?.label ?? "unknown", payload });
      const rawInput = (payload as { readonly input?: Record<string, unknown> } | undefined)?.input;
      if (opts?.label === "create luna task" && rawInput) {
        return {
          _tag: "Success" as const,
          value: {
            task: {
              id: "task-created-1",
              shortId: "taskcr",
              title: rawInput.title,
              details: rawInput.details ?? "",
              status: "pending",
              executor: rawInput.executor ?? { kind: "unassigned" },
              dependsOn: rawInput.dependsOn ?? [],
              launchMode: rawInput.launchMode ?? "execute",
              workspaceMode: rawInput.workspaceMode ?? "root",
              attempts: [],
              createdAt: "2026-12-04T00:00:00.000Z",
              updatedAt: "2026-12-04T00:00:00.000Z",
            },
          },
        };
      }
      if (opts?.label === "start luna task" && rawInput) {
        return {
          _tag: "Success" as const,
          value: {
            task: testState.tasks[0],
            threadId: ThreadId.make("thread-started-9"),
          },
        };
      }
      return { _tag: "Success" as const, value: {} };
    },
})) as never);

import { act, render } from "../../../test/render";
import { LunaTasksPage } from "./LunaTasksPage";

describe("LunaTasksPage", () => {
  it("renders 4 board columns, opens inline quick add with N, and forces planOnly banner on blocked dependency start", async () => {
    const depTask: LunaTask = {
      id: "task-dep-1" as LunaTask["id"],
      shortId: "dep111",
      title: "前置数据库迁移",
      details: "",
      status: "pending",
      projectId: ProjectId.make("proj-1"),
      executor: { kind: "unassigned" },
      dependsOn: [],
      launchMode: "execute",
      workspaceMode: "root",
      attempts: [],
      createdAt: "2026-12-04T01:00:00.000Z",
      updatedAt: "2026-12-04T01:00:00.000Z",
    };
    const blockedTask: LunaTask = {
      id: "task-main-2" as LunaTask["id"],
      shortId: "main22",
      title: "接入看板前端",
      details: "依赖前置迁移",
      status: "pending",
      projectId: ProjectId.make("proj-1"),
      executor: { kind: "unassigned" },
      dependsOn: [depTask.id],
      launchMode: "execute",
      workspaceMode: "root",
      attempts: [],
      createdAt: "2026-12-04T02:00:00.000Z",
      updatedAt: "2026-12-04T02:00:00.000Z",
    };
    const abandonedTask: LunaTask = {
      id: "task-aban-3" as LunaTask["id"],
      shortId: "aban33",
      title: "已废弃方案",
      details: "",
      status: "abandoned",
      abandonReason: "重复",
      executor: { kind: "unassigned" },
      dependsOn: [],
      launchMode: "execute",
      workspaceMode: "root",
      attempts: [],
      createdAt: "2026-12-04T00:30:00.000Z",
      updatedAt: "2026-12-04T00:30:00.000Z",
    };

    testState.tasks = [depTask, blockedTask, abandonedTask];
    testState.commands = [];
    testState.navigations = [];

    await using screen = await render(<LunaTasksPage />);

    // 4 main columns visible; abandoned hidden by default
    expect(screen.container.querySelector('[data-luna-task-column="pending"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-luna-task-column="running"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-luna-task-column="review"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-luna-task-column="done"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-luna-task-column="abandoned"]')).toBeNull();

    // Toggle abandoned column
    const abandonedBtn = screen.container.querySelector(
      '[data-luna-tasks-toggle-abandoned="true"]',
    ) as HTMLButtonElement | null;
    expect(abandonedBtn).not.toBeNull();
    await act(() => {
      abandonedBtn!.click();
    });
    expect(screen.container.querySelector('[data-luna-task-column="abandoned"]')).not.toBeNull();

    // Press N shortcut for inline quick add
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    expect(screen.container.querySelector('[data-luna-task-quick-add="true"]')).not.toBeNull();

    // Open launch dialog for blockedTask -> shows planOnly warning banner
    const startBtn = screen.container.querySelector(
      `[data-luna-task-start="${blockedTask.id}"]`,
    ) as HTMLButtonElement | null;
    expect(startBtn).not.toBeNull();
    await act(() => {
      startBtn!.click();
    });

    const launchDialog = document.body.querySelector('[data-luna-task-launch-dialog="true"]');
    expect(launchDialog).not.toBeNull();
    expect(document.body.querySelector('[data-luna-task-plan-only-banner="true"]')).not.toBeNull();

    const confirmLaunchBtn = document.body.querySelector(
      '[data-luna-confirm-task-launch="true"]',
    ) as HTMLButtonElement | null;
    expect(confirmLaunchBtn).not.toBeNull();
    await act(() => {
      confirmLaunchBtn!.click();
    });

    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        label: "start luna task",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            id: blockedTask.id,
            launchMode: "plan",
            workspaceMode: "root",
          }),
        }),
      }),
    );
  });
});
