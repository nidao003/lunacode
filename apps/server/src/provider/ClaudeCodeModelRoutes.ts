import { loadProviderModule } from "@t3tools/provider-core/server/lazyAdapter";
import type {
  ModelInfo as ClaudeModelInfo,
  SettingSource,
  Settings as ClaudeSdkSettings,
} from "@anthropic-ai/claude-agent-sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import {
  applyClaudeRemappedModelRoutes,
  extractClaudeModelEnv,
  resolveClaudeRemappedModels,
} from "../lunacode/claudeCustomEndpoint.ts";
import { customClaudeApiEndpointHost } from "./Drivers/ClaudeSkills.ts";
import { claudeLocalSettingsDirectory } from "./Drivers/ClaudeHome.ts";
import { type ClaudeModelCatalog, withClaudeCodeModelRoutes } from "./ClaudeModelCatalog.ts";

// Env names that pick the backend, its region, or the model a family alias resolves to.
const MODEL_SETTINGS_ENV_PREFIXES = [
  "ANTHROPIC_",
  "CLAUDE_CODE_USE_",
  "AWS_",
  "CLOUD_ML_",
  "VERTEX_",
];

/** Equal keys mean Claude Code resolves model ids the same way under both settings. */
function claudeModelSettingsKey(settings: ClaudeSdkSettings): string {
  const sortedEntries = (record: Readonly<Record<string, string | undefined>> | undefined) =>
    Object.entries(record ?? {}).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    settings.availableModels ?? null,
    sortedEntries(settings.modelOverrides),
    sortedEntries(settings.env).filter(([name]) =>
      MODEL_SETTINGS_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)),
    ),
  ]);
}

const NO_MODEL_SETTINGS_KEY = claudeModelSettingsKey({});

class ClaudeModelSettingsReadError extends Schema.TaggedError<ClaudeModelSettingsReadError>()(
  "ClaudeModelSettingsReadError",
  { cause: Schema.Defect() },
) {}

export const resolveClaudeModelSettingsKey = Effect.fn("resolveClaudeModelSettingsKey")(function* (
  settingSources: ReadonlyArray<SettingSource>,
  cwd: string | null,
) {
  // The SDK reads the local file from cwd, Claude Code from the main checkout's root. No key, so
  // no routes, when that root file touches model settings.
  const localDirectory = cwd === null ? null : yield* claudeLocalSettingsDirectory(cwd);
  const sdk = yield* loadProviderModule(() => import("@anthropic-ai/claude-agent-sdk")).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (!sdk) return undefined;
  if (localDirectory !== null && localDirectory !== cwd) {
    const rootLocal = yield* Effect.tryPromise({
      try: () => sdk.resolveSettings({ cwd: localDirectory, settingSources: ["local"] }),
      catch: (cause) => new ClaudeModelSettingsReadError({ cause }),
    }).pipe(
      Effect.map(({ sources }) => sources.find(({ source }) => source === "local")?.settings),
      Effect.orElseSucceed(() => undefined),
    );
    if (claudeModelSettingsKey(rootLocal ?? {}) !== NO_MODEL_SETTINGS_KEY) return undefined;
  }
  return yield* Effect.tryPromise({
    try: () =>
      sdk.resolveSettings({
        ...(cwd === null ? {} : { cwd }),
        settingSources: [...settingSources],
      }),
    catch: (cause) => new ClaudeModelSettingsReadError({ cause }),
  }).pipe(
    Effect.map(({ effective }) => claudeModelSettingsKey(effective)),
    Effect.orElseSucceed(() => undefined),
  );
});

type ReportedModel = Pick<ClaudeModelInfo, "value" | "resolvedModel"> &
  Partial<
    Pick<
      ClaudeModelInfo,
      "displayName" | "description" | "supportsEffort" | "supportedEffortLevels"
    >
  >;

export interface ClaudeCodeModelRouteContext {
  readonly customApiEndpoint?: boolean | undefined;
  readonly settingsEnv?: Readonly<Record<string, string>> | undefined;
  readonly settingsModel?: string | undefined;
}

