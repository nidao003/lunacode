import {
  DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG,
  LunaCheckpointCleanupConfig,
  LunaCheckpointCleanupError,
  type LunaCheckpointCleanupLastRun,
  type LunaCheckpointCleanupUpdateInput,
} from "@t3tools/contracts/lunaCheckpointCleanup";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";

const ConfigJson = fromJsonStringPretty(LunaCheckpointCleanupConfig);
const decodeConfig = Schema.decodeEffect(LunaCheckpointCleanupConfig);
const decodeConfigJson = Schema.decodeEffect(ConfigJson);
const encodeConfigJson = Schema.encodeEffect(ConfigJson);

function toStoreError(message: string, cause?: unknown): LunaCheckpointCleanupError {
  const detail = cause instanceof Error && cause.message ? `: ${cause.message}` : "";
  return new LunaCheckpointCleanupError({ message: `${message}${detail}` });
}

const writeConfigSafely = Effect.fn("LunaCheckpointCleanupStore.writeConfigSafely")(function* (
  fs: FileSystem.FileSystem,
  pathService: Path.Path,
  directory: string,
  targetPath: string,
  content: string,
) {
  yield* fs
    .makeDirectory(directory, { recursive: true })
    .pipe(Effect.mapError((cause) => toStoreError("创建快照清理配置目录失败", cause)));
  const nowMs = yield* Clock.currentTimeMillis;
  const suffix = (yield* Random.nextIntBetween(0, 0xffffff)).toString(16);
  const tempPath = pathService.join(directory, `.tmp-${nowMs}-${suffix}`);
  yield* fs
    .writeFileString(tempPath, content)
    .pipe(Effect.mapError((cause) => toStoreError("写入临时快照清理配置失败", cause)));
  yield* fs.rename(tempPath, targetPath).pipe(
    Effect.catch(() =>
      fs
        .remove(tempPath, { force: true })
        .pipe(Effect.ignore, Effect.andThen(fs.writeFileString(targetPath, content))),
    ),
    Effect.mapError((cause) => toStoreError("保存快照清理配置失败", cause)),
  );
});

export interface LunaCheckpointCleanupConfigServiceShape {
  readonly filePath: string;
  readonly get: () => Effect.Effect<LunaCheckpointCleanupConfig, LunaCheckpointCleanupError>;
  readonly getLastRun: () => Effect.Effect<LunaCheckpointCleanupLastRun | null>;
  readonly recordLastRun: (run: LunaCheckpointCleanupLastRun) => Effect.Effect<void>;
  readonly update: (
    input: LunaCheckpointCleanupUpdateInput,
  ) => Effect.Effect<LunaCheckpointCleanupConfig, LunaCheckpointCleanupError>;
  readonly subscribeChanges: Effect.Effect<
    Stream.Stream<LunaCheckpointCleanupConfig>,
    never,
    Scope.Scope
  >;
}

export class LunaCheckpointCleanupConfigService extends Context.Service<
  LunaCheckpointCleanupConfigService,
  LunaCheckpointCleanupConfigServiceShape
>()("t3/lunacode/checkpointCleanupStore/LunaCheckpointCleanupConfigService") {}

const makeLunaCheckpointCleanupStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;

  const baseDir = pathService.join(config.stateDir, "lunacode");
  const filePath = pathService.join(baseDir, "checkpoint-cleanup.json");
  const cachedRef = yield* Ref.make<LunaCheckpointCleanupConfig | null>(null);
  const lastRunRef = yield* Ref.make<LunaCheckpointCleanupLastRun | null>(null);
  const mutex = yield* Semaphore.make(1);
  const changesPubSub = yield* PubSub.unbounded<LunaCheckpointCleanupConfig>();

  const readFromDisk: Effect.Effect<LunaCheckpointCleanupConfig, LunaCheckpointCleanupError> =
    Effect.gen(function* () {
      const exists = yield* fs
        .exists(filePath)
        .pipe(Effect.mapError((cause) => toStoreError("检查快照清理配置文件失败", cause)));
      if (!exists) {
        return DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG;
      }
      const raw = yield* fs
        .readFileString(filePath)
        .pipe(Effect.mapError((cause) => toStoreError("读取快照清理配置失败", cause)));
      const decoded = yield* decodeConfigJson(raw).pipe(Effect.option);
      return Option.isSome(decoded) ? decoded.value : DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG;
    });

  const get: LunaCheckpointCleanupConfigServiceShape["get"] = Effect.fn(
    "LunaCheckpointCleanupStore.get",
  )(function* () {
    const cached = yield* Ref.get(cachedRef);
    if (cached !== null) return cached;
    return yield* mutex.withPermits(1)(
      Effect.gen(function* () {
        const rechecked = yield* Ref.get(cachedRef);
        if (rechecked !== null) return rechecked;
        const loaded = yield* readFromDisk;
        yield* Ref.set(cachedRef, loaded);
        return loaded;
      }),
    );
  });

  const getLastRun: LunaCheckpointCleanupConfigServiceShape["getLastRun"] = () =>
    Ref.get(lastRunRef);

  const recordLastRun: LunaCheckpointCleanupConfigServiceShape["recordLastRun"] = (run) =>
    Ref.set(lastRunRef, run);

  const update: LunaCheckpointCleanupConfigServiceShape["update"] = Effect.fn(
    "LunaCheckpointCleanupStore.update",
  )(function* (input) {
    return yield* mutex.withPermits(1)(
      Effect.gen(function* () {
        const current = (yield* Ref.get(cachedRef)) ?? (yield* readFromDisk);
        const merged: LunaCheckpointCleanupConfig = {
          settledAfterDays:
            input.settledAfterDays === undefined
              ? current.settledAfterDays
              : input.settledAfterDays,
          maxRefsPerScope:
            input.maxRefsPerScope === undefined ? current.maxRefsPerScope : input.maxRefsPerScope,
        };
        const validated = yield* decodeConfig(merged).pipe(
          Effect.mapError((cause) => toStoreError("快照清理参数校验失败", cause)),
        );
        const serialized = yield* encodeConfigJson(validated).pipe(
          Effect.mapError((cause) => toStoreError("序列化快照清理配置失败", cause)),
        );
        yield* writeConfigSafely(fs, pathService, baseDir, filePath, `${serialized}\n`);
        yield* Ref.set(cachedRef, validated);
        if (!Equal.equals(current, validated)) {
          yield* PubSub.publish(changesPubSub, validated);
        }
        return validated;
      }),
    );
  });

  return {
    filePath,
    get,
    getLastRun,
    recordLastRun,
    update,
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      );
    },
  } satisfies LunaCheckpointCleanupConfigServiceShape;
});

export const layer = Layer.effect(
  LunaCheckpointCleanupConfigService,
  makeLunaCheckpointCleanupStore.pipe(Effect.tap((service) => service.get().pipe(Effect.ignore))),
);

export const makeStandaloneCheckpointCleanupRpcFallback = makeLunaCheckpointCleanupStore;
