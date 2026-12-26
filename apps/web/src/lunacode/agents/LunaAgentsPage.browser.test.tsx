import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  tab: "agents" as "agents" | "squads",
  agents: [] as Array<LunaAgentPreset>,
  squads: [] as Array<LunaSquad>,
  commands: [] as Array<{ readonly label: string; readonly payload: unknown }>,
}));

vi.mock(import("@tanstack/react-router"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSearch: (() => ({ tab: testState.tab })) as never,
    useNavigate: (() => (opts: { search?: { tab?: "agents" | "squads" } }) => {
      if (opts.search?.tab) {
        testState.tab = opts.search.tab;
      }
    }) as never,
  };
});

vi.mock(import("~/state/environments"), async (original) => {
  const actual = await original();
  const envId = EnvironmentId.make("env-1");
  return {
    ...actual,
    usePrimaryEnvironmentId: () => envId,
    useConnectedEnvironmentIds: () => [envId],
    useEnvironments: (() => ({
      environments: [{ environmentId: envId, label: "Local" }],
    })) as never,
  };
});

vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useProjects: () => [],
    useServerConfigs: (() =>
      new Map([[EnvironmentId.make("env-1"), { settings: { workflowsEnabled: true } }]])) as never,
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
      lunaAgents: (() => Atom.make(AsyncResult.success({ agents: testState.agents }))) as never,
      lunaSquads: (() => Atom.make(AsyncResult.success({ squads: testState.squads }))) as never,
      saveLunaAgent: Object.assign(actual.serverEnvironment.saveLunaAgent, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      deleteLunaAgent: Object.assign(actual.serverEnvironment.deleteLunaAgent, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      saveLunaSquad: Object.assign(actual.serverEnvironment.saveLunaSquad, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      deleteLunaSquad: Object.assign(actual.serverEnvironment.deleteLunaSquad, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      saveWorkflowDefinition: Object.assign(actual.serverEnvironment.saveWorkflowDefinition, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
    },
  };
});

vi.mock(import("~/hooks/useHandleNewThread"), (() => ({
  useHandleNewThread: () => ({
    defaultProjectRef: null,
    handleNewThread: vi.fn(async () => null),
  }),
})) as never);

vi.mock(import("~/state/use-atom-command"), (() => ({
  useAtomCommand:
    (_command: unknown, opts?: { readonly label?: string }) => async (payload: unknown) => {
      testState.commands.push({ label: opts?.label ?? "unknown", payload });
      const rawInput = (payload as { readonly input?: Record<string, unknown> } | undefined)?.input;
      if (opts?.label === "save luna squad" && rawInput) {
        return {
          _tag: "Success" as const,
          value: {
            squad: {
              ...rawInput,
              updatedAt: "2026-12-04T00:00:00.000Z",
            },
          },
        };
      }
      return { _tag: "Success" as const, value: {} };
    },
})) as never);

import { act, render } from "../../../test/render";
import { LunaAgentsPage } from "./LunaAgentsPage";

describe("LunaAgentsPage", () => {
  it("creates a read-only agent preset from template and opens squad editor on squads tab", async () => {
    testState.tab = "agents";
    testState.commands = [];
    testState.agents = [];
    testState.squads = [];

    await using screen = await render(<LunaAgentsPage />);

    const newAgentBtn = screen.container.querySelector(
      '[data-luna-new-agent-btn="true"]',
    ) as HTMLButtonElement | null;
    expect(newAgentBtn).not.toBeNull();

    await act(() => {
      newAgentBtn!.click();
    });

    const reviewerTpl = document.body.querySelector(
      '[data-luna-agent-template="code-reviewer"]',
    ) as HTMLButtonElement | null;
    expect(reviewerTpl).not.toBeNull();

    await act(() => {
      reviewerTpl!.click();
    });

    const editorDialog = document.body.querySelector('[data-luna-agent-editor-dialog="true"]');
    expect(editorDialog).not.toBeNull();

    const saveBtn = document.body.querySelector(
      '[data-luna-agent-save="true"]',
    ) as HTMLButtonElement | null;
    expect(saveBtn).not.toBeNull();

    await act(() => {
      saveBtn!.click();
    });

    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        label: "save luna agent",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            id: "code-reviewer",
            accessMode: "read-only",
          }),
        }),
      }),
    );

    const squadsTab = screen.container.querySelector(
      '[data-luna-agents-tab="squads"]',
    ) as HTMLButtonElement | null;
    expect(squadsTab).not.toBeNull();

    await act(() => {
      squadsTab!.click();
    });
    await screen.rerender(<LunaAgentsPage />);

    const newSquadBtn = screen.container.querySelector(
      '[data-luna-new-squad-btn="true"]',
    ) as HTMLButtonElement | null;
    expect(newSquadBtn).not.toBeNull();

    await act(() => {
      newSquadBtn!.click();
    });

    const inlineEditor = screen.container.querySelector('[data-luna-squad-inline-editor="true"]');
    expect(inlineEditor).not.toBeNull();
    // Pre-filled with Captain + Dev + Review roles.
    expect(inlineEditor!.textContent).toContain("队长·只读");
    expect(inlineEditor!.textContent).toContain("开发");
    expect(inlineEditor!.textContent).toContain("审查");

    // Expand first member card inline, then promote it to captain.
    const firstMemberToggle = inlineEditor!.querySelector(
      '[data-luna-squad-member-toggle="0"]',
    ) as HTMLButtonElement;
    await act(() => {
      firstMemberToggle.click();
    });
    expect(inlineEditor!.textContent).toContain("权限与方式");

    const promoteBtn = inlineEditor!.querySelector(
      '[data-luna-squad-promote-captain="0"]',
    ) as HTMLButtonElement;
    await act(() => {
      promoteBtn.click();
    });
    const captainCard = inlineEditor!.querySelector('[data-luna-squad-captain-card="true"]');
    expect(captainCard!.textContent).toContain("开发");

    // Switch back via preset, fill name, and submit save.
    const stdTemplateBtn = inlineEditor!.querySelector(
      '[data-luna-squad-template="standard-dev"]',
    ) as HTMLButtonElement;
    await act(() => {
      stdTemplateBtn.click();
    });

    const nameInput = inlineEditor!.querySelector(
      '[data-luna-squad-field="name"]',
    ) as HTMLInputElement;
    expect(nameInput.value).toBe("标准研发小队");

    const saveSquadBtn = inlineEditor!.querySelector(
      '[data-luna-squad-save="true"]',
    ) as HTMLButtonElement;
    await act(() => {
      saveSquadBtn.click();
    });

    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        label: "save luna squad",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            name: "标准研发小队",
            members: expect.arrayContaining([
              expect.objectContaining({ label: "开发", accessMode: "develop" }),
              expect.objectContaining({ label: "审查", accessMode: "read-only" }),
            ]),
          }),
        }),
      }),
    );
  });
});
