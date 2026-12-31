#!/usr/bin/env node
/**
 * XDownloader portable build
 *
 * Assembles a self-contained folder (and optional ZIP) that runs without
 * `npm install`, without a system Node.js, and without Homebrew/winget:
 *
 *   XDownloader-<version>-<target>/
 *     app/          Nitro `node-server` build (.output)
 *     runtime/      Node.js runtime for the target platform
 *     bin/          yt-dlp, ffmpeg, ffprobe (broadcast features)
 *     licenses/     license texts for the bundled binaries
 *     launcher/     startup helper (port probe, browser opener, error reporting)
 *     XDownloader.command|sh|bat
 *     README.txt
 *
 * Usage:
 *   node portable/build.mjs                     # host platform, with zip
 *   node portable/build.mjs --target linux-x64  # cross-assemble another target
 *   node portable/build.mjs --no-tools          # skip yt-dlp/ffmpeg downloads
 *   node portable/build.mjs --no-node           # skip the Node runtime
 *   node portable/build.mjs --no-zip            # leave the folder unpacked only
 *
 * Downloads are cached in portable/.cache and build output lands in
 * portable/dist. Both are gitignored.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const PORTABLE_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(PORTABLE_DIR, "..");
const CACHE_DIR = join(PORTABLE_DIR, ".cache");
const DIST_DIR = join(PORTABLE_DIR, "dist");

/** Target table: folder key -> runtime details. */
const TARGETS = {
  "darwin-arm64": {
    nodeDist: "darwin-arm64",
    ytdlp: "yt-dlp_macos",
    ffmpeg: "darwin-arm64",
    exe: "",
    launcher: "XDownloader.command",
  },
  "darwin-x64": {
    nodeDist: "darwin-x64",
    ytdlp: "yt-dlp_macos",
    ffmpeg: "darwin-x64",
    exe: "",
    launcher: "XDownloader.command",
  },
  "linux-x64": {
    nodeDist: "linux-x64",
    ytdlp: "yt-dlp_linux",
    ffmpeg: "linux-x64",
    exe: "",
    launcher: "XDownloader.sh",
  },
  "linux-arm64": {
    nodeDist: "linux-arm64",
    ytdlp: "yt-dlp_linux_aarch64",
    ffmpeg: "linux-arm64",
    exe: "",
    launcher: "XDownloader.sh",
  },
  "win32-x64": {
    nodeDist: "win-x64",
    ytdlp: "yt-dlp.exe",
    ffmpeg: "win32-x64",
    exe: ".exe",
    launcher: "XDownloader.bat",
  },
};

const HOST_TARGET = `${process.platform}-${process.arch}`;

const args = process.argv.slice(2);

function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const has = (name) => args.includes(name);

const targetKey = argValue("--target") ?? HOST_TARGET;
const target = TARGETS[targetKey];
if (!target) {
  fail(
    `지원하지 않는 target 입니다: ${targetKey}\n사용 가능: ${Object.keys(TARGETS).join(", ")}`,
  );
}

const withNode = !has("--no-node");
const withTools = !has("--no-tools");
const withZip = !has("--no-zip");
const skipBuild = has("--skip-build");
const nodeVersion = argValue("--node-version") ?? `v${process.versions.node}`;

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const version = pkg.version ?? "0.0.0";
const stageName = `XDownloader-${version}-${targetKey}`;
const stageDir = join(DIST_DIR, stageName);

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function log(message) {
  console.log(message);
}

function step(message) {
  console.log(`\n▶ ${message}`);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    stdio: "inherit",
    ...options,
  });
  if (result.error) fail(`${command} 실행 실패: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} 종료 코드 ${result.status}`);
  return result;
}

