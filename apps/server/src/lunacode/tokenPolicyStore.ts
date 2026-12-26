import {
  DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
  LunaTokenPolicyError,
  LunaTokenPolicySettings,
  type LunaTokenPolicyUpdateInput,
  lunaTokenPresetDefaults,
} from "@t3tools/contracts/lunaTokenPolicy";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { setConfiguredAutoNamingMode } from "./backgroundNamingPolicy.ts";

const SettingsJson = fromJsonStringPretty(LunaTokenPolicySettings);
const decodeSettings = Schema.decodeEffect(LunaTokenPolicySettings);
const decodeSettingsJson = Schema.decodeEffect(SettingsJson);
const encodeSettingsJson = Schema.encodeEffect(SettingsJson);

function toPolicyError(message: string, cause?: unknown): LunaTokenPolicyError {
  const detail = cause instanceof Error && cause.message ? `: ${cause.message}` : "";
  return new LunaTokenPolicyError({ message: `${message}${detail}` });
}

const writePolicySafely = Effect.fn("LunaTokenPolicyStore.writePolicySafely")(function* (
  fs: FileSystem.FileSystem,
  pathService: Path.Path,
  directory: string,
  targetPath: string,
  content: string,
) {
  yield* fs
    .makeDirectory(directory, { recursive: true })
    .pipe(Effect.mapError((cause) => toPolicyError("创建 Token 治理配置目录失败", cause)));
  const nowMs = yield* Clock.currentTimeMillis;
  const suffix = (yield* Random.nextIntBetween(0, 0xffffff)).toString(16);
  const tempPath = pathService.join(directory, `.tmp-${nowMs}-${suffix}`);
  yield* fs
    .writeFileString(tempPath, content)
    .pipe(Effect.mapError((cause) => toPolicyError("写入临时 Token 策略配置失败", cause)));
  yield* fs.rename(tempPath, targetPath).pipe(
    Effect.catch(() =>
      fs
        .remove(tempPath, { force: true })
        .pipe(Effect.ignore, Effect.andThen(fs.writeFileString(targetPath, content))),
    ),
    Effect.mapError((cause) => toPolicyError("保存 Token 策略配置失败", cause)),
  );
});

function mergeTokenPolicySettings(
  current: LunaTokenPolicySettings,
  input: LunaTokenPolicyUpdateInput,
): LunaTokenPolicySettings {
  const base =
    input.applyPreset !== undefined
      ? {
          ...lunaTokenPresetDefaults(input.applyPreset),
          operationModelOverrides: current.operationModelOverrides,
        }
      : current;
  return {
    preset: input.preset ?? base.preset,
    promptSuggestionsEnabled: input.promptSuggestionsEnabled ?? base.promptSuggestionsEnabled,
    claudeForceToolSearch: input.claudeForceToolSearch ?? base.claudeForceToolSearch,
    claudeSubagentCacheTtl: input.claudeSubagentCacheTtl ?? base.claudeSubagentCacheTtl,
    autoNamingMode: input.autoNamingMode ?? base.autoNamingMode,
    codexDeferredProxyMcp: input.codexDeferredProxyMcp ?? base.codexDeferredProxyMcp,
    defaultReasoningEffortOverride:
      input.defaultReasoningEffortOverride ?? base.defaultReasoningEffortOverride,
    operationModelOverrides:
      input.operationModelOverrides === undefined
        ? base.operationModelOverrides
        : {
            ...base.operationModelOverrides,
            ...input.operationModelOverrides,
          },
  };
}

interface LunaTokenPolicyServiceShape {
  readonly filePath: string;
  readonly get: () => Effect.Effect<LunaTokenPolicySettings, LunaTokenPolicyError>;
  readonly getCachedOrDefault: () => Effect.Effect<LunaTokenPolicySettings>;
  readonly update: (
    input: LunaTokenPolicyUpdateInput,
  ) => Effect.Effect<LunaTokenPolicySettings, LunaTokenPolicyError>;
}

export class LunaTokenPolicyService extends Context.Service<
  LunaTokenPolicyService,
  LunaTokenPolicyServiceShape
>()("t3/lunacode/tokenPolicyStore/LunaTokenPolicyService") {}

const makeLunaTokenPolicyStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);

  const syncPromptSuggestionsToServerSettings = (enabled: boolean) =>
    Option.isNone(serverSettings)
      ? Effect.void
      : serverSettings.value.getSettings.pipe(
          Effect.flatMap((current) =>
            current.promptSuggestionsEnabled === enabled
              ? Effect.void
              : serverSettings.value
                  .updateSettings({ promptSuggestionsEnabled: enabled })
                  .pipe(Effect.asVoid),
          ),
          Effect.ignore,
        );

  const baseDir = pathService.join(config.stateDir, "lunacode");
  const filePath = pathService.join(baseDir, "token-policy.json");
  const cachedRef = yield* Ref.make<LunaTokenPolicySettings | null>(null);
  const mutex = yield* Semaphore.make(1);

  const readFromDisk: Effect.Effect<LunaTokenPolicySettings, LunaTokenPolicyError> = Effect.gen(
    function* () {
      const exists = yield* fs
        .exists(filePath)
        .pipe(Effect.mapError((cause) => toPolicyError("检查 Token 策略配置文件失败", cause)));
      if (!exists) {
        return DEFAULT_LUNA_TOKEN_POLICY_SETTINGS;
      }
      const raw = yield* fs
        .readFileString(filePath)
        .pipe(Effect.mapError((cause) => toPolicyError("读取 Token 策略配置失败", cause)));
      const decoded = yield* decodeSettingsJson(raw).pipe(Effect.option);
      return Option.isSome(decoded) ? decoded.value : DEFAULT_LUNA_TOKEN_POLICY_SETTINGS;
    },
  );

  const get: LunaTokenPolicyServiceShape["get"] = Effect.fn("LunaTokenPolicyStore.get")(
    function* () {
      const cached = yield* Ref.get(cachedRef);
      if (cached !== null) {
        setConfiguredAutoNamingMode(cached.autoNamingMode);
        return cached;
      }
      return yield* mutex.withPermits(1)(
        Effect.gen(function* () {
          const rechecked = yield* Ref.get(cachedRef);
          if (rechecked !== null) {
            setConfiguredAutoNamingMode(rechecked.autoNamingMode);
            return rechecked;
          }
          const loaded = yield* readFromDisk;
          yield* Ref.set(cachedRef, loaded);
          setConfiguredAutoNamingMode(loaded.autoNamingMode);
          yield* syncPromptSuggestionsToServerSettings(loaded.promptSuggestionsEnabled);
          return loaded;
        }),
      );
    },
  );

  const getCachedOrDefault: LunaTokenPolicyServiceShape["getCachedOrDefault"] = () =>
    Ref.get(cachedRef).pipe(Effect.map((cached) => cached ?? DEFAULT_LUNA_TOKEN_POLICY_SETTINGS));

  const update: LunaTokenPolicyServiceShape["update"] = Effect.fn("LunaTokenPolicyStore.update")(
    function* (input) {
      return yield* mutex.withPermits(1)(
        Effect.gen(function* () {
          const current = (yield* Ref.get(cachedRef)) ?? (yield* readFromDisk);
          const merged = mergeTokenPolicySettings(current, input);
          const validated = yield* decodeSettings(merged).pipe(
            Effect.mapError((cause) => toPolicyError("Token 策略参数校验失败", cause)),
          );
          const serialized = yield* encodeSettingsJson(validated).pipe(
            Effect.mapError((cause) => toPolicyError("序列化 Token 策略配置失败", cause)),
          );
          yield* writePolicySafely(fs, pathService, baseDir, filePath, `${serialized}\n`);
          yield* Ref.set(cachedRef, validated);
          setConfiguredAutoNamingMode(validated.autoNamingMode);
          yield* syncPromptSuggestionsToServerSettings(validated.promptSuggestionsEnabled);
          return validated;
        }),
      );
    },
  );

  return {
    filePath,
    get,
    getCachedOrDefault,
    update,
  } satisfies LunaTokenPolicyServiceShape;
});

export const layer = Layer.effect(
  LunaTokenPolicyService,
  makeLunaTokenPolicyStore.pipe(Effect.tap((service) => service.get().pipe(Effect.ignore))),
);

export const makeStandaloneTokenPolicyRpcFallback = makeLunaTokenPolicyStore;
