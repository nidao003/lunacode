import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { AntigravityAuthMethod, AntigravitySettings } from "@t3tools/contracts/settings";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  clampPercent,
  makeUnavailableUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { sortUsageWindows } from "@t3tools/shared/usageLimits";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- open/read bounded log bytes without loading unbounded log files.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- join platform log paths when reading bounded log files outside Effect layers.
import * as NodePath from "node:path";

import {
  antigravityUsageEnvironment,
  resolveAntigravityCaBundle,
} from "./antigravityAuthSupport.ts";
import type { AntigravityInstallationError } from "./AntigravityInstallation.ts";
import { antigravityManagedPath, antigravityProfileRoot } from "./acp/AntigravityProfilePaths.ts";

/** The first release with `agy usage`. */
const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

const PROBE_TIMEOUT_MS = 30_000;

const UPDATE_MESSAGE = `Update Antigravity to ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer to see limits.`;
const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";
const FAILED_MESSAGE = "Could not read Antigravity limits. Refresh provider status to retry.";

const CLI_TOKEN_FILE = "antigravity-oauth-token";
const MAX_LOG_EMAIL_READ_BYTES = 64 * 1024;
const ACP_AUTH_LOG_NAME_PATTERN = /^acp-(?:login|server)-.*\.log$/;
const EMAIL_PATTERN = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const LOG_AUTH_EMAIL_REGEX = new RegExp(
  `(?:\\bapplyAuthResult:\\s*email=|\\bOAuth:\\s*authenticated successfully as\\s+)(${EMAIL_PATTERN.source})`,
  "gi",
);

