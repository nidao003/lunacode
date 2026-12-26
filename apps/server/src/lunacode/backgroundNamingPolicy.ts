import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { formatGeneratedBranchName, sanitizeBranchFragment } from "@t3tools/shared/git";

export type AutoNamingMode = "local" | "ai-merged" | "off";

const MAX_BACKGROUND_NAMING_INPUT_CHARS = 4_000;

const IMAGE_PLACEHOLDER_RE = /\[image #\d+\]/gi;
const T3_CONTEXT_BLOCK_RE = /<t3_[a-z0-9_-]*(?:\s[^>]*)?>[\s\S]*?<\/t3_[a-z0-9_-]*>/gi;
const FENCED_CODE_BLOCK_RE = /```[^\n`]*\n([\s\S]*?)```/g;

const BRANCH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "please",
  "that",
  "the",
  "this",
  "to",
  "with",
]);

const mergedNamingClaimedThreads = new Set<ThreadId>();
let autoNamingModeOverride: AutoNamingMode | undefined;
let configuredAutoNamingMode: AutoNamingMode | undefined;

export function setAutoNamingModeOverride(
  mode: AutoNamingMode | undefined,
): AutoNamingMode | undefined {
  const previous = autoNamingModeOverride;
  autoNamingModeOverride = mode;
  return previous;
}

export function setConfiguredAutoNamingMode(mode: AutoNamingMode | undefined): void {
  configuredAutoNamingMode = mode;
}

export function resolveAutoNamingMode(env: NodeJS.ProcessEnv = process.env): AutoNamingMode {
  if (autoNamingModeOverride !== undefined) return autoNamingModeOverride;
  const raw = env.LUNACODE_AUTO_NAMING_MODE?.trim().toLowerCase();
  if (raw === "ai-merged") return "ai-merged";
  if (raw === "off") return "off";
  if (raw === "local") return "local";
  return configuredAutoNamingMode ?? "local";
}

export function claimMergedNaming(threadId: ThreadId): void {
  mergedNamingClaimedThreads.add(threadId);
}

export function hasMergedNamingClaim(threadId: ThreadId): boolean {
  return mergedNamingClaimedThreads.has(threadId);
}

export function releaseMergedNamingClaim(threadId: ThreadId): void {
  mergedNamingClaimedThreads.delete(threadId);
}

function stripImagePlaceholders(text: string): string {
  return text
    .replace(IMAGE_PLACEHOLDER_RE, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export function sanitizeNamingSeedText(
  text: string,
  maxChars = MAX_BACKGROUND_NAMING_INPUT_CHARS,
): string {
  const withoutContext = text.replace(T3_CONTEXT_BLOCK_RE, " ").replace(IMAGE_PLACEHOLDER_RE, " ");
  let firstCodeLine = "";
  const withoutFences = withoutContext.replace(FENCED_CODE_BLOCK_RE, (_match, body: string) => {
    if (!firstCodeLine) {
      firstCodeLine =
        body
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => line.length > 0) ?? "";
    }
    return " ";
  });

  const normalized = withoutFences
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  const base = normalized.length > 0 ? normalized : firstCodeLine;
  return base.length <= maxChars ? base : base.slice(0, maxChars).trimEnd();
}

function stableShortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").slice(0, 6);
}

export function deriveLocalThreadTitle(seedText: string, maxChars = 48): string {
  const cleaned = sanitizeNamingSeedText(seedText, 1_000);
  if (cleaned.length === 0) return "New thread";

  const firstLine =
    cleaned
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const strippedLine = firstLine
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|\d+\.)\s+/, "")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .trim();
  if (strippedLine.length === 0) return "New thread";

  const sentenceBreak = /^(.*?[。？！]|.*?(?:[.?!](?:\s|$)))/.exec(strippedLine);
  const candidate =
    sentenceBreak?.[1] && sentenceBreak[1].trim().length >= 8
      ? sentenceBreak[1].trim()
      : strippedLine;

  if (candidate.length <= maxChars) {
    return candidate.replace(/[。？！.?!]+$/u, "").trim() || candidate;
  }

  const sliceBudget = Math.max(8, maxChars - 1);
  let cut = candidate.slice(0, sliceBudget);
  if (/[a-z0-9]$/i.test(cut) && /^[a-z0-9]/i.test(candidate.slice(sliceBudget))) {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace >= Math.floor(sliceBudget * 0.5)) {
      cut = cut.slice(0, lastSpace);
    }
  }
  const trimmedCut = cut.replace(/[\s:：,，.。;；!?！？\-_]+$/u, "").trim();
  return `${trimmedCut || cut.trim()}…`;
}

function detectSemanticBranchPrefix(text: string): string {
  const lower = text.toLowerCase();
  if (/(?:\bfix\b|\bbug\b|\berror\b|\bcrash\b|修复|报错|异常|崩溃)/i.test(lower)) {
    return "fix";
  }
  if (/(?:\bdocs?\b|\breadme\b|文档)/i.test(lower)) {
    return "docs";
  }
  if (/(?:\brefactor\b|重构)/i.test(lower)) {
    return "refactor";
  }
  if (/(?:\bchore\b|\bbump\b|\bdeps?\b|\bupgrade\b|依赖|升级)/i.test(lower)) {
    return "chore";
  }
  return "feat";
}

export function deriveLocalBranchSlug(
  seedText: string,
  options?: {
    readonly mode?: "semantic" | "static" | "custom" | undefined;
    readonly prefix?: string | undefined;
    readonly fallbackHash?: string | undefined;
  },
): string {
  const cleaned = sanitizeNamingSeedText(seedText, 500);
  const shortHash =
    options?.fallbackHash
      ?.trim()
      .toLowerCase()
      .replace(/[^0-9a-z]/g, "")
      .slice(0, 8) || stableShortHash(cleaned || "thread");
  const asciiTokens = (cleaned.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])
    .filter((token) => !BRANCH_STOP_WORDS.has(token))
    .slice(0, 4);
  const rawSlug =
    asciiTokens.length > 0 ? `${asciiTokens.join("-")}-${shortHash}` : `task-${shortHash}`;
  const slug = sanitizeBranchFragment(rawSlug);

  if (options?.mode === "static") {
    return formatGeneratedBranchName(slug, {
      mode: "static",
      prefix: options.prefix ?? "",
      instructions: "",
    });
  }
  if (options?.mode === "semantic") {
    return `${detectSemanticBranchPrefix(cleaned)}/${slug}`;
  }
  return slug;
}

export function prepareNamingMessage(
  text: string,
  attachments?: ReadonlyArray<ChatAttachment> | undefined,
  maxChars = MAX_BACKGROUND_NAMING_INPUT_CHARS,
): {
  readonly message: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
} {
  const stripped = stripImagePlaceholders(text);
  if (stripped.length === 0) {
    return {
      message: text.trim().slice(0, maxChars),
      attachments: attachments ?? [],
    };
  }
  const nonImageAttachments = (attachments ?? []).filter(
    (attachment) => attachment.type !== "image",
  );
  return {
    message: stripped.length <= maxChars ? stripped : stripped.slice(0, maxChars).trimEnd(),
    attachments: nonImageAttachments,
  };
}
