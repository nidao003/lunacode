import "~/index.css";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  type LunaAgentPreset,
  LunaAgentPresetId,
  type LunaSquad,
} from "@t3tools/contracts/lunaAgents";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  providers: [] as Array<ServerProvider>,
  agents: [] as Array<LunaAgentPreset>,
  squads: [] as Array<LunaSquad>,
  commandMock: vi.fn(async () => ({
    _tag: "Success" as const,
    value: {
      taskId: "subagent-1",
      childThreadId: ThreadId.make("child-thread-1"),
      sequence: 1,
    },
  })),
}));

vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => Atom.make(testState.providers)) as never,
      lunaAgents: (() => Atom.make(AsyncResult.success({ agents: testState.agents }))) as never,
      lunaSquads: (() => Atom.make(AsyncResult.success({ squads: testState.squads }))) as never,
    },
  };
});

vi.mock(import("~/state/orchestration"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    delegateTaskCommand: Object.assign(actual.delegateTaskCommand, {
      permissionAtom: (() => Atom.make(true)) as never,
    }),
    launchThreadCommand: Object.assign(actual.launchThreadCommand, {
      permissionAtom: (() => Atom.make(true)) as never,
    }),
  };
});

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => testState.commandMock) as never,
}));

import { act, render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { LunaDelegationTriggerButton } from "./LunaDelegationDialog";

function makeProvider(input: {
  readonly id: string;
  readonly displayName: string;
  readonly usedPercent: number;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.id),
    driverKind: "codex",
    displayName: input.displayName,
    enabled: true,
    installed: true,
    checkedAt: "2026-12-04T00:00:00.000Z",
    status: "ready",
    auth: { status: "authenticated" },
    models: [
      {
        slug: `${input.id}-model`,
        name: `${input.displayName} Model`,
        isDefault: true,
        supportsReasoning: false,
        supportsPlanMode: false,
        capabilities: {},
      },
    ],
    supportsCustomModel: false,
    supportsWorktrees: true,
    usageLimits: {
      updatedAt: "2026-12-04T00:00:00.000Z",
      windows: [
        {
          id: "5h",
          label: "5h",
          usedPercent: input.usedPercent,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },
      ],
    },
  } as unknown as ServerProvider;
}

it("blocks exhausted cached provider delegation until switched to healthy provider, and offers workflow shortcut link", async () => {
  testState.commandMock.mockClear();
  testState.providers = [
    makeProvider({ id: "codex-a", displayName: "Codex A", usedPercent: 100 }),
    makeProvider({ id: "claude-b", displayName: "Claude B", usedPercent: 20 }),
  ];

  await using screen = await render(
    <TooltipProvider>
      <LunaDelegationTriggerButton
        environmentId={EnvironmentId.make("env-1")}
        parentThreadId={ThreadId.make("thread-1")}
        projectId={ProjectId.make("project-1")}
        canDelegateOnThread
        offersWorktree
        defaultModelSelection={{
          instanceId: ProviderInstanceId.make("codex-a"),
          model: "codex-a-model",
        }}
        getDraftPrompt={() => "检查认证边界回归"}
      />
    </TooltipProvider>,
  );

  const launcher = screen.container.querySelector(
    '[data-luna-delegate-launcher="true"]',
  ) as HTMLButtonElement | null;
  expect(launcher).not.toBeNull();

  await act(() => {
    launcher!.click();
  });

  const dialog = document.body.querySelector('[data-luna-delegation-dialog="true"]');
  expect(dialog).not.toBeNull();
  expect(dialog!.textContent).toContain("委派子代理 / 交给团队");
  expect(document.body.querySelector('[data-luna-delegation-tab="workflow"]')).toBeNull();

  const submitBtn = () =>
    document.body.querySelector('[data-luna-submit-delegation="true"]') as HTMLButtonElement | null;
  const providerSelect = document.body.querySelector(
    'select[aria-label="选择目标 Provider"]',
  ) as HTMLSelectElement | null;
  expect(providerSelect).not.toBeNull();

  // Switch explicitly to exhausted provider codex-a to verify quota guard UX.
  await act(() => {
    providerSelect!.value = "codex-a";
    providerSelect!.dispatchEvent(new Event("change", { bubbles: true }));
  });

  expect(dialog!.textContent).toContain("当前账号缓存配额已耗尽");
  expect(submitBtn()?.disabled).toBe(true);

  // Switch to healthy provider claude-b -> submit button becomes enabled (draft prompt prefilled).
  await act(() => {
    providerSelect!.value = "claude-b";
    providerSelect!.dispatchEvent(new Event("change", { bubbles: true }));
  });

  expect(dialog!.textContent).not.toContain("当前账号缓存配额已耗尽");
  expect(submitBtn()?.disabled).toBe(false);

  const workflowsLink = document.body.querySelector(
    '[data-luna-delegation-workflows-link="true"]',
  ) as HTMLButtonElement | null;
  expect(workflowsLink).not.toBeNull();
  expect(workflowsLink!.textContent).toContain("前往工作流");
});

