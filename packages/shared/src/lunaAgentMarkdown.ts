import {
  LunaAgentPresetId,
  type LunaAgentAccessMode,
  type LunaAgentIsolation,
  type LunaAgentPresetUpsertInput,
  type LunaDelegationRole,
} from "@t3tools/contracts/lunaAgents";
import { parse as parseYamlString, stringify as stringifyYamlValue } from "yaml";

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

const VALID_ROLES = new Set<LunaDelegationRole>([
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
]);

const READ_ONLY_TOOL_NAMES = new Set([
  "read",
  "grep",
  "glob",
  "ls",
  "list",
  "find",
  "search",
  "webfetch",
  "websearch",
  "todoread",
]);

const WRITE_TOOL_NAMES = new Set([
  "edit",
  "write",
  "multiedit",
  "bash",
  "sh",
  "notebookedit",
  "patch",
]);

export function slugifyAgentId(raw: string, fallback = "custom-agent"): LunaAgentPresetId {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 64);
  if (cleaned.length > 0 && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(cleaned)) {
    return LunaAgentPresetId.make(cleaned);
  }
  return LunaAgentPresetId.make(fallback);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseStringList(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
      .filter((entry) => entry.length > 0);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }
  return [];
}

function inferAccessMode(meta: Record<string, unknown>): LunaAgentAccessMode {
  const explicit = asNonEmptyString(meta.accessMode);
  if (explicit === "read-only" || explicit === "develop") {
    return explicit;
  }

  const permissionMode = asNonEmptyString(meta.permissionMode)?.toLowerCase();
  if (permissionMode === "plan") {
    return "read-only";
  }
  if (
    permissionMode === "acceptedits" ||
    permissionMode === "bypasspermissions" ||
    permissionMode === "full-access"
  ) {
    return "develop";
  }

  const disallowed = new Set(parseStringList(meta.disallowedTools).map((t) => t.toLowerCase()));
  if (disallowed.has("edit") && disallowed.has("write")) {
    return "read-only";
  }

  const tools = parseStringList(meta.tools).map((t) => t.toLowerCase());
  if (tools.length > 0) {
    const hasWriteTool = tools.some((t) => WRITE_TOOL_NAMES.has(t));
    if (hasWriteTool) return "develop";
    const allReadOnly = tools.every((t) => READ_ONLY_TOOL_NAMES.has(t));
    if (allReadOnly) return "read-only";
  }

  return "read-only";
}

function inferDelegationRole(
  meta: Record<string, unknown>,
  accessMode: LunaAgentAccessMode,
  hintText: string,
): LunaDelegationRole {
  const explicit = asNonEmptyString(meta.delegationRole ?? meta.role) as
    | LunaDelegationRole
    | undefined;
  if (explicit && VALID_ROLES.has(explicit)) {
    return explicit;
  }
  const lower = hintText.toLowerCase();
  if (lower.includes("review") || lower.includes("审查") || lower.includes("评审")) {
    return "review";
  }
  if (
    lower.includes("test") ||
    lower.includes("verify") ||
    lower.includes("测试") ||
    lower.includes("验证")
  ) {
    return "test";
  }
  if (
    lower.includes("architect") ||
    lower.includes("design") ||
    lower.includes("plan") ||
    lower.includes("规划") ||
    lower.includes("架构")
  ) {
    return "design";
  }
  if (
    lower.includes("explor") ||
    lower.includes("research") ||
    lower.includes("analy") ||
    lower.includes("debug") ||
    lower.includes("探索") ||
    lower.includes("调研") ||
    lower.includes("根因")
  ) {
    return "research";
  }
  return accessMode === "read-only" ? "research" : "implementation";
}

export function serializeLunaAgentMarkdown(preset: LunaAgentPresetUpsertInput): string {
  const frontmatter: Record<string, unknown> = {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    accessMode: preset.accessMode,
    delegationRole: preset.delegationRole,
  };
  if (preset.providerInstanceId) {
    frontmatter.providerInstanceId = preset.providerInstanceId;
  }
  if (preset.model) {
    frontmatter.model = preset.model;
  }
  if (preset.isolation) {
    frontmatter.isolation = preset.isolation;
  }
  if (preset.tags && preset.tags.length > 0) {
    frontmatter.tags = [...preset.tags];
  }

  const yamlBlock = stringifyYamlValue(frontmatter, { lineWidth: 0 }).trimEnd();
  const body = preset.prompt.trim();
  return body.length > 0 ? `---\n${yamlBlock}\n---\n\n${body}\n` : `---\n${yamlBlock}\n---\n`;
}

export function parseLunaAgentMarkdown(
  raw: string,
  options?: {
    readonly fallbackId?: string | undefined;
    readonly fallbackName?: string | undefined;
  },
): LunaAgentPresetUpsertInput {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = FRONTMATTER_PATTERN.exec(normalized);

  let meta: Record<string, unknown> = {};
  let body = normalized.trim();

  if (match) {
    const parsed = parseYamlString(match[1] ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      meta = parsed as Record<string, unknown>;
    }
    body = (match[2] ?? "").trim();
  }

  const nameFromMeta = asNonEmptyString(meta.name);
  const rawId = asNonEmptyString(meta.id) ?? options?.fallbackId ?? nameFromMeta ?? "custom-agent";
  const id = slugifyAgentId(rawId, options?.fallbackId ?? "custom-agent");
  const name = nameFromMeta ?? options?.fallbackName ?? id;
  const description = asNonEmptyString(meta.description) ?? "";
  const accessMode = inferAccessMode(meta);
  const delegationRole = inferDelegationRole(meta, accessMode, `${id} ${name} ${description}`);
  const providerInstanceId = asNonEmptyString(meta.providerInstanceId);
  const rawModel = asNonEmptyString(meta.model);
  const model = rawModel && rawModel.toLowerCase() !== "inherit" ? rawModel : undefined;
  const rawIsolation = asNonEmptyString(meta.isolation) as LunaAgentIsolation | undefined;
  const isolation =
    rawIsolation === "shared" || rawIsolation === "worktree" ? rawIsolation : undefined;
  const tags = parseStringList(meta.tags);

  return {
    id,
    name,
    description,
    accessMode,
    delegationRole,
    ...(providerInstanceId ? { providerInstanceId } : {}),
    ...(model ? { model } : {}),
    ...(isolation ? { isolation } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    prompt: body,
  };
}
