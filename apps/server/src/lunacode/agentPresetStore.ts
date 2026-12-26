import {
  type LunaAgentPreset,
  type LunaAgentPresetDeleteResult,
  LunaAgentPresetId,
  type LunaAgentPresetListResult,
  type LunaAgentPresetSaveResult,
  type LunaAgentPresetUpsertInput,
  LunaAgentStoreError,
  LunaSquad,
  type LunaSquadDeleteResult,
  type LunaSquadListResult,
  type LunaSquadSaveResult,
  type LunaSquadUpsertInput,
} from "@t3tools/contracts/lunaAgents";
import {
  parseLunaAgentMarkdown,
  serializeLunaAgentMarkdown,
} from "@t3tools/shared/lunaAgentMarkdown";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const VALID_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SquadJson = fromJsonStringPretty(LunaSquad);
const decodeSquadJson = Schema.decodeEffect(SquadJson);
const encodeSquadJson = Schema.encodeEffect(SquadJson);

function toStoreError(message: string, cause?: unknown): LunaAgentStoreError {
  const detail = cause instanceof Error && cause.message ? `: ${cause.message}` : "";
  return new LunaAgentStoreError({ message: `${message}${detail}` });
}

function assertValidId(id: string): Effect.Effect<LunaAgentPresetId, LunaAgentStoreError> {
  if (!VALID_ID_PATTERN.test(id) || id === "." || id === ".." || id.includes("..")) {
    return Effect.fail(
      new LunaAgentStoreError({
        message: "ID 必须以字母或数字开头，仅允许字母、数字、点、下划线和连字符。",
      }),
    );
  }
  return Effect.succeed(LunaAgentPresetId.make(id));
}

function resolveContainedFilePath(
  pathService: Path.Path,
  directory: string,
  fileName: string,
): Effect.Effect<string, LunaAgentStoreError> {
  const resolvedDir = pathService.resolve(directory);
  const resolvedFile = pathService.resolve(resolvedDir, fileName);
  const prefix = resolvedDir.endsWith(pathService.sep)
    ? resolvedDir
    : `${resolvedDir}${pathService.sep}`;
  if (!resolvedFile.startsWith(prefix)) {
    return Effect.fail(new LunaAgentStoreError({ message: "非法的预设文件路径。" }));
  }
  return Effect.succeed(resolvedFile);
}

const writeTextSafely = Effect.fn("LunaAgentStore.writeTextSafely")(function* (
  fs: FileSystem.FileSystem,
  pathService: Path.Path,
  directory: string,
  targetPath: string,
  content: string,
) {
  yield* fs
    .makeDirectory(directory, { recursive: true })
    .pipe(Effect.mapError((cause) => toStoreError("创建存储目录失败", cause)));
  const nowMs = yield* Clock.currentTimeMillis;
  const suffix = (yield* Random.nextIntBetween(0, 0xffffff)).toString(16);
  const tempPath = pathService.join(directory, `.tmp-${nowMs}-${suffix}`);
  yield* fs
    .writeFileString(tempPath, content)
    .pipe(Effect.mapError((cause) => toStoreError("写入临时文件失败", cause)));
  yield* fs.rename(tempPath, targetPath).pipe(
    Effect.catch(() =>
      fs
        .remove(tempPath, { force: true })
        .pipe(Effect.ignore, Effect.andThen(fs.writeFileString(targetPath, content))),
    ),
    Effect.mapError((cause) => toStoreError("保存预设文件失败", cause)),
  );
});

export interface LunaAgentStore {
  readonly agentsDir: string;
  readonly squadsDir: string;
  readonly listAgents: Effect.Effect<LunaAgentPresetListResult, LunaAgentStoreError>;
  readonly getAgent: (id: string) => Effect.Effect<LunaAgentPreset | null, LunaAgentStoreError>;
  readonly saveAgent: (
    input: LunaAgentPresetUpsertInput,
  ) => Effect.Effect<LunaAgentPresetSaveResult, LunaAgentStoreError>;
  readonly deleteAgent: (
    id: string,
  ) => Effect.Effect<LunaAgentPresetDeleteResult, LunaAgentStoreError>;
  readonly listSquads: Effect.Effect<LunaSquadListResult, LunaAgentStoreError>;
  readonly saveSquad: (
    input: LunaSquadUpsertInput,
  ) => Effect.Effect<LunaSquadSaveResult, LunaAgentStoreError>;
  readonly deleteSquad: (id: string) => Effect.Effect<LunaSquadDeleteResult, LunaAgentStoreError>;
}

