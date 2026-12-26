import type { EDITORS } from "@t3tools/contracts/editor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "./HostProcess.ts";
import { isCommandAvailable, resolveCommandPath, resolveCommandPaths } from "./shell.ts";

type Editor = (typeof EDITORS)[number];

type WindowsJetBrainsCandidate =
  | { readonly kind: "exe"; readonly path: string }
  | { readonly kind: "shim"; readonly path: string }
  | { readonly kind: "stale" };

function readWindowsEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value) return value;
  }
  return undefined;
}

function normalizeCandidatePath(rawPath: string): string {
  const useBackslash = rawPath.includes("\\") && !rawPath.startsWith("/");
  const unified = rawPath.replaceAll(/[\\/]+/g, "/");
  const driveMatch = /^[A-Za-z]:\//.exec(unified);
  const prefix = unified.startsWith("//")
    ? "//"
    : driveMatch
      ? driveMatch[0]
      : unified.startsWith("/")
        ? "/"
        : "";
  const rest = unified.slice(prefix.length);
  const stack: string[] = [];
  for (const segment of rest.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (stack.length > 0 && stack.at(-1) !== "..") {
        stack.pop();
      } else if (!prefix) {
        stack.push("..");
      }
    } else {
      stack.push(segment);
    }
  }
  const joined = `${prefix}${stack.join("/")}`;
  return useBackslash ? joined.replaceAll("/", "\\") : joined;
}

function joinSameDirSibling(filePath: string, siblingName: string): string | undefined {
  const lastSep = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  if (lastSep < 0) return undefined;
  return `${filePath.slice(0, lastSep + 1)}${siblingName}`;
}

/**
 * Unwraps a Windows `.cmd` / `.bat` launcher (e.g. JetBrains Toolbox shell scripts) into its
 * underlying `<command>64.exe` or `<command>.exe` target so GUI IDEs spawn detached without cmd.exe.
 */
export function extractWindowsJetBrainsShimTarget(
  scriptPath: string,
  content: string,
  command: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const targets = new Set([`${command.toLowerCase()}64.exe`, `${command.toLowerCase()}.exe`]);
  const scriptSep = scriptPath.includes("\\") ? "\\" : "/";
  const lastSep = Math.max(scriptPath.lastIndexOf("\\"), scriptPath.lastIndexOf("/"));
  const scriptDirWithSep = lastSep >= 0 ? `${scriptPath.slice(0, lastSep)}${scriptSep}` : "";
  const vars = new Map<string, string>();

  const expandBatchVars = (raw: string): string => {
    let current = raw.replaceAll(/%~dp0/gi, scriptDirWithSep);
    for (let pass = 0; pass < 2; pass += 1) {
      const next = current
        .replaceAll(/%~dp0/gi, scriptDirWithSep)
        .replaceAll(/%([^%\s]+)%/g, (full, name: string) => {
          const resolved = vars.get(name.toLowerCase()) ?? readWindowsEnv(env, name);
          return resolved ?? full;
        });
      if (next === current) break;
      current = next;
    }
    return current.replaceAll(/%~dp0/gi, scriptDirWithSep);
  };

  const tryCandidate = (raw: string): string | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const expanded = expandBatchVars(trimmed);
    if (/%[^%\s]+%/.test(expanded)) return undefined;
    if (!expanded.includes("/") && !expanded.includes("\\")) return undefined;
    const normalized = normalizeCandidatePath(expanded);
    const base = normalized.split(/[\\/]/).at(-1)?.toLowerCase();
    return base && targets.has(base) ? normalized : undefined;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("::") || /^@?rem(?:\s|$)/i.test(line)) continue;

    const setMatch = /^@?set\s+(?:"([^"=]+)=([^"]*)"|([^\s/=][^=\s]*)=(.*))$/i.exec(line);
    if (setMatch) {
      const key = (setMatch[1] ?? setMatch[3] ?? "").trim();
      const rawVal = (setMatch[2] ?? setMatch[4] ?? "").trim().replace(/^"(.*)"$/, "$1");
      if (key && !key.startsWith("/")) {
        vars.set(key.toLowerCase(), rawVal);
        const hit = tryCandidate(rawVal);
        if (hit) return hit;
      }
      continue;
    }

    for (const match of line.matchAll(/"([^"]*)"/g)) {
      const hit = tryCandidate(match[1] ?? "");
      if (hit) return hit;
    }
    for (const token of line.replaceAll(/"[^"]*"/g, " ").split(/\s+/)) {
      const hit = tryCandidate(token);
      if (hit) return hit;
    }
  }

  return undefined;
}