const GENERIC_TIER_LABELS = new Set([
  "google account",
  "oauth-personal",
  "consumer",
  "unspecified",
  "user tier unspecified",
  "user_tier_unspecified",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAntigravityAuthEmailFromLog(logText: string): string | undefined {
  let match: RegExpExecArray | null;
  let latest: string | undefined;
  LOG_AUTH_EMAIL_REGEX.lastIndex = 0;
  while ((match = LOG_AUTH_EMAIL_REGEX.exec(logText)) !== null) {
    const candidate = match[1]?.trim();
    if (candidate) {
      latest = candidate;
    }
  }
  return latest;
}

/** Normalizes upstream `agy` ACP tier IDs and display names into LunaCode subscription plan labels. */
export function normalizeAntigravitySubscriptionPlan(input: {
  readonly id?: string | null | undefined;
  readonly name?: string | null | undefined;
}): string | undefined {
  const rawName = typeof input.name === "string" ? input.name.trim() : "";
  const rawId = typeof input.id === "string" ? input.id.trim() : "";
  const normalizedId = rawId.toLowerCase().replace(/[\s_]+/g, "-");
  const normalizedName = rawName.toLowerCase().replace(/\s+/g, " ");

  const ultraMultiplier = /\bai\s+ultra\s+(20x|5x)\b/i.exec(rawName)?.[1]?.toLowerCase();
  if (ultraMultiplier) {
    return `AI Ultra ${ultraMultiplier}`;
  }
  if (
    normalizedId === "g1-ultra-tier" ||
    normalizedId === "g1-ultra-lite-tier" ||
    normalizedId === "ws-ai-ultra-business-tier" ||
    normalizedId === "gcp-ge-ultra-tier" ||
    normalizedId === "ai-ultra" ||
    normalizedName.includes("ai ultra")
  ) {
    return "AI Ultra";
  }
  if (
    normalizedId === "g1-pro-tier" ||
    normalizedId === "gcp-ge-edu-pro-tier" ||
    normalizedId === "gcp-ge-edu-pro-emerging-tier" ||
    normalizedId === "ai-pro" ||
    normalizedName.includes("ai pro")
  ) {
    return "AI Pro";
  }
  if (
    normalizedId === "g1-plus-tier" ||
    normalizedId === "gcp-ge-plus-tier" ||
    normalizedId === "ai-plus" ||
    normalizedName.includes("ai plus")
  ) {
    return "AI Plus";
  }
  if (
    normalizedId === "free-tier" ||
    normalizedId === "free" ||
    normalizedId === "unlicensed-tier" ||
    normalizedName === "free" ||
    normalizedName === "free tier" ||
    normalizedName === "google ai free" ||
    normalizedName === "antigravity free"
  ) {
    return "Free";
  }
  if (rawName && !GENERIC_TIER_LABELS.has(normalizedName)) {
    return rawName;
  }
  switch (normalizedId) {
    case "standard-tier":
    case "gcp-standard-tier":
    case "cs-standard-tier":
    case "gcp-ge-standard-tier":
    case "gcp-ge-standard-emerging-tier":
      return "Standard";
    case "legacy-tier":
      return "Legacy";
    case "enterprise-agent-tier":
    case "gcp-enterprise-tier":
      return "Enterprise";
    case "ge-business-tier":
    case "ge-business-trial-tier":
    case "agy-business-paygo-tier":
    case "gcp-ge-paygo-tier":
      return "Business";
    case "gcp-ge-edu-tier":
    case "gcp-ge-edu-emerging-tier":
      return "Edu";
    case "paid-tier":
    case "paid":
      return "Paid";
    default:
      return undefined;
  }
}

/** Extracts normalized subscription plan from ACP `_meta.antigravity.tier` returned by `agy acp`. */
export function extractAntigravityTierFromMeta(meta: unknown): string | undefined {
  if (!isRecord(meta) || !isRecord(meta.antigravity)) return undefined;
  const tier = meta.antigravity.tier;
  if (typeof tier === "string") {
    return normalizeAntigravitySubscriptionPlan({ name: tier });
  }
  if (!isRecord(tier)) return undefined;
  return normalizeAntigravitySubscriptionPlan({
    id: typeof tier.id === "string" ? tier.id : undefined,
    name: typeof tier.name === "string" ? tier.name : undefined,
  });
}

export function extractAntigravityTierFromStartResult(started: {
  readonly authenticateResult?: { readonly _meta?: unknown } | undefined;
  readonly sessionSetupResult?: { readonly _meta?: unknown } | undefined;
}): string | undefined {
  return (
    extractAntigravityTierFromMeta(started.sessionSetupResult?._meta) ??
    extractAntigravityTierFromMeta(started.authenticateResult?._meta)
  );
}

async function readHeadUtf8IfRegularFile(filePath: string): Promise<string | undefined> {
  const info = await NodeFSP.lstat(filePath).catch(() => undefined);
  if (!info || info.isSymbolicLink() || !info.isFile()) return undefined;
  const handle = await NodeFSP.open(filePath, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const length = Math.min(info.size, MAX_LOG_EMAIL_READ_BYTES);
    if (length <= 0) return "";
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function findLatestEmailInLogDir(
  logDirPath: string,
  namePattern: RegExp,
  maxFiles = 5,
): Promise<string | undefined> {
  const entries = await NodeFSP.readdir(logDirPath, { withFileTypes: true }).catch(() => []);
  const candidates: Array<{
    readonly path: string;
    readonly name: string;
    readonly mtimeMs: number;
  }> = [];
  for (const entry of entries) {
    if (!namePattern.test(entry.name) || entry.isSymbolicLink() || !entry.isFile()) {
      continue;
    }
    const candidatePath = NodePath.join(logDirPath, entry.name);
    const info = await NodeFSP.lstat(candidatePath).catch(() => undefined);
    if (!info || info.isSymbolicLink() || !info.isFile()) {
      continue;
    }
    candidates.push({ path: candidatePath, name: entry.name, mtimeMs: info.mtimeMs });
  }
  candidates.sort(
    (left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name),
  );
  for (const candidate of candidates.slice(0, maxFiles)) {
    const content = await readHeadUtf8IfRegularFile(candidate.path);
    if (!content) continue;
    const email = parseAntigravityAuthEmailFromLog(content);
    if (email) {
      return email;
    }
  }
  return undefined;
}

export interface AntigravityProfileAccountInfo {
  readonly hasToken: boolean;
  readonly email?: string | undefined;
}

/**
 * Inspects an isolated Antigravity profile for an active credential file and reads only the
 * signed-in display email emitted by official `agy` ACP logs inside `<profile>/antigravity-acp/log`.
 */
export async function readAntigravityProfileAccountInfo(input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravityAuthMethod;
}): Promise<AntigravityProfileAccountInfo> {
  if (input.authMethod !== "oauth-personal") {
    return { hasToken: false };
  }
  const profileRoot = await antigravityProfileRoot(input.profileDirectory);
  if (!profileRoot) {
    return { hasToken: false };
  }
  const tokenEntry = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", CLI_TOKEN_FILE],
    "file",
  );
  if (!tokenEntry) {
    return { hasToken: false };
  }
  const logDir = await antigravityManagedPath(profileRoot, ["antigravity-acp", "log"], "directory");
  const email = logDir
    ? await findLatestEmailInLogDir(logDir.path, ACP_AUTH_LOG_NAME_PATTERN)
    : undefined;
  return {
    hasToken: true,
    ...(email ? { email } : {}),
  };
}

export async function readAntigravityProfileAccountEmail(input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravityAuthMethod;
}): Promise<string | undefined> {
  const info = await readAntigravityProfileAccountInfo(input);
  return info.email;
}

const UsageBucket = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
});