it("applies read-only agent preset and displays squad orchestration tab", async () => {
  testState.providers = [
    makeProvider({ id: "claude-b", displayName: "Claude B", usedPercent: 15 }),
  ];
  testState.agents = [
    {
      id: LunaAgentPresetId.make("strict-reviewer"),
      name: TrimmedNonEmptyString.make("严格只读审查"),
      description: "检查越权与安全漏洞",
      accessMode: "read-only",
      delegationRole: "review",
      isolation: "shared",
      tags: ["review"],
      prompt: "严格检查权限边界，不要改动代码。",
      updatedAt: "2026-12-04T00:00:00.000Z",
    },
  ];
  testState.squads = [
    {
      id: LunaAgentPresetId.make("audit-squad"),
      name: TrimmedNonEmptyString.make("安全审查小队"),
      description: "双位只读并行检查",
      captainInstructions: "汇总所有只读报告后统一提交",
      members: [
        {
          id: TrimmedNonEmptyString.make("m-1"),
          label: TrimmedNonEmptyString.make("只读审查员"),
          accessMode: "read-only",
          delegationRole: "review",
          isolation: "shared",
          instructions: "查鉴权",
        },
      ],
      updatedAt: "2026-12-04T00:00:00.000Z",
    },
  ];

  await using screen = await render(
    <TooltipProvider>
      <LunaDelegationTriggerButton
        environmentId={EnvironmentId.make("env-1")}
        parentThreadId={ThreadId.make("thread-1")}
        projectId={ProjectId.make("project-1")}
        canDelegateOnThread
        offersWorktree
        defaultModelSelection={{
          instanceId: ProviderInstanceId.make("claude-b"),
          model: "claude-b-model",
        }}
      />
    </TooltipProvider>,
  );

  await act(() => {
    (
      screen.container.querySelector('[data-luna-delegate-launcher="true"]') as HTMLButtonElement
    ).click();
  });

  const presetSelect = document.body.querySelector(
    '[data-luna-delegation-preset-select="true"]',
  ) as HTMLSelectElement;
  await act(() => {
    presetSelect.value = "strict-reviewer";
    presetSelect.dispatchEvent(new Event("change", { bubbles: true }));
  });

  const dialog = document.body.querySelector('[data-luna-delegation-dialog="true"]')!;
  expect(dialog.textContent).toContain("只读边界 (plan + approval-required)");

  const squadTab = document.body.querySelector(
    '[data-luna-delegation-tab="squad"]',
  ) as HTMLButtonElement;
  await act(() => {
    squadTab.click();
  });

  const squadPanel = document.body.querySelector('[data-luna-delegation-panel="squad"]');
  expect(squadPanel).not.toBeNull();
  expect(squadPanel!.textContent).toContain("安全审查小队");
});