const resolveWindowsJetBrainsCandidate = Effect.fn("editor.resolveWindowsJetBrainsCandidate")(
  function* (
    resolvedPath: string,
    command: string,
    env: NodeJS.ProcessEnv,
  ): Effect.fn.Return<WindowsJetBrainsCandidate, never, FileSystem.FileSystem | Path.Path> {
    const lower = resolvedPath.toLowerCase();
    if (lower.endsWith(".exe") || lower.endsWith(".com")) {
      return { kind: "exe", path: resolvedPath };
    }
    if (lower.endsWith(".bat") || lower.endsWith(".cmd")) {
      for (const exeName of [`${command}64.exe`, `${command}.exe`]) {
        const sibling = joinSameDirSibling(resolvedPath, exeName);
        if (!sibling) continue;
        const siblingResolved = yield* resolveCommandPath(sibling, { env });
        if (siblingResolved !== null) {
          return { kind: "exe", path: siblingResolved };
        }
      }
      const fs = yield* FileSystem.FileSystem;
      const content = yield* fs
        .readFileString(resolvedPath)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (content !== undefined) {
        const targetExe = extractWindowsJetBrainsShimTarget(resolvedPath, content, command, env);
        if (targetExe !== undefined) {
          const targetResolved = yield* resolveCommandPath(targetExe, { env });
          if (targetResolved !== null) {
            return { kind: "exe", path: targetResolved };
          }
          return { kind: "stale" };
        }
      }
      return { kind: "shim", path: resolvedPath };
    }
    return { kind: "exe", path: resolvedPath };
  },
);

// The nearest Zed folder identifies the channel, even below a user named zedpreview.
const isPrereleaseZedPath = (filePath: string) => {
  const install = filePath
    .split(/[\\/]/)
    .slice(0, -1)
    .findLast((folder) => folder.toLowerCase().includes("zed"))
    ?.toLowerCase();
  return install !== undefined && (install.includes("nightly") || install.includes("preview"));
};

const installNames: Partial<Record<Editor["id"], ReadonlyArray<string>>> = {
  vscode: ["Visual Studio Code"],
  "vscode-insiders": ["Visual Studio Code - Insiders"],
  // `Antigravity.app` is the separate Hub, not the IDE.
  antigravity: ["Antigravity IDE"],
  idea: ["IntelliJ IDEA", "IntelliJ IDEA CE", "IntelliJ IDEA Ultimate"],
  pycharm: ["PyCharm", "PyCharm CE"],
  rider: ["Rider", "JetBrains Rider"],
  zed: ["Zed", "Zed Preview", "Zed Nightly", "Zed Dev"],
};

// Prefix-only matches could select Insiders when resolving stable VS Code.
const isVersionedBundle = (entry: string, name: string) => {
  if (!entry.startsWith(`${name} `) || !entry.endsWith(".app")) return false;
  return /^\d[\d.]*$/.test(entry.slice(name.length + 1, -".app".length));
};

// OpenZFS's event daemon is also named zed, and the Cursor Agent CLI installs a cursor script
// that fails without an IDE behind it; both reject `--version` instead of starting.
const isEditorCommand = Effect.fn("editor.isEditorCommand")(
  function* (command: string, isZed: boolean) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, ["--version"], {
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    // Drain stdout so the probe sees a prefix split across writes, but keep only that prefix.
    const [prefix, exitCode] = yield* Effect.all(
      [
        handle.stdout.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (head, text) => (head + text).slice(0, "Zed".length),
          ),
        ),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return exitCode === 0 && (!isZed || prefix === "Zed");
  },
  Effect.scoped,
  // A slow first start after an update must not hide a working Cursor.
  (probe, _command, isZed) =>
    Effect.timeoutOrElse(probe, { duration: "2 seconds", orElse: () => Effect.succeed(!isZed) }),
  Effect.catchCause(() => Effect.succeed(false)),
);