const UsageOutput = Schema.Struct({
  status: Schema.String,
  command: Schema.Struct({
    name: Schema.Literal("usage"),
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.optional(Schema.String),
          description: Schema.optional(Schema.Unknown),
          buckets: Schema.optional(Schema.Array(UsageBucket)),
        }),
      ),
    }),
  }),
});
const decodeUsageOutput = Schema.decodeUnknownOption(Schema.fromJsonString(UsageOutput));
const decodeTokenEmail = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id_token_email: Schema.optional(Schema.String) })),
);

const WINDOWS: Record<
  string,
  { kind: ServerProviderUsageWindow["kind"]; label: string; mins: number }
> = {
  "5h": { kind: "session", label: "Session", mins: 5 * 60 },
  weekly: { kind: "weekly", label: "Weekly", mins: 7 * 24 * 60 },
};

/** Maps `agy usage --json` output; groups such as Gemini and Claude/GPT are metered apart. */
function antigravityUsageOutputToLimits(
  stdout: string,
  checkedAt: string,
): ServerProviderUsageLimits {
  const decoded = decodeUsageOutput(stdout.trim());
  if (Option.isNone(decoded) || decoded.value.status !== "SUCCESS") {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: FAILED_MESSAGE,
    });
  }
  const { groups } = decoded.value.command.data;
  // Managed accounts can return SUCCESS with instructions instead of quota readings.
  // An unexplained empty result is still a failed probe, so it preserves the last good limits.
  if (
    groups.every((group) => group.buckets?.length === 0) &&
    groups.some(
      ({ description }) =>
        typeof description === "string" &&
        /contact your administrator for usage details/i.test(description),
    )
  ) {
    return {
      ...makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message:
          "Google does not report remaining quota for this account. Ask your administrator for usage details.",
      }),
      externalUsage: {
        label: "Antigravity quota",
        url: "https://docs.cloud.google.com/gemini-enterprise/client/team/admin/manage-antigravity",
      },
    };
  }
  const windows: ServerProviderUsageWindow[] = [];
  for (const group of groups) {
    const name = group.name?.trim().replace(/^(gemini|claude and gpt)\s+models$/i, "$1");
    for (const bucket of group.buckets ?? []) {
      const fraction = bucket.remaining_fraction;
      if (fraction === undefined || !Number.isFinite(fraction)) continue;
      const window = WINDOWS[bucket.window ?? ""];
      const family =
        name ||
        (bucket.id.startsWith("gemini-")
          ? "Gemini"
          : bucket.id.startsWith("3p-")
            ? "Claude and GPT"
            : "Antigravity");
      const reset = DateTime.make(bucket.reset_time ?? "");
      // An untouched bucket reports the Unix epoch: its window has not started.
      const resetsAt =
        Option.isSome(reset) && DateTime.toEpochMillis(reset.value) > 0
          ? DateTime.formatIso(reset.value)
          : undefined;
      windows.push({
        id: bucket.id,
        kind: window?.kind ?? "other",
        label:
          window && family.toLowerCase() === "gemini"
            ? window.label
            : `${family} ${window?.kind ?? (bucket.name?.trim() || "quota")}`,
        usedPercent: clampPercent((1 - fraction) * 100),
        ...(resetsAt ? { resetsAt } : {}),
        ...(window ? { windowDurationMins: window.mins } : {}),
      });
    }
  }
  return windows.length > 0
    ? { checkedAt, windows: sortUsageWindows(ProviderDriverKind.make("antigravity"), windows) }
    : makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity did not return usable quota information.",
      });
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly environment: NodeJS.ProcessEnv;
  /** The executable sessions use, held for the duration of the read. */
  readonly executable: Effect.Effect<
    { readonly executablePath: string; readonly version: string | null },
    AntigravityInstallationError,
    Scope.Scope
  >;
}) {
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const caBundlePath = yield* resolveAntigravityCaBundle(platform, input.environment);
  const profile = path.join(input.profileDirectory, "antigravity-acp");
  const legacy = "antigravity-oauth-token";
  const unified = `${legacy}-unified`;
  const marker = `${unified}-session`;
  const allowUnified = ["", "1", "true", "on"].includes(
    (input.environment.AGY_UNIFIED_LOGIN ?? "").trim().toLowerCase(),
  );
  // agy 1.5.30 can keep both accounts. Only the session marker selects the unified one.
  const activeToken = Effect.gen(function* () {
    if (allowUnified && (yield* fs.exists(path.join(profile, marker)))) return unified;
    return (yield* fs.exists(path.join(profile, legacy))) ? legacy : undefined;
  });
  const tokenIdentity = Effect.fn("AntigravityUsage.tokenIdentity")(function* (file: string) {
    const text = yield* fs.readFileString(file);
    // The CLI can report an address absent from the file. Keep it only for these exact contents.
    const fingerprint = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(text)),
    );
    const email =
      Option.getOrUndefined(decodeTokenEmail(text))?.id_token_email?.trim() || undefined;
    return { email, fingerprint };
  });
  let lastRead:
    | {
        token: string;
        fingerprint: string;
        email: string | undefined;
      }
    | undefined;

  // Older builds left a copy in the persistent usage home.
  const removeOldCopy = fs
    .remove(path.join(input.profileDirectory, "usage-home", ".gemini", "antigravity-cli", legacy), {
      force: true,
    })
    .pipe(Effect.ignore);

  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    // API-key and Agent Platform sign-ins have no account quota.
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    yield* removeOldCopy;
    const token = yield* activeToken;
    // Sessions force profile-local file token storage, so a missing profile token must not fall
    // through to the host Keychain or a terminal login.
    if (!token || (token === unified && !(yield* fs.exists(path.join(profile, token))))) {
      lastRead = undefined;
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: SIGN_IN_MESSAGE,
      });
    }
    const executable = yield* input.executable;
    if (
      executable.version !== null &&
      compareSemverVersions(executable.version, ANTIGRAVITY_USAGE_MIN_VERSION) < 0
    ) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    const usageHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
    const logFile = path.join(usageHome, "usage.log");
    const dir = path.join(usageHome, ".gemini", "antigravity-cli");
    yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
    const copy = path.join(dir, token);
    yield* fs.copyFile(path.join(profile, token), copy);
    yield* fs.chmod(copy, 0o600);
    if (token === unified) yield* fs.writeFileString(path.join(dir, marker), "");
    const stored = yield* tokenIdentity(copy);
    const env = antigravityUsageEnvironment(platform, input.environment, usageHome, caBundlePath);
    const args = ["--log-file", logFile, "usage", "--json"];
    const resolved = yield* resolveSpawnCommand(executable.executablePath, args, { env });
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        cwd: usageHome,
        env,
        extendEnv: false,
        shell: resolved.shell,
        stdin: "ignore",
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 256 * 1024 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 16 * 1024 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );

    // The CLI used a private copy. A session may have replaced the original while it ran,
    // even when neither credential carries an email.
    if (
      (yield* activeToken) !== token ||
      (yield* tokenIdentity(path.join(profile, token))).fingerprint !== stored.fingerprint
    ) {
      lastRead = undefined;
      return yield* Effect.fail("credentialChanged" as const);
    }
    if (Number(exitCode) === 0) {
      const limits = antigravityUsageOutputToLimits(stdout.text, checkedAt);
      if (!limits.windows.length) return limits;

      // The JSON omits identity; prefer this invocation's auth log over a token file without an email.
      const log = yield* collectUint8StreamText({
        stream: fs.stream(logFile, { bytesToRead: 256 * 1024 }),
      }).pipe(Effect.orElseSucceed(() => undefined));
      const email =
        log?.text.match(
          /server_oauth\.go:\d+\] applyAuthResult: email=([^,\s@]+@[^,\s@]+), authMethod=/u,
        )?.[1] ?? stored.email;
      lastRead = { token, fingerprint: stored.fingerprint, email };
      return { ...limits, cliEmail: email };
    }
    if (/please sign in/i.test(stderr.text)) {
      lastRead = undefined;
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: SIGN_IN_MESSAGE,
      });
    }
    // An unversioned custom or PATH executable has no known version until it rejects the subcommand.
    if (/unexpected argument "usage"/.test(stderr.text)) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    return yield* Effect.logWarning("Antigravity usage read failed.", {
      exitCode: Number(exitCode),
    }).pipe(
      Effect.as(
        makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: FAILED_MESSAGE }),
      ),
    );
  });

  return {
    probe: read.pipe(
      Effect.scoped,
      Effect.retry({ times: 1, while: (error) => error === "credentialChanged" }),
      Effect.timeout(PROBE_TIMEOUT_MS),
      Effect.catch(() =>
        Effect.map(DateTime.now, (now) =>
          makeUnavailableUsageLimits({
            checkedAt: DateTime.formatIso(now),
            reason: "probeFailed",
            message: FAILED_MESSAGE,
          }),
        ),
      ),
    ),
    // A health check can detect a profile switch before the next quota read.
    accountEmail: Effect.gen(function* () {
      if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business")
        return undefined;
      const token = yield* activeToken;
      const stored = token ? yield* tokenIdentity(path.join(profile, token)) : undefined;
      return lastRead && lastRead.token === token && lastRead.fingerprint === stored?.fingerprint
        ? lastRead.email
        : stored?.email;
    }).pipe(Effect.orElseSucceed(() => undefined)),
    clear: Effect.gen(function* () {
      lastRead = undefined;
      yield* removeOldCopy;
    }),
  };
});
