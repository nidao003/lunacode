import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { LunaAgentPresetId } from "./lunaAgents.ts";

export const LunaDiscussionId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
);
export type LunaDiscussionId = typeof LunaDiscussionId.Type;

export const LunaDiscussionFormat = Schema.Literals(["roundtable", "review", "research"]);
export type LunaDiscussionFormat = typeof LunaDiscussionFormat.Type;

export const LunaDiscussionCreateFormat = Schema.Literals([
  "auto",
  "roundtable",
  "review",
  "research",
]);
export type LunaDiscussionCreateFormat = typeof LunaDiscussionCreateFormat.Type;

export const LunaDiscussionStatus = Schema.Literals(["active", "paused", "concluded"]);
export type LunaDiscussionStatus = typeof LunaDiscussionStatus.Type;

export const LunaDiscussionPhase = Schema.Literals([
  "discussing",
  "concluding",
  "done",
  "review_inspecting",
  "review_round",
  "review_verdict",
  "research_planning",
  "research_investigating",
  "research_synthesizing",
]);
export type LunaDiscussionPhase = typeof LunaDiscussionPhase.Type;

export const LunaDiscussionMemberStatus = Schema.Literals([
  "idle",
  "speaking",
  "awaiting",
  "done",
  "error",
]);
export type LunaDiscussionMemberStatus = typeof LunaDiscussionMemberStatus.Type;

export const LunaDiscussionRequirementPreset = Schema.Literals([
  "consensus",
  "critique",
  "debate",
  "brainstorm",
  "concise",
]);
export type LunaDiscussionRequirementPreset = typeof LunaDiscussionRequirementPreset.Type;

export const LunaDiscussionRequirements = Schema.Struct({
  presets: Schema.Array(LunaDiscussionRequirementPreset),
  custom: Schema.optional(Schema.String),
  debateStances: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  anonymousPeerReview: Schema.optional(Schema.Boolean),
});
export type LunaDiscussionRequirements = typeof LunaDiscussionRequirements.Type;

export const LunaDiscussionMemberInput = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  label: TrimmedNonEmptyString,
  stance: Schema.optional(Schema.String),
  agentPresetId: Schema.optional(LunaAgentPresetId),
  providerInstanceId: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
});
export type LunaDiscussionMemberInput = typeof LunaDiscussionMemberInput.Type;

export const LunaDiscussionMember = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  stance: Schema.optional(Schema.String),
  agentPresetId: Schema.optional(LunaAgentPresetId),
  providerInstanceId: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
  threadId: ThreadId,
  status: LunaDiscussionMemberStatus,
  error: Schema.optional(Schema.String),
  /** ID of the last discussion turn already delivered into this member's native thread. */
  lastSeenTurnId: Schema.optional(TrimmedNonEmptyString),
});
export type LunaDiscussionMember = typeof LunaDiscussionMember.Type;

export const LunaDiscussionTurn = Schema.Struct({
  id: TrimmedNonEmptyString,
  round: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  phase: LunaDiscussionPhase,
  memberId: Schema.optional(TrimmedNonEmptyString),
  memberLabel: TrimmedNonEmptyString,
  role: Schema.Literals(["user", "member", "system"]),
  content: Schema.String,
  createdAt: Schema.String,
});
export type LunaDiscussionTurn = typeof LunaDiscussionTurn.Type;

export const LunaDiscussion = Schema.Struct({
  id: LunaDiscussionId,
  title: TrimmedNonEmptyString,
  topic: TrimmedNonEmptyString,
  format: LunaDiscussionFormat,
  status: LunaDiscussionStatus,
  phase: LunaDiscussionPhase,
  round: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  maxRounds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  projectId: Schema.optional(ProjectId),
  hostMemberId: Schema.optional(TrimmedNonEmptyString),
  requirements: LunaDiscussionRequirements,
  members: Schema.Array(LunaDiscussionMember),
  turns: Schema.Array(LunaDiscussionTurn),
  conclusion: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type LunaDiscussion = typeof LunaDiscussion.Type;

export const LunaDiscussionListInput = Schema.Struct({});
export type LunaDiscussionListInput = typeof LunaDiscussionListInput.Type;

export const LunaDiscussionListResult = Schema.Struct({
  directory: Schema.String,
  discussions: Schema.Array(LunaDiscussion),
});
export type LunaDiscussionListResult = typeof LunaDiscussionListResult.Type;

export const LunaDiscussionGetInput = Schema.Struct({
  id: LunaDiscussionId,
});
export type LunaDiscussionGetInput = typeof LunaDiscussionGetInput.Type;

export const LunaDiscussionGetResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionGetResult = typeof LunaDiscussionGetResult.Type;

export const LunaDiscussionCreateInput = Schema.Struct({
  topic: TrimmedNonEmptyString,
  title: Schema.optional(TrimmedNonEmptyString),
  format: Schema.optional(LunaDiscussionCreateFormat),
  maxRounds: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(10)),
  ),
  projectId: Schema.optional(ProjectId),
  hostMemberId: Schema.optional(TrimmedNonEmptyString),
  requirements: Schema.optional(LunaDiscussionRequirements),
  members: Schema.Array(LunaDiscussionMemberInput).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(5),
  ),
});
export type LunaDiscussionCreateInput = typeof LunaDiscussionCreateInput.Type;