function which(command) {
  const probe = spawnSync(
    process.platform === "win32" ? "where" : "which",
    [command],
    { stdio: "ignore" },
  );
  return probe.status === 0;
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

function formatSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** Download once, then reuse the cached copy on later builds. */
async function cachedDownload(url, fileName) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const dest = join(CACHE_DIR, fileName);
  if (existsSync(dest) && statSync(dest).size > 0) return dest;

  log(`  ↓ ${url}`);
  const response = await fetch(url, {
    headers: { "user-agent": "xdownloader-portable-build" },
    redirect: "follow",
  });
  if (!response.ok || !response.body) {
    fail(`다운로드 실패 (${response.status}): ${url}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) fail(`빈 파일을 받았습니다: ${url}`);
  writeFileSync(dest, buffer);
  return dest;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function extractTarGz(archive, destDir) {
  if (!which("tar")) fail("tar 명령이 필요합니다.");
  mkdirSync(destDir, { recursive: true });
  run("tar", ["-xzf", archive, "-C", destDir]);
}

function extractZip(archive, destDir) {
  mkdirSync(destDir, { recursive: true });
  if (which("unzip")) {
    run("unzip", ["-q", "-o", archive, "-d", destDir]);
    return;
  }
  if (which("ditto")) {
    run("ditto", ["-x", "-k", archive, destDir]);
    return;
  }
  if (process.platform === "win32") {
    run("powershell", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${destDir}' -Force`,
    ]);
    return;
  }
  fail("zip 압축을 풀 도구가 없습니다 (unzip 또는 ditto 필요).");
}

/** First entry inside an extracted Node archive (node-vX-<dist>/). */
function singleDir(dir) {
  const entries = readdirSync(dir, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  );
  if (entries.length !== 1) fail(`예상과 다른 압축 구조입니다: ${dir}`);
  return join(dir, entries[0].name);
}

