#!/usr/bin/env node
/**
 * One-click launcher for local use.
 *
 * Called by start-windows.bat / start-mac.command / start-linux.sh (and
 * `npm start`). It installs dependencies on the first run, starts the Vite dev
 * server through the same scripts as `npm run dev`, waits until the app answers,
 * then opens the default browser. Re-running it while the app is already up
 * only opens the browser.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { connect, createServer } from "node:net";
import { constants as osConstants } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** The workspace root (this file lives in `<root>/scripts/`). */
function projectRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

/** Whether `moduleUrl` is the script node was asked to run (symlink-safe). */
function isMainModule(moduleUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}

export const APP_PORT = 8080;
export const APP_URL = `http://127.0.0.1:${APP_PORT}/`;
export const MIN_NODE_MAJOR = 22;
export const READY_TIMEOUT_MS = 180_000;

export function parseLauncherArgs(argv, env = {}) {
  let noOpen = env.XDL_NO_OPEN === "1" || env.XDL_NO_OPEN === "true";
  let yes = env.XDL_YES === "1" || env.XDL_YES === "true";
  let noUpdate = env.XDL_NO_UPDATE === "1" || env.XDL_NO_UPDATE === "true";
  let help = false;
  for (const arg of argv) {
    if (arg === "--no-open") noOpen = true;
    else if (arg === "--yes" || arg === "-y") yes = true;
    else if (arg === "--no-update") noUpdate = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else
      return { noOpen, yes, noUpdate, help, error: `알 수 없는 옵션: ${arg}` };
  }
  return { noOpen, yes, noUpdate, help, error: null };
}

function helpText() {
  return [
    "사용법: node scripts/launch.mjs [옵션]",
    "  --yes, -y     패키지 설치·새 버전 업데이트 동의를 묻지 않고 자동으로 진행합니다.",
    "  --no-update   새 버전 확인과 업데이트를 건너뜁니다.",
    "  --no-open     브라우저를 자동으로 열지 않습니다.",
    "  --help        이 도움말을 보여줍니다.",
  ].join("\n");
}

export function parseYesNo(answer) {
  const normalized = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (["", "y", "yes", "네", "예", "ㅇ"].includes(normalized)) return true;
  if (["n", "no", "아니오", "아니요"].includes(normalized)) return false;
  return null;
}

