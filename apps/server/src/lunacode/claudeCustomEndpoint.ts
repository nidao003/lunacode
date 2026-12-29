import type { ModelInfo as ClaudeModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous SHA-256 hashing keeps secret-free fingerprints pure.
import * as NodeCrypto from "node:crypto";

import type { ClaudeModelCatalog } from "../provider/ClaudeModelCatalog.ts";

export const CLAUDE_FAMILY_ORDER = ["fable", "opus", "sonnet", "haiku"] as const;
export type ClaudeFamilyAlias = (typeof CLAUDE_FAMILY_ORDER)[number];

const CLAUDE_FAMILY_SET: ReadonlySet<string> = new Set(CLAUDE_FAMILY_ORDER);

const CLAUDE_MODEL_ENDPOINT_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION",
] as const;

const CLAUDE_FINGERPRINT_ENV_PREFIXES = [
  "ANTHROPIC_",
  "CLAUDE_CODE_USE_",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "AWS_",
  "CLOUD_ML_",
  "VERTEX_",
] as const;

const SENSITIVE_ENV_KEY_PATTERN = /(?:TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL)/i;

const CLAUDE_EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const OFFICIAL_CLAUDE_NAME_PATTERN = /^(?:claude\b|opus\b|sonnet\b|haiku\b|fable\b|default\b)/i;
const CONTEXT_1M_SUFFIX_PATTERN = /\[1m\]/i;
const CONTEXT_1M_DESCRIPTION_PATTERN = /(?:^|·|\s)1M(?:\s|$)/i;
const FAMILY_FROM_SLUG_PATTERN = /claude-(fable|opus|sonnet|haiku)\b/i;

const decodeLenientObject = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);

type ReportedModelLike = Pick<ClaudeModelInfo, "value" | "resolvedModel"> &
  Partial<
    Pick<
      ClaudeModelInfo,
      "displayName" | "description" | "supportsEffort" | "supportedEffortLevels"
    >
  >;

export interface ClaudeRemappedModelEntry {
  readonly model: ServerProviderModel;
  /** Claude Code CLI `--model` value (family alias or direct gateway model id). */
  readonly apiModel: string;
  readonly families: ReadonlyArray<ClaudeFamilyAlias>;
}

export interface ClaudeRemappedModelsResult {
  /** True when cc-switch / third-party remapping replaces the official Claude catalog. */
  readonly active: boolean;
  readonly entries: ReadonlyArray<ClaudeRemappedModelEntry>;
  readonly familyAliases: ReadonlySet<ClaudeFamilyAlias>;
}

function sha256Hex(value: string): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

function stripContextSuffix(value: string): string {
  return value.replace(/\[[^\]]*\]$/, "").trim();
}

function stripBackendDecoration(wireModel: string): string {
  return wireModel
    .replace(/^(?:[a-z-]+\.)?anthropic\./, "")
    .replace(/-v\d+(?::\d+)?$/, "")
    .replace(/@[^@]*$/, "")
    .replace(/-\d{8}$/, "");
}

function looksLikeOfficialClaudeName(name: string): boolean {
  return OFFICIAL_CLAUDE_NAME_PATTERN.test(name.trim());
}

function has1mContext(resolvedModel: string | undefined, description: string | undefined): boolean {
  return (
    CONTEXT_1M_SUFFIX_PATTERN.test(resolvedModel ?? "") ||
    CONTEXT_1M_DESCRIPTION_PATTERN.test(description ?? "")
  );
}

function extractSubProviderFromDescription(
  description: string | undefined,
  displayName: string,
): string | undefined {
  if (!description || !description.includes(" · ")) return undefined;
  const firstSegment = description.split(" · ")[0]?.trim() ?? "";
  if (!firstSegment) return undefined;
  if (firstSegment.toLowerCase() === displayName.trim().toLowerCase()) return undefined;
  if (/^(?:use the default|default\b|\$)/i.test(firstSegment)) return undefined;
  return firstSegment;
}

function normalizeFingerprintValue(key: string, value: unknown): string {
  const stringValue = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return SENSITIVE_ENV_KEY_PATTERN.test(key) ? `sha256:${sha256Hex(stringValue)}` : stringValue;
}

function isFingerprintEnvKey(key: string): boolean {
  return CLAUDE_FINGERPRINT_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function sortedStringRecordEntries(value: unknown): ReadonlyArray<readonly [string, string]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.entries(value)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .toSorted(([a], [b]) => a.localeCompare(b));
}

