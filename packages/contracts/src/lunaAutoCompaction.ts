import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { PROVIDER_DISPLAY_NAMES } from "./model.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

const ThresholdPercentSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(30),
  Schema.isLessThanOrEqualTo(98),
);
const ThresholdTokensSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(50_000),
  Schema.isLessThanOrEqualTo(2_000_000),
);
const MinGainPercentSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(50),
);
const MaxConsecutiveFailsafeSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(10),
);
const CooldownSecondsSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(10),
  Schema.isLessThanOrEqualTo(3_600),
);
const DegradationWarningCompactionsSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(10),
);

export const LunaAutoCompactionDriverOverride = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  thresholdPercent: Schema.optionalKey(ThresholdPercentSchema),
  thresholdTokens: Schema.optionalKey(ThresholdTokensSchema),
  minGainPercent: Schema.optionalKey(MinGainPercentSchema),
  maxConsecutiveFailsafe: Schema.optionalKey(MaxConsecutiveFailsafeSchema),
  cooldownSeconds: Schema.optionalKey(CooldownSecondsSchema),
  degradationWarningCompactions: Schema.optionalKey(DegradationWarningCompactionsSchema),
});
export type LunaAutoCompactionDriverOverride = typeof LunaAutoCompactionDriverOverride.Type;

export const LunaAutoCompactionDriverOverrides = Schema.Record(
  ProviderDriverKind,
  LunaAutoCompactionDriverOverride,
);
export type LunaAutoCompactionDriverOverrides = typeof LunaAutoCompactionDriverOverrides.Type;

export const LunaAutoCompactionConfig = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  thresholdPercent: ThresholdPercentSchema.pipe(Schema.withDecodingDefault(Effect.succeed(80))),
  thresholdTokens: ThresholdTokensSchema.pipe(Schema.withDecodingDefault(Effect.succeed(350_000))),
  minGainPercent: MinGainPercentSchema.pipe(Schema.withDecodingDefault(Effect.succeed(10))),
  maxConsecutiveFailsafe: MaxConsecutiveFailsafeSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed(2)),
  ),
  cooldownSeconds: CooldownSecondsSchema.pipe(Schema.withDecodingDefault(Effect.succeed(60))),
  degradationWarningCompactions: DegradationWarningCompactionsSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed(2)),
  ),
  driverOverrides: Schema.optionalKey(LunaAutoCompactionDriverOverrides),
});
export type LunaAutoCompactionConfig = typeof LunaAutoCompactionConfig.Type;

export const DEFAULT_LUNA_AUTO_COMPACTION_CONFIG: LunaAutoCompactionConfig = Schema.decodeSync(
  LunaAutoCompactionConfig,
)({});

export interface LunaAutoCompactionRule {
  readonly enabled: boolean;
  readonly thresholdPercent: number;
  readonly thresholdTokens: number;
  readonly minGainPercent: number;
  readonly maxConsecutiveFailsafe: number;
  readonly cooldownSeconds: number;
  readonly degradationWarningCompactions: number;
}

export function pickLunaAutoCompactionRule(
  config: LunaAutoCompactionConfig,
): LunaAutoCompactionRule {
  return {
    enabled: config.enabled,
    thresholdPercent: config.thresholdPercent,
    thresholdTokens: config.thresholdTokens,
    minGainPercent: config.minGainPercent,
    maxConsecutiveFailsafe: config.maxConsecutiveFailsafe,
    cooldownSeconds: config.cooldownSeconds,
    degradationWarningCompactions: config.degradationWarningCompactions,
  };
}

export function getLunaAutoCompactionDriverOverride(
  config: LunaAutoCompactionConfig,
  driver: ProviderDriverKind | string | null | undefined,
): LunaAutoCompactionDriverOverride | null {
  if (!driver || !config.driverOverrides) {
    return null;
  }
  const overrides = config.driverOverrides as Record<
    string,
    LunaAutoCompactionDriverOverride | undefined
  >;
  return Object.hasOwn(overrides, driver) ? (overrides[driver] ?? null) : null;
}

export function resolveLunaAutoCompactionForDriver(
  config: LunaAutoCompactionConfig,
  driver: ProviderDriverKind | string | null | undefined,
): LunaAutoCompactionRule {
  const override = getLunaAutoCompactionDriverOverride(config, driver);
  if (!override) {
    return pickLunaAutoCompactionRule(config);
  }
  return {
    enabled: override.enabled ?? config.enabled,
    thresholdPercent: override.thresholdPercent ?? config.thresholdPercent,
    thresholdTokens: override.thresholdTokens ?? config.thresholdTokens,
    minGainPercent: override.minGainPercent ?? config.minGainPercent,
    maxConsecutiveFailsafe: override.maxConsecutiveFailsafe ?? config.maxConsecutiveFailsafe,
    cooldownSeconds: override.cooldownSeconds ?? config.cooldownSeconds,
    degradationWarningCompactions:
      override.degradationWarningCompactions ?? config.degradationWarningCompactions,
  };
}

export function withLunaAutoCompactionDriverOverride(
  config: LunaAutoCompactionConfig,
  driver: ProviderDriverKind,
  override: LunaAutoCompactionDriverOverride | null,
): LunaAutoCompactionConfig {
  const nextOverrides: Record<string, LunaAutoCompactionDriverOverride> = {
    ...config.driverOverrides,
  };
  if (override === null) {
    delete nextOverrides[driver];
  } else {
    nextOverrides[driver] = override;
  }
  const base: Omit<LunaAutoCompactionConfig, "driverOverrides"> =
    pickLunaAutoCompactionRule(config);
  if (Object.keys(nextOverrides).length === 0) {
    return base;
  }
  return {
    ...base,
    driverOverrides: nextOverrides as LunaAutoCompactionDriverOverrides,
  };
}

