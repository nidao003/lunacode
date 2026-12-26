import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
  LunaAutoCompactionConfig,
  LunaAutoCompactionError,
  type LunaAutoCompactionThreadState,
} from "@t3tools/contracts/lunaAutoCompaction";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import type { AutoCompactionRuntimeRecord } from "./autoCompactionLogic.ts";

const ConfigJson = fromJsonStringPretty(LunaAutoCompactionConfig);
const decodeConfig = Schema.decodeEffect(LunaAutoCompactionConfig);
const decodeConfigJson = Schema.decodeEffect(ConfigJson);
const encodeConfigJson = Schema.encodeEffect(ConfigJson);

function toStoreError(message: string, cause?: unknown): LunaAutoCompactionError {
  const detail = cause instanceof Error && cause.message ? `: ${cause.message}` : "";
  return new LunaAutoCompactionError({ message: `${message}${detail}` });
}

const writeConfigSafely = Effect.fn("LunaAutoCompactionStore.writeConfigSafely")(function* (
  fs: FileSystem.FileSystem,
  pathService: Path.Path,
  directory: string,
  targetPath: string,
  content: string,
) {
  yield* fs
    .makeDirectory(directory, { recursive: true })
    .pipe(Effect.mapError((cause) => toStoreError("创建自动压缩配置目录失败", cause)));
  const nowMs = yield* Clock.currentTimeMillis;
  const suffix = (yield* Random.nextIntBetween(0, 0xffffff)).toString(16);
  const tempPath = pathService.join(directory, `.tmp-${nowMs}-${suffix}`);
  yield* fs
    .writeFileString(tempPath, content)
    .pipe(Effect.mapError((cause) => toStoreError("写入临时配置失败", cause)));
  yield* fs.rename(tempPath, targetPath).pipe(
    Effect.catch(() =>
      fs
        .remove(tempPath, { force: true })
        .pipe(Effect.ignore, Effect.andThen(fs.writeFileString(targetPath, content))),
    ),
    Effect.mapError((cause) => toStoreError("保存自动压缩配置失败", cause)),
  );
});

export interface LunaAutoCompactionStore {
  readonly filePath: string;
  readonly getConfig: Effect.Effect<LunaAutoCompactionConfig, LunaAutoCompactionError>;
  readonly saveConfig: (
    config: LunaAutoCompactionConfig,
  ) => Effect.Effect<LunaAutoCompactionConfig, LunaAutoCompactionError>;
  readonly getRuntimeRecord: (
    threadId: ThreadId,
  ) => Effect.Effect<AutoCompactionRuntimeRecord | null>;
  readonly setRuntimeRecord: (
    threadId: ThreadId,
    record: AutoCompactionRuntimeRecord,
  ) => Effect.Effect<void>;
  readonly resetThreadFuse: (threadId: ThreadId) => Effect.Effect<boolean>;
  readonly getPublicThreadState: (
    threadId: ThreadId,
  ) => Effect.Effect<LunaAutoCompactionThreadState | null>;
}

export const makeLunaAutoCompactionStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;

  const baseDir = pathService.join(config.stateDir, "lunacode");
  const filePath = pathService.join(baseDir, "auto-compaction.json");
  const cachedConfigRef = yield* Ref.make<LunaAutoCompactionConfig | null>(null);
  const threadRecordsRef = yield* Ref.make(new Map<ThreadId, AutoCompactionRuntimeRecord>());

  const readConfigFromDisk: Effect.Effect<LunaAutoCompactionConfig, LunaAutoCompactionError> =
    Effect.gen(function* () {
      const exists = yield* fs
        .exists(filePath)
        .pipe(Effect.mapError((cause) => toStoreError("检查自动压缩配置文件失败", cause)));
      if (!exists) {
        return DEFAULT_LUNA_AUTO_COMPACTION_CONFIG;
      }
      const raw = yield* fs
        .readFileString(filePath)
        .pipe(Effect.mapError((cause) => toStoreError("读取自动压缩配置失败", cause)));
      const decoded = yield* decodeConfigJson(raw).pipe(Effect.option);
      return Option.isSome(decoded) ? decoded.value : DEFAULT_LUNA_AUTO_COMPACTION_CONFIG;
    });

  const getConfig: Effect.Effect<LunaAutoCompactionConfig, LunaAutoCompactionError> = Effect.gen(
    function* () {
      const cached = yield* Ref.get(cachedConfigRef);
      if (cached !== null) {
        return cached;
      }
      const loaded = yield* readConfigFromDisk;
      yield* Ref.set(cachedConfigRef, loaded);
      return loaded;
    },
  );

  const saveConfig: LunaAutoCompactionStore["saveConfig"] = Effect.fn(
    "LunaAutoCompactionStore.saveConfig",
  )(function* (nextConfig) {
    const validated = yield* decodeConfig(nextConfig).pipe(
      Effect.mapError((cause) => toStoreError("自动压缩参数校验失败", cause)),
    );
    const serialized = yield* encodeConfigJson(validated).pipe(
      Effect.mapError((cause) => toStoreError("序列化自动压缩配置失败", cause)),
    );
    yield* writeConfigSafely(fs, pathService, baseDir, filePath, `${serialized}\n`);
    yield* Ref.set(cachedConfigRef, validated);
    return validated;
  });

  const getRuntimeRecord: LunaAutoCompactionStore["getRuntimeRecord"] = (threadId) =>
    Ref.get(threadRecordsRef).pipe(Effect.map((map) => map.get(threadId) ?? null));

  const setRuntimeRecord: LunaAutoCompactionStore["setRuntimeRecord"] = (threadId, record) =>
    Ref.update(threadRecordsRef, (map) => {
      const next = new Map(map);
      next.set(threadId, record);
      return next;
    });

  const resetThreadFuse: LunaAutoCompactionStore["resetThreadFuse"] = (threadId) =>
    Ref.modify(threadRecordsRef, (map) => {
      const existing = map.get(threadId);
      if (!existing) return [false, map];
      const next = new Map(map);
      next.set(threadId, {
        ...existing,
        autoCompactCount: 0,
        fuseTrippedReason: null,
        fuseTrippedMessage: null,
        pendingVerification: null,
      });
      return [true, next];
    });

  const getPublicThreadState: LunaAutoCompactionStore["getPublicThreadState"] = (threadId) =>
    getRuntimeRecord(threadId).pipe(
      Effect.map((record) =>
        record === null
          ? null
          : {
              threadId,
              providerThreadId: record.providerThreadId,
              autoCompactCount: record.autoCompactCount,
              lastCompactedAt:
                record.lastCompactedAtMs !== null
                  ? DateTime.formatIso(DateTime.makeUnsafe(record.lastCompactedAtMs))
                  : null,
              lastBeforeTokens: record.lastBeforeTokens,
              lastAfterTokens: record.lastAfterTokens,
              fuseTrippedReason: record.fuseTrippedReason,
              fuseTrippedMessage: record.fuseTrippedMessage,
            },
      ),
    );

  return {
    filePath,
    getConfig,
    saveConfig,
    getRuntimeRecord,
    setRuntimeRecord,
    resetThreadFuse,
    getPublicThreadState,
  } satisfies LunaAutoCompactionStore;
});