/** Extracts only non-secret model and endpoint env keys safe to carry in snapshots and cache metadata. */
export function extractClaudeModelEnv(env: unknown): Record<string, string> {
  if (typeof env !== "object" || env === null || Array.isArray(env)) return {};
  const record = env as Record<string, unknown>;
  const extracted: Record<string, string> = {};
  for (const key of CLAUDE_MODEL_ENDPOINT_ENV_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      extracted[key] = value.trim();
    }
  }
  return extracted;
}

/** Produces a secret-free SHA-256 fingerprint of endpoint/model-relevant Claude settings and optional auth stamp. */
export function claudeSettingsEndpointFingerprint(
  settings: Readonly<Record<string, unknown>> | undefined,
  credentialsStamp = "",
): string {
  const model = typeof settings?.model === "string" ? settings.model.trim() : "";
  const availableModels = Array.isArray(settings?.availableModels)
    ? settings.availableModels.filter((entry): entry is string => typeof entry === "string")
    : null;
  const modelOverrides = sortedStringRecordEntries(settings?.modelOverrides);
  const envEntries =
    typeof settings?.env === "object" && settings.env !== null && !Array.isArray(settings.env)
      ? Object.entries(settings.env as Record<string, unknown>)
          .filter(([key, value]) => value !== undefined && isFingerprintEnvKey(key))
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, normalizeFingerprintValue(key, value)] as const)
      : [];
  return sha256Hex(
    JSON.stringify({
      model,
      availableModels,
      modelOverrides,
      envEntries,
      credentialsStamp,
    }),
  );
}

/** Fingerprints effective endpoint/model env and top-level `model` from already-loaded adapter settings sources. */
export function claudeEnvSourcesEndpointFingerprint(
  envSources: ReadonlyArray<Readonly<Record<string, unknown>> | undefined>,
  settingsRawContents: ReadonlyArray<string>,
): string {
  const effectiveEnv = new Map<string, string>();
  for (const source of envSources) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined || !isFingerprintEnvKey(key) || effectiveEnv.has(key)) continue;
      effectiveEnv.set(key, normalizeFingerprintValue(key, value));
    }
  }
  let model = "";
  for (const raw of settingsRawContents) {
    const parsed = Option.getOrUndefined(decodeLenientObject(raw));
    if (typeof parsed?.model === "string" && parsed.model.trim().length > 0) {
      model = parsed.model.trim();
      break;
    }
  }
  const sortedEnv = [...effectiveEnv.entries()].toSorted(([a], [b]) => a.localeCompare(b));
  return sha256Hex(JSON.stringify({ model, sortedEnv }));
}

function mergeParsedSettings(
  layers: ReadonlyArray<Record<string, unknown> | undefined>,
): Record<string, unknown> {
  let model: unknown;
  let availableModels: unknown;
  const modelOverrides: Record<string, string> = {};
  const env: Record<string, unknown> = {};
  for (const layer of layers) {
    if (!layer) continue;
    if (typeof layer.model === "string") model = layer.model;
    if (Array.isArray(layer.availableModels)) availableModels = layer.availableModels;
    if (
      typeof layer.modelOverrides === "object" &&
      layer.modelOverrides !== null &&
      !Array.isArray(layer.modelOverrides)
    ) {
      for (const [key, value] of Object.entries(layer.modelOverrides)) {
        if (typeof value === "string") modelOverrides[key] = value;
      }
    }
    if (typeof layer.env === "object" && layer.env !== null && !Array.isArray(layer.env)) {
      Object.assign(env, layer.env);
    }
  }
  return {
    ...(model === undefined ? {} : { model }),
    ...(availableModels === undefined ? {} : { availableModels }),
    ...(Object.keys(modelOverrides).length === 0 ? {} : { modelOverrides }),
    ...(Object.keys(env).length === 0 ? {} : { env }),
  };
}

