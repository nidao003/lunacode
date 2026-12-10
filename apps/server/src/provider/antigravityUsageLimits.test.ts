import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  extractAntigravityTierFromMeta,
  extractAntigravityTierFromStartResult,
  makeAntigravityUsageProbe,
  normalizeAntigravitySubscriptionPlan,
  parseAntigravityAuthEmailFromLog,
  readAntigravityProfileAccountEmail,
  readAntigravityProfileAccountInfo,
} from "./antigravityUsageLimits.ts";

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const probeWith = Effect.fn("probeWith")(function* (input: {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
  const profileDirectory = path.join(root, "profile");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: { PATH: "/usr/bin:/bin" },
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  return yield* usage.probe;
});

// The fake agy is a POSIX shell script.
describe("Antigravity usage limits", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("reads `agy usage --json` with the instance's sign-in", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({
          script: [
            `[ "$1 $2" = "usage --json" ] || exit 9`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toEqual([
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-02T20:37:12.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: expect.closeTo(56.72, 2),
            resetsAt: "2026-12-08T06:54:52.000Z",
            windowDurationMins: 10080,
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT models · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("groups Gemini 5-hour and weekly ahead of Claude and GPT windows", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const payload = {
          ...USAGE_OUTPUT,
          command: {
            ...USAGE_OUTPUT.command,
            data: {
              groups: [
                {
                  name: "Claude and GPT models",
                  buckets: [
                    {
                      id: "3p-weekly",
                      name: "Weekly Limit Remaining",
                      window: "weekly",
                      remaining_fraction: 0.6,
                      reset_time: "2026-12-08T06:54:52Z",
                    },
                    {
                      id: "3p-5h",
                      name: "Five Hour Limit Remaining",
                      window: "5h",
                      remaining_fraction: 0.9,
                      reset_time: "2026-12-02T20:37:12Z",
                    },
                  ],
                },
                USAGE_OUTPUT.command.data.groups[0],
              ],
            },
          },
        };
        const limits = yield* probeWith({
          script: `printf '%s' ${shellQuote(JSON.stringify(payload))}`,
        });
        expect(limits.windows.map((window) => [window.id, window.label])).toEqual([
          ["gemini-5h", "Gemini Models · 5-hour"],
          ["gemini-weekly", "Gemini Models · Weekly"],
          ["3p-5h", "Claude and GPT models · 5-hour"],
          ["3p-weekly", "Claude and GPT models · Weekly"],
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed" },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject(expected);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "reads signed-in email from isolated ACP logs only when token exists and skips symlinks",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          expect(
            parseAntigravityAuthEmailFromLog(
              [
                "INFO other@example.com mentioned in text",
                "INFO applyAuthResult: email=first@example.com, ok=true",
                "INFO OAuth: authenticated successfully as latest@example.com",
              ].join("\n"),
            ),
          ).toBe("latest@example.com");

          const profileDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "agy-email-log-" });
          const logDir = path.join(profileDirectory, "antigravity-acp", "log");
          yield* fs.makeDirectory(logDir, { recursive: true });
          const logFile = path.join(logDir, "acp-login-2026.log");
          yield* fs.writeFileString(
            logFile,
            "INFO applyAuthResult: email=alice@example.com, tier=1\n",
          );

          // Without antigravity-oauth-token on disk, do not surface stale log emails.
          expect(
            yield* Effect.promise(() =>
              readAntigravityProfileAccountInfo({
                profileDirectory,
                authMethod: "oauth-personal",
              }),
            ),
          ).toEqual({ hasToken: false });

          yield* fs.writeFileString(
            path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
            "{}",
          );
          expect(
            yield* Effect.promise(() =>
              readAntigravityProfileAccountEmail({
                profileDirectory,
                authMethod: "oauth-personal",
              }),
            ),
          ).toBe("alice@example.com");

          // Symlinked newer logs must be ignored in favor of regular files inside the profile.
          const outside = path.join(profileDirectory, "outside.log");
          yield* fs.writeFileString(
            outside,
            "OAuth: authenticated successfully as attacker@example.com\n",
          );
          const symlinkLog = path.join(logDir, "acp-server-9999.log");
          yield* fs.symlink(outside, symlinkLog);
          expect(
            yield* Effect.promise(() =>
              readAntigravityProfileAccountEmail({
                profileDirectory,
                authMethod: "oauth-personal",
              }),
            ),
          ).toBe("alice@example.com");
        }).pipe(Effect.scoped),
    );
  });
});

describe("Antigravity subscription tier extraction", () => {
  it("normalizes official agy UserTier IDs and display names into LunaCode plan labels", () => {
    expect(normalizeAntigravitySubscriptionPlan({ id: "g1-pro-tier", name: "Google AI Pro" })).toBe(
      "AI Pro",
    );
    expect(
      normalizeAntigravitySubscriptionPlan({ id: "G1_ULTRA_TIER", name: "Google AI Ultra" }),
    ).toBe("AI Ultra");
    expect(
      normalizeAntigravitySubscriptionPlan({ id: "g1-ultra-tier", name: "Google AI Ultra 20x" }),
    ).toBe("AI Ultra 20x");
    expect(
      normalizeAntigravitySubscriptionPlan({ id: "G1_PLUS_TIER", name: "Google AI Plus" }),
    ).toBe("AI Plus");
    expect(normalizeAntigravitySubscriptionPlan({ id: "free-tier", name: "Free" })).toBe("Free");
    expect(normalizeAntigravitySubscriptionPlan({ id: "FREE_TIER" })).toBe("Free");
    expect(normalizeAntigravitySubscriptionPlan({ id: "standard-tier" })).toBe("Standard");
    expect(normalizeAntigravitySubscriptionPlan({ id: "enterprise-agent-tier" })).toBe(
      "Enterprise",
    );
    expect(normalizeAntigravitySubscriptionPlan({ name: "Google account" })).toBeUndefined();
  });

  it("extracts subscription tier from ACP sessionSetupResult and authenticateResult metadata", () => {
    expect(
      extractAntigravityTierFromMeta({
        antigravity: {
          tier: { id: "g1-pro-tier", name: "Google AI Pro", upgradeUri: "https://example.test" },
        },
      }),
    ).toBe("AI Pro");
    expect(
      extractAntigravityTierFromStartResult({
        authenticateResult: {
          _meta: { antigravity: { tier: { id: "g1-ultra-tier", name: "Google AI Ultra" } } },
        },
        sessionSetupResult: {},
      }),
    ).toBe("AI Ultra");
    expect(
      extractAntigravityTierFromStartResult({
        authenticateResult: {
          _meta: { antigravity: { tier: { id: "free-tier", name: "Free" } } },
        },
        sessionSetupResult: {
          _meta: { antigravity: { tier: { id: "g1-pro-tier", name: "Google AI Pro" } } },
        },
      }),
    ).toBe("AI Pro");
    expect(extractAntigravityTierFromMeta({ antigravity: {} })).toBeUndefined();
  });
});
