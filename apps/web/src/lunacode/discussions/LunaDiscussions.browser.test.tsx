import "~/index.css";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset } from "@t3tools/contracts/lunaAgents";
import { LunaDiscussionId, type LunaDiscussion } from "@t3tools/contracts/lunaDiscussions";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const testState = vi.hoisted(() => ({
  discussionIdParam: "disc-1",
  navigations: [] as Array<unknown>,
  commands: [] as Array<{ readonly label: string; readonly payload: unknown }>,
  discussions: [] as Array<LunaDiscussion>,
  agents: [] as Array<LunaAgentPreset>,
}));

vi.mock(import("@tanstack/react-router"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useParams: (() => ({ discussionId: testState.discussionIdParam })) as never,
    useNavigate: (() => (opts: unknown) => {
      testState.navigations.push(opts);
    }) as never,
  };
});

vi.mock(import("~/hooks/useHandleNewThread"), (() => ({
  useHandleNewThread: () => ({
    defaultProjectRef: null,
    handleNewThread: vi.fn(async () => null),
  }),
})) as never);

vi.mock(import("~/state/environments"), async (original) => {
  const actual = await original();
  const envId = EnvironmentId.make("env-disc-1");
  return {
    ...actual,
    usePrimaryEnvironmentId: () => envId,
    useConnectedEnvironmentIds: () => [envId],
  };
});

vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  const envId = EnvironmentId.make("env-disc-1");
  return {
    ...actual,
    useProjects: () => [
      {
        id: ProjectId.make("proj-1"),
        environmentId: envId,
        title: "LunaWeb",
        workspaceRoot: "/tmp/lunaweb",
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
      instanceId: ProviderInstanceId.make("claude"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-12-04T00:00:00.000Z",
      models: [{ slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, isDefault: true }],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-12-04T00:00:00.000Z",
      models: [{ slug: "gpt-5.3-codex", name: "GPT-5.3-Codex", isCustom: false, isDefault: true }],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("opencode"),
      driver: ProviderDriverKind.make("opencode"),
      displayName: "OpenCode",
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-12-04T00:00:00.000Z",
      models: [
        {
          slug: "opencode/big-pickle",
          name: "Big Pickle",
          subProvider: "OpenCode Zen",
          isCustom: false,
          isDefault: true,
        },
        {
          slug: "openrouter/deepseek/deepseek-v4-pro",
          name: "DeepSeek V4 Pro",
          subProvider: "OpenRouter",
          isCustom: false,
        },
        {
          slug: "deepseek/deepseek-v4-pro",
          name: "DeepSeek V4 Pro",
          subProvider: "DeepSeek",
          isCustom: false,
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const settingsAtom = Atom.make(DEFAULT_SERVER_SETTINGS);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom) as never,
      settingsValueAtom: (() => settingsAtom) as never,
      lunaAgents: (() =>
        Atom.make(AsyncResult.success({ directory: "/tmp", agents: testState.agents }))) as never,
      lunaDiscussionsLive: (() =>
        Atom.make(
          AsyncResult.success({ directory: "/tmp", discussions: testState.discussions }),
        )) as never,
      createLunaDiscussion: Object.assign(actual.serverEnvironment.createLunaDiscussion, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
      createLunaTask: Object.assign(actual.serverEnvironment.createLunaTask, {
        permissionAtom: (() => Atom.make(true)) as never,
      }),
    },
  };
});

vi.mock(import("~/state/use-atom-command"), (() => ({
  useAtomCommand:
    (_command: unknown, opts?: { readonly label?: string }) => async (payload: unknown) => {
      testState.commands.push({ label: opts?.label ?? "unknown", payload });
      if (opts?.label === "create luna discussion") {
        return {
          _tag: "Success" as const,
          value: {
            discussion: {
              id: LunaDiscussionId.make("disc-new-1"),
            },
          },
        };
      }
      if (opts?.label === "create task from discussion") {
        return {
          _tag: "Success" as const,
          value: {
            task: {
              id: "task-from-disc-1",
              shortId: "disc99",
            },
          },
        };
      }
      return { _tag: "Success" as const, value: {} };
    },
})) as never);

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { act, render } from "../../../test/render";
import { LunaDiscussionDraftPage } from "./LunaDiscussionDraftPage";
import { LunaDiscussionViewPage } from "./LunaDiscussionViewPage";
import { useLunaDiscussionDraftStore } from "./lunaDiscussionDraftStore";

describe("LunaDiscussions UI", () => {
  it("renders Antumi-style inline roster, collapsed settings, and creates a discussion with host, stance, anonymousPeerReview, and project", async () => {
    useLunaDiscussionDraftStore.getState().setProjectId("");
    useLunaDiscussionDraftStore.getState().resetDraft();
    testState.commands = [];
    testState.navigations = [];

    await using screen = await render(<LunaDiscussionDraftPage />);

    // Top switch present and settings collapsed by default
    const modeSwitch = screen.container.querySelector('[data-luna-draft-mode-switch="true"]');
    expect(modeSwitch).not.toBeNull();
    expect(
      screen.container.querySelector('[data-luna-discussion-requirements-input="true"]'),
    ).toBeNull();

    // Two distinct providers auto-seeded with member-1 as host
    const member1Name = screen.container.querySelector(
      'input[aria-label="成员 1 名称"]',
    ) as HTMLInputElement | null;
    const member2Name = screen.container.querySelector(
      'input[aria-label="成员 2 名称"]',
    ) as HTMLInputElement | null;
    expect(member1Name?.value).toBe("Claude");
    expect(member2Name?.value).toBe("Codex");

    const host1Radio = screen.container.querySelector('[data-luna-discussion-host="member-1"]');
    const host2Radio = screen.container.querySelector(
      '[data-luna-discussion-host="member-2"]',
    ) as HTMLButtonElement | null;
    expect(host1Radio?.getAttribute("aria-checked")).toBe("true");
    expect(host2Radio?.getAttribute("aria-checked")).toBe("false");

    // Inline stance input is directly visible without enabling any debate preset
    const stanceInput1 = screen.container.querySelector(
      '[data-luna-discussion-stance="member-1"]',
    ) as HTMLInputElement | null;
    expect(stanceInput1).not.toBeNull();
    await userEvent.fill(stanceInput1!, "正方：支持两层拆分");

    // Switch host radio to Member B
    await act(() => {
      host2Radio!.click();
    });
    expect(host2Radio?.getAttribute("aria-checked")).toBe("true");

    // Expand collapsible discussion settings, select a preset, and toggle anonymous peer review
    const settingsToggle = screen.container.querySelector(
      '[data-luna-discussion-settings-toggle="true"]',
    ) as HTMLButtonElement | null;
    expect(settingsToggle).not.toBeNull();
    await act(() => {
      settingsToggle!.click();
    });

    const reqTextarea = screen.container.querySelector(
      '[data-luna-discussion-requirements-input="true"]',
    ) as HTMLTextAreaElement | null;
    expect(reqTextarea).not.toBeNull();
    expect(reqTextarea?.value).toContain("600 字以内");

    const presetTrigger = screen.container.querySelector(
      '[data-luna-discussion-preset-select="true"]',
    ) as HTMLElement | null;
    expect(presetTrigger).not.toBeNull();
    await userEvent.click(presetTrigger!);
    const critiqueItem = await vi.waitFor(() => {
      const candidates = Array.from(document.querySelectorAll('[role="option"]'));
      const match = candidates.find((el) => el.textContent?.includes("严谨挑刺"));
      if (!match) throw new Error("preset option not mounted yet");
      return match as HTMLElement;
    });
    await userEvent.click(critiqueItem);
    expect(reqTextarea?.value).toContain("优先排查边界条件");

    const anonCheckbox = screen.container.querySelector(
      '[data-luna-discussion-anonymous="true"]',
    ) as HTMLElement | null;
    expect(anonCheckbox).not.toBeNull();
    await userEvent.click(anonCheckbox!);

    // Pick a project from "+ 添加项目" popover
    const projectTrigger = screen.container.querySelector(
      '[data-luna-discussion-project-trigger="true"]',
    ) as HTMLButtonElement | null;
    expect(projectTrigger).not.toBeNull();
    await userEvent.click(projectTrigger!);
    const projectOption = await vi.waitFor(() => {
      const el = document.querySelector(
        '[data-luna-discussion-project-option="proj-1"]',
      ) as HTMLElement | null;
      if (!el) throw new Error("project popover not open yet");
      return el;
    });
    await userEvent.click(projectOption);
    expect(projectTrigger?.textContent).toContain("LunaWeb");

    // Fill topic in bottom composer -> triggers auto recommendation badge + enables submit
    const topicInput = screen.container.querySelector(
      '[data-luna-discussion-topic="true"]',
    ) as HTMLTextAreaElement | null;
    expect(topicInput).not.toBeNull();
    await userEvent.fill(topicInput!, "请帮我对本次 PR diff 做一次安全代码审查");

    const recommendedBadge = screen.container.querySelector(
      "[data-luna-discussion-recommended-format]",
    );
    expect(recommendedBadge?.getAttribute("data-luna-discussion-recommended-format")).toBe(
      "review",
    );

    const submitBtn = screen.container.querySelector(
      '[data-luna-create-discussion="true"]',
    ) as HTMLButtonElement | null;
    expect(submitBtn).not.toBeNull();
    await act(() => {
      submitBtn!.click();
    });

    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        label: "create luna discussion",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            format: "auto",
            hostMemberId: "member-2",
            projectId: "proj-1",
            requirements: expect.objectContaining({
              presets: ["critique"],
              anonymousPeerReview: true,
            }),
            members: expect.arrayContaining([
              expect.objectContaining({
                id: "member-1",
                label: "Claude",
                stance: "正方：支持两层拆分",
                providerInstanceId: "claude",
                model: "claude-sonnet-4-5",
              }),
              expect.objectContaining({
                id: "member-2",
                label: "Codex",
                providerInstanceId: "codex",
                model: "gpt-5.3-codex",
              }),
            ]),
          }),
        }),
      }),
    );
  });

  it("renders live discussion with host badge, side-by-side toggle, @mention reply, and converts conclusion to task", async () => {
    const sampleDiscussion: LunaDiscussion = {
      id: LunaDiscussionId.make("disc-1"),
      title: "缓存锁设计讨论",
      topic: "讨论是否引入分片锁优化读缓存",
      format: "roundtable",
      status: "concluded",
      phase: "done",
      round: 2,
      maxRounds: 2,
      projectId: ProjectId.make("proj-1"),
      hostMemberId: "m2",
      requirements: { presets: ["consensus"] },
      members: [
        {
          id: "m1",
          label: "架构师",
          stance: "关注正确性",
          threadId: ThreadId.make("luna-disc:disc-1:m1"),
          status: "done",
        },
        {
          id: "m2",
          label: "性能专家",
          threadId: ThreadId.make("luna-disc:disc-1:m2"),
          status: "done",
        },
      ],
      turns: [
        {
          id: "t1",
          round: 1,
          phase: "discussing",
          memberId: "m1",
          memberLabel: "架构师",
          role: "member",
          content: "建议按 projectId 做分片 Semaphore。",
          createdAt: "2026-12-04T00:01:00.000Z",
        },
        {
          id: "t2",
          round: 1,
          phase: "discussing",
          memberId: "m2",
          memberLabel: "性能专家",
          role: "member",
          content: "16 槽分片可降低 90% 竞争。",
          createdAt: "2026-12-04T00:01:10.000Z",
        },
      ],
      conclusion: "落地 16 槽按 key 哈希的分片锁并补充并发单测。",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:02:00.000Z",
    };

    testState.discussionIdParam = "disc-1";
    testState.discussions = [sampleDiscussion];
    testState.commands = [];
    testState.navigations = [];

    await using screen = await render(<LunaDiscussionViewPage />);

    const hostChips = screen.container.querySelectorAll('[data-luna-disc-member-host="true"]');
    expect(hostChips).toHaveLength(1);
    expect(hostChips[0]?.textContent).toContain("性能专家");
    expect(hostChips[0]?.textContent).toContain("主持");

    expect(
      screen.container
        .querySelector("[data-luna-disc-transcript]")
        ?.getAttribute("data-luna-disc-transcript"),
    ).toBe("sequential");

    // Toggle to side-by-side
    const sideBtn = screen.container.querySelector(
      '[data-luna-disc-view-toggle="side_by_side"]',
    ) as HTMLButtonElement | null;
    expect(sideBtn).not.toBeNull();
    await act(() => {
      sideBtn!.click();
    });
    expect(
      screen.container
        .querySelector("[data-luna-disc-transcript]")
        ?.getAttribute("data-luna-disc-transcript"),
    ).toBe("side_by_side");

    // Click @mention chip and send reply
    const mentionBtn = screen.container.querySelector(
      '[data-luna-disc-mention="m2"]',
    ) as HTMLButtonElement | null;
    await act(() => {
      mentionBtn!.click();
    });
    const sendBtn = screen.container.querySelector(
      '[data-luna-disc-send="true"]',
    ) as HTMLButtonElement | null;
    await act(() => {
      sendBtn!.click();
    });
    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        label: "reply luna discussion",
        payload: expect.objectContaining({
          input: expect.objectContaining({ content: "@性能专家" }),
        }),
      }),
    );

    // Click create task from conclusion
    const toTaskBtn = screen.container.querySelector(
      '[data-luna-discussion-to-task="true"]',
    ) as HTMLButtonElement | null;
    expect(toTaskBtn).not.toBeNull();
    await act(() => {
      toTaskBtn!.click();
    });
    expect(testState.commands).toContainEqual(
      expect.objectContaining({
        label: "create task from discussion",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            title: "讨论结论：缓存锁设计讨论",
          }),
        }),
      }),
    );

    // Header uses collapsed sidebar safe inset & non-drag action region
    const header = screen.container.querySelector('[data-luna-discussion-header="true"]');
    expect(header).not.toBeNull();
  });

  it("filters out disabled models and displays sub-provider groups & labels for OpenCode", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      providerModelPreferences: {
        [ProviderInstanceId.make("opencode")]: {
          hiddenModels: ["opencode/big-pickle"],
          modelOrder: [],
        },
      },
    });
    useLunaDiscussionDraftStore.getState().setProjectId("");
    useLunaDiscussionDraftStore.getState().resetDraft();

    await using screen = await render(<LunaDiscussionDraftPage />);

    // Switch member-1 provider to OpenCode
    const providerTrigger = screen.container.querySelector(
      '[data-luna-discussion-member-provider="member-1"]',
    ) as HTMLElement | null;
    expect(providerTrigger).not.toBeNull();
    await userEvent.click(providerTrigger!);

    const openCodeOption = await vi.waitFor(() => {
      const candidates = Array.from(document.querySelectorAll('[role="option"]'));
      const match = candidates.find((el) => el.textContent?.includes("OpenCode"));
      if (!match) throw new Error("OpenCode option not mounted");
      return match as HTMLElement;
    });
    await userEvent.click(openCodeOption);

    // Selected trigger should show visible default model + sub-provider label (not hidden Big Pickle)
    const modelTrigger = screen.container.querySelector(
      '[data-luna-discussion-member-model="member-1"]',
    ) as HTMLElement | null;
    expect(modelTrigger?.textContent).toContain("DeepSeek V4 Pro · OpenRouter");
    expect(modelTrigger?.textContent).not.toContain("Big Pickle");

    // Open model dropdown and verify grouped sub-providers without disabled Big Pickle
    await userEvent.click(modelTrigger!);
    await vi.waitFor(() => {
      const lists = Array.from(document.querySelectorAll('[data-slot="select-list"]'));
      const popup = lists.find((el) => el.textContent?.includes("OpenRouter"));
      if (!popup) {
        throw new Error("OpenCode grouped models not mounted");
      }
      expect(popup.textContent).toContain("OpenRouter");
      expect(popup.textContent).toContain("DeepSeek");
      expect(popup.textContent).not.toContain("Big Pickle");
    });
  });

  it("renders inline member errors instead of pending copy when paused on round failure", async () => {
    const failedDiscussion: LunaDiscussion = {
      id: LunaDiscussionId.make("disc-err"),
      title: "讨论知识库的实现当前是否合理",
      topic: "讨论知识库的实现当前是否合理",
      format: "roundtable",
      status: "paused",
      phase: "discussing",
      round: 1,
      maxRounds: 2,
      hostMemberId: "m1",
      requirements: { presets: ["consensus"] },
      members: [
        {
          id: "m1",
          label: "Claude",
          threadId: ThreadId.make("luna-disc:disc-err:m1"),
          status: "error",
          error: "Thread launch failed during update-thread",
        },
        {
          id: "m2",
          label: "GLM Agent",
          threadId: ThreadId.make("luna-disc:disc-err:m2"),
          status: "error",
          error: "Provider auth expired",
        },
      ],
      turns: [],
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:01:00.000Z",
    };

    testState.discussionIdParam = "disc-err";
    testState.discussions = [failedDiscussion];

    await using screen = await render(<LunaDiscussionViewPage />);

    const errorBox = screen.container.querySelector('[data-luna-disc-errors="true"]');
    expect(errorBox).not.toBeNull();
    expect(errorBox?.textContent).toContain("Claude");
    expect(errorBox?.textContent).toContain("Thread launch failed during update-thread");
    expect(errorBox?.textContent).toContain("GLM Agent");
    expect(errorBox?.textContent).toContain("Provider auth expired");
    expect(screen.container.textContent).not.toContain("成员正在准备首轮发言...");
  });
});
