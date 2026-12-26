import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  USAGE_UNATTRIBUTED_PROJECT,
  type UsageProviderKind,
  type UsageSummary,
  type UsageTokenTotals,
} from "@t3tools/contracts/usage";
import type { ProjectTotals } from "@t3tools/shared/usageMerge";

import { maskAccountEmail, type LunaAccountInstanceSummary } from "./multiAccount.logic.ts";

export interface UsageAccountOption {
  readonly key: string;
  readonly sourcePath: string;
  readonly provider: UsageProviderKind;
  readonly instanceIds: readonly ProviderInstanceId[];
  readonly label: string;
  readonly detail: string | null;
  readonly isShared: boolean;
  readonly distinctSessions: number;
}

export interface UsageProjectOption {
  readonly key: string;
  readonly label: string;
  readonly subtitle: string | null;
  readonly rawCwds: readonly string[];
  readonly isRegistered: boolean;
  readonly isUnattributed: boolean;
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly totalTokens: number;
  readonly tokens: UsageTokenTotals;
  readonly records: number;
  readonly sessions: number;
  readonly providers: readonly UsageProviderKind[];
  readonly costShare: number;
  readonly tokenShare: number;
}

const PROVIDER_SORT_ORDER: readonly UsageProviderKind[] = [
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
];

function providerTitle(provider: UsageProviderKind): string {
  switch (provider) {
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    case "antigravity":
      return "Antigravity";
    case "pi":
      return "Pi";
    case "muse":
      return "Muse Code";
    case "grok":
      return PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("grok")] ?? "Grok";
    case "cursor":
      return PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("cursor")] ?? "Grok Build";
    case "githubCopilot":
      return "GitHub Copilot";
  }
}

export function buildUsageAccountOptions(input: {
  readonly environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly summary: UsageSummary | null;
  }[];
  readonly accountSummaries: readonly LunaAccountInstanceSummary[];
  readonly hiddenProviders?: ReadonlySet<UsageProviderKind> | undefined;
  readonly maskEmails?: boolean | undefined;
}): readonly UsageAccountOption[] {
  const byId = new Map(input.accountSummaries.map((item) => [item.instanceId, item] as const));
  const bySourceKey = new Map<
    string,
    {
      readonly sourcePath: string;
      readonly provider: UsageProviderKind;
      readonly instanceIds: Set<ProviderInstanceId>;
      distinctSessions: number;
      readonly envLabels: Set<string>;
    }
  >();

  for (const environment of input.environments) {
    const summary = environment.summary;
    if (summary === null) continue;
    for (const source of summary.sources) {
      if (source.status === "missing") continue;
      const provider = source.fingerprint.provider;
      if (input.hiddenProviders?.has(provider)) continue;
      const instanceIds = source.instanceIds ?? [];
      if (instanceIds.length === 0) continue;

      const sourcePath = source.fingerprint.resolvedHomePath;
      const key = `${provider}\u0000${sourcePath}`;
      let entry = bySourceKey.get(key);
      if (entry === undefined) {
        entry = {
          sourcePath,
          provider,
          instanceIds: new Set(),
          distinctSessions: source.distinctSessions,
          envLabels: new Set(),
        };
        bySourceKey.set(key, entry);
      } else {
        entry.distinctSessions = Math.max(entry.distinctSessions, source.distinctSessions);
      }
      for (const id of instanceIds) entry.instanceIds.add(id);
      entry.envLabels.add(environment.label);
    }
  }

  const options: UsageAccountOption[] = [];
  for (const entry of bySourceKey.values()) {
    const instanceIds = [...entry.instanceIds];
    const resolvedSummaries = instanceIds
      .map((id) => byId.get(id))
      .filter((item): item is LunaAccountInstanceSummary => item !== undefined);
    const baseProvider = providerTitle(entry.provider);
    const isShared = instanceIds.length > 1;
    const names = instanceIds.map((id) => byId.get(id)?.displayName ?? String(id));
    const label = isShared
      ? `${baseProvider} · 共享目录 (${names.join(" / ")})`
      : names.length === 1 && names[0] !== baseProvider
        ? `${baseProvider} · ${names[0]}`
        : (names[0] ?? baseProvider);
    const email =
      !isShared && resolvedSummaries[0]?.accountEmail
        ? input.maskEmails
          ? maskAccountEmail(resolvedSummaries[0].accountEmail)
          : resolvedSummaries[0].accountEmail
        : null;
    const detail = email ?? (isShared ? "多个账号共用同一目录，历史记录无法单独拆分" : null);

    options.push({
      key: `${entry.provider}\u0000${entry.sourcePath}`,
      sourcePath: entry.sourcePath,
      provider: entry.provider,
      instanceIds,
      label,
      detail,
      isShared,
      distinctSessions: entry.distinctSessions,
    });
  }

  return options.sort(
    (left, right) =>
      PROVIDER_SORT_ORDER.indexOf(left.provider) - PROVIDER_SORT_ORDER.indexOf(right.provider) ||
      left.label.localeCompare(right.label),
  );
}

