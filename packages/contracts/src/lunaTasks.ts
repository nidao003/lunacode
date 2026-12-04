import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { LunaAgentPresetId } from "./lunaAgents.ts";

export const LunaTaskId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
);
export type LunaTaskId = typeof LunaTaskId.Type;

export const LunaTaskStatus = Schema.Literals([
  "pending",
  "running",
  "review",
  "done",
  "abandoned",
]);
export type LunaTaskStatus = typeof LunaTaskStatus.Type;

export const LunaTaskLaunchMode = Schema.Literals(["plan", "execute"]);
export type LunaTaskLaunchMode = typeof LunaTaskLaunchMode.Type;

export const LunaTaskWorkspaceMode = Schema.Literals(["root", "worktree"]);
export type LunaTaskWorkspaceMode = typeof LunaTaskWorkspaceMode.Type;

export const LunaTaskExecutor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unassigned") }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    agentPresetId: Schema.optional(LunaAgentPresetId),
    providerInstanceId: Schema.optional(TrimmedNonEmptyString),
    model: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("squad"),
    squadId: LunaAgentPresetId,
  }),
]);
export type LunaTaskExecutor = typeof LunaTaskExecutor.Type;

export const LunaTaskAttempt = Schema.Struct({
  attemptNumber: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  reason: Schema.optional(Schema.String),
  threadId: Schema.optional(ThreadId),
  createdAt: Schema.String,
});
export type LunaTaskAttempt = typeof LunaTaskAttempt.Type;

export const LunaTask = Schema.Struct({
  id: LunaTaskId,
  shortId: Schema.String,
  title: TrimmedNonEmptyString,
  details: Schema.String,
  status: LunaTaskStatus,
  projectId: Schema.optional(ProjectId),
  executor: LunaTaskExecutor,
  dependsOn: Schema.Array(LunaTaskId),
  launchMode: LunaTaskLaunchMode,
  workspaceMode: LunaTaskWorkspaceMode,
  threadId: Schema.optional(ThreadId),
  attempts: Schema.Array(LunaTaskAttempt),
  abandonReason: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type LunaTask = typeof LunaTask.Type;

export const LunaTaskListInput = Schema.Struct({});
export type LunaTaskListInput = typeof LunaTaskListInput.Type;

export const LunaTaskListResult = Schema.Struct({
  directory: Schema.String,
  tasks: Schema.Array(LunaTask),
});
export type LunaTaskListResult = typeof LunaTaskListResult.Type;

export const LunaTaskCreateInput = Schema.Struct({
  title: TrimmedNonEmptyString,
  details: Schema.optional(Schema.String),
  projectId: Schema.optional(ProjectId),
  executor: Schema.optional(LunaTaskExecutor),
  dependsOn: Schema.optional(Schema.Array(LunaTaskId)),
  launchMode: Schema.optional(LunaTaskLaunchMode),
  workspaceMode: Schema.optional(LunaTaskWorkspaceMode),
});
export type LunaTaskCreateInput = typeof LunaTaskCreateInput.Type;

export const LunaTaskCreateResult = Schema.Struct({
  task: LunaTask,
});
export type LunaTaskCreateResult = typeof LunaTaskCreateResult.Type;

export const LunaTaskUpdateInput = Schema.Struct({
  id: LunaTaskId,
  title: Schema.optional(TrimmedNonEmptyString),
  details: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  executor: Schema.optional(LunaTaskExecutor),
  dependsOn: Schema.optional(Schema.Array(LunaTaskId)),
  launchMode: Schema.optional(LunaTaskLaunchMode),
  workspaceMode: Schema.optional(LunaTaskWorkspaceMode),
});
export type LunaTaskUpdateInput = typeof LunaTaskUpdateInput.Type;

export const LunaTaskUpdateResult = Schema.Struct({
  task: LunaTask,
});
export type LunaTaskUpdateResult = typeof LunaTaskUpdateResult.Type;

export const LunaTaskTransitionAction = Schema.Literals([
  "submit",
  "accept",
  "mark_done",
  "redo",
  "cancel",
  "reopen",
]);
export type LunaTaskTransitionAction = typeof LunaTaskTransitionAction.Type;

export const LunaTaskTransitionInput = Schema.Struct({
  id: LunaTaskId,
  action: LunaTaskTransitionAction,
  reason: Schema.optional(Schema.String),
});
export type LunaTaskTransitionInput = typeof LunaTaskTransitionInput.Type;

export const LunaTaskTransitionResult = Schema.Struct({
  task: LunaTask,
});
export type LunaTaskTransitionResult = typeof LunaTaskTransitionResult.Type;

export const LunaTaskStartInput = Schema.Struct({
  id: LunaTaskId,
  projectId: Schema.optional(ProjectId),
  executor: Schema.optional(LunaTaskExecutor),
  launchMode: Schema.optional(LunaTaskLaunchMode),
  workspaceMode: Schema.optional(LunaTaskWorkspaceMode),
  planFirst: Schema.optional(Schema.Boolean),
});
export type LunaTaskStartInput = typeof LunaTaskStartInput.Type;

export const LunaTaskStartResult = Schema.Struct({
  task: LunaTask,
  threadId: ThreadId,
});
export type LunaTaskStartResult = typeof LunaTaskStartResult.Type;

export const LunaTaskDeleteInput = Schema.Struct({
  id: LunaTaskId,
});
export type LunaTaskDeleteInput = typeof LunaTaskDeleteInput.Type;

export const LunaTaskDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type LunaTaskDeleteResult = typeof LunaTaskDeleteResult.Type;

export class LunaTaskStoreError extends Schema.TaggedError<LunaTaskStoreError>()(
  "LunaTaskStoreError",
  { message: Schema.String },
) {}
