import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const WORKTREE_INCLUDE_FILENAME = ".t3/worktree-include";

export interface DirectoryMeasurement {
  readonly bytes: number;
  readonly entryCount: number;
  readonly truncated: boolean;
}

export interface HydrateWorktreeIncludeResult {
  readonly hydrated: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<{ readonly entry: string; readonly reason: string }>;
}

/**
 * Parses `.t3/worktree-include` lines while stripping comments and rejecting
 * unsafe absolute paths, traversal segments, `.git`, or empty entries.
 */
export function parseWorktreeIncludeEntries(content: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const normalized = line.replaceAll("\\", "/").replace(/\/+$/, "");
    if (!normalized) continue;
    if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) continue;
    const segments = normalized.split("/");
    if (segments.some((seg) => seg === "" || seg === "." || seg === ".." || seg === ".git")) {
      continue;
    }
    const safeRelative = segments.join("/");
    if (!seen.has(safeRelative)) {
      seen.add(safeRelative);
      entries.push(safeRelative);
    }
  }
  return entries;
}

function isWithinRoot(pathService: Path.Path, root: string, candidate: string): boolean {
  const relative = pathService.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !pathService.isAbsolute(relative);
}

function cowCopyCommand(platform: NodeJS.Platform, source: string, destination: string) {
  if (platform === "darwin") {
    return ChildProcess.make("cp", ["-c", "-R", source, destination], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
  }
  if (platform === "linux") {
    return ChildProcess.make("cp", ["--reflink=always", "-R", source, destination], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
  }
  return null;
}

/**
 * Hydrates optional untracked dependency/build paths declared in `.t3/worktree-include`
 * using fail-fast CoW clones (`cp -c -R` on macOS, `cp --reflink=always -R` on Linux).
 * Never falls back to a slow byte-by-byte copy.
 */
export const hydrateWorktreeIncludePaths = Effect.fn("LunaWorktreeCow.hydrate")(function* (input: {
  readonly sourceRoot: string;
  readonly worktreeRoot: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;

  const includePath = pathService.join(input.sourceRoot, WORKTREE_INCLUDE_FILENAME);
  const rawInclude = yield* fs.readFileString(includePath).pipe(Effect.orElseSucceed(() => null));
  if (rawInclude === null) {
    return { hydrated: [], skipped: [], failed: [] };
  }

  const entries = parseWorktreeIncludeEntries(rawInclude);
  if (entries.length === 0) {
    return { hydrated: [], skipped: [], failed: [] };
  }

  const realSourceRoot = yield* fs
    .realPath(input.sourceRoot)
    .pipe(Effect.orElseSucceed(() => pathService.resolve(input.sourceRoot)));
  const realWorktreeRoot = yield* fs
    .realPath(input.worktreeRoot)
    .pipe(Effect.orElseSucceed(() => pathService.resolve(input.worktreeRoot)));

  const hydrated: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ readonly entry: string; readonly reason: string }> = [];

  for (const entry of entries) {
    const sourcePath = pathService.resolve(realSourceRoot, entry);
    const destPath = pathService.resolve(realWorktreeRoot, entry);

    if (
      !isWithinRoot(pathService, realSourceRoot, sourcePath) ||
      !isWithinRoot(pathService, realWorktreeRoot, destPath)
    ) {
      skipped.push(entry);
      continue;
    }

    const existsSource = yield* fs.exists(sourcePath).pipe(Effect.orElseSucceed(() => false));
    if (!existsSource) {
      skipped.push(entry);
      continue;
    }

    const realSourceEntry = yield* fs.realPath(sourcePath).pipe(Effect.orElseSucceed(() => null));
    if (realSourceEntry === null || !isWithinRoot(pathService, realSourceRoot, realSourceEntry)) {
      skipped.push(entry);
      continue;
    }

    const existsDest = yield* fs.exists(destPath).pipe(Effect.orElseSucceed(() => false));
    if (existsDest) {
      skipped.push(entry);
      continue;
    }

    const command = cowCopyCommand(platform, realSourceEntry, destPath);
    if (command === null) {
      skipped.push(entry);
      continue;
    }

    const parentDir = pathService.dirname(destPath);
    const parentReady = yield* fs.makeDirectory(parentDir, { recursive: true }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!parentReady) {
      failed.push({ entry, reason: "could not create destination parent directory" });
      continue;
    }

    const copyOutcome = yield* spawner.exitCode(command).pipe(
      Effect.scoped,
      Effect.map((code) => ({ ok: code === 0, reason: `cp exited with code ${code}` })),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false,
          reason: error instanceof Error ? error.message : String(error),
        }),
      ),
    );

    if (copyOutcome.ok) {
      hydrated.push(entry);
    } else {
      // Remove any partial destination created before a CoW failure (e.g. EXDEV/ENOTSUP).
      yield* fs.remove(destPath, { recursive: true, force: true }).pipe(Effect.ignore);
      failed.push({ entry, reason: copyOutcome.reason });
    }
  }

  return { hydrated, skipped, failed };
});

/**
 * Bounded async directory size measurement that never follows symlinks so giant
 * `node_modules` trees cannot stall the server event loop.
 */
export const measureDirectoryBytes = Effect.fn("LunaWorktreeCow.measureDirectoryBytes")(function* (
  dirPath: string,
  options?: {
    readonly maxEntries?: number | undefined;
    readonly maxDepth?: number | undefined;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const maxEntries = options?.maxEntries ?? 25_000;
  const maxDepth = options?.maxDepth ?? 16;

  const rootExists = yield* fs.exists(dirPath).pipe(Effect.orElseSucceed(() => false));
  if (!rootExists) {
    return { bytes: 0, entryCount: 0, truncated: false };
  }

  let bytes = 0;
  let entryCount = 0;
  let truncated = false;
  const stack: Array<{ readonly path: string; readonly depth: number }> = [
    { path: dirPath, depth: 0 },
  ];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (entryCount >= maxEntries) {
      truncated = true;
      break;
    }

    const linkTarget = yield* fs.readLink(current.path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (linkTarget) {
      continue;
    }

    const info = yield* fs.stat(current.path).pipe(Effect.orElseSucceed(() => null));
    if (info === null) {
      continue;
    }

    entryCount += 1;
    if (info.type === "File") {
      bytes += Number(info.size);
      continue;
    }
    if (info.type !== "Directory") {
      continue;
    }
    if (current.depth >= maxDepth) {
      truncated = true;
      continue;
    }

    const children = yield* fs.readDirectory(current.path).pipe(Effect.orElseSucceed(() => null));
    if (children === null) {
      continue;
    }
    for (const child of children) {
      if (entryCount + stack.length >= maxEntries) {
        truncated = true;
        break;
      }
      stack.push({ path: pathService.join(current.path, child), depth: current.depth + 1 });
    }
  }

  return { bytes, entryCount, truncated };
});