function normalizePathSlashes(raw: string): string {
  let normalized = raw.trim().replaceAll("\\", "/");
  while (normalized.length > 1 && normalized.endsWith("/")) {
    if (/^[A-Za-z]:\/$/.test(normalized)) break;
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function pathBasename(normalizedPath: string): string {
  const parts = normalizedPath.split("/").filter(Boolean);
  return parts.at(-1) ?? normalizedPath;
}

function isWithinWorkspaceRoot(cwd: string, root: string): boolean {
  if (cwd === root) return true;
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return cwd.startsWith(prefix);
}

function extractWorktreeRepoFolder(normalizedCwd: string): string | null {
  const match = /\/\.(?:t3|lunacode)\/worktrees\/([^/]+)(?:\/|$)/u.exec(normalizedCwd);
  return match?.[1] ?? null;
}

export function buildUsageProjectOptions(input: {
  readonly mergedProjects: readonly ProjectTotals[];
  readonly registeredProjects: readonly {
    readonly workspaceRoot: string;
    readonly title: string;
  }[];
}): readonly UsageProjectOption[] {
  const normalizedRegistered = input.registeredProjects
    .map((project) => {
      const root = normalizePathSlashes(project.workspaceRoot);
      return {
        root,
        basename: pathBasename(root),
        title: project.title.trim() || pathBasename(root),
      };
    })
    .filter((project) => project.root.length > 0)
    .sort((a, b) => b.root.length - a.root.length);

  const basenameCounts = new Map<string, number>();
  for (const project of normalizedRegistered) {
    basenameCounts.set(project.basename, (basenameCounts.get(project.basename) ?? 0) + 1);
  }

  const buckets = new Map<
    string,
    {
      readonly key: string;
      readonly label: string;
      readonly subtitle: string | null;
      readonly isRegistered: boolean;
      readonly isUnattributed: boolean;
      readonly rawCwds: Set<string>;
      costUsd: number;
      cacheSavingsUsd: number;
      totalTokens: number;
      readonly tokens: { -readonly [K in keyof UsageTokenTotals]: number };
      records: number;
      sessions: number;
      readonly providers: Set<UsageProviderKind>;
    }
  >();

  for (const entry of input.mergedProjects) {
    let key: string;
    let label: string;
    let subtitle: string | null = null;
    let isRegistered = false;
    let isUnattributed = false;

    if (entry.cwd === USAGE_UNATTRIBUTED_PROJECT) {
      key = USAGE_UNATTRIBUTED_PROJECT;
      label = "未归属项目 / 其他";
      subtitle = "未记录工作目录或跨工作区汇总的用量";
      isUnattributed = true;
    } else {
      const normalized = normalizePathSlashes(entry.cwd);
      const matchedRoot = normalizedRegistered.find((project) =>
        isWithinWorkspaceRoot(normalized, project.root),
      );
      const worktreeRepo = matchedRoot === undefined ? extractWorktreeRepoFolder(normalized) : null;
      const matchedWorktree =
        worktreeRepo !== null && basenameCounts.get(worktreeRepo) === 1
          ? normalizedRegistered.find((project) => project.basename === worktreeRepo)
          : undefined;
      const resolved = matchedRoot ?? matchedWorktree;

      if (resolved !== undefined) {
        key = `workspace:${resolved.root}`;
        label = resolved.title;
        subtitle = resolved.root;
        isRegistered = true;
      } else {
        key = `path:${normalized}`;
        label = pathBasename(normalized);
        subtitle = normalized;
      }
    }

    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        key,
        label,
        subtitle,
        isRegistered,
        isUnattributed,
        rawCwds: new Set(),
        costUsd: 0,
        cacheSavingsUsd: 0,
        totalTokens: 0,
        tokens: {
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        records: 0,
        sessions: 0,
        providers: new Set(),
      };
      buckets.set(key, bucket);
    }

    bucket.rawCwds.add(entry.cwd);
    bucket.costUsd += entry.costUsd;
    bucket.cacheSavingsUsd += entry.cacheSavingsUsd;
    bucket.totalTokens += entry.totalTokens;
    bucket.tokens.uncachedInputTokens += entry.tokens.uncachedInputTokens;
    bucket.tokens.cachedInputTokens += entry.tokens.cachedInputTokens;
    bucket.tokens.cacheCreationTokens += entry.tokens.cacheCreationTokens;
    bucket.tokens.outputTokens += entry.tokens.outputTokens;
    bucket.tokens.reasoningTokens += entry.tokens.reasoningTokens;
    bucket.records += entry.records;
    bucket.sessions += entry.sessions;
    for (const provider of entry.providers) bucket.providers.add(provider);
  }

  let sumCost = 0;
  let sumTokens = 0;
  for (const bucket of buckets.values()) {
    sumCost += bucket.costUsd;
    sumTokens += bucket.totalTokens;
  }

  return [...buckets.values()]
    .map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      subtitle: bucket.subtitle,
      rawCwds: [...bucket.rawCwds],
      isRegistered: bucket.isRegistered,
      isUnattributed: bucket.isUnattributed,
      costUsd: bucket.costUsd,
      cacheSavingsUsd: bucket.cacheSavingsUsd,
      totalTokens: bucket.totalTokens,
      tokens: { ...bucket.tokens },
      records: bucket.records,
      sessions: bucket.sessions,
      providers: [...bucket.providers].sort(
        (a, b) => PROVIDER_SORT_ORDER.indexOf(a) - PROVIDER_SORT_ORDER.indexOf(b),
      ),
      costShare: sumCost === 0 ? 0 : bucket.costUsd / sumCost,
      tokenShare: sumTokens === 0 ? 0 : bucket.totalTokens / sumTokens,
    }))
    .sort(
      (a, b) =>
        Number(a.isUnattributed) - Number(b.isUnattributed) ||
        b.costUsd - a.costUsd ||
        b.totalTokens - a.totalTokens ||
        a.label.localeCompare(b.label),
    );
}

export function resolveSelectedSourcePaths(
  selectedKeys: ReadonlySet<string> | null,
  options: readonly UsageAccountOption[],
): readonly string[] | undefined {
  if (selectedKeys === null) return undefined;
  const matched = options
    .filter((option) => selectedKeys.has(option.key))
    .map((option) => option.sourcePath);
  return [...new Set(matched)].sort();
}

export function resolveSelectedProjectFilter(
  selectedKeys: ReadonlySet<string> | null,
  options: readonly UsageProjectOption[],
): readonly string[] | undefined {
  if (selectedKeys === null) return undefined;
  const cwds = options
    .filter((option) => selectedKeys.has(option.key))
    .flatMap((option) => option.rawCwds);
  return [...new Set(cwds)].sort();
}
