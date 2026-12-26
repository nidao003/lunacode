import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderSubProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";

import { useMergedSettings } from "../hooks/useSettings";
import { getAppModelOptionsForInstance, type AppModelOption } from "../modelSelection";
import type { ProviderInstanceEntry } from "../providerInstances";
import { primaryServerSettingsAtom, serverEnvironment } from "../state/server";

export interface LunaSelectableModelOption extends AppModelOption {
  readonly providerLabel?: string | undefined;
  readonly isHiddenSelected?: boolean | undefined;
}

export interface LunaModelProviderGroup {
  readonly label: string;
  readonly unavailableReason?: string | undefined;
  readonly models: ReadonlyArray<LunaSelectableModelOption>;
}

const SLUG_PROVIDER_PREFIX_DRIVERS = new Set<string>(["opencode", "pi", "fx"]);

function inferSlugProviderPrefix(slug: string, driverKind: ProviderDriverKind): string | undefined {
  if (!SLUG_PROVIDER_PREFIX_DRIVERS.has(driverKind)) return undefined;
  const slashIndex = slug.indexOf("/");
  if (slashIndex <= 0) return undefined;
  const prefix = slug.slice(0, slashIndex).trim();
  return prefix.length > 0 ? prefix : undefined;
}

export function useLunaMergedSettings(environmentId?: EnvironmentId | null): UnifiedSettings {
  const serverSettings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : primaryServerSettingsAtom,
  );
  return useMergedSettings(serverSettings ?? DEFAULT_SERVER_SETTINGS);
}

/**
 * Resolves only the user-enabled (non-hidden) models + custom models for a provider instance,
 * attaching a sub-provider label whenever the catalog spans multiple upstream backends.
 */
export function resolveLunaProviderModels(input: {
  readonly provider: ServerProvider | null | undefined;
  readonly settings: UnifiedSettings;
  readonly selectedModelSlug?: string | null | undefined;
}): {
  readonly models: ReadonlyArray<LunaSelectableModelOption>;
  readonly groups: ReadonlyArray<LunaModelProviderGroup>;
  readonly hasSubProviders: boolean;
  readonly defaultModelSlug: string | null;
} {
  const { provider, settings, selectedModelSlug } = input;
  if (!provider) {
    return { models: [], groups: [], hasSubProviders: false, defaultModelSlug: null };
  }

  const driverKind = provider.driver ?? ("codex" as ProviderDriverKind);
  const entry: ProviderInstanceEntry = {
    instanceId: provider.instanceId,
    driverKind,
    displayName: provider.displayName ?? String(provider.instanceId),
    enabled: provider.enabled,
    installed: provider.installed,
    status: provider.status,
    isDefault: true,
    isAvailable: provider.availability !== "unavailable",
    snapshot: provider,
    models: provider.models,
  };

  const visibleOptions = getAppModelOptionsForInstance(settings, entry, null);

  // If an already-saved selection was later disabled in settings, keep it as a clearly marked
  // fallback option so the control never silently drops the stored value.
  const trimmedSelected = selectedModelSlug?.trim() || null;
  const hasVisibleSelected =
    trimmedSelected !== null && visibleOptions.some((option) => option.slug === trimmedSelected);
  const rawHiddenSelected =
    !hasVisibleSelected && trimmedSelected !== null
      ? provider.models.find((m) => m.slug === trimmedSelected)
      : undefined;

  const combinedRaw: ReadonlyArray<AppModelOption & { readonly isHiddenSelected?: boolean }> =
    rawHiddenSelected
      ? [
          ...visibleOptions,
          {
            slug: rawHiddenSelected.slug,
            name: rawHiddenSelected.name,
            ...(rawHiddenSelected.shortName ? { shortName: rawHiddenSelected.shortName } : {}),
            ...(rawHiddenSelected.subProvider
              ? { subProvider: rawHiddenSelected.subProvider }
              : {}),
            isCustom: rawHiddenSelected.isCustom,
            isHiddenSelected: true,
          },
        ]
      : visibleOptions;

  const anyHasSubProvider =
    (provider.subProviders?.length ?? 0) > 0 ||
    combinedRaw.some((option) => Boolean(option.subProvider)) ||
    (SLUG_PROVIDER_PREFIX_DRIVERS.has(provider.driver) &&
      new Set(
        combinedRaw
          .map((option) => inferSlugProviderPrefix(option.slug, provider.driver))
          .filter(Boolean),
      ).size > 1);

  const models: LunaSelectableModelOption[] = combinedRaw.map((option) => {
    const providerLabel = anyHasSubProvider
      ? (option.subProvider ??
        inferSlugProviderPrefix(option.slug, provider.driver) ??
        provider.displayName ??
        "默认提供方")
      : undefined;
    return {
      ...option,
      ...(providerLabel ? { providerLabel } : {}),
    };
  });

  const groups = groupLunaModelsByProvider(models, provider.subProviders);
  const defaultModelSlug =
    visibleOptions.find((m) => m.isDefault)?.slug ?? visibleOptions[0]?.slug ?? null;

  return {
    models,
    groups,
    hasSubProviders: anyHasSubProvider,
    defaultModelSlug,
  };
}

function groupLunaModelsByProvider(
  models: ReadonlyArray<LunaSelectableModelOption>,
  declaredSubProviders?: ReadonlyArray<ServerProviderSubProvider> | undefined,
): ReadonlyArray<LunaModelProviderGroup> {
  if (models.length === 0) return [];

  const buckets = new Map<string, LunaSelectableModelOption[]>();
  const declaredMeta = new Map<string, ServerProviderSubProvider>();
  for (const sub of declaredSubProviders ?? []) {
    declaredMeta.set(sub.name, sub);
    buckets.set(sub.name, []);
  }

  for (const model of models) {
    const key = model.providerLabel ?? "";
    const existing = buckets.get(key);
    if (existing) {
      existing.push(model);
    } else {
      buckets.set(key, [model]);
    }
  }

  const groups: LunaModelProviderGroup[] = [];
  for (const [label, groupModels] of buckets) {
    if (groupModels.length === 0) continue;
    const meta = declaredMeta.get(label);
    groups.push({
      label,
      ...(meta?.unavailableReason ? { unavailableReason: meta.unavailableReason } : {}),
      models: groupModels,
    });
  }
  return groups;
}

export function formatLunaModelDisplayLabel(model: LunaSelectableModelOption): string {
  const suffix = model.isHiddenSelected ? "（未开启）" : "";
  if (model.providerLabel) {
    return `${model.name} · ${model.providerLabel}${suffix}`;
  }
  return `${model.name}${suffix}`;
}

export function resolveLunaVisibleDefaultModelSlug(
  provider: ServerProvider | null | undefined,
  settings: UnifiedSettings,
): string | null {
  return resolveLunaProviderModels({ provider, settings }).defaultModelSlug;
}

export function findLunaModelOption(
  models: ReadonlyArray<LunaSelectableModelOption>,
  slug: string | null | undefined,
): LunaSelectableModelOption | null {
  if (!slug) return null;
  return models.find((m) => m.slug === slug) ?? null;
}