/** Reads a secret-free fingerprint for `<configDir>` settings and credentials without failing on missing files. */
export const readClaudeConfigFingerprint = Effect.fn("claudeCustomEndpoint.readConfigFingerprint")(
  function* (
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    configDir: string,
    processEnv?: NodeJS.ProcessEnv,
  ): Effect.fn.Return<string> {
    const readJson = (filename: string) =>
      fileSystem.readFileString(path.join(configDir, filename)).pipe(
        Effect.map((raw) => Option.getOrUndefined(decodeLenientObject(raw))),
        Effect.orElseSucceed(() => undefined),
      );
    const [userSettings, localSettings, credentialsStat] = yield* Effect.all([
      readJson("settings.json"),
      readJson("settings.local.json"),
      fileSystem.stat(path.join(configDir, ".credentials.json")).pipe(
        Effect.map((info) => {
          const mtime = Option.match(info.mtime, {
            onNone: () => "",
            onSome: (date) => String(date.getTime()),
          });
          return `${mtime}:${String(info.size)}`;
        }),
        Effect.orElseSucceed(() => ""),
      ),
    ]);
    const processLayer = processEnv ? { env: processEnv } : undefined;
    const merged = mergeParsedSettings([processLayer, userSettings, localSettings]);
    return claudeSettingsEndpointFingerprint(merged, credentialsStat);
  },
);

function buildEffortCapabilities(row: ReportedModelLike | undefined): ModelCapabilities {
  const efforts = row?.supportsEffort ? (row.supportedEffortLevels ?? []) : [];
  if (efforts.length === 0) return { optionDescriptors: [] };
  return {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "default", label: "Default", isDefault: true },
          ...efforts.map((id) => ({ id, label: CLAUDE_EFFORT_LABELS[id] ?? id })),
        ],
      },
    ],
  };
}

interface PendingFamilyEntry {
  readonly family: ClaudeFamilyAlias;
  readonly row: ReportedModelLike | undefined;
  readonly resolvedRaw: string;
  readonly resolvedBase: string;
  readonly baseName: string;
  readonly is1m: boolean;
  readonly subProvider: string | undefined;
}

/**
 * Detects cc-switch / third-party model remapping across family aliases (or `ANTHROPIC_MODEL`)
 * and synthesizes clean picker models routed via Claude Code's family aliases.
 */
