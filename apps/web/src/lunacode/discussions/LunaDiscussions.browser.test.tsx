import "~/index.css";

import {
  EnvironmentId,
  LunaDiscussionId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type LunaAgentPreset,
  type LunaDiscussion,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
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
      driverKind: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-04T00:00:00.000Z",
      models: [{ slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, isDefault: true }],
      slashCommands: [],
      skills: [],
    },
  ]);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom) as never,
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

import { act, render } from "../../../test/render";
import { LunaDiscussionDraftPage } from "./LunaDiscussionDraftPage";
import { LunaDiscussionViewPage } from "./LunaDiscussionViewPage";
import { useLunaDiscussionDraftStore } from "./lunaDiscussionDraftStore";

describe("LunaDiscussions UI", () => {
  it("shows live rule-based auto format recommendation, debate stances, and creates a discussion", async () => {
    useLunaDiscussionDraftStore.getState().resetDraft();
    testState.commands = [];
    testState.navigations = [];

    await using screen = await render(<LunaDiscussionDraftPage />);

    const modeSwitch = screen.container.querySelector('[data-luna-draft-mode-switch="true"]');
    expect(modeSwitch).not.toBeNull();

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

    // Toggle debate preset and check per-member debate stance inputs appear
    const debateChip = screen.container.querySelector(
      '[data-luna-discussion-preset="debate"]',
    ) as HTMLButtonElement | null;
    expect(debateChip).not.toBeNull();
    await act(() => {
      debateChip!.click();
    });

    const stanceInput = screen.container.querySelector(
      '[data-luna-discussion-stance="member-1"]',
    ) as HTMLInputElement | null;
    expect(stanceInput).not.toBeNull();
    await userEvent.fill(stanceInput!, "正方：严格阻塞合入");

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
            requirements: expect.objectContaining({
              presets: expect.arrayContaining(["debate"]),
              debateStances: expect.objectContaining({ "member-1": "正方：严格阻塞合入" }),
            }),
          }),
        }),
      }),
    );
  });

  it("renders live discussion with side-by-side toggle, @mention reply, and converts conclusion to task", async () => {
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
      requirements: { presets: ["consensus"] },
      members: [
        {
          id: "m1",
          label: "架构师",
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
  });
});
