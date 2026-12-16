import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ModelSelection } from "./modelSelection.ts";

const LunaTokenPreset = Schema.Literals(["eco", "balanced", "upstream"]);
export type LunaTokenPreset = typeof LunaTokenPreset.Type;

const LunaAutoNamingMode = Schema.Literals(["local", "ai-merged", "off"]);
export type LunaAutoNamingMode = typeof LunaAutoNamingMode.Type;

const LunaSubagentCacheTtl = Schema.Literals(["5m", "1h", "inherit"]);
export type LunaSubagentCacheTtl = typeof LunaSubagentCacheTtl.Type;

const LunaDefaultReasoningEffortOverride = Schema.Literals(["off", "medium"]);
export type LunaDefaultReasoningEffortOverride = typeof LunaDefaultReasoningEffortOverride.Type;

const LunaOperationModelOverrides = Schema.Struct({
  naming: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  commit: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  pullRequest: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  dictation: Schema.optionalKey(Schema.NullOr(ModelSelection)),
});
export type LunaOperationModelOverrides = typeof LunaOperationModelOverrides.Type;

export const LunaTokenPolicySettings = Schema.Struct({
  preset: LunaTokenPreset.pipe(Schema.withDecodingDefault(Effect.succeed("eco" as const))),
  promptSuggestionsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  claudeForceToolSearch: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  claudeSubagentCacheTtl: LunaSubagentCacheTtl.pipe(
    Schema.withDecodingDefault(Effect.succeed("5m" as const)),
  ),
  autoNamingMode: LunaAutoNamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("local" as const)),
  ),
  codexDeferredProxyMcp: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  defaultReasoningEffortOverride: LunaDefaultReasoningEffortOverride.pipe(
    Schema.withDecodingDefault(Effect.succeed("medium" as const)),
  ),
  operationModelOverrides: LunaOperationModelOverrides.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type LunaTokenPolicySettings = typeof LunaTokenPolicySettings.Type;

export const DEFAULT_LUNA_TOKEN_POLICY_SETTINGS: LunaTokenPolicySettings = Schema.decodeSync(
  LunaTokenPolicySettings,
)({});

export function lunaTokenPresetDefaults(preset: LunaTokenPreset): LunaTokenPolicySettings {
  switch (preset) {
    case "eco":
      return {
        preset: "eco",
        promptSuggestionsEnabled: false,
        claudeForceToolSearch: true,
        claudeSubagentCacheTtl: "5m",
        autoNamingMode: "local",
        codexDeferredProxyMcp: true,
        defaultReasoningEffortOverride: "medium",
        operationModelOverrides: {},
      };
    case "balanced":
      return {
        preset: "balanced",
        promptSuggestionsEnabled: false,
        claudeForceToolSearch: true,
        claudeSubagentCacheTtl: "5m",
        autoNamingMode: "ai-merged",
        codexDeferredProxyMcp: false,
        defaultReasoningEffortOverride: "off",
        operationModelOverrides: {},
      };
    case "upstream":
      return {
        preset: "upstream",
        promptSuggestionsEnabled: true,
        claudeForceToolSearch: false,
        claudeSubagentCacheTtl: "inherit",
        autoNamingMode: "ai-merged",
        codexDeferredProxyMcp: false,
        defaultReasoningEffortOverride: "off",
        operationModelOverrides: {},
      };
  }
}

export const LunaTokenPolicyGetInput = Schema.Struct({});
export type LunaTokenPolicyGetInput = typeof LunaTokenPolicyGetInput.Type;

export const LunaTokenPolicyGetResult = Schema.Struct({
  settings: LunaTokenPolicySettings,
});
export type LunaTokenPolicyGetResult = typeof LunaTokenPolicyGetResult.Type;

export const LunaTokenPolicyUpdateInput = Schema.Struct({
  applyPreset: Schema.optional(LunaTokenPreset),
  preset: Schema.optional(LunaTokenPreset),
  promptSuggestionsEnabled: Schema.optional(Schema.Boolean),
  claudeForceToolSearch: Schema.optional(Schema.Boolean),
  claudeSubagentCacheTtl: Schema.optional(LunaSubagentCacheTtl),
  autoNamingMode: Schema.optional(LunaAutoNamingMode),
  codexDeferredProxyMcp: Schema.optional(Schema.Boolean),
  defaultReasoningEffortOverride: Schema.optional(LunaDefaultReasoningEffortOverride),
  operationModelOverrides: Schema.optional(LunaOperationModelOverrides),
});
export type LunaTokenPolicyUpdateInput = typeof LunaTokenPolicyUpdateInput.Type;

export const LunaTokenPolicyUpdateResult = Schema.Struct({
  settings: LunaTokenPolicySettings,
});
export type LunaTokenPolicyUpdateResult = typeof LunaTokenPolicyUpdateResult.Type;

export class LunaTokenPolicyError extends Schema.TaggedError<LunaTokenPolicyError>()(
  "LunaTokenPolicyError",
  {
    message: Schema.String,
  },
) {}