/** Ask a yes/no question in an interactive terminal. Enter means yes. */
export async function askConsent(
  question,
  { yes = false, input = process.stdin, output = process.stdout } = {},
) {
  if (yes) return true;
  if (!input.isTTY) return false;
  // The TTY line discipline handles echo/backspace; we only need line events.
  const rl = createInterface({ input, output, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  try {
    for (;;) {
      output.write(`${question} [Y/n] `);
      const { value, done } = await lines.next();
      if (done) return false;
      const decision = parseYesNo(value);
      if (decision !== null) return decision;
      output.write("y 또는 n을 입력해 주세요.\n");
    }
  } finally {
    rl.close();
  }
}

export function nodeMajor(version = process.versions.node) {
  const major = Number.parseInt(String(version).split(".")[0] ?? "", 10);
  return Number.isFinite(major) ? major : 0;
}

export function isNodeSupported(version = process.versions.node) {
  return nodeMajor(version) >= MIN_NODE_MAJOR;
}

export function parseSemver(version) {
  const match =
    /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      String(version ?? "").trim(),
    );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

export function compareSemver(a, b) {
  const left = typeof a === "string" ? parseSemver(a) : a;
  const right = typeof b === "string" ? parseSemver(b) : b;
  if (!left || !right) return 0;
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;
  const length = Math.max(lp.length, rp.length);
  for (let index = 0; index < length; index += 1) {
    const l = lp[index];
    const r = rp[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const lNumeric = /^\d+$/.test(l);
    const rNumeric = /^\d+$/.test(r);
    if (lNumeric && rNumeric) return Number(l) > Number(r) ? 1 : -1;
    if (lNumeric) return -1;
    if (rNumeric) return 1;
    return l > r ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate, current) {
  const next = parseSemver(candidate);
  const installed = parseSemver(current);
  if (!next || !installed) return false;
  return compareSemver(next, installed) > 0;
}

/** Highest vX.Y.Z tag from `git ls-remote --tags --refs origin` output. */
export function latestVersionFromTags(output) {
  let best = null;
  let bestParsed = null;
  for (const rawLine of String(output ?? "").split(/\r?\n/)) {
    const ref = rawLine.trim().split(/\s+/).pop() ?? "";
    const match =
      /^refs\/tags\/(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(
        ref,
      );
    if (!match) continue;
    const version = match[1].replace(/^v/, "");
    const parsed = parseSemver(version);
    if (!parsed) continue;
    if (!bestParsed || compareSemver(parsed, bestParsed) > 0) {
      best = version;
      bestParsed = parsed;
    }
  }
  return best;
}

export function readPackageVersion(root) {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return typeof pkg?.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

/**
 * Prefer the npm CLI shipped next to the current node binary so a launcher that
 * found Node outside PATH still has npm. Falls back to npm on PATH.
 */
export function resolveNpmTool(execPath, platform) {
  const binDir = dirname(execPath);
  const candidates =
    platform === "win32"
      ? [join(binDir, "node_modules", "npm", "bin", "npm-cli.js")]
      : [
          join(binDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
          join(
            binDir,
            "..",
            "libexec",
            "lib",
            "node_modules",
            "npm",
            "bin",
            "npm-cli.js",
          ),
        ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: execPath, args: [candidate], shell: false };
    }
  }
  return platform === "win32"
    ? { command: "npm.cmd", args: [], shell: true }
    : { command: "npm", args: [], shell: false };
}

export function depsInstalled(root) {
  return (
    existsSync(join(root, "node_modules", "vite", "bin", "vite.js")) &&
    existsSync(join(root, "node_modules", ".package-lock.json"))
  );
}

export function findExecutable(
  name,
  platform = process.platform,
  env = process.env,
) {
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  // Only fall back to well-known system directories when using the real
  // process environment; callers passing a custom env get an isolated lookup.
  const realEnv = env === process.env;
  if (platform === "darwin") {
    if (realEnv) dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  } else if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA ?? env.LocalAppData;
    if (localAppData)
      dirs.push(join(localAppData, "Microsoft", "WinGet", "Links"));
  } else if (realEnv) {
    dirs.push("/usr/local/bin", "/usr/bin", "/bin");
  }

  const extensions =
    platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
      : [""];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = join(
        dir,
        platform === "win32" ? `${name}${ext}` : name,
      );
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function openBrowser(
  url,
  platform = process.platform,
  env = process.env,
) {
  let command;
  let args;
  if (platform === "darwin") {
    command = "open";
    args = [url];
  } else if (platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    const opener = findExecutable("xdg-open", platform, env);
    if (opener) {
      command = opener;
      args = [url];
    } else {
      const gio = findExecutable("gio", platform, env);
      if (!gio) return false;
      command = gio;
      args = ["open", url];
    }
  }

  try {
    const child = spawn(command, args, {
      stdio: "ignore",
      detached: platform !== "win32",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function isAppRunning(url = APP_URL) {
  try {
    const response = await fetch(new URL("/api/broadcast", url), {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return false;
    const data = await response.json();
    return Array.isArray(data?.jobs);
  } catch {
    return false;
  }
}

export function canListenOnPort(port, host = "0.0.0.0") {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

export function isPortReachable(port, host = "127.0.0.1", timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/**
 * A bind test alone is not enough on macOS: with SO_REUSEADDR, binding
 * 0.0.0.0:8080 can succeed while another server already listens on
 * 127.0.0.1:8080. Probe the loopback addresses as well.
 */
export async function isPortFree(port, host = "0.0.0.0") {
  if (await isPortReachable(port, "127.0.0.1")) return false;
  if (await isPortReachable(port, "::1")) return false;
  return canListenOnPort(port, host);
}

export async function waitForApp(
  url = APP_URL,
  {
    timeoutMs = READY_TIMEOUT_MS,
    pollMs = 300,
    ready = isAppRunning,
    hasExited = () => false,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (hasExited()) return { ready: false, exited: true, timedOut: false };
    if (await ready(url))
      return { ready: true, exited: false, timedOut: false };
    if (Date.now() >= deadline)
      return { ready: false, exited: false, timedOut: true };
    await delay(pollMs);
  }
}

export function optionalToolsMissing(
  platform = process.platform,
  env = process.env,
) {
  const missing = [];
  if (!findExecutable("yt-dlp", platform, env)) missing.push("yt-dlp");
  if (!findExecutable("ffmpeg", platform, env)) missing.push("ffmpeg");
  return missing;
}

const WINGET_TOOL_IDS = {
  "yt-dlp": "yt-dlp.yt-dlp",
  ffmpeg: "Gyan.FFmpeg",
};

/**
 * Pick the platform's usual package manager for yt-dlp/ffmpeg. Returns null
 * when no supported manager is available; callers then print manual guidance.
 */
export function buildToolInstallPlan(
  missing,
  { platform = process.platform, env = process.env, isRoot = false } = {},
) {
  const tools = [...new Set(missing)].filter((tool) => tool in WINGET_TOOL_IDS);
  if (tools.length === 0) return null;
  const find = (name) => findExecutable(name, platform, env);
  const brewPlan = () => {
    const brew = find("brew");
    if (!brew) return null;
    return {
      manager: "Homebrew",
      summary: `brew install ${tools.join(" ")}`,
      steps: [{ command: brew, args: ["install", ...tools] }],
    };
  };

  if (platform === "darwin") return brewPlan();

  if (platform === "win32") {
    const winget = find("winget");
    if (!winget) return null;
    const steps = tools.map((tool) => ({
      command: winget,
      args: [
        "install",
        "--id",
        WINGET_TOOL_IDS[tool],
        "-e",
        "--accept-package-agreements",
        "--accept-source-agreements",
      ],
    }));
    return {
      manager: "winget",
      summary: steps
        .map((step) => `winget ${step.args.join(" ")}`)
        .join(" && "),
      steps,
    };
  }

  if (platform !== "linux") return null;

  const sudo = isRoot ? null : find("sudo");
  if (!isRoot && !sudo) return null;
  const step = (command, args) =>
    isRoot ? { command, args } : { command: sudo, args: [command, ...args] };
  const prefix = isRoot ? "" : "sudo ";

  if (find("apt-get")) {
    return {
      manager: "apt",
      summary: `${prefix}apt-get update && ${prefix}apt-get install -y ${tools.join(" ")}`,
      steps: [
        step("apt-get", ["update"]),
        step("apt-get", ["install", "-y", ...tools]),
      ],
    };
  }
  if (find("dnf")) {
    return {
      manager: "dnf",
      summary: `${prefix}dnf install -y ${tools.join(" ")}`,
      steps: [step("dnf", ["install", "-y", ...tools])],
    };
  }
  if (find("pacman")) {
    return {
      manager: "pacman",
      summary: `${prefix}pacman -S --needed --noconfirm ${tools.join(" ")}`,
      steps: [step("pacman", ["-S", "--needed", "--noconfirm", ...tools])],
    };
  }
  if (find("zypper")) {
    return {
      manager: "zypper",
      summary: `${prefix}zypper --non-interactive install ${tools.join(" ")}`,
      steps: [step("zypper", ["--non-interactive", "install", ...tools])],
    };
  }
  return brewPlan();
}

export function formatCommand(step) {
  const quote = (part) => (/\s/.test(part) ? `"${part}"` : part);
  return [step.command, ...step.args].map(quote).join(" ");
}

function runCommand(step, { cwd, env = process.env, stdio = "inherit" } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(step.command, step.args, {
        cwd,
        env,
        stdio,
        shell: step.shell ?? false,
      });
    } catch (error) {
      resolve({ code: 1, signal: null, error });
      return;
    }
    child.once("error", (error) => resolve({ code: 1, signal: null, error }));
    child.once("exit", (code, signal) =>
      resolve({ code: code ?? 1, signal, error: null }),
    );
  });
}

function spawnNpm(
  npmTool,
  npmArgs,
  { cwd, env = process.env, stdio = "inherit", detached = false },
) {
  return spawn(npmTool.command, [...npmTool.args, ...npmArgs], {
    cwd,
    env,
    stdio,
    shell: npmTool.shell,
    detached,
  });
}

function runNpm(npmTool, npmArgs, options) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnNpm(npmTool, npmArgs, options);
    } catch (error) {
      resolve({ code: 1, signal: null, error });
      return;
    }
    child.once("error", (error) => resolve({ code: 1, signal: null, error }));
    child.once("exit", (code, signal) =>
      resolve({ code: code ?? 0, signal, error: null }),
    );
  });
}

function runGitCapture(args, { cwd, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("git", args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolve({ code: 1, stdout: "", stderr: "", error });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // The process already exited.
      }
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.once("error", (error) => finish({ code: 1, stdout, stderr, error }));
    child.once("exit", (code, signal) =>
      finish({ code: code ?? 1, stdout, stderr, signal, error: null }),
    );
  });
}

/**
 * Check the latest version tag on `origin` and, with the user's consent, pull
 * it immediately before the server starts. Skips quietly when the folder is
 * not a git clone, has no version, or cannot reach the remote.
 */
export async function updateIfAvailable({
  root,
  npmTool,
  yes = false,
  input = process.stdin,
  output = process.stdout,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const git = (args, timeoutMs = 15_000) =>
    runGitCapture(args, { cwd: root, timeoutMs });

  const repo = await git(["rev-parse", "--is-inside-work-tree"], 3000);
  if (repo.code !== 0 || repo.stdout.trim() !== "true")
    return { status: "not-git" };

  const currentVersion = readPackageVersion(root);
  if (!parseSemver(currentVersion)) return { status: "no-version" };

  const remote = await git(["ls-remote", "--tags", "--refs", "origin"], 8000);
  if (remote.code !== 0) return { status: "unreachable" };

  const latestVersion = latestVersionFromTags(remote.stdout);
  if (!latestVersion || !isNewerVersion(latestVersion, currentVersion)) {
    return { status: "up-to-date", version: currentVersion };
  }

  log(`새 버전 v${latestVersion}이(가) 있습니다. (현재 v${currentVersion})`);
  if (!yes && !input.isTTY) {
    log(
      "터미널에서 다시 실행해 동의하면 바로 업데이트됩니다. (또는 --yes 옵션)",
    );
    return { status: "declined", version: currentVersion, latestVersion };
  }

  const agreed = await askConsent(`지금 v${latestVersion}로 업데이트할까요?`, {
    yes,
    input,
    output,
  });
  if (!agreed) {
    log(
      `업데이트를 건너뛰었습니다. 현재 버전(v${currentVersion})으로 실행합니다.`,
    );
    return { status: "declined", version: currentVersion, latestVersion };
  }

  log("업데이트를 내려받는 중...");
  const before = await git(["rev-parse", "HEAD"], 5000);
  let pull = await git(["pull", "--ff-only"], 120_000);
  if (
    pull.code !== 0 &&
    /no tracking information|no upstream/i.test(pull.stderr ?? "")
  ) {
    pull = await git(["pull", "--ff-only", "origin", "main"], 120_000);
  }
  if (pull.code !== 0) {
    errorLog("자동 업데이트에 실패했습니다. 현재 버전으로 계속 실행합니다.");
    const detail = (pull.error?.message ?? pull.stderr ?? "").trim();
    if (detail) errorLog(detail);
    return { status: "failed", version: currentVersion, latestVersion };
  }

  const after = await git(["rev-parse", "HEAD"], 5000);
  const updatedVersion = readPackageVersion(root);
  if (!isNewerVersion(updatedVersion, currentVersion)) {
    if (before.stdout.trim() === after.stdout.trim()) {
      log(
        "현재 브랜치에는 적용할 새 버전이 없습니다. 현재 버전으로 실행합니다.",
      );
    } else {
      log(
        `업데이트 후 버전을 확인하지 못했습니다. 현재 버전(${updatedVersion ?? currentVersion})으로 실행합니다.`,
      );
    }
    return {
      status: "unchanged",
      version: updatedVersion ?? currentVersion,
      latestVersion,
    };
  }

  log(`v${updatedVersion}로 업데이트되었습니다.`);

  if (before.code === 0 && after.code === 0 && depsInstalled(root)) {
    const changed = await git(
      ["diff", "--name-only", before.stdout.trim(), after.stdout.trim()],
      5000,
    );
    const files = changed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (files.includes("package.json") || files.includes("package-lock.json")) {
      log("변경된 패키지를 설치합니다...");
      const install = await runNpm(
        npmTool,
        ["install", "--include=dev", "--no-audit", "--no-fund"],
        { cwd: root, stdio: "inherit" },
      );
      if (install.code !== 0) {
        errorLog(
          "패키지 설치에 실패했습니다. 문제가 있으면 다시 실행해 주세요.",
        );
      }
    }
  }

  return {
    status: "updated",
    version: updatedVersion,
    previousVersion: currentVersion,
    latestVersion,
  };
}

function exitStatusForSignal(signal) {
  return 128 + (osConstants.signals[signal] ?? 15);
}

function openAppOrExplain(noOpen) {
  console.log(`웹 주소: ${APP_URL}`);
  if (noOpen) {
    console.log("브라우저를 자동으로 열지 않았습니다. 위 주소를 직접 여세요.");
  } else if (openBrowser(APP_URL)) {
    console.log("기본 브라우저로 엽니다.");
  } else {
    console.log("브라우저를 자동으로 열지 못했습니다. 위 주소를 직접 여세요.");
  }
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseLauncherArgs(argv, process.env);
  if (args.error) {
    console.error(args.error);
    console.error("");
    console.error(helpText());
    return 2;
  }
  if (args.help) {
    console.log(helpText());
    return 0;
  }

  if (!isNodeSupported()) {
    console.error(
      `Node.js ${MIN_NODE_MAJOR} 이상이 필요합니다. (현재 v${process.versions.node})`,
    );
    console.error(
      "https://nodejs.org/ko/download 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.",
    );
    return 1;
  }

  const root = projectRoot();

  if (await isAppRunning(APP_URL)) {
    console.log("이미 실행 중입니다.");
    openAppOrExplain(args.noOpen);
    return 0;
  }

  if (!(await isPortFree(APP_PORT))) {
    // Another launcher may be in the middle of starting the server.
    const starting = await waitForApp(APP_URL, { timeoutMs: 8_000 });
    if (starting.ready) {
      console.log("이미 실행 중입니다.");
      openAppOrExplain(args.noOpen);
      return 0;
    }
    console.error(`포트 ${APP_PORT}을 다른 프로그램이 이미 사용하고 있습니다.`);
    console.error(
      "다른 프로그램이나 이전에 실행한 서버 창을 닫은 뒤 다시 실행해 주세요.",
    );
    return 1;
  }

  const npmTool = resolveNpmTool(process.execPath, process.platform);

  if (!args.noUpdate) {
    await updateIfAvailable({ root, npmTool, yes: args.yes });
  }

  if (!depsInstalled(root)) {
    console.log("처음 실행에 필요한 패키지(node_modules)가 없습니다.");
    console.log("설치에는 인터넷 연결이 필요하고, 몇 분 걸릴 수 있습니다.");
    if (!args.yes && !process.stdin.isTTY) {
      console.error(
        "설치 동의를 받을 수 없는 환경입니다. 터미널에서 다시 실행하거나 `--yes` 옵션을 붙여 주세요.",
      );
      return 1;
    }
    const agreed = await askConsent(
      "지금 필요한 패키지를 자동으로 설치할까요?",
      {
        yes: args.yes,
      },
    );
    if (!agreed) {
      console.error(
        "패키지 설치를 건너뛰었습니다. 웹을 실행하려면 다시 실행해서 설치에 동의하거나 직접 `npm install`을 실행해 주세요.",
      );
      return 1;
    }
    console.log("패키지를 설치합니다...");
    const install = await runNpm(
      npmTool,
      ["install", "--include=dev", "--no-audit", "--no-fund"],
      { cwd: root, stdio: "inherit" },
    );
    if (install.error) {
      console.error("패키지 설치에 실패했습니다: npm을 찾을 수 없습니다.");
      console.error(
        "Node.js를 공식 설치 프로그램으로 다시 설치한 뒤 실행해 주세요.",
      );
      return 1;
    }
    if (install.code !== 0) {
      console.error(
        "패키지 설치에 실패했습니다. 네트워크 연결을 확인한 뒤 다시 실행해 주세요.",
      );
      return 1;
    }
    if (!depsInstalled(root)) {
      console.error(
        "패키지 설치는 끝났지만 Vite를 찾지 못했습니다. 폴더를 확인한 뒤 다시 실행해 주세요.",
      );
      return 1;
    }
  }

  // Installation can take a while; another launcher may have started the app.
  if (await isAppRunning(APP_URL)) {
    console.log("이미 실행 중입니다.");
    openAppOrExplain(args.noOpen);
    return 0;
  }
  if (!(await isPortFree(APP_PORT))) {
    console.error(`포트 ${APP_PORT}을 다른 프로그램이 이미 사용하고 있습니다.`);
    console.error(
      "다른 프로그램이나 이전에 실행한 서버 창을 닫은 뒤 다시 실행해 주세요.",
    );
    return 1;
  }

  const missingTools = optionalToolsMissing();
  if (missingTools.length > 0) {
    console.log(
      `[Broadcast] ${missingTools.join(", ")}가 설치되어 있지 않습니다. 라이브·다시보기 기능에 필요합니다.`,
    );
    const plan = buildToolInstallPlan(missingTools);
    if (!plan) {
      console.log(
        "[안내] 자동 설치에 필요한 패키지 관리자를 찾지 못했습니다. README.txt를 참고해 직접 설치해 주세요.",
      );
      console.log("       일반 게시물 기능은 그대로 사용할 수 있습니다.");
    } else if (!args.yes && !process.stdin.isTTY) {
      console.log(
        `[안내] 터미널이 아니어서 설치 동의를 받을 수 없습니다. 자동 설치하려면 --yes 옵션을 붙여 다시 실행하세요. (${plan.summary})`,
      );
    } else {
      console.log(`설치 명령: ${plan.summary}`);
      const agreed = await askConsent(
        `${plan.manager}로 지금 자동 설치할까요? (관리자 암호를 물을 수 있습니다)`,
        { yes: args.yes },
      );
      if (!agreed) {
        console.log(
          "Broadcast 도구 설치를 건너뛰었습니다. 일반 게시물 기능은 그대로 사용할 수 있습니다.",
        );
      } else {
        let ok = true;
        for (const step of plan.steps) {
          console.log(`> ${formatCommand(step)}`);
          const result = await runCommand(step, { cwd: root });
          if (result.error) {
            console.error(
              `설치 명령을 실행하지 못했습니다: ${result.error.message ?? result.error}`,
            );
            ok = false;
            break;
          }
          if (result.code !== 0) {
            console.error(`설치 명령이 실패했습니다 (코드 ${result.code}).`);
            ok = false;
            break;
          }
        }
        const remaining = optionalToolsMissing();
        if (remaining.length === 0) {
          console.log(
            ok
              ? "Broadcast 도구 설치가 완료되었습니다."
              : "[안내] Broadcast 도구는 준비되었습니다.",
          );
        } else if (remaining.length < missingTools.length) {
          console.log(
            `[안내] ${remaining.join(", ")}를 아직 찾지 못했습니다. 터미널을 새로 열고 다시 실행하면 인식될 수 있습니다.`,
          );
        } else {
          console.log(
            "[안내] 자동 설치를 완료하지 못했습니다. README.txt를 참고해 직접 설치해 주세요. 일반 게시물 기능은 그대로 사용할 수 있습니다.",
          );
        }
      }
    }
  }

  console.log(`로컬 서버를 시작합니다... (${APP_URL})`);
  const detached = process.platform !== "win32";
  let child;
  try {
    child = spawnNpm(npmTool, ["run", "dev"], {
      cwd: root,
      stdio: "inherit",
      detached,
    });
  } catch (error) {
    console.error(
      "서버를 시작하지 못했습니다:",
      error instanceof Error ? error.message : error,
    );
    return 1;
  }

  let exitInfo = null;
  let stopSignal = null;
  let timedOut = false;
  let killTimer = null;
  const exitPromise = new Promise((resolve) => {
    const finish = (info) => {
      if (exitInfo) return;
      exitInfo = info;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      resolve(info);
    };
    child.once("exit", (code, signal) => finish({ code, signal, error: null }));
    child.once("error", (error) => finish({ code: 1, signal: null, error }));
  });

  function signalChild(signal) {
    if (exitInfo || !child.pid) return;
    if (process.platform === "win32") {
      // child.kill() only stops npm.cmd; taskkill /T also stops the Vite child.
      try {
        const killer = spawn(
          "taskkill",
          ["/pid", String(child.pid), "/T", "/F"],
          {
            stdio: "ignore",
            windowsHide: true,
          },
        );
        killer.on("error", () => {
          try {
            child.kill();
          } catch {
            // The process is already gone.
          }
        });
      } catch {
        try {
          child.kill();
        } catch {
          // The process is already gone.
        }
      }
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error?.code === "ESRCH") return;
      try {
        child.kill(signal);
      } catch {
        // The process is already gone.
      }
    }
  }

  function signalChildWithEscalation(signal) {
    signalChild(signal);
    if (killTimer) clearTimeout(killTimer);
    killTimer = setTimeout(() => {
      signalChild("SIGKILL");
    }, 5000);
  }

  function requestStop(signal) {
    if (stopSignal) return;
    stopSignal = signal;
    signalChildWithEscalation(signal);
  }

  const onSigint = () => requestStop("SIGINT");
  const onSigterm = () => requestStop("SIGTERM");
  const onSighup = () => requestStop("SIGHUP");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("SIGHUP", onSighup);

  const readiness = await waitForApp(APP_URL, {
    timeoutMs: READY_TIMEOUT_MS,
    hasExited: () => exitInfo !== null || stopSignal !== null,
  });

  if (readiness.ready) {
    console.log(`웹이 준비되었습니다: ${APP_URL}`);
    if (args.noOpen) {
      console.log(
        "브라우저를 자동으로 열지 않았습니다. 위 주소를 직접 여세요.",
      );
    } else if (openBrowser(APP_URL)) {
      console.log("기본 브라우저로 열었습니다.");
    } else {
      console.log(
        `브라우저를 자동으로 열지 못했습니다. 직접 여세요: ${APP_URL}`,
      );
    }
    console.log(
      "종료하려면 이 창에서 Ctrl+C를 누르세요. (창을 닫아도 종료됩니다)",
    );
  } else if (!stopSignal && readiness.timedOut) {
    timedOut = true;
    console.error(
      "서버가 제한 시간 안에 준비되지 않았습니다. 위 로그를 확인해 주세요.",
    );
    signalChildWithEscalation("SIGTERM");
  }

  const result = await exitPromise;
  if (killTimer) {
    clearTimeout(killTimer);
    killTimer = null;
  }
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  process.off("SIGHUP", onSighup);

  if (stopSignal) return exitStatusForSignal(stopSignal);
  if (timedOut) return 1;
  if (result.error) {
    console.error(
      "서버를 시작하지 못했습니다:",
      result.error.message ?? result.error,
    );
    return 1;
  }
  if (!readiness.ready) {
    console.error(
      `서버가 시작되기 전에 종료되었습니다 (${result.signal ? `신호 ${result.signal}` : `코드 ${result.code}`}). 위 로그를 확인해 주세요.`,
    );
    return typeof result.code === "number" && result.code !== 0
      ? result.code
      : 1;
  }
  if (result.code === 0) return 0;

  console.error(
    `서버가 비정상 종료되었습니다 (${result.signal ? `신호 ${result.signal}` : `코드 ${result.code}`}). 위 로그를 확인해 주세요.`,
  );
  return typeof result.code === "number" && result.code !== 0 ? result.code : 1;
}

if (isMainModule(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