export const LunaDiscussionCreateResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionCreateResult = typeof LunaDiscussionCreateResult.Type;

export const LunaDiscussionControlAction = Schema.Literals([
  "pause",
  "resume",
  "next_round",
  "conclude",
  "stop",
]);
export type LunaDiscussionControlAction = typeof LunaDiscussionControlAction.Type;

export const LunaDiscussionControlInput = Schema.Struct({
  id: LunaDiscussionId,
  action: LunaDiscussionControlAction,
});
export type LunaDiscussionControlInput = typeof LunaDiscussionControlInput.Type;

export const LunaDiscussionControlResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionControlResult = typeof LunaDiscussionControlResult.Type;

export const LunaDiscussionReplyInput = Schema.Struct({
  id: LunaDiscussionId,
  content: TrimmedNonEmptyString,
  mentionMemberIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type LunaDiscussionReplyInput = typeof LunaDiscussionReplyInput.Type;

export const LunaDiscussionReplyResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionReplyResult = typeof LunaDiscussionReplyResult.Type;

export const LunaDiscussionNewTopicInput = Schema.Struct({
  id: LunaDiscussionId,
  topic: TrimmedNonEmptyString,
  format: Schema.optional(LunaDiscussionCreateFormat),
  requirements: Schema.optional(LunaDiscussionRequirements),
});
export type LunaDiscussionNewTopicInput = typeof LunaDiscussionNewTopicInput.Type;

export const LunaDiscussionNewTopicResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionNewTopicResult = typeof LunaDiscussionNewTopicResult.Type;

export const LunaDiscussionUpdateMetaInput = Schema.Struct({
  id: LunaDiscussionId,
  title: Schema.optional(TrimmedNonEmptyString),
  maxRounds: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(10)),
  ),
  requirements: Schema.optional(LunaDiscussionRequirements),
});
export type LunaDiscussionUpdateMetaInput = typeof LunaDiscussionUpdateMetaInput.Type;

export const LunaDiscussionUpdateMetaResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionUpdateMetaResult = typeof LunaDiscussionUpdateMetaResult.Type;

export const LunaDiscussionAddMemberInput = Schema.Struct({
  id: LunaDiscussionId,
  member: LunaDiscussionMemberInput,
});
export type LunaDiscussionAddMemberInput = typeof LunaDiscussionAddMemberInput.Type;

export const LunaDiscussionAddMemberResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionAddMemberResult = typeof LunaDiscussionAddMemberResult.Type;

export const LunaDiscussionRemoveMemberInput = Schema.Struct({
  id: LunaDiscussionId,
  memberId: TrimmedNonEmptyString,
});
export type LunaDiscussionRemoveMemberInput = typeof LunaDiscussionRemoveMemberInput.Type;

export const LunaDiscussionRemoveMemberResult = Schema.Struct({
  discussion: LunaDiscussion,
});
export type LunaDiscussionRemoveMemberResult = typeof LunaDiscussionRemoveMemberResult.Type;

export const LunaDiscussionDeleteInput = Schema.Struct({
  id: LunaDiscussionId,
});
export type LunaDiscussionDeleteInput = typeof LunaDiscussionDeleteInput.Type;

export const LunaDiscussionDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type LunaDiscussionDeleteResult = typeof LunaDiscussionDeleteResult.Type;

export class LunaDiscussionError extends Schema.TaggedError<LunaDiscussionError>()(
  "LunaDiscussionError",
  { message: Schema.String },
) {}
