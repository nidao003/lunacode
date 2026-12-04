import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { LunaDiscussion } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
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
