import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const reuseCached = process.env.LUNACODE_REUSE_DESK_HOST === "1";
const skipBuild = process.env.LUNACODE_SKIP_DESK_HOST === "1";

const { values } = NodeUtil.parseArgs({
  options: {
    output: { type: "string" },
    arch: { type: "string", default: "x64" },
  },
});

const packageRoot = NodeURL.fileURLToPath(
  new URL("../../../native/windows-desk-helper/", import.meta.url),
);
const outputDir = NodePath.resolve(
  values.output ?? NodeURL.fileURLToPath(new URL("../prod-resources/desk-host/", import.meta.url)),
);

const goArch = { x64: "amd64", arm64: "arm64" }[values.arch];
if (!goArch) {
  throw new Error(`Unsupported Windows helper architecture: ${values.arch}`);
}

if (!skipBuild) {
  const outBinary = NodePath.join(outputDir, "luna-desk-win-helper.exe");
  if (reuseCached && NodeFS.existsSync(outBinary)) {
    console.log(`[build-win-desk-helper] Reusing cached helper at ${outBinary}`);
  } else {
    NodeFS.mkdirSync(outputDir, { recursive: true });
    NodeChildProcess.execFileSync(
      "go",
      ["build", "-ldflags=-s -w -H=windowsgui", "-o", outBinary, "."],
      {
        cwd: packageRoot,
        stdio: "inherit",
        env: {
          ...process.env,
          CGO_ENABLED: "0",
          GOOS: "windows",
          GOARCH: goArch,
        },
      },
    );
    if (!NodeFS.existsSync(outBinary)) {
      throw new Error(`Expected luna-desk-win-helper.exe at ${outBinary}`);
    }
    console.log(`[build-win-desk-helper] Built ${outBinary} (windows/${goArch})`);
  }
}
