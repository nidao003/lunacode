import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const LunaAgentAccessMode = Schema.Literals(["read-only", "develop"]);
export type LunaAgentAccessMode = typeof LunaAgentAccessMode.Type;

export const LunaAgentPresetId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
);
export type LunaAgentPresetId = typeof LunaAgentPresetId.Type;

export const LunaDelegationRole = Schema.Literals([
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
]);
export type LunaDelegationRole = typeof LunaDelegationRole.Type;

export const LunaAgentIsolation = Schema.Literals(["shared", "worktree"]);
export type LunaAgentIsolation = typeof LunaAgentIsolation.Type;

const LunaAgentPresetFields = {
  id: LunaAgentPresetId,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  accessMode: LunaAgentAccessMode,
  delegationRole: LunaDelegationRole,
  providerInstanceId: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
  isolation: Schema.optional(LunaAgentIsolation),
  tags: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  prompt: Schema.String,
};

export const LunaAgentPreset = Schema.Struct({
  ...LunaAgentPresetFields,
  updatedAt: Schema.String,
  filePath: Schema.optional(Schema.String),
});
export type LunaAgentPreset = typeof LunaAgentPreset.Type;

export const LunaAgentPresetUpsertInput = Schema.Struct(LunaAgentPresetFields);
export type LunaAgentPresetUpsertInput = typeof LunaAgentPresetUpsertInput.Type;

export const LunaAgentPresetListInput = Schema.Struct({});
export type LunaAgentPresetListInput = typeof LunaAgentPresetListInput.Type;

export const LunaAgentPresetListResult = Schema.Struct({
  directory: Schema.String,
  agents: Schema.Array(LunaAgentPreset),
});
export type LunaAgentPresetListResult = typeof LunaAgentPresetListResult.Type;

export const LunaAgentPresetSaveResult = Schema.Struct({
  agent: LunaAgentPreset,
});
export type LunaAgentPresetSaveResult = typeof LunaAgentPresetSaveResult.Type;

export const LunaAgentPresetDeleteInput = Schema.Struct({
  id: LunaAgentPresetId,
});
export type LunaAgentPresetDeleteInput = typeof LunaAgentPresetDeleteInput.Type;

export const LunaAgentPresetDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type LunaAgentPresetDeleteResult = typeof LunaAgentPresetDeleteResult.Type;

export const LunaSquadMember = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  agentPresetId: Schema.optional(LunaAgentPresetId),
  accessMode: LunaAgentAccessMode,
  delegationRole: LunaDelegationRole,
  providerInstanceId: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
  isolation: Schema.optional(LunaAgentIsolation),
  instructions: Schema.String,
});
export type LunaSquadMember = typeof LunaSquadMember.Type;

const LunaSquadFields = {
  id: LunaAgentPresetId,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  captainLabel: Schema.optional(TrimmedNonEmptyString),
  captainRoleSummary: Schema.optional(Schema.String),
  captainAgentPresetId: Schema.optional(LunaAgentPresetId),
  captainProviderInstanceId: Schema.optional(TrimmedNonEmptyString),
  captainModel: Schema.optional(TrimmedNonEmptyString),
  captainInstructions: Schema.String,
  archivedAt: Schema.optional(Schema.NullOr(Schema.String)),
  members: Schema.Array(LunaSquadMember),
};

export const LunaSquad = Schema.Struct({
  ...LunaSquadFields,
  updatedAt: Schema.String,
});
export type LunaSquad = typeof LunaSquad.Type;

export const LunaSquadUpsertInput = Schema.Struct(LunaSquadFields);
export type LunaSquadUpsertInput = typeof LunaSquadUpsertInput.Type;

export const LunaSquadListInput = Schema.Struct({});
export type LunaSquadListInput = typeof LunaSquadListInput.Type;

export const LunaSquadListResult = Schema.Struct({
  directory: Schema.String,
  squads: Schema.Array(LunaSquad),
});
export type LunaSquadListResult = typeof LunaSquadListResult.Type;

export const LunaSquadSaveResult = Schema.Struct({
  squad: LunaSquad,
});
export type LunaSquadSaveResult = typeof LunaSquadSaveResult.Type;

export const LunaSquadDeleteInput = Schema.Struct({
  id: LunaAgentPresetId,
});
export type LunaSquadDeleteInput = typeof LunaSquadDeleteInput.Type;

export const LunaSquadDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type LunaSquadDeleteResult = typeof LunaSquadDeleteResult.Type;

export class LunaAgentStoreError extends Schema.TaggedError<LunaAgentStoreError>()(
  "LunaAgentStoreError",
  { message: Schema.String },
) {}