// The IDE launcher's `bin` sits beside or in `resources/app`; only Kiro's router needs `ide`.
const isIdeLauncher = Effect.fn("editor.isIdeLauncher")(function* (command: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fs.realPath(command).pipe(Effect.orElseSucceed(() => command));
  const install = path.dirname(path.dirname(real));
  if (/[\\/]resources[\\/]app$/i.test(install)) return true;
  return yield* fs
    .exists(path.join(install, "resources", "app"))
    .pipe(Effect.orElseSucceed(() => false));
});

// IDE installers put bin (idea.bat beside idea64.exe) on PATH. Launched detached, each piped
// line of the .bat opens its own console window, so start the executable instead.
const resolveJetBrainsWindowsLauncher = Effect.fn("editor.resolveJetBrainsWindowsLauncher")(
  function* (command: string, env: NodeJS.ProcessEnv) {
    const resolved = yield* resolveCommandPath(command, { env });
    if (resolved === null) return null;
    if (!/\.(bat|cmd)$/i.test(resolved)) return command;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const name of [`${command}64.exe`, `${command}.exe`]) {
      const executable = path.join(path.dirname(resolved), name);
      if (yield* fs.exists(executable).pipe(Effect.orElseSucceed(() => false))) return executable;
    }
    return command;
  },
);

