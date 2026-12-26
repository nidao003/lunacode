import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { LunaDiscussion } from "@t3tools/contracts/lunaDiscussions";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { makeLunaAgentStore } from "./agentPresetStore.ts";
import {
  makeLunaDiscussionService,
  type LunaDiscussionService,
  type LunaDiscussionTurnRunner,
} from "./discussionService.ts";

const waitForDiscussion = (
  service: LunaDiscussionService,
  id: string,
  predicate: (discussion: LunaDiscussion) => boolean,
) =>
  service.subscribeList().pipe(
    Stream.map((snap) => snap.discussions.find((d) => d.id === id)),
    Stream.filter((d): d is LunaDiscussion => d !== undefined && predicate(d)),
    Stream.runHead,
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die("discussion stream ended before predicate matched"),
        onSome: Effect.succeed,
      }),
    ),
  );

it.effect(
  "returns empty list when discussions directory does not exist and handles reconcile cleanly",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-empty-" });
        const service = yield* makeLunaDiscussionService().pipe(
          Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-empty-" })),
        );
        yield* service.reconcile();
        const listed = yield* service.list;
        expect(listed.discussions).toEqual([]);
        expect(yield* fs.exists(service.discussionsDir)).toBe(false);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "runs roundtable rounds, @mention reply, member bounds, newTopic, and live subscription",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-roundtable-" });
        const promptsSeen: Array<{ memberId: string; prompt: string }> = [];
        const interruptedThreads: Array<string> = [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.sync(() => {
              promptsSeen.push({ memberId: input.member.id, prompt: input.prompt });
              if (input.discussion.phase === "concluding") {
                return { content: "最终共识：采用两阶段提交与幂等重试。" };
              }
              if (input.prompt.includes("补充只读测试方案")) {
                return { content: "收到 @点名，已补充只读测试策略。" };
              }
              return { content: `${input.member.label} 第 ${input.discussion.round} 轮观点。` };
            }),
          interruptMemberThread: (input) =>
            Effect.sync(() => {
              interruptedThreads.push(input.threadId);
            }),
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-roundtable-" })));

        // Subscribe before creation to verify live updates arrive
        const streamFiber = yield* service
          .subscribeList()
          .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
        yield* Effect.yieldNow;

        const created = (yield* service.create({
          topic: "讨论支付回调并发幂等策略",
          format: "roundtable",
          maxRounds: 2,
          members: [
            { id: "arch", label: "架构师" },
            { id: "qa", label: "QA" },
          ],
        })).discussion;

        expect(created.format).toBe("roundtable");
        expect(created.members.map((m) => m.threadId)).toEqual([
          `luna-disc:${created.id}:arch`,
          `luna-disc:${created.id}:qa`,
        ]);

        // Wait until auto-orchestration finishes concluding
        const settled = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded",
        );
        expect(settled.status).toBe("concluded");
        expect(settled.conclusion).toContain("最终共识");
        // 2 rounds * 2 members + 1 conclusion = 5 member turns
        expect(settled.turns).toHaveLength(5);

        const streamEvents = yield* Fiber.join(streamFiber);
        expect(streamEvents.length).toBe(2);

        // @mention reply targets only QA
        const countBeforeReply = promptsSeen.length;
        yield* service.reply({
          id: created.id,
          content: "请 @QA 补充只读测试方案",
        });
        yield* waitForDiscussion(
          service,
          created.id,
          (d) =>
            d.status === "concluded" &&
            d.turns.some((t) => t.content.includes("已补充只读测试策略")),
        );
        const replyCalls = promptsSeen.slice(countBeforeReply);
        expect(replyCalls.map((c) => c.memberId)).toEqual(["qa"]);

        // Member count bounds: min 2, add up to 5
        const minErr = yield* service
          .removeMember({ id: created.id, memberId: "qa" })
          .pipe(Effect.flip);
        expect(minErr.message).toContain("至少");

        const added = (yield* service.addMember({
          id: created.id,
          member: { id: "sec", label: "安全顾问" },
        })).discussion;
        expect(added.members).toHaveLength(3);

        const removed = (yield* service.removeMember({ id: created.id, memberId: "sec" }))
          .discussion;
        expect(removed.members).toHaveLength(2);
        expect(interruptedThreads).toContain(`luna-disc:${created.id}:sec`);

        const deleted = yield* service.delete(created.id);
        expect(deleted.deleted).toBe(true);
        expect((yield* service.list).discussions).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("runs research plan -> parallel investigation -> synthesis flow", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-research-" });
      const invPrompts: Array<string> = [];

      const runner: LunaDiscussionTurnRunner = {
        runMemberTurn: (input) =>
          Effect.sync(() => {
            if (input.discussion.phase === "research_planning") {
              return {
                content: "- [研究员A]: 调研 SQLite 并发性能\n- [研究员B]: 调研 JSON 文件锁可靠性",
              };
            }
            if (input.discussion.phase === "research_investigating") {
              invPrompts.push(input.prompt);
              return { content: `${input.member.label} 调研结论：已核对基准。` };
            }
            if (input.discussion.phase === "research_synthesizing") {
              return { content: "综合报告：小规模配置推荐使用原子写入 JSON 文件。" };
            }
            return { content: "ok" };
          }),
        interruptMemberThread: () => Effect.void,
      };

      const service = yield* Effect.gen(function* () {
        const agentStore = yield* makeLunaAgentStore;
        return yield* makeLunaDiscussionService({ agentStore, runner });
      }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-research-" })));

      const created = (yield* service.create({
        topic: "调研并对比本地配置持久化方案",
        format: "auto",
        members: [
          { id: "lead", label: "主控研究员" },
          { id: "a", label: "研究员A" },
          { id: "b", label: "研究员B" },
        ],
      })).discussion;

      expect(created.format).toBe("research");
      expect(created.phase).toBe("research_planning");

      const final = yield* waitForDiscussion(service, created.id, (d) => d.status === "concluded");
      expect(final.status).toBe("concluded");
      expect(final.conclusion).toContain("综合报告");
      expect(invPrompts.some((p) => p.includes("调研 SQLite 并发性能"))).toBe(true);
      expect(invPrompts.some((p) => p.includes("调研 JSON 文件锁可靠性"))).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("runs review flow and reconciles interrupted discussions on restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-review-" });

      const runner: LunaDiscussionTurnRunner = {
        runMemberTurn: (input) =>
          Effect.sync(() => {
            if (input.discussion.phase === "review_verdict") {
              return { content: "VERDICT: PASS\n逻辑严谨，边界完备。" };
            }
            return { content: `${input.member.label} 审查未发现阻塞项。` };
          }),
        interruptMemberThread: () => Effect.void,
      };

      const service = yield* Effect.gen(function* () {
        const agentStore = yield* makeLunaAgentStore;
        return yield* makeLunaDiscussionService({ agentStore, runner });
      }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-review-" })));

      const created = (yield* service.create({
        topic: "请对本次 PR diff 做代码审查",
        format: "auto",
        maxRounds: 1,
        members: [
          { id: "rev1", label: "审查主控" },
          { id: "rev2", label: "安全审计" },
        ],
      })).discussion;

      expect(created.format).toBe("review");
      const completed = yield* waitForDiscussion(
        service,
        created.id,
        (d) => d.status === "concluded",
      );
      expect(completed.status).toBe("concluded");
      expect(completed.conclusion).toContain("VERDICT: PASS");

      // Simulate restart while a discussion was active via manual pause-reset test:
      const activeDisc = yield* makeLunaDiscussionService({
        runner: {
          runMemberTurn: () => Effect.never,
          interruptMemberThread: () => Effect.void,
        },
      }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-review-" })));
      const stalled = (yield* activeDisc.create({
        topic: "模拟崩溃前进行中的讨论",
        format: "roundtable",
        members: [
          { id: "m1", label: "甲" },
          { id: "m2", label: "乙" },
        ],
      })).discussion;
      yield* waitForDiscussion(activeDisc, stalled.id, (d) =>
        d.members.some((m) => m.status === "speaking"),
      );
      yield* activeDisc.reconcile();
      const afterReconcile = (yield* activeDisc.get(stalled.id)).discussion;
      expect(afterReconcile.status).toBe("paused");
      expect(afterReconcile.members.every((m) => m.status === "idle")).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "routes hostMemberId for research planning and conclusion, preserves stance across newTopic, supports anonymousPeerReview, and reassigns host on member removal",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-host-" });
        const recordedCalls: Array<{
          readonly memberId: string;
          readonly phase: string;
          readonly prompt: string;
        }> = [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.sync(() => {
              recordedCalls.push({
                memberId: input.member.id,
                phase: input.discussion.phase,
                prompt: input.prompt,
              });
              if (input.discussion.phase === "research_planning") {
                return { content: "- [成员 A]: 检查并发写锁\n- [成员 C]: 检查文件备份" };
              }
              if (input.discussion.phase === "research_synthesizing") {
                return { content: "Host B 综合报告：保留原子写与备份。" };
              }
              return { content: `成员 ${input.member.id} 已完成分析。` };
            }),
          interruptMemberThread: () => Effect.void,
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-host-" })));

        const created = (yield* service.create({
          topic: "调研并对比本地持久化可靠性",
          format: "research",
          hostMemberId: "m2",
          requirements: {
            presets: ["concise"],
            custom: "- 控制在 400 字以内",
            anonymousPeerReview: true,
          },
          members: [
            { id: "m1", label: "Claude", stance: "偏重性能" },
            { id: "m2", label: "Codex", stance: "主机协调" },
            { id: "m3", label: "Kimi", stance: "偏重容错" },
          ],
        })).discussion;

        expect(created.hostMemberId).toBe("m2");

        const concluded = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded",
        );
        expect(concluded.conclusion).toContain("Host B 综合报告");

        // Research plan and synthesis ran on m2 (not m1)
        const planCall = recordedCalls.find((c) => c.phase === "research_planning");
        expect(planCall?.memberId).toBe("m2");
        expect(planCall?.prompt).toContain("控制在 400 字以内");
        expect(planCall?.prompt).toContain("主机协调");
        expect(planCall?.prompt).not.toContain("Claude");

        const investCalls = recordedCalls.filter((c) => c.phase === "research_investigating");
        expect(investCalls.map((c) => c.memberId).sort()).toEqual(["m1", "m3"]);
        expect(investCalls.find((c) => c.memberId === "m1")?.prompt).toContain("检查并发写锁");
        expect(investCalls.find((c) => c.memberId === "m3")?.prompt).toContain("检查文件备份");

        const synthCall = recordedCalls.find((c) => c.phase === "research_synthesizing");
        expect(synthCall?.memberId).toBe("m2");
        expect(synthCall?.prompt).toContain("[第 2 轮 · 成员 A]");
        expect(synthCall?.prompt).not.toContain("Claude");

        // Switch topic preserves stance & hostMemberId
        const callsBeforeNewTopic = recordedCalls.length;
        yield* service.newTopic({
          id: created.id,
          topic: "讨论热重载方案",
          format: "roundtable",
        });
        yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded" && d.topic === "讨论热重载方案",
        );
        const postTopicM1 = (yield* service.get(created.id)).discussion.members.find(
          (m) => m.id === "m1",
        );
        expect(postTopicM1?.stance).toBe("偏重性能");
        const postTopicCalls = recordedCalls.slice(callsBeforeNewTopic);
        const finalConclude = postTopicCalls[postTopicCalls.length - 1];
        expect(finalConclude?.memberId).toBe("m2");

        // Removing current host reassigns hostMemberId to first remaining member
        const afterRemove = (yield* service.removeMember({
          id: created.id,
          memberId: "m2",
        })).discussion;
        expect(afterRemove.hostMemberId).toBe("m1");
        expect(afterRemove.members.map((m) => m.id)).toEqual(["m1", "m3"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("pauses immediately on the current round when all targeted members fail", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-all-fail-" });
      let callCount = 0;

      const runner: LunaDiscussionTurnRunner = {
        runMemberTurn: (input) =>
          Effect.gen(function* () {
            callCount += 1;
            return yield* Effect.fail({
              _tag: "LunaDiscussionError" as const,
              message: `${input.member.label} 模拟失败`,
            } as never);
          }),
        interruptMemberThread: () => Effect.void,
      };

      const service = yield* Effect.gen(function* () {
        const agentStore = yield* makeLunaAgentStore;
        return yield* makeLunaDiscussionService({ agentStore, runner });
      }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-all-fail-" })));

      const created = (yield* service.create({
        topic: "讨论知识库的实现当前是否合理",
        format: "roundtable",
        maxRounds: 2,
        members: [
          { id: "claude", label: "Claude" },
          { id: "glm", label: "GLM Agent" },
        ],
      })).discussion;

      const paused = yield* waitForDiscussion(service, created.id, (d) => d.status === "paused");

      expect(paused.round).toBe(1);
      expect(paused.turns).toEqual([]);
      expect(callCount).toBe(2);
      expect(paused.members.every((m) => m.status === "error")).toBe(true);
      expect(paused.members.find((m) => m.id === "claude")?.error).toContain("Claude 模拟失败");
      expect(paused.members.find((m) => m.id === "glm")?.error).toContain("GLM Agent 模拟失败");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "launches new member threads through ThreadLaunchService without reuseExistingThread errors and runs multi-round turns",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-default-runner-" });
        const projectId = ProjectId.make("project:disc-real-launch");
        const nowIso = "2026-12-07T00:00:00.000Z";
        const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
        const glmInstanceId = ProviderInstanceId.make("glm-acp-agent");

        const makeTestProvider = (
          instanceId: ProviderInstanceId,
          driver: ProviderDriverKind,
          displayName: string,
          modelSlug: string,
        ): ServerProvider => ({
          instanceId,
          driver,
          displayName,
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [
            {
              slug: modelSlug,
              name: modelSlug,
              isCustom: false,
              isDefault: true,
              capabilities: null,
            },
          ],
          slashCommands: [],
          skills: [],
          version: "1.0.0",
          checkedAt: nowIso,
        });

        const providers: ReadonlyArray<ServerProvider> = [
          makeTestProvider(
            claudeInstanceId,
            ProviderDriverKind.make("claudeAgent"),
            "Claude",
            "claude-sonnet-5-5",
          ),
          makeTestProvider(
            glmInstanceId,
            ProviderDriverKind.make("acpRegistry"),
            "GLM Agent",
            "glm-5",
          ),
        ];

        const makeStubAdapter = (
          instanceId: ProviderInstanceId,
          driver: ProviderDriverKind,
          replyPrefix: string,
        ): ProviderAdapter.ProviderAdapter["Service"] => ({
          instanceId,
          driver,
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
          openSession: (sessionInput) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
              const runtime: ProviderAdapter.ProviderAdapterSessionRuntime = {
                instanceId,
                driver,
                providerSessionId: sessionInput.providerSessionId,
                providerSession: {
                  id: sessionInput.providerSessionId,
                  driver,
                  providerInstanceId: instanceId,
                  status: "ready" as const,
                  cwd: sessionInput.runtimePolicy.cwd ?? dir,
                  model: sessionInput.modelSelection.model,
                  capabilities: ClaudeProviderCapabilities,
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
                events: Stream.fromQueue(events),
                ensureThread: ({ threadId }) =>
                  Effect.succeed({
                    id: ProviderThreadId.make(`provider-thread:${instanceId}:${threadId}`),
                    driver,
                    providerInstanceId: instanceId,
                    providerSessionId: sessionInput.providerSessionId,
                    appThreadId: threadId,
                    ownerNodeId: null,
                    nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
                    nativeConversationHeadRef: null,
                    status: "idle" as const,
                    firstRunOrdinal: null,
                    lastRunOrdinal: null,
                    handoffIds: [],
                    forkedFrom: null,
                    createdAt: now,
                    updatedAt: now,
                  }),
                resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
                startTurn: (turnInput) =>
                  Effect.gen(function* () {
                    const turnNow = yield* DateTime.now;
                    const providerTurnId = ProviderTurnId.make(
                      `provider-turn:${turnInput.attemptId}`,
                    );
                    const messageId = MessageId.make(`msg:${turnInput.attemptId}`);
                    const text = `${replyPrefix} 已回应（第 ${turnInput.providerTurnOrdinal} 轮）`;

                    yield* Queue.offer(events, {
                      type: "provider_turn.updated",
                      driver,
                      threadId: turnInput.threadId,
                      providerTurn: {
                        id: providerTurnId,
                        providerThreadId: turnInput.providerThread.id,
                        nodeId: turnInput.rootNodeId,
                        runAttemptId: turnInput.attemptId,
                        nativeTurnRef: {
                          driver,
                          nativeId: `native:${turnInput.attemptId}`,
                          strength: "strong",
                        },
                        ordinal: turnInput.providerTurnOrdinal,
                        status: "running",
                        startedAt: turnNow,
                        completedAt: null,
                      },
                    });
                    yield* Queue.offer(events, {
                      type: "turn_item.updated",
                      driver,
                      turnItem: {
                        id: TurnItemId.make(`item:${turnInput.attemptId}`),
                        threadId: turnInput.threadId,
                        runId: turnInput.runId,
                        nodeId: turnInput.rootNodeId,
                        providerThreadId: turnInput.providerThread.id,
                        providerTurnId,
                        nativeItemRef: null,
                        parentItemId: null,
                        ordinal: 1,
                        status: "completed",
                        title: null,
                        startedAt: turnNow,
                        completedAt: turnNow,
                        updatedAt: turnNow,
                        type: "assistant_message",
                        messageId,
                        text,
                        streaming: false,
                      },
                    });
                    yield* Queue.offer(events, {
                      type: "message.updated",
                      driver,
                      message: {
                        id: messageId,
                        threadId: turnInput.threadId,
                        runId: turnInput.runId,
                        nodeId: turnInput.rootNodeId,
                        role: "assistant",
                        text,
                        attachments: [],
                        streaming: false,
                        createdBy: "agent",
                        creationSource: "provider",
                        createdAt: turnNow,
                        updatedAt: turnNow,
                      },
                    });
                    yield* Queue.offer(events, {
                      type: "provider_turn.updated",
                      driver,
                      threadId: turnInput.threadId,
                      providerTurn: {
                        id: providerTurnId,
                        providerThreadId: turnInput.providerThread.id,
                        nodeId: turnInput.rootNodeId,
                        runAttemptId: turnInput.attemptId,
                        nativeTurnRef: {
                          driver,
                          nativeId: `native:${turnInput.attemptId}`,
                          strength: "strong",
                        },
                        ordinal: turnInput.providerTurnOrdinal,
                        status: "completed",
                        startedAt: turnNow,
                        completedAt: turnNow,
                      },
                    });
                    yield* Queue.offer(events, {
                      type: "turn.terminal",
                      driver,
                      providerThreadId: turnInput.providerThread.id,
                      providerTurnId,
                      runOrdinal: turnInput.runOrdinal,
                      status: "completed",
                      failure: null,
                      threadDisposition: "reusable",
                    });
                  }),
                steerTurn: () => Effect.die("unused"),
                interruptTurn: () => Effect.void,
                respondToRuntimeRequest: () => Effect.void,
                readThreadSnapshot: () => Effect.die("unused"),
                rollbackThread: () => Effect.die("unused"),
                forkThread: () => Effect.die("unused"),
              };
              return runtime;
            }),
        });

        const layerDatabase = SqlitePersistence.layerMemory;
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeStubAdapter(claudeInstanceId, ProviderDriverKind.make("claudeAgent"), "Claude"),
          makeStubAdapter(glmInstanceId, ProviderDriverKind.make("acpRegistry"), "GLM Agent"),
        ]);
        const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
          { name: "disc-real-launch" },
          layerRegistry,
          {
            databaseLayer: layerDatabase,
            runEffectWorker: true,
            settings: {
              providerInstances: {
                [claudeInstanceId]: {
                  driver: ProviderDriverKind.make("claudeAgent"),
                  enabled: true,
                },
                [glmInstanceId]: {
                  driver: ProviderDriverKind.make("acpRegistry"),
                  enabled: true,
                },
              },
            },
          },
        );
        const layerServerSettings = ServerSettings.layerTest({
          ...DEFAULT_SERVER_SETTINGS,
          defaultModelSelection: {
            instanceId: claudeInstanceId,
            model: "claude-sonnet-5-5",
          },
          providerInstances: {
            ...DEFAULT_SERVER_SETTINGS.providerInstances,
            [glmInstanceId]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              displayName: "GLM Agent",
              enabled: true,
              config: { agentId: "glm-acp-agent", distribution: "auto" },
            },
          },
        });
        const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase));
        const layerThreadManagement = ThreadManagement.layer.pipe(
          Layer.provide(layerOrchestrator),
          Layer.provide(layerServerSettings),
          Layer.provide(layerReceipts),
        );
        const projectRecord = {
          id: projectId,
          title: "Real Launch Project",
          workspaceRoot: dir,
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: {
            instanceId: claudeInstanceId,
            model: "claude-sonnet-5-5",
          },
          defaultThreadEnvMode: null,
          scripts: [],
          trackedFolders: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        } as const;
        const layerProjectService = Layer.succeed(ProjectService.ProjectService, {
          create: () => Effect.die("unused"),
          bootstrap: () => Effect.die("unused"),
          finishClone: () => Effect.die("unused"),
          update: () => Effect.die("unused"),
          delete: () => Effect.die("unused"),
          listPage: () => Effect.die("unused"),
          getById: (id) =>
            Effect.succeed(id === projectId ? Option.some(projectRecord) : Option.none()),
          getByWorkspaceRoot: () => Effect.succeedSome(projectRecord),
          workspaceScanDirectory: () => Effect.die("unused"),
          snapshot: Effect.die("unused"),
          getShell: () => Effect.die("unused"),
          listShells: () => Effect.die("unused"),
          topologyRevision: Effect.succeed(0),
        });
        const layerExternal = Layer.mergeAll(
          WorktreeSetupTracker.layer,
          Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
          Layer.mock(TerminalManager.TerminalManager)({ close: () => Effect.void }),
          Layer.mock(CheckpointStore.CheckpointStore)({
            isGitRepository: () => Effect.succeed(false),
          }),
          layerProjectService,
          Layer.mock(GitWorkflow.GitWorkflowService)({
            repositoryRoot: () => Effect.succeed(null),
            currentBranch: () => Effect.succeed(null),
          }),
          Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
            runForThread: () => Effect.succeed({ status: "no-script" as const }),
          }),
          Layer.mock(TextGeneration.TextGeneration)({
            generateThreadTitle: () => Effect.succeed({ title: "title" }),
            generateBranchName: () => Effect.succeed({ branch: "branch" }),
          }),
          layerServerSettings,
          ProviderRegistryMock.layer(providers),
          Layer.mock(TaskFolders.TaskFolders)({ plan: () => Effect.succeed(null) }),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: dir,
            isScratchProject: () => Effect.succeed(false),
            folderForThread: () => Effect.succeedNone,
          }),
        );
        const layerLaunch = ThreadLaunch.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              layerExternal,
              layerThreadManagement,
              layerReceipts,
              layerOrchestrator,
              ProjectionStore.layer.pipe(
                Layer.provide(NodeCrypto.layer),
                Layer.provide(layerDatabase),
              ),
              NodeServices.layer,
              IdAllocator.layer,
            ).pipe(Layer.provideMerge(NodeCrypto.layer)),
          ),
        );
        const testLayer = Layer.mergeAll(
          ServerConfig.layerTest(dir, { prefix: "luna-disc-default-runner-" }),
          NodeCrypto.layer,
          layerLaunch,
          layerThreadManagement,
          layerProjectService,
          ProviderRegistryMock.layer(providers),
          layerServerSettings,
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: dir,
            isScratchProject: () => Effect.succeed(false),
            folderForThread: () => Effect.succeedNone,
          }),
        );

        yield* Effect.gen(function* () {
          const service = yield* makeLunaDiscussionService();

          const created = (yield* service.create({
            topic: "讨论知识库的实现当前是否合理",
            format: "roundtable",
            maxRounds: 2,
            projectId,
            members: [
              {
                id: "claude",
                label: "Claude",
                providerInstanceId: claudeInstanceId,
                model: "claude-sonnet-5-5",
              },
              {
                id: "glm",
                label: "GLM Agent",
                providerInstanceId: glmInstanceId,
                model: "glm-5",
              },
            ],
          })).discussion;

          const concluded = yield* waitForDiscussion(
            service,
            created.id,
            (d) => d.status === "concluded" || d.status === "paused",
          );

          expect(concluded.status, JSON.stringify(concluded.members)).toBe("concluded");
          expect(concluded.turns).toHaveLength(5);
          expect(concluded.turns.some((t) => t.content.includes("Claude 已回应"))).toBe(true);
          expect(concluded.turns.some((t) => t.content.includes("GLM Agent 已回应"))).toBe(true);
          expect(concluded.conclusion).toContain("Claude 已回应");
        }).pipe(Effect.provide(testLayer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "delivers only incremental delta turns across 3 rounds of 4 concurrent members and deduplicates reply interjections",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-delta-3r-" });
        const recorded: Array<{ round: number; phase: string; memberId: string; prompt: string }> =
          [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.sync(() => {
              recorded.push({
                round: input.discussion.round,
                phase: input.discussion.phase,
                memberId: input.member.id,
                prompt: input.prompt,
              });
              if (input.discussion.phase === "concluding") {
                return { content: "最终总结完成" };
              }
              return { content: `MSG_${input.member.id}_R${input.discussion.round}` };
            }),
          interruptMemberThread: () => Effect.void,
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-delta-3r-" })));

        const created = (yield* service.create({
          topic: "并发群聊增量投递验证",
          format: "roundtable",
          maxRounds: 3,
          members: [
            { id: "m1", label: "成员1" },
            { id: "m2", label: "成员2" },
            { id: "m3", label: "成员3" },
            { id: "m4", label: "成员4" },
          ],
        })).discussion;

        const concluded = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded",
        );
        expect(concluded.turns).toHaveLength(13);

        for (const memberId of ["m1", "m2", "m3", "m4"]) {
          const r2 = recorded.find(
            (r) => r.phase === "discussing" && r.round === 2 && r.memberId === memberId,
          )!;
          expect(r2.prompt).not.toContain(`MSG_${memberId}_R1`);
          for (const peer of ["m1", "m2", "m3", "m4"].filter((id) => id !== memberId)) {
            expect(r2.prompt).toContain(`MSG_${peer}_R1`);
          }

          const r3 = recorded.find(
            (r) => r.phase === "discussing" && r.round === 3 && r.memberId === memberId,
          )!;
          expect(r3.prompt).not.toContain(`MSG_${memberId}_R2`);
          for (const peer of ["m1", "m2", "m3", "m4"]) {
            expect(r3.prompt).not.toContain(`MSG_${peer}_R1`);
            if (peer !== memberId) {
              expect(r3.prompt).toContain(`MSG_${peer}_R2`);
            }
          }
        }

        const beforeReplyCount = recorded.length;
        yield* service.reply({
          id: created.id,
          content: "请 @成员2 单独核对并发边界",
        });
        yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded" && d.turns.length >= 15,
        );
        const replyPrompt = recorded[beforeReplyCount]?.prompt ?? "";
        expect(replyPrompt.split("请 @成员2 单独核对并发边界")).toHaveLength(2);
        expect(replyPrompt).not.toContain("## 发起人刚补充的指令/提问");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "uses snapshotLastTurnId so faster concurrent sibling turns still reach slower members in the next round",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-snapshot-" });
        const bFinishedR1 = yield* Deferred.make<void>();
        const recorded: Array<{ round: number; memberId: string; prompt: string }> = [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.gen(function* () {
              recorded.push({
                round: input.discussion.round,
                memberId: input.member.id,
                prompt: input.prompt,
              });
              if (input.discussion.phase === "concluding") {
                return { content: "总结完毕" };
              }
              if (input.discussion.round === 1 && input.member.id === "a") {
                yield* Deferred.await(bFinishedR1);
                yield* Effect.yieldNow;
              }
              return { content: `OUT_${input.member.id}_R${input.discussion.round}` };
            }),
          interruptMemberThread: () => Effect.void,
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-snapshot-" })));

        const created = (yield* service.create({
          topic: "并发乱序快照验证",
          format: "roundtable",
          maxRounds: 2,
          members: [
            { id: "a", label: "成员A" },
            { id: "b", label: "成员B" },
          ],
        })).discussion;

        yield* waitForDiscussion(service, created.id, (d) =>
          d.turns.some((t) => t.content === "OUT_b_R1"),
        );
        yield* Deferred.succeed(bFinishedR1, undefined);

        const concluded = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded",
        );
        expect(concluded.turns).toHaveLength(5);

        const aRound2 = recorded.find((r) => r.round === 2 && r.memberId === "a")!;
        expect(aRound2.prompt).toContain("OUT_b_R1");
        expect(aRound2.prompt).not.toContain("OUT_a_R1");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "falls back to full context prompt when a member thread is recreated from tombstone",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-recreate-" });
        const promptsDelivered: Array<{ round: number; memberId: string; prompt: string }> = [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.sync(() => {
              const recreate = input.discussion.round === 2 && input.member.id === "a";
              const effectivePrompt =
                recreate && input.resolveFullContextPrompt
                  ? input.resolveFullContextPrompt()
                  : input.prompt;
              promptsDelivered.push({
                round: input.discussion.round,
                memberId: input.member.id,
                prompt: effectivePrompt,
              });
              if (input.discussion.phase === "concluding") {
                return { content: "重建后总结" };
              }
              return {
                content: `TURN_${input.member.id}_R${input.discussion.round}`,
                ...(recreate
                  ? {
                      threadId: ThreadId.make(`luna-disc:${input.discussion.id}:a-recreated`),
                      threadRecreated: true,
                    }
                  : {}),
              };
            }),
          interruptMemberThread: () => Effect.void,
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-recreate-" })));

        const created = (yield* service.create({
          topic: "Tombstone 重建恢复上下文",
          format: "roundtable",
          maxRounds: 2,
          members: [
            { id: "a", label: "成员A" },
            { id: "b", label: "成员B" },
          ],
        })).discussion;

        const concluded = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded",
        );
        expect(concluded.members.find((m) => m.id === "a")?.threadId).toBe(
          `luna-disc:${created.id}:a-recreated`,
        );
        const recreatedRound2 = promptsDelivered.find(
          (entry) => entry.round === 2 && entry.memberId === "a",
        )!;
        expect(recreatedRound2.prompt).toContain("你正在参与一场只读多智能体群聊讨论");
        expect(recreatedRound2.prompt).toContain("TURN_a_R1");
        expect(recreatedRound2.prompt).toContain("TURN_b_R1");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "does not advance lastSeenTurnId during review_inspecting so both reviewers receive peer initial reviews in review_round",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-review-inspect-" });
        const bInspectFinished = yield* Deferred.make<void>();
        const recorded: Array<{ phase: string; round: number; memberId: string; prompt: string }> =
          [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.gen(function* () {
              recorded.push({
                phase: input.discussion.phase,
                round: input.discussion.round,
                memberId: input.member.id,
                prompt: input.prompt,
              });
              if (input.discussion.phase === "review_verdict") {
                return { content: "最终评审裁决" };
              }
              if (input.discussion.phase === "review_inspecting" && input.member.id === "a") {
                // Force `a` to start/finish slightly after `b` writes its review_inspecting turn.
                yield* Deferred.await(bInspectFinished);
                yield* Effect.yieldNow;
              }
              return { content: `FINDING_${input.member.id}_${input.discussion.phase}` };
            }),
          interruptMemberThread: () => Effect.void,
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(
          Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-review-inspect-" })),
        );

        const created = (yield* service.create({
          topic: "并发代码初审不丢上下文",
          format: "review",
          maxRounds: 2,
          members: [
            { id: "a", label: "审查员A" },
            { id: "b", label: "审查员B" },
          ],
        })).discussion;

        yield* waitForDiscussion(service, created.id, (d) =>
          d.turns.some((t) => t.content === "FINDING_b_review_inspecting"),
        );
        yield* Deferred.succeed(bInspectFinished, undefined);

        const concluded = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded",
        );
        expect(concluded.phase).toBe("done");

        const aReviewRound = recorded.find(
          (r) => r.phase === "review_round" && r.memberId === "a",
        )!;
        const bReviewRound = recorded.find(
          (r) => r.phase === "review_round" && r.memberId === "b",
        )!;
        expect(aReviewRound.prompt).toContain("FINDING_b_review_inspecting");
        expect(aReviewRound.prompt).not.toContain("FINDING_a_review_inspecting");
        expect(bReviewRound.prompt).toContain("FINDING_a_review_inspecting");
        expect(bReviewRound.prompt).not.toContain("FINDING_b_review_inspecting");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "clears stale lastSeenTurnId when threadRecreated is true without a new transcript cursor",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-disc-clear-cursor-" });
        const recorded: Array<{ phase: string; round: number; memberId: string; prompt: string }> =
          [];

        const runner: LunaDiscussionTurnRunner = {
          runMemberTurn: (input) =>
            Effect.sync(() => {
              recorded.push({
                phase: input.discussion.phase,
                round: input.discussion.round,
                memberId: input.member.id,
                prompt: input.prompt,
              });
              if (input.discussion.phase === "review_inspecting" && input.member.id === "a") {
                return {
                  content: "INSPECT_RECREATED_A",
                  threadId: ThreadId.make(`luna-disc:${input.discussion.id}:a-fresh`),
                  threadRecreated: true,
                };
              }
              if (input.discussion.phase === "review_verdict") {
                return { content: "新议题评审裁决" };
              }
              return { content: `MSG_${input.member.id}_${input.discussion.phase}` };
            }),
          interruptMemberThread: () => Effect.void,
        };

        const service = yield* Effect.gen(function* () {
          const agentStore = yield* makeLunaAgentStore;
          return yield* makeLunaDiscussionService({ agentStore, runner });
        }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-disc-clear-cursor-" })));

        const created = (yield* service.create({
          topic: "首轮圆桌",
          format: "roundtable",
          maxRounds: 1,
          members: [
            { id: "a", label: "成员A" },
            { id: "b", label: "成员B" },
          ],
        })).discussion;
        yield* waitForDiscussion(service, created.id, (d) => d.status === "concluded");

        // Switch topic into review: `review_inspecting` does not track transcript turns, so when `a`
        // recreates its thread during `review_inspecting`, its stale round-1 cursor must be cleared.
        yield* service.newTopic({
          id: created.id,
          topic: "新议题并发代码审查",
          format: "review",
        });
        const concludedReview = yield* waitForDiscussion(
          service,
          created.id,
          (d) => d.status === "concluded" && d.phase === "done" && d.topic === "新议题并发代码审查",
        );
        expect(concludedReview.members.find((m) => m.id === "a")?.threadId).toBe(
          `luna-disc:${created.id}:a-fresh`,
        );
        const aReviewRound = recorded.find(
          (r) => r.phase === "review_round" && r.memberId === "a",
        )!;
        expect(aReviewRound.prompt).toContain("切换新议题：新议题并发代码审查");
        expect(aReviewRound.prompt).toContain("MSG_b_review_inspecting");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