export const makeLunaAgentStore = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;

  const baseDir = pathService.join(config.stateDir, "lunacode");
  const agentsDir = pathService.join(baseDir, "agents");
  const squadsDir = pathService.join(baseDir, "squads");

  const readAgentFile = Effect.fn("LunaAgentStore.readAgentFile")(function* (
    filePath: string,
    fallbackId: string,
  ): Effect.fn.Return<LunaAgentPreset | null, LunaAgentStoreError> {
    const raw = yield* fs
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => toStoreError(`读取智能体文件 ${fallbackId} 失败`, cause)));
    const info = yield* fs.stat(filePath).pipe(Effect.orElseSucceed(() => null));
    const mtime = info ? Option.getOrUndefined(info.mtime) : undefined;
    const parsed = parseLunaAgentMarkdown(raw, { fallbackId });
    return {
      ...parsed,
      updatedAt: mtime ? mtime.toISOString() : "1970-01-01T00:00:00.000Z",
      filePath,
    };
  });

  const listAgents: LunaAgentStore["listAgents"] = Effect.gen(function* () {
    const exists = yield* fs.exists(agentsDir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return { directory: agentsDir, agents: [] };
    }
    const entries = yield* fs
      .readDirectory(agentsDir)
      .pipe(Effect.mapError((cause) => toStoreError("读取智能体目录失败", cause)));
    const mdFiles = entries
      .filter((name) => name.endsWith(".md") && !name.startsWith("."))
      .toSorted();

    const agents: Array<LunaAgentPreset> = [];
    for (const fileName of mdFiles) {
      const filePath = yield* resolveContainedFilePath(pathService, agentsDir, fileName);
      const fallbackId = fileName.slice(0, -3);
      const loaded = yield* readAgentFile(filePath, fallbackId).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Skipped invalid Luna agent markdown file").pipe(
            Effect.annotateLogs({ fileName, error: error.message }),
            Effect.as(null),
          ),
        ),
      );
      if (loaded !== null) {
        agents.push(loaded);
      }
    }
    return { directory: agentsDir, agents };
  });

  const getAgent: LunaAgentStore["getAgent"] = Effect.fn("LunaAgentStore.getAgent")(function* (
    rawId: string,
  ) {
    const id = yield* assertValidId(rawId);
    const filePath = yield* resolveContainedFilePath(pathService, agentsDir, `${id}.md`);
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return null;
    return yield* readAgentFile(filePath, id);
  });

  const saveAgent: LunaAgentStore["saveAgent"] = Effect.fn("LunaAgentStore.saveAgent")(function* (
    input: LunaAgentPresetUpsertInput,
  ) {
    const id = yield* assertValidId(input.id);
    const normalized: LunaAgentPresetUpsertInput = { ...input, id };
    const filePath = yield* resolveContainedFilePath(pathService, agentsDir, `${id}.md`);
    const markdown = serializeLunaAgentMarkdown(normalized);
    yield* writeTextSafely(fs, pathService, agentsDir, filePath, markdown);
    const saved = yield* readAgentFile(filePath, id);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return {
      agent: saved ?? {
        ...normalized,
        updatedAt: nowIso,
        filePath,
      },
    };
  });

  const deleteAgent: LunaAgentStore["deleteAgent"] = Effect.fn("LunaAgentStore.deleteAgent")(
    function* (rawId: string) {
      const id = yield* assertValidId(rawId);
      const filePath = yield* resolveContainedFilePath(pathService, agentsDir, `${id}.md`);
      const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return { deleted: false };
      yield* fs
        .remove(filePath, { force: true })
        .pipe(Effect.mapError((cause) => toStoreError(`删除智能体 ${id} 失败`, cause)));
      return { deleted: true };
    },
  );

  const listSquads: LunaAgentStore["listSquads"] = Effect.gen(function* () {
    const exists = yield* fs.exists(squadsDir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return { directory: squadsDir, squads: [] };
    }
    const entries = yield* fs
      .readDirectory(squadsDir)
      .pipe(Effect.mapError((cause) => toStoreError("读取团队目录失败", cause)));
    const jsonFiles = entries
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .toSorted();

    const squads: Array<LunaSquad> = [];
    for (const fileName of jsonFiles) {
      const filePath = yield* resolveContainedFilePath(pathService, squadsDir, fileName);
      const loaded = yield* fs.readFileString(filePath).pipe(
        Effect.flatMap((raw) => decodeSquadJson(raw)),
        Effect.catch((cause) =>
          Effect.logWarning("Skipped invalid Luna squad json file").pipe(
            Effect.annotateLogs({ fileName, cause: String(cause) }),
            Effect.as(null),
          ),
        ),
      );
      if (loaded !== null) {
        squads.push(loaded);
      }
    }
    return { directory: squadsDir, squads };
  });

  const saveSquad: LunaAgentStore["saveSquad"] = Effect.fn("LunaAgentStore.saveSquad")(function* (
    input: LunaSquadUpsertInput,
  ) {
    const id = yield* assertValidId(input.id);
    const filePath = yield* resolveContainedFilePath(pathService, squadsDir, `${id}.json`);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const squad: LunaSquad = {
      ...input,
      id,
      updatedAt: nowIso,
    };
    const json = yield* encodeSquadJson(squad).pipe(
      Effect.mapError((cause) => toStoreError("序列化团队配置失败", cause)),
    );
    yield* writeTextSafely(fs, pathService, squadsDir, filePath, `${json}\n`);
    return { squad };
  });

  const deleteSquad: LunaAgentStore["deleteSquad"] = Effect.fn("LunaAgentStore.deleteSquad")(
    function* (rawId: string) {
      const id = yield* assertValidId(rawId);
      const filePath = yield* resolveContainedFilePath(pathService, squadsDir, `${id}.json`);
      const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return { deleted: false };
      yield* fs
        .remove(filePath, { force: true })
        .pipe(Effect.mapError((cause) => toStoreError(`删除团队 ${id} 失败`, cause)));
      return { deleted: true };
    },
  );

  return {
    agentsDir,
    squadsDir,
    listAgents,
    getAgent,
    saveAgent,
    deleteAgent,
    listSquads,
    saveSquad,
    deleteSquad,
  } satisfies LunaAgentStore;
});
