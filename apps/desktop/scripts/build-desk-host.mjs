import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- Swift compiler targets the actual host.
const hostPlatform = process.platform;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Defaults to host arch when --arch is omitted.
const hostArch = process.arch;
const reuseCached = process.env.LUNACODE_REUSE_DESK_HOST === "1";
const skipBuild = process.env.LUNACODE_SKIP_DESK_HOST === "1";

const { values } = NodeUtil.parseArgs({
  options: {
    output: { type: "string" },
    arch: { type: "string", default: hostArch },
  },
});

const required = values.output !== undefined;
const packageRoot = NodeURL.fileURLToPath(
  new URL("../../../native/macos-desk-host/", import.meta.url),
);
const outputDir = NodePath.resolve(
  values.output ?? NodeURL.fileURLToPath(new URL("../prod-resources/desk-host/", import.meta.url)),
);

function parseRpaths(machOPath) {
  const stdout = NodeChildProcess.execFileSync("otool", ["-l", machOPath], {
    encoding: "utf8",
  });
  const rpaths = [];
  const lines = stdout.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]?.includes("cmd LC_RPATH")) {
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j += 1) {
        const match = /^\s*path\s+(.+?)\s+\(offset\s+\d+\)/u.exec(lines[j] ?? "");
        if (match?.[1]) {
          rpaths.push(match[1]);
          break;
        }
      }
    }
  }
  return rpaths;
}

function normalizeRpaths(binaryPath) {
  const rpaths = parseRpaths(binaryPath);
  for (const rpath of rpaths) {
    if (rpath.startsWith("/Users/") || rpath.includes(".build/") || rpath.includes("Xcode.app/")) {
      NodeChildProcess.execFileSync("install_name_tool", ["-delete_rpath", rpath, binaryPath], {
        stdio: "inherit",
      });
    }
  }
  const remaining = parseRpaths(binaryPath);
  if (!remaining.includes("@loader_path")) {
    NodeChildProcess.execFileSync("install_name_tool", ["-add_rpath", "@loader_path", binaryPath], {
      stdio: "inherit",
    });
  }
}

function findWebRtcFramework() {
  const candidate = NodePath.join(
    packageRoot,
    ".build/artifacts/webrtc/WebRTC/WebRTC.xcframework/macos-x86_64_arm64/WebRTC.framework",
  );
  if (NodeFS.existsSync(candidate)) {
    return candidate;
  }
  return null;
}

function runSwiftReleaseBuild(swiftArch) {
  NodeChildProcess.execFileSync("swift", ["build", "-c", "release", "--arch", swiftArch], {
    cwd: packageRoot,
    stdio: "inherit",
  });
  const binDir = NodeChildProcess.execFileSync(
    "swift",
    ["build", "-c", "release", "--arch", swiftArch, "--show-bin-path"],
    {
      cwd: packageRoot,
      encoding: "utf8",
    },
  ).trim();
  const binaryPath = NodePath.join(binDir, "luna-desk-host");
  if (!NodeFS.existsSync(binaryPath)) {
    throw new Error(`Expected luna-desk-host binary at ${binaryPath}`);
  }
  return binaryPath;
}

if (hostPlatform !== "darwin") {
  if (required && !skipBuild) {
    throw new Error("The luna-desk-host helper can only be built on macOS.");
  }
} else if (!skipBuild) {
  const outBinary = NodePath.join(outputDir, "luna-desk-host");
  const outFramework = NodePath.join(outputDir, "WebRTC.framework");
  if (reuseCached && NodeFS.existsSync(outBinary) && NodeFS.existsSync(outFramework)) {
    console.log(`[build-desk-host] Reusing cached desk host bundle at ${outputDir}`);
  } else {
    const swiftArchs = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
      values.arch
    ];
    if (!swiftArchs) {
      throw new Error(`Unsupported macOS architecture: ${values.arch}`);
    }

    const builtSlices = swiftArchs.map((arch) => runSwiftReleaseBuild(arch));
    const frameworkSrc = findWebRtcFramework();
    if (!frameworkSrc) {
      throw new Error("WebRTC.framework artifact not found after swift build.");
    }

    NodeFS.rmSync(outputDir, { recursive: true, force: true });
    NodeFS.mkdirSync(outputDir, { recursive: true });

    if (builtSlices.length === 1) {
      NodeFS.copyFileSync(builtSlices[0], outBinary);
    } else {
      NodeChildProcess.execFileSync(
        "xcrun",
        ["lipo", "-create", ...builtSlices, "-output", outBinary],
        { stdio: "inherit" },
      );
    }
    NodeFS.chmodSync(outBinary, 0o755);

    // Preserve macOS framework symlinks (Versions/Current, Headers, Modules, WebRTC).
    NodeChildProcess.execFileSync("cp", ["-R", frameworkSrc, outFramework], {
      stdio: "inherit",
    });

    if (swiftArchs.length === 1) {
      const targetSlice = swiftArchs[0];
      const fwBinary = NodePath.join(outFramework, "Versions", "A", "WebRTC");
      const thinTmp = `${fwBinary}.thin`;
      NodeChildProcess.execFileSync(
        "xcrun",
        ["lipo", "-thin", targetSlice, fwBinary, "-output", thinTmp],
        { stdio: "inherit" },
      );
      NodeFS.renameSync(thinTmp, fwBinary);
    }

    normalizeRpaths(outBinary);
    // Refresh ad-hoc signature after install_name_tool edits so the standalone binary runs directly.
    NodeChildProcess.execFileSync("codesign", ["--force", "--sign", "-", outFramework], {
      stdio: "inherit",
    });
    NodeChildProcess.execFileSync("codesign", ["--force", "--sign", "-", outBinary], {
      stdio: "inherit",
    });
  }
}