export const resolveEditorCommand = Effect.fn("editor.resolveEditorCommand")(function* (
  editor: Editor,
  env: NodeJS.ProcessEnv,
) {
  if (editor.commands === null) return Option.none();
  const baseArgs = "baseArgs" in editor ? editor.baseArgs : [];
  const platform = yield* HostProcess.Platform;
  const command = editor.commands[0];
  const jetbrains = editor.launchStyle === "line-column";
  // Prefer Zed's macOS bundle because OpenZFS also installs a zed executable.
  const preferBundle = platform === "darwin" && editor.id === "zed";
  const preferZeditor = platform === "linux" && editor.id === "zed";
  const probeCursor = editor.id === "cursor" && platform !== "win32";
  const preferWindowsJetBrainsExe = platform === "win32" && jetbrains;
  // Under WSL the Windows launcher downloads Cursor Server before it answers `--version`, and a
  // killed probe leaves the archive behind. A launcher in the IDE's install layout is not run.
  const isWsl =
    platform === "linux" && (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined);
  if (platform === "win32" && editor.id === "zed") {
    const isStable = (resolved: string) => !isPrereleaseZedPath(resolved);
    let firstCommand: string | undefined;
    for (const command of editor.commands) {
      const matches = yield* resolveCommandPaths(command, { env, until: isStable });
      const stable = matches.find(isStable);
      // Bypass PATH only when stable is behind a prerelease install.
      if (stable !== undefined) {
        const isFirst = firstCommand === undefined && stable === matches[0];
        return Option.some({ command: isFirst ? command : stable, baseArgs });
      }
      if (firstCommand === undefined && matches.length > 0) firstCommand = command;
    }
    if (firstCommand !== undefined) return Option.some({ command: firstCommand, baseArgs });
  } else if (!preferBundle && !preferZeditor && !probeCursor && !preferWindowsJetBrainsExe) {
    for (const command of editor.commands) {
      // Launch the uncached match that was classified, so a newer PATH entry cannot swap it.
      if (editor.id === "kiro") {
        const [match] = yield* resolveCommandPaths(command, { env, until: () => true });
        if (match === undefined) continue;
        const resolved = (yield* Path.Path).resolve(match);
        const ide = yield* isIdeLauncher(resolved);
        return Option.some({ command: resolved, baseArgs: ide ? [] : baseArgs });
      }
      if (platform === "win32" && editor.launchStyle === "line-column") {
        const launcher = yield* resolveJetBrainsWindowsLauncher(command, env);
        if (launcher !== null) return Option.some({ command: launcher, baseArgs });
        continue;
      }
      if (yield* isCommandAvailable(command, { env })) return Option.some({ command, baseArgs });
    }
  }

  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const home = env.HOME;
  const names = installNames[editor.id] ?? [editor.label];

  if (preferWindowsJetBrainsExe) {
    let fallbackShim: string | undefined;
    for (const cmdName of new Set([`${command}64`, ...editor.commands])) {
      const matches = yield* resolveCommandPaths(cmdName, { env, until: () => false });
      for (const match of matches) {
        const outcome = yield* resolveWindowsJetBrainsCandidate(match, command, env);
        if (outcome.kind === "exe") {
          return Option.some({ command: outcome.path, baseArgs });
        }
        if (outcome.kind === "shim" && fallbackShim === undefined) {
          fallbackShim = outcome.path;
        }
      }
    }

    const localAppData = readWindowsEnv(env, "LOCALAPPDATA");
    const roots = [
      ...(localAppData ? [path.join(localAppData, "Programs")] : []),
      ...[
        readWindowsEnv(env, "ProgramFiles"),
        readWindowsEnv(env, "ProgramFiles(x86)"),
        readWindowsEnv(env, "ProgramW6432"),
      ].filter((root): root is string => !!root),
    ];
    for (const directory of roots.flatMap((root) => [root, path.join(root, "JetBrains")])) {
      const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries) {
        const entryLower = entry.toLowerCase();
        if (
          names.some((name) => {
            const nameLower = name.toLowerCase();
            return entryLower === nameLower || entryLower.startsWith(`${nameLower} `);
          })
        ) {
          for (const exeName of [`${command}64.exe`, `${command}.exe`]) {
            const resolved = yield* resolveCommandPath(
              path.join(directory, entry, "bin", exeName),
              { env },
            );
            if (resolved !== null) {
              return Option.some({ command: resolved, baseArgs });
            }
          }
        }
      }
    }

    if (localAppData) {
      const toolboxDir = path.join(localAppData, "JetBrains/Toolbox/scripts");
      const toolboxCandidates = [path.join(toolboxDir, `${command}.cmd`)];
      const entries = yield* fs.readDirectory(toolboxDir).pipe(Effect.orElseSucceed(() => []));
      const commandLower = command.toLowerCase();
      toolboxCandidates.push(
        ...entries
          .filter((entry) => {
            const lower = entry.toLowerCase();
            return (
              lower.startsWith(commandLower) &&
              lower.endsWith(".cmd") &&
              /^\d+$/.test(lower.slice(commandLower.length, lower.length - ".cmd".length))
            );
          })
          .sort((a, b) => a.length - b.length || a.localeCompare(b))
          .map((entry) => path.join(toolboxDir, entry)),
      );
      for (const candidate of toolboxCandidates) {
        const resolved = yield* resolveCommandPath(candidate, { env });
        if (resolved === null) continue;
        const outcome = yield* resolveWindowsJetBrainsCandidate(resolved, command, env);
        if (outcome.kind === "exe") {
          return Option.some({ command: outcome.path, baseArgs });
        }
        if (outcome.kind === "shim" && fallbackShim === undefined) {
          fallbackShim = outcome.path;
        }
      }
    }

    return fallbackShim === undefined
      ? Option.none()
      : Option.some({ command: fallbackShim, baseArgs });
  }

  const candidates: string[] = probeCursor ? [...editor.commands] : [];
  let toolbox: { dir: string; suffix: string } | undefined;

  if (platform === "darwin") {
    const roots = [...(home ? [path.join(home, "Applications")] : []), "/Applications"];
    for (const root of roots) {
      // JetBrains Toolbox appends versions to bundle names; accept exact and versioned names.
      const entries = yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
      const bundles = new Set(names.map((name) => `${name}.app`));
      for (const entry of entries) {
        if (names.some((name) => entry === `${name}.app` || isVersionedBundle(entry, name))) {
          bundles.add(entry);
        }
      }
      for (const bundle of bundles) {
        const contents = path.join(root, bundle, "Contents");
        candidates.push(
          ...(jetbrains || editor.id === "zed"
            ? [path.join(contents, "MacOS", editor.id === "zed" ? "cli" : command)]
            : [
                path.join(contents, "Resources/app/bin", command),
                path.join(contents, "Resources/app/bin/code"),
              ]),
        );
      }
    }
    if (editor.id === "zed") {
      // Channel before folder: a user-folder Preview must not shadow a system-wide stable Zed.
      const channel = (cli: string) => {
        const bundle = path.basename(path.dirname(path.dirname(path.dirname(cli))));
        return names.findIndex(
          (name) => bundle === `${name}.app` || isVersionedBundle(bundle, name),
        );
      };
      candidates.sort((a, b) => channel(a) - channel(b));
    }
    if (home && jetbrains) {
      toolbox = {
        dir: path.join(home, "Library/Application Support/JetBrains/Toolbox/scripts"),
        suffix: "",
      };
      candidates.push(path.join(toolbox.dir, command));
    }
  } else if (platform === "win32") {
    const roots = [
      ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, "Programs")] : []),
      ...[env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter(
        (root): root is string => !!root,
      ),
    ];
    if (jetbrains) {
      if (env.LOCALAPPDATA) {
        toolbox = { dir: path.join(env.LOCALAPPDATA, "JetBrains/Toolbox/scripts"), suffix: ".cmd" };
        candidates.push(path.join(toolbox.dir, `${command}.cmd`));
      }
      for (const directory of roots.flatMap((root) => [root, path.join(root, "JetBrains")])) {
        const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
        for (const entry of entries) {
          if (names.some((name) => entry === name || entry.startsWith(`${name} `))) {
            candidates.push(path.join(directory, entry, "bin", `${command}64.exe`));
            candidates.push(path.join(directory, entry, "bin", `${command}.exe`));
          }
        }
      }
    } else {
      const name =
        editor.id === "vscode"
          ? "Microsoft VS Code"
          : editor.id === "vscode-insiders"
            ? "Microsoft VS Code Insiders"
            : editor.label;
      for (const root of roots) {
        candidates.push(
          path.join(root, name, "resources/app/bin", `${command}.cmd`),
          path.join(root, name, "resources/app/bin/code.cmd"),
          path.join(root, name, "bin", `${command}.cmd`),
          path.join(root, name, "bin/code.cmd"),
        );
        if (editor.id === "zed") {
          candidates.push(
            path.join(root, name, "bin", "zed.exe"),
            path.join(root, name, "zed.exe"),
          );
        }
      }
    }
  } else if (platform === "linux") {
    const dirs = [
      ...(home ? [path.join(home, ".local/bin")] : []),
      "/usr/local/bin",
      "/usr/bin",
      "/snap/bin",
    ];
    const dataHome = env.XDG_DATA_HOME || (home ? path.join(home, ".local/share") : undefined);
    if (jetbrains && dataHome) {
      toolbox = { dir: path.join(dataHome, "JetBrains/Toolbox/scripts"), suffix: "" };
      dirs.push(toolbox.dir);
    }
    if (preferZeditor) {
      // Linux packages use zeditor because OpenZFS owns the zed command.
      for (const name of ["zeditor", "zed"]) {
        candidates.push(name, ...dirs.map((dir) => path.join(dir, name)));
      }
    } else {
      for (const dir of dirs) {
        for (const name of editor.commands) candidates.push(path.join(dir, name));
      }
    }
  }

  if (preferBundle) candidates.push(...editor.commands);
  if (toolbox) {
    // Toolbox names a launch script `idea1`, `idea2`, ... while `idea` is taken, and keeps that
    // name after the other install is removed. Try these only after every canonical candidate.
    const { dir, suffix } = toolbox;
    const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
    candidates.push(
      ...entries
        .filter(
          (entry) =>
            entry.startsWith(command) &&
            entry.endsWith(suffix) &&
            /^\d+$/.test(entry.slice(command.length, entry.length - suffix.length)),
        )
        .sort((a, b) => a.length - b.length || a.localeCompare(b))
        .map((entry) => path.join(dir, entry)),
    );
  }
  // Older Linux distributions and some setups expose only the `bin/idea.sh`-style shell launcher.
  if (platform === "linux" && jetbrains) candidates.push(`${command}.sh`);
  const probeZed = editor.id === "zed" && platform !== "win32";
  const rejected = new Set<string>();
  for (const candidate of candidates) {
    // An earlier PATH entry can hold OpenZFS zed or the Cursor Agent CLI's cursor script.
    const matches =
      (probeZed || probeCursor) && candidate === command
        ? yield* resolveCommandPaths(candidate, { env, until: () => false })
        : [yield* resolveCommandPath(candidate, { env })];
    for (const resolved of matches) {
      if (resolved === null || rejected.has(resolved)) continue;
      const probed = probeCursor || (probeZed && path.basename(candidate) === "zed");
      const accepted =
        !probed ||
        (probeCursor && isWsl && (yield* isIdeLauncher(resolved))) ||
        (yield* isEditorCommand(resolved, probeZed));
      if (!accepted) {
        rejected.add(resolved);
        continue;
      }
      return Option.some({
        command: resolved === matches[0] ? candidate : resolved,
        baseArgs:
          editor.id === "kiro" && (platform !== "linux" || (yield* isIdeLauncher(resolved)))
            ? []
            : baseArgs,
      });
    }
  }
  return Option.none();
});