export function resolveClaudeRemappedModels(input: {
  readonly catalog: ClaudeModelCatalog;
  readonly reported: ReadonlyArray<ReportedModelLike> | undefined;
  readonly customApiEndpoint: boolean;
  readonly settingsEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly settingsModel?: string | undefined;
}): ClaudeRemappedModelsResult {
  const catalogIds = new Set(
    input.catalog.models
      .filter((entry) => !entry.model.isCustom)
      .flatMap(({ model }) => [model.slug, ...(model.aliases ?? [])])
      .map((id) => stripContextSuffix(id).toLowerCase()),
  );
  const isCatalogModelId = (rawId: string): boolean => {
    const id = stripContextSuffix(rawId).toLowerCase();
    if (!id) return false;
    const undecorated = stripBackendDecoration(id);
    return (
      catalogIds.has(id) || catalogIds.has(id.replace(/-\d{8}$/, "")) || catalogIds.has(undecorated)
    );
  };

  const reportedByValue = new Map<string, ReportedModelLike>();
  for (const row of input.reported ?? []) {
    const key = stripContextSuffix(row.value).toLowerCase();
    if (key && !reportedByValue.has(key)) reportedByValue.set(key, row);
  }

  const pendingFamilies: Array<PendingFamilyEntry> = [];
  for (const family of CLAUDE_FAMILY_ORDER) {
    const upper = family.toUpperCase();
    const row = reportedByValue.get(family);
    const envModel = input.settingsEnv?.[`ANTHROPIC_DEFAULT_${upper}_MODEL`]?.trim() ?? "";
    const envName = input.settingsEnv?.[`ANTHROPIC_DEFAULT_${upper}_MODEL_NAME`]?.trim() ?? "";
    const envDesc =
      input.settingsEnv?.[`ANTHROPIC_DEFAULT_${upper}_MODEL_DESCRIPTION`]?.trim() ?? "";
    const resolvedRaw = row?.resolvedModel?.trim() || envModel;
    const resolvedBase = stripContextSuffix(resolvedRaw);
    const displayName = envName || row?.displayName?.trim() || "";
    const description = envDesc || row?.description?.trim() || "";

    const remappedById = resolvedBase !== "" && !isCatalogModelId(resolvedBase);
    const remappedByLabel =
      input.customApiEndpoint &&
      (envName.length > 0 || (displayName !== "" && !looksLikeOfficialClaudeName(displayName)));
    if (!remappedById && !remappedByLabel) continue;

    const baseName =
      displayName && !looksLikeOfficialClaudeName(displayName)
        ? displayName
        : resolvedBase || displayName;
    if (!baseName) continue;

    pendingFamilies.push({
      family,
      row,
      resolvedRaw,
      resolvedBase,
      baseName,
      is1m: has1mContext(resolvedRaw, description),
      subProvider: extractSubProviderFromDescription(description, baseName),
    });
  }

  const envAnthropicModel = input.settingsEnv?.ANTHROPIC_MODEL?.trim() ?? "";
  const envAnthropicModelBase = stripContextSuffix(envAnthropicModel);
  const directAnthropicModel =
    input.customApiEndpoint &&
    envAnthropicModelBase !== "" &&
    envAnthropicModelBase.toLowerCase() !== "default" &&
    !CLAUDE_FAMILY_SET.has(envAnthropicModelBase.toLowerCase()) &&
    !isCatalogModelId(envAnthropicModelBase) &&
    !pendingFamilies.some(
      (entry) =>
        entry.resolvedRaw.toLowerCase() === envAnthropicModel.toLowerCase() ||
        entry.resolvedBase.toLowerCase() === envAnthropicModelBase.toLowerCase(),
    )
      ? envAnthropicModel
      : undefined;

  if (pendingFamilies.length === 0 && directAnthropicModel === undefined) {
    return { active: false, entries: [], familyAliases: new Set() };
  }

  const contextVariantsByName = new Map<string, Set<boolean>>();
  for (const item of pendingFamilies) {
    const nameKey = item.baseName.toLowerCase();
    let variants = contextVariantsByName.get(nameKey);
    if (!variants) {
      variants = new Set();
      contextVariantsByName.set(nameKey, variants);
    }
    variants.add(item.is1m);
  }

  const settingsModelKey = stripContextSuffix(input.settingsModel ?? "").toLowerCase();
  const defaultRowResolved =
    reportedByValue.get("default")?.resolvedModel?.trim().toLowerCase() ?? "";
  const defaultFamily: ClaudeFamilyAlias | undefined = CLAUDE_FAMILY_SET.has(settingsModelKey)
    ? pendingFamilies.find((entry) => entry.family === settingsModelKey)?.family
    : defaultRowResolved
      ? pendingFamilies.find(
          (entry) =>
            entry.resolvedRaw.toLowerCase() === defaultRowResolved ||
            entry.resolvedBase.toLowerCase() === stripContextSuffix(defaultRowResolved),
        )?.family
      : envAnthropicModelBase
        ? pendingFamilies.find(
            (entry) =>
              entry.resolvedRaw.toLowerCase() === envAnthropicModel.toLowerCase() ||
              entry.resolvedBase.toLowerCase() === envAnthropicModelBase.toLowerCase(),
          )?.family
        : undefined;

  const grouped = new Map<
    string,
    {
      slug: string;
      name: string;
      subProvider: string | undefined;
      row: ReportedModelLike | undefined;
      apiModel: string;
      families: Array<ClaudeFamilyAlias>;
      isDefault: boolean;
    }
  >();

  for (const item of pendingFamilies) {
    const nameKey = item.baseName.toLowerCase();
    const hasBothContextVariants = (contextVariantsByName.get(nameKey)?.size ?? 0) > 1;
    const dedupeKey = hasBothContextVariants ? `${nameKey}|${item.is1m ? "1" : "0"}` : nameKey;
    const isItemDefault = defaultFamily === item.family;
    const existing = grouped.get(dedupeKey);
    if (existing) {
      existing.families.push(item.family);
      if (isItemDefault) {
        existing.apiModel = item.family;
        existing.isDefault = true;
      }
      if (!existing.subProvider && item.subProvider) existing.subProvider = item.subProvider;
      continue;
    }
    const label = hasBothContextVariants && item.is1m ? `${item.baseName} (1M)` : item.baseName;
    const slug = hasBothContextVariants && item.is1m ? `${item.baseName}[1m]` : item.baseName;
    grouped.set(dedupeKey, {
      slug,
      name: label,
      subProvider: item.subProvider,
      row: item.row,
      apiModel: item.family,
      families: [item.family],
      isDefault: isItemDefault,
    });
  }

  const seenSlugs = new Set([...grouped.values()].map((entry) => entry.slug.toLowerCase()));
  const entries: Array<ClaudeRemappedModelEntry> = [];
  for (const group of grouped.values()) {
    entries.push({
      model: {
        slug: group.slug,
        name: group.name,
        shortName: group.name,
        ...(group.subProvider ? { subProvider: group.subProvider } : {}),
        isCustom: false,
        ...(group.isDefault ? { isDefault: true } : {}),
        capabilities: buildEffortCapabilities(group.row),
      },
      apiModel: group.apiModel,
      families: group.families,
    });
  }

  if (directAnthropicModel !== undefined && !seenSlugs.has(envAnthropicModelBase.toLowerCase())) {
    const slug = stripContextSuffix(directAnthropicModel);
    const hasFamilyDefault = entries.some((entry) => entry.model.isDefault);
    entries.unshift({
      model: {
        slug,
        name: slug,
        shortName: slug,
        isCustom: false,
        ...(!hasFamilyDefault ? { isDefault: true } : {}),
        capabilities: { optionDescriptors: [] },
      },
      apiModel: directAnthropicModel,
      families: [],
    });
    seenSlugs.add(slug.toLowerCase());
  }

  // Append any non-family gateway rows Claude Code reported alongside the remapped families.
  for (const row of input.reported ?? []) {
    const rawValue = row.value.trim();
    const valueBase = stripContextSuffix(rawValue);
    const valueKey = valueBase.toLowerCase();
    if (!valueKey || valueKey === "default" || CLAUDE_FAMILY_SET.has(valueKey)) continue;
    const resolvedBase = stripContextSuffix(row.resolvedModel ?? "");
    if (isCatalogModelId(valueBase) || (resolvedBase && isCatalogModelId(resolvedBase))) continue;
    if (seenSlugs.has(valueKey) || seenSlugs.has(rawValue.toLowerCase())) continue;
    seenSlugs.add(valueKey);
    const label = row.displayName?.trim() || valueBase;
    const subProvider = extractSubProviderFromDescription(row.description, label);
    entries.push({
      model: {
        slug: valueBase,
        name: label,
        shortName: label,
        ...(subProvider ? { subProvider } : {}),
        isCustom: false,
        capabilities: buildEffortCapabilities(row),
      },
      apiModel: rawValue,
      families: [],
    });
  }

  if (entries.length > 0 && !entries.some((entry) => entry.model.isDefault)) {
    const [first, ...rest] = entries;
    entries.splice(
      0,
      entries.length,
      { ...first!, model: { ...first!.model, isDefault: true } },
      ...rest,
    );
  }

  const orderedEntries = entries.toSorted(
    (left, right) => Number(Boolean(right.model.isDefault)) - Number(Boolean(left.model.isDefault)),
  );
  const familyAliases = new Set<ClaudeFamilyAlias>(pendingFamilies.map((entry) => entry.family));
  return { active: true, entries: orderedEntries, familyAliases };
}