export interface LunaCompactableDriverInfo {
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly hasOverride: boolean;
  readonly installed: boolean;
  readonly enabled: boolean;
}

const PREFERRED_DRIVER_ORDER: ReadonlyArray<string> = [
  "claudeAgent",
  "codex",
  "antigravity",
  "opencode",
  "pi",
  "cursor",
  "kiro",
];

export function listCompactableAutoCompactionDrivers(
  providers: ReadonlyArray<{
    readonly driver: ProviderDriverKind;
    readonly displayName?: string | undefined;
    readonly enabled: boolean;
    readonly installed: boolean;
    readonly slashCommands: ReadonlyArray<{ readonly name: string }>;
  }>,
  config: LunaAutoCompactionConfig,
): ReadonlyArray<LunaCompactableDriverInfo> {
  const byDriver = new Map<
    string,
    {
      readonly driver: ProviderDriverKind;
      displayName: string;
      installed: boolean;
      enabled: boolean;
      supportsCompact: boolean;
    }
  >();

  for (const provider of providers) {
    const supportsCompact = provider.slashCommands.some((command) => command.name === "compact");
    const existing = byDriver.get(provider.driver);
    const label =
      PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.displayName ?? String(provider.driver);
    if (!existing) {
      byDriver.set(provider.driver, {
        driver: provider.driver,
        displayName: label,
        installed: provider.installed,
        enabled: provider.enabled,
        supportsCompact,
      });
    } else {
      byDriver.set(provider.driver, {
        driver: provider.driver,
        displayName: existing.displayName,
        installed: existing.installed || provider.installed,
        enabled: existing.enabled || provider.enabled,
        supportsCompact: existing.supportsCompact || supportsCompact,
      });
    }
  }

  for (const driverKey of Object.keys(config.driverOverrides ?? {})) {
    if (!byDriver.has(driverKey)) {
      const driver = ProviderDriverKind.make(driverKey);
      byDriver.set(driverKey, {
        driver,
        displayName: PROVIDER_DISPLAY_NAMES[driver] ?? driverKey,
        installed: false,
        enabled: false,
        supportsCompact: true,
      });
    }
  }

  const result: Array<LunaCompactableDriverInfo> = [];
  for (const entry of byDriver.values()) {
    const hasOverride = getLunaAutoCompactionDriverOverride(config, entry.driver) !== null;
    if (!hasOverride && !(entry.enabled && entry.installed && entry.supportsCompact)) {
      continue;
    }
    result.push({
      driver: entry.driver,
      displayName: entry.displayName,
      hasOverride,
      installed: entry.installed,
      enabled: entry.enabled,
    });
  }

  result.sort((a, b) => {
    const idxA = PREFERRED_DRIVER_ORDER.indexOf(a.driver);
    const idxB = PREFERRED_DRIVER_ORDER.indexOf(b.driver);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.displayName.localeCompare(b.displayName);
  });

  return result;
}

export const LunaAutoCompactionFuseReason = Schema.Literals([
  "low_gain",
  "max_compactions",
  "error",
]);
export type LunaAutoCompactionFuseReason = typeof LunaAutoCompactionFuseReason.Type;

export const LunaAutoCompactionThreadState = Schema.Struct({
  threadId: ThreadId,
  providerThreadId: Schema.NullOr(Schema.String),
  autoCompactCount: NonNegativeInt,
  lastCompactedAt: Schema.NullOr(Schema.String),
  lastBeforeTokens: Schema.NullOr(NonNegativeInt),
  lastAfterTokens: Schema.NullOr(NonNegativeInt),
  fuseTrippedReason: Schema.NullOr(LunaAutoCompactionFuseReason),
  fuseTrippedMessage: Schema.NullOr(Schema.String),
});
export type LunaAutoCompactionThreadState = typeof LunaAutoCompactionThreadState.Type;

export const LunaAutoCompactionGetInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
});
export type LunaAutoCompactionGetInput = typeof LunaAutoCompactionGetInput.Type;

export const LunaAutoCompactionGetResult = Schema.Struct({
  config: LunaAutoCompactionConfig,
  threadState: Schema.NullOr(LunaAutoCompactionThreadState),
});
export type LunaAutoCompactionGetResult = typeof LunaAutoCompactionGetResult.Type;

export const LunaAutoCompactionSaveInput = Schema.Struct({
  config: LunaAutoCompactionConfig,
});
export type LunaAutoCompactionSaveInput = typeof LunaAutoCompactionSaveInput.Type;

export const LunaAutoCompactionSaveResult = Schema.Struct({
  config: LunaAutoCompactionConfig,
});
export type LunaAutoCompactionSaveResult = typeof LunaAutoCompactionSaveResult.Type;

export const LunaAutoCompactionResetFuseInput = Schema.Struct({
  threadId: ThreadId,
});
export type LunaAutoCompactionResetFuseInput = typeof LunaAutoCompactionResetFuseInput.Type;

export const LunaAutoCompactionResetFuseResult = Schema.Struct({
  reset: Schema.Boolean,
});
export type LunaAutoCompactionResetFuseResult = typeof LunaAutoCompactionResetFuseResult.Type;

export class LunaAutoCompactionError extends Schema.TaggedError<LunaAutoCompactionError>()(
  "LunaAutoCompactionError",
  {
    message: Schema.String,
  },
) {}