export const resolveEffectiveClaudeSettings = Effect.fnUntraced(function* (
  settingSources: ReadonlyArray<SettingSource>,
  cwd: string | null,
) {
  const sdk = yield* loadProviderModule(() => import("@anthropic-ai/claude-agent-sdk")).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (!sdk) return undefined;
  return yield* Effect.tryPromise({
    try: () =>
      sdk.resolveSettings({
        ...(cwd === null ? {} : { cwd }),
        settingSources: [...settingSources],
      }),
    catch: (cause) => new ClaudeModelSettingsReadError({ cause }),
  }).pipe(
    Effect.map(({ effective }) => effective),
    Effect.orElseSucceed(() => undefined),
  );
});

function routeFromSettings(
  base: ClaudeModelCatalog,
  effective: ClaudeSdkSettings | undefined,
): ClaudeModelCatalog {
  if (!effective) return base;
  const settingsEnv = extractClaudeModelEnv(effective.env);
  const customApiEndpoint =
    customClaudeApiEndpointHost(settingsEnv.ANTHROPIC_BASE_URL) !== undefined;
  const settingsModel =
    typeof effective.model === "string" && effective.model.trim().length > 0
      ? effective.model.trim()
      : undefined;
  return applyClaudeRemappedModelRoutes(
    base,
    resolveClaudeRemappedModels({
      catalog: base,
      reported: undefined,
      customApiEndpoint,
      settingsEnv,
      settingsModel,
    }),
  );
}

/**
 * Claude Code's reported model ids, applied to a turn only where its cwd resolves model settings
 * as the probe's cwd did. `settle` releases turns waiting for the first probe, whatever its outcome.
 */
export const makeClaudeCodeModelRoutes = Effect.fn("makeClaudeCodeModelRoutes")(function* (
  settingsKey: (cwd: string | null) => Effect.Effect<string | undefined>,
  probeCwd: string,
  resolveSettings?: (cwd: string | null) => Effect.Effect<ClaudeSdkSettings | undefined>,
) {
  const firstProbeSettled = yield* Deferred.make<void>();
  const reported = yield* Ref.make<{
    readonly models: ReadonlyArray<ReportedModel>;
    readonly context: ClaudeCodeModelRouteContext | undefined;
    readonly settingsKey: string | undefined;
  }>({ models: [], context: undefined, settingsKey: undefined });
  return {
    record: Effect.fn("ClaudeCodeModelRoutes.record")(function* (
      models: ReadonlyArray<ReportedModel>,
      context?: ClaudeCodeModelRouteContext,
    ) {
      yield* Ref.set(reported, { models, context, settingsKey: yield* settingsKey(probeCwd) });
    }),
    settle: Deferred.succeed(firstProbeSettled, undefined).pipe(Effect.asVoid),
    route: Effect.fn("ClaudeCodeModelRoutes.route")(function* (
      base: ClaudeModelCatalog,
      cwd: string | null,
      launchSettings?: ClaudeSdkSettings,
    ) {
      // Leave room for the sequential version and capability probes before falling back once;
      // an expired wait counts as settled so later calls do not wait again.
      yield* Deferred.await(firstProbeSettled).pipe(
        Effect.timeoutOption("2 minutes"),
        Effect.andThen(Deferred.succeed(firstProbeSettled, undefined)),
      );
      if (claudeModelSettingsKey(launchSettings ?? {}) !== NO_MODEL_SETTINGS_KEY) return base;
      const { models, context, settingsKey: probeKey } = yield* Ref.get(reported);
      const routed = applyClaudeRemappedModelRoutes(
        withClaudeCodeModelRoutes(base, models),
        resolveClaudeRemappedModels({
          catalog: base,
          reported: models,
          customApiEndpoint: context?.customApiEndpoint ?? false,
          settingsEnv: context?.settingsEnv,
          settingsModel: context?.settingsModel,
        }),
      );
      // Project settings can point an alias at another model, so routes hold only where the
      // cwd resolves the same model settings as the probe's.
      if (routed === base || probeKey === undefined) {
        return routed === base && resolveSettings
          ? routeFromSettings(base, yield* resolveSettings(cwd))
          : base;
      }
      if ((yield* settingsKey(cwd)) === probeKey) return routed;
      return resolveSettings ? routeFromSettings(base, yield* resolveSettings(cwd)) : base;
    }),
  };
});