function catalogEntryFamily(
  entry: ClaudeModelCatalog["models"][number],
): ClaudeFamilyAlias | undefined {
  for (const alias of entry.model.aliases ?? []) {
    const lowered = alias.toLowerCase();
    if (CLAUDE_FAMILY_SET.has(lowered)) return lowered as ClaudeFamilyAlias;
  }
  const match = FAMILY_FROM_SLUG_PATTERN.exec(entry.model.slug);
  return match?.[1]?.toLowerCase() as ClaudeFamilyAlias | undefined;
}

/** Routes remapped display slugs and matching official family slugs to the active family alias. */
export function applyClaudeRemappedModelRoutes(
  base: ClaudeModelCatalog,
  remapped: ClaudeRemappedModelsResult,
): ClaudeModelCatalog {
  if (!remapped.active) return base;
  const remappedSlugs = new Set(remapped.entries.map((entry) => entry.model.slug.toLowerCase()));
  const builtInModels = base.models
    .filter((entry) => !remappedSlugs.has(entry.model.slug.toLowerCase()))
    .map((entry) => {
      if (entry.model.isCustom) return entry;
      const family = catalogEntryFamily(entry);
      if (!family || !remapped.familyAliases.has(family)) return entry;
      const { modelSuffixes: _droppedSuffixes, ...restRuntime } = entry.runtime;
      return {
        ...entry,
        runtime: restRuntime,
        apiModel: family,
      };
    });
  const remappedModels = remapped.entries.map((entry) => ({
    model: entry.model,
    runtime: {},
    compatibility: {},
    apiModel: entry.apiModel,
  }));
  return { models: [...remappedModels, ...builtInModels] };
}