function copyTree(from, to) {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

async function buildApp() {
  if (skipBuild) {
    step("앱 빌드 건너뛰기 (--skip-build, 기존 .output 사용)");
    const existing = join(ROOT, ".output", "server", "index.mjs");
    if (!existsSync(existing)) {
      fail("--skip-build 을 썼지만 .output/server/index.mjs 가 없습니다.");
    }
    return;
  }
  step("앱 빌드 (Nitro node-server)");
  if (!existsSync(join(ROOT, "node_modules"))) {
    log("  node_modules가 없어 npm install을 먼저 실행합니다.");
    run("npm", ["install"], { cwd: ROOT });
  }
  run("npm", ["run", "build"], {
    cwd: ROOT,
    env: { ...process.env, XDL_NITRO_PRESET: "node-server" },
  });
  const output = join(ROOT, ".output");
  if (!existsSync(join(output, "server", "index.mjs"))) {
    fail(
      ".output/server/index.mjs 가 생성되지 않았습니다. 빌드 로그를 확인해 주세요.",
    );
  }
}

async function stageRuntime() {
  if (!withNode) {
    log("  (--no-node) 시스템 Node.js를 사용합니다.");
    return;
  }
  step(`Node.js 런타임 준비 (${nodeVersion}, ${targetKey})`);
  const base = `node-${nodeVersion}-${target.nodeDist}`;
  const isWindows = targetKey.startsWith("win32");
  const archiveName = isWindows ? `${base}.zip` : `${base}.tar.gz`;
  const url = `https://nodejs.org/dist/${nodeVersion}/${archiveName}`;
  const archive = await cachedDownload(url, archiveName);
  const unpacked = join(CACHE_DIR, "unpacked", base);
  if (!existsSync(unpacked)) {
    mkdirSync(join(CACHE_DIR, "unpacked"), { recursive: true });
    const tmp = `${unpacked}.tmp`;
    rmSync(tmp, { recursive: true, force: true });
    if (isWindows) extractZip(archive, tmp);
    else extractTarGz(archive, tmp);
    cpSync(singleDir(tmp), unpacked, {
      recursive: true,
      verbatimSymlinks: true,
    });
    rmSync(tmp, { recursive: true, force: true });
  }
  copyTree(unpacked, join(stageDir, "runtime"));
  // npm, corepack, C++ headers and docs are dead weight for the portable app;
  // the runtime only needs the node binary plus its license.
  const runtimeDir = join(stageDir, "runtime");
  const unusedEntries = [
    "include",
    "share",
    "CHANGELOG.md",
    "README.md",
    "node_modules",
    "lib/node_modules",
  ];
  if (isWindows) {
    // npm/npx shims point at the removed node_modules and would just error.
    unusedEntries.push(
      "npm",
      "npm.cmd",
      "npm.ps1",
      "npx",
      "npx.cmd",
      "npx.ps1",
      "corepack",
      "corepack.cmd",
      "corepack.ps1",
      "nodevars.bat",
      "install_tools.bat",
    );
  } else {
    unusedEntries.push("bin/npm", "bin/npx", "bin/corepack");
  }
  for (const unused of unusedEntries) {
    rmSync(join(runtimeDir, unused), { recursive: true, force: true });
  }
  const nodeBin = join(
    stageDir,
    "runtime",
    isWindows ? "node.exe" : "bin/node",
  );
  if (!existsSync(nodeBin))
    fail(`Node 실행 파일을 찾지 못했습니다: ${nodeBin}`);
  if (!isWindows) chmodSync(nodeBin, 0o755);
  log(`  ✓ runtime (${formatSize(dirSizeBytes(join(stageDir, "runtime")))})`);
}

async function stageTools() {
  const binDir = join(stageDir, "bin");
  const licenseDir = join(stageDir, "licenses");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(licenseDir, { recursive: true });
  const isWindows = targetKey.startsWith("win32");
  const ext = target.exe;

  step(`yt-dlp 준비 (${target.ytdlp})`);
  const ytdlp = await cachedDownload(
    `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${target.ytdlp}`,
    target.ytdlp,
  );
  copyFileSync(ytdlp, join(binDir, `yt-dlp${ext}`));
  if (!isWindows) chmodSync(join(binDir, `yt-dlp${ext}`), 0o755);
  log(`  ✓ bin/yt-dlp${ext} (${formatSize(statSync(ytdlp).size)})`);

  step("ffmpeg / ffprobe 준비 (정적 빌드)");
  // `releases/latest/download/<asset>` redirects without the REST API, so the
  // five matrix jobs never hit the (shared, rate-limited) GitHub API quota.
  const base =
    "https://github.com/eugeneware/ffmpeg-static/releases/latest/download";

  for (const tool of ["ffmpeg", "ffprobe"]) {
    const asset = `${tool}-${target.ffmpeg}.gz`;
    const archive = await cachedDownload(`${base}/${asset}`, asset);
    const binary = gunzipSync(readFileSync(archive));
    const out = join(binDir, `${tool}${ext}`);
    writeFileSync(out, binary);
    if (!isWindows) chmodSync(out, 0o755);
    log(`  ✓ bin/${tool}${ext} (${formatSize(binary.length)})`);
  }

  for (const name of [`${target.ffmpeg}.LICENSE`, `${target.ffmpeg}.README`]) {
    try {
      const file = await cachedDownload(`${base}/${name}`, `ffmpeg-${name}`);
      copyFileSync(file, join(licenseDir, name));
    } catch {
      log(`  (라이선스 파일 ${name} 을(를) 받지 못했습니다)`);
    }
  }

  const nodeLicense = join(stageDir, "runtime", "LICENSE");
  if (existsSync(nodeLicense)) {
    copyFileSync(nodeLicense, join(licenseDir, "node-LICENSE"));
  }
  writeFileSync(
    join(licenseDir, "yt-dlp.txt"),
    [
      "yt-dlp is released into the public domain (Unlicense).",
      "https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE",
      "",
    ].join("\n"),
  );
}

function writeLaunchers() {
  step("실행 스크립트 작성");
  const launcherDir = join(stageDir, "launcher");
  mkdirSync(launcherDir, { recursive: true });
  copyFileSync(
    join(PORTABLE_DIR, "launcher", "start.mjs"),
    join(launcherDir, "start.mjs"),
  );

  const isWindows = targetKey.startsWith("win32");
  if (isWindows) {
    // Keep the batch file tiny: start.mjs does the port probing, browser
    // opening and error reporting. The .bat only launches it with the bundled
    // runtime and keeps the window open (pause) so errors are readable.
    const bat = [
      "@echo off",
      "chcp 65001 >nul",
      "setlocal EnableExtensions",
      "title XDownloader",
      'set "DIR=%~dp0"',
      'if not exist "%DIR%runtime\\node.exe" goto missing',
      'if not exist "%DIR%app\\server\\index.mjs" goto missing',
      'set "PATH=%DIR%bin;%PATH%"',
      '"%DIR%runtime\\node.exe" "%DIR%launcher\\start.mjs"',
      'set "CODE=%ERRORLEVEL%"',
      "echo.",
      'if not "%CODE%"=="0" echo 종료 코드: %CODE%',
      "pause",
      "exit /b %CODE%",
      "",
      ":missing",
      "echo.",
      "echo XDownloader 파일을 찾지 못했습니다.",
      "echo ZIP 파일 안에서 바로 실행하지 말고, 먼저 압축을 풀어서 실행해 주세요.",
      "echo.",
      "pause",
      "exit /b 1",
      "",
    ].join("\r\n");
    writeFileSync(join(stageDir, target.launcher), bat);
    return;
  }

  const sh = `#!/bin/sh
# XDownloader portable launcher (${targetKey})
# 더블클릭하거나 터미널에서 실행하세요: ./${target.launcher}
set -u

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
cd "$DIR" || exit 1

PATH="$DIR/bin:$PATH"
export PATH

NODE="$DIR/runtime/bin/node"
if [ ! -x "$NODE" ]; then
  echo "Node 런타임을 찾을 수 없습니다: $NODE" >&2
  echo "압축을 풀 때 실행 권한이 사라졌다면 폴더에서 다음을 실행하세요:" >&2
  echo "  chmod +x runtime/bin/node bin/*" >&2
  exit 1
fi

exec "$NODE" "$DIR/launcher/start.mjs"
`;
  const launcherPath = join(stageDir, target.launcher);
  writeFileSync(launcherPath, sh);
  chmodSync(launcherPath, 0o755);
}

function writeReadme() {
  const isMac = targetKey.startsWith("darwin");
  const isWindows = targetKey.startsWith("win32");
  const runLine = isWindows
    ? `- ${target.launcher} 더블클릭`
    : isMac
      ? `- ${target.launcher} 더블클릭 (또는 터미널에서 ./${target.launcher})`
      : `- 터미널에서 ./${target.launcher} 실행`;

  const lines = [
    `XDownloader v${version} — 포터블 (${targetKey})`,
    "",
    "■ 실행 방법",
    runLine,
    "- 잠시 뒤 브라우저가 자동으로 열립니다. 안 열리면 직접 http://127.0.0.1:8080 을 여세요.",
    "- 포트 8080이 다른 프로그램에서 사용 중이면 다음 빈 포트로 자동으로 시작합니다.",
    "- 서버를 끄려면 실행한 창에서 Ctrl+C를 누르거나 창을 닫으세요.",
    "",
    "■ 이 폴더에 들어 있는 것",
    "- app/       : 빌드된 XDownloader 서버",
    "- runtime/   : 이 OS에서 바로 쓰는 Node.js 런타임 (별도 설치 불필요)",
    "- bin/       : yt-dlp, ffmpeg, ffprobe (방송 다시보기 저장/변환용)",
    "- licenses/  : 함께 배포되는 프로그램의 라이선스",
    "- LICENSE: XDownloader 라이선스 (PolyForm Noncommercial 1.0.0)",
    "               Required Notice: Copyright 2026 Techinshit (https://github.com/Techinshit)",
    "- THIRD_PARTY_NOTICES.txt: 오픈소스 패키지 고지",
    "",
    "■ 참고",
    "- npm install, Node.js 설치, Homebrew/winget 설치가 전혀 필요 없습니다.",
    "- 인터넷에 연결되어 있어야 X 게시물을 가져올 수 있습니다.",
    "- 쿠키는 브라우저 sessionStorage에만 저장되고 서버로 전송되지 않습니다.",
    "- DB는 메모리에서 동작하므로 앱을 끄면 초기화됩니다.",
    "",
    "■ 삭제 방법",
    "- 이 폴더를 통째로 지우면 끝입니다. 시스템에 남는 파일은 없습니다.",
    "- 브라우저에 저장된 쿠키/최근 링크 기록은 브라우저 사이트 데이터에서 직접 삭제하세요.",
    "  (주소: http://127.0.0.1:8080)",
  ];

  if (isMac) {
    lines.push(
      "",
      "■ macOS에서 처음 실행이 막힐 때",
      '인터넷에서 받은 파일이라 "확인되지 않은 개발자" 경고가 나올 수 있습니다.',
      "- Finder에서 파일을 마우스 오른쪽 클릭 → 열기 → 열기",
      "- 또는 터미널에서: xattr -dr com.apple.quarantine <이 폴더 경로>",
    );
  }
  if (isWindows) {
    lines.push(
      "",
      "■ Windows SmartScreen 경고가 나올 때",
      '"추가 정보" → "실행"을 누르면 실행됩니다.',
    );
  }
  lines.push("");
  writeFileSync(join(stageDir, "README.txt"), lines.join("\r\n"));
}

function zipStage() {
  step("ZIP 만들기");
  const zipName = `${stageName}.zip`;
  const zipPath = join(DIST_DIR, zipName);
  rmSync(zipPath, { force: true });
  if (which("zip")) {
    run("zip", ["-r", "-y", "-q", zipName, stageName], { cwd: DIST_DIR });
  } else if (which("ditto")) {
    run(
      "ditto",
      ["-c", "-k", "--sequesterRsrc", "--keepParent", stageName, zipName],
      {
        cwd: DIST_DIR,
      },
    );
  } else if (process.platform === "win32") {
    run("powershell", [
      "-NoProfile",
      "-Command",
      `Compress-Archive -LiteralPath '${stageDir}' -DestinationPath '${zipPath}' -Force`,
    ]);
  } else {
    fail(
      "zip 또는 ditto 명령이 필요합니다. --no-zip 으로 폴더만 만들 수 있습니다.",
    );
  }
  log(`  ✓ ${zipPath} (${formatSize(statSync(zipPath).size)})`);
  const digest = sha256(zipPath);
  writeFileSync(`${zipPath}.sha256`, `${digest}  ${zipName}\n`);
  log(`  sha256 ${digest}`);
  return zipPath;
}

async function main() {
  log(`XDownloader portable build`);
  log(
    `  target : ${targetKey}${targetKey === HOST_TARGET ? " (host)" : " (cross)"}`,
  );
  log(`  version: ${version}`);
  log(`  output : ${stageDir}`);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  await buildApp();

  step("앱 산출물 복사 (.output → app/)");
  copyTree(join(ROOT, ".output"), join(stageDir, "app"));
  log(`  ✓ app (${formatSize(dirSizeBytes(join(stageDir, "app")))})`);

  await stageRuntime();
  if (withTools) await stageTools();
  else
    log(
      "\n(--no-tools) yt-dlp/ffmpeg 없이 빌드합니다. 방송 저장 기능은 동작하지 않습니다.",
    );

  writeLaunchers();
  step("라이선스 포함");
  copyFileSync(join(ROOT, "LICENSE"), join(stageDir, "LICENSE"));
  log("  ✓ LICENSE (PolyForm Noncommercial 1.0.0)");
  copyFileSync(
    join(ROOT, "THIRD_PARTY_NOTICES.txt"),
    join(stageDir, "THIRD_PARTY_NOTICES.txt"),
  );
  log("  ✓ THIRD_PARTY_NOTICES.txt");
  writeReadme();

  const zipPath = withZip ? zipStage() : null;

  log(`\n✔ 완료: ${stageDir} (${formatSize(dirSizeBytes(stageDir))})`);
  if (zipPath) log(`  ZIP: ${zipPath}`);
  log(`\n실행 테스트:`);
  log(`  ${join(stageDir, target.launcher)}`);
}

await main();
