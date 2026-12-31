import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import {
  askConsent,
  buildToolInstallPlan,
  canListenOnPort,
  compareSemver,
  depsInstalled,
  findExecutable,
  formatCommand,
  isAppRunning,
  isNewerVersion,
  isNodeSupported,
  isPortFree,
  isPortReachable,
  latestVersionFromTags,
  nodeMajor,
  optionalToolsMissing,
  parseLauncherArgs,
  parseSemver,
  parseYesNo,
  readPackageVersion,
  resolveNpmTool,
  updateIfAvailable,
  waitForApp,
} from "./launch.mjs";

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("parses launcher flags and the no-open/yes env switches", () => {
  assert.deepEqual(parseLauncherArgs([], {}), {
    noOpen: false,
    yes: false,
    noUpdate: false,
    help: false,
    error: null,
  });
  assert.deepEqual(parseLauncherArgs(["--no-open"], {}), {
    noOpen: true,
    yes: false,
    noUpdate: false,
    help: false,
    error: null,
  });
  assert.deepEqual(parseLauncherArgs(["--yes"], {}), {
    noOpen: false,
    yes: true,
    noUpdate: false,
    help: false,
    error: null,
  });
  assert.equal(parseLauncherArgs(["-y"], {}).yes, true);
  assert.equal(parseLauncherArgs([], { XDL_NO_OPEN: "1" }).noOpen, true);
  assert.equal(parseLauncherArgs([], { XDL_NO_OPEN: "true" }).noOpen, true);
  assert.equal(
    parseLauncherArgs(["--no-open"], { XDL_NO_OPEN: "0" }).noOpen,
    true,
  );
  assert.equal(parseLauncherArgs([], { XDL_NO_OPEN: "0" }).noOpen, false);
  assert.equal(parseLauncherArgs([], { XDL_YES: "1" }).yes, true);
  assert.equal(parseLauncherArgs([], { XDL_YES: "true" }).yes, true);
  assert.equal(parseLauncherArgs([], { XDL_YES: "0" }).yes, false);
  assert.equal(parseLauncherArgs(["--no-update"], {}).noUpdate, true);
  assert.equal(parseLauncherArgs([], { XDL_NO_UPDATE: "1" }).noUpdate, true);
  assert.equal(parseLauncherArgs([], { XDL_NO_UPDATE: "0" }).noUpdate, false);
  assert.equal(parseLauncherArgs(["--help"], {}).help, true);
  assert.match(parseLauncherArgs(["--bogus"], {}).error, /--bogus/);
});

test("compares semantic versions and finds the latest release tag", () => {
  assert.equal(isNewerVersion("1.0.1", "1.0.0"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
  assert.equal(isNewerVersion("0.9.9", "1.0.0"), false);
  assert.equal(isNewerVersion("1.1.0-beta.1", "1.0.0"), true);
  assert.equal(isNewerVersion("1.0.0-beta.1", "1.0.0"), false);
  assert.equal(isNewerVersion("not-a-version", "1.0.0"), false);
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
  assert.equal(compareSemver("1.10.0", "1.9.0"), 1);
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0-alpha.1"), -1);
  assert.equal(parseSemver("v1.2.3-beta.1")?.major, 1);

  const tags = [
    "aaa\trefs/tags/v1.0.0",
    "bbb\trefs/tags/v1.2.0",
    "ccc\trefs/tags/v1.10.0",
    "ddd\trefs/tags/v1.9.9",
    "eee\trefs/tags/not-a-version",
  ].join("\n");
  assert.equal(latestVersionFromTags(tags), "1.10.0");
  assert.equal(latestVersionFromTags(""), null);
});

function runGit(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("asks consent and updates a git clone to the latest remote tag", async () => {
  const base = makeTempDir("launch-update-");
  const origin = join(base, "origin.git");
  const local = join(base, "local");
  const publisher = join(base, "publisher");
  mkdirSync(origin, { recursive: true });
  mkdirSync(local, { recursive: true });
  runGit(origin, ["init", "--bare", "-b", "main"]);
  runGit(local, ["init", "-b", "main"]);
  runGit(local, ["config", "user.email", "test@example.com"]);
  runGit(local, ["config", "user.name", "Tester"]);
  writeFileSync(
    join(local, "package.json"),
    JSON.stringify({ name: "app", version: "1.0.0" }),
  );
  runGit(local, ["add", "package.json"]);
  runGit(local, ["commit", "-m", "v1.0.0"]);
  runGit(local, ["remote", "add", "origin", origin]);
  runGit(local, ["push", "-u", "origin", "main"]);
  runGit(local, ["tag", "v1.0.0"]);
  runGit(local, ["push", "origin", "v1.0.0"]);

  runGit(base, ["clone", origin, publisher]);
  runGit(publisher, ["config", "user.email", "test@example.com"]);
  runGit(publisher, ["config", "user.name", "Tester"]);
  writeFileSync(
    join(publisher, "package.json"),
    JSON.stringify({ name: "app", version: "1.0.1" }),
  );
  runGit(publisher, ["add", "package.json"]);
  runGit(publisher, ["commit", "-m", "v1.0.1"]);
  runGit(publisher, ["tag", "v1.0.1"]);
  runGit(publisher, ["push", "origin", "main"]);
  runGit(publisher, ["push", "origin", "v1.0.1"]);

  const npmTool = { command: "npm", args: [], shell: false };
  const logs = [];
  const upToDate = await updateIfAvailable({
    root: local,
    npmTool,
    yes: true,
    log: (line) => logs.push(line),
  });
  assert.equal(upToDate.status, "updated");
  assert.equal(upToDate.version, "1.0.1");
  assert.equal(readPackageVersion(local), "1.0.1");

  const again = await updateIfAvailable({
    root: local,
    npmTool,
    yes: true,
    log: (line) => logs.push(line),
  });
  assert.equal(again.status, "up-to-date");
  assert.equal(again.version, "1.0.1");

  writeFileSync(
    join(publisher, "package.json"),
    JSON.stringify({ name: "app", version: "1.0.2" }),
  );
  runGit(publisher, ["add", "package.json"]);
  runGit(publisher, ["commit", "-m", "v1.0.2"]);
  runGit(publisher, ["tag", "v1.0.2"]);
  runGit(publisher, ["push", "origin", "main"]);
  runGit(publisher, ["push", "origin", "v1.0.2"]);

  const declined = await updateIfAvailable({
    root: local,
    npmTool,
    yes: false,
    input: new PassThrough(),
    log: (line) => logs.push(line),
  });
  assert.equal(declined.status, "declined");
  assert.equal(readPackageVersion(local), "1.0.1");

  // A folder that is not a git clone should skip updates silently.
  const plain = makeTempDir("launch-update-plain-");
  writeFileSync(
    join(plain, "package.json"),
    JSON.stringify({ version: "1.0.0" }),
  );
  const skipped = await updateIfAvailable({ root: plain, npmTool, yes: true });
  assert.equal(skipped.status, "not-git");
});

test("understands yes/no answers", () => {
  for (const answer of ["", " ", "y", "Y", "yes", "네", "예", "ㅇ"]) {
    assert.equal(
      parseYesNo(answer),
      true,
      `expected yes for ${JSON.stringify(answer)}`,
    );
  }
  for (const answer of ["n", "N", "no", "아니오", "아니요"]) {
    assert.equal(
      parseYesNo(answer),
      false,
      `expected no for ${JSON.stringify(answer)}`,
    );
  }
  assert.equal(parseYesNo("maybe"), null);
});

test("askConsent prompts only in a TTY, defaults to yes, and re-asks invalid input", async () => {
  const nonTty = new PassThrough();
  assert.equal(await askConsent("설치할까요?", { input: nonTty }), false);
  assert.equal(
    await askConsent("설치할까요?", { yes: true, input: nonTty }),
    true,
  );

  async function run(input, options = {}) {
    const stdin = new PassThrough();
    stdin.isTTY = true;
    let output = "";
    const stdout = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const promise = askConsent("설치할까요?", {
      input: stdin,
      output: stdout,
      ...options,
    });
    stdin.write(input);
    stdin.end();
    return { answer: await promise, output };
  }

  const accepted = await run("y\n");
  assert.equal(accepted.answer, true);
  assert.match(accepted.output, /설치할까요\? \[Y\/n\]/);

  const defaultYes = await run("\n");
  assert.equal(defaultYes.answer, true);

  const declined = await run("n\n");
  assert.equal(declined.answer, false);

  const retried = await run("maybe\n네\n");
  assert.equal(retried.answer, true);
  assert.match(retried.output, /y 또는 n을 입력해 주세요/);
});

test("requires Node.js 22 or newer", () => {
  assert.equal(nodeMajor("22.1.0"), 22);
  assert.equal(nodeMajor("not-a-version"), 0);
  assert.equal(isNodeSupported("22.0.0"), true);
  assert.equal(isNodeSupported("26.15.1"), true);
  assert.equal(isNodeSupported("20.19.0"), false);
  assert.equal(isNodeSupported("18.20.4"), false);
});

test("resolves npm next to the current node binary", () => {
  const root = makeTempDir("launch-npm-");
  const bin = join(root, "bin");
  const execPath = join(bin, "node");
  mkdirSync(bin, { recursive: true });

  // POSIX layout: <prefix>/bin/node + <prefix>/lib/node_modules/npm/bin/npm-cli.js
  const npmCli = join(root, "lib", "node_modules", "npm", "bin", "npm-cli.js");
  mkdirSync(join(root, "lib", "node_modules", "npm", "bin"), {
    recursive: true,
  });
  writeFileSync(npmCli, "");
  assert.deepEqual(resolveNpmTool(execPath, "linux"), {
    command: execPath,
    args: [npmCli],
    shell: false,
  });

  // Windows layout: node.exe and node_modules/ share the install root.
  const winRoot = makeTempDir("launch-npm-win-");
  const windowsExec = join(winRoot, "node.exe");
  const windowsNpm = join(winRoot, "node_modules", "npm", "bin", "npm-cli.js");
  mkdirSync(join(winRoot, "node_modules", "npm", "bin"), { recursive: true });
  writeFileSync(windowsNpm, "");
  assert.deepEqual(resolveNpmTool(windowsExec, "win32"), {
    command: windowsExec,
    args: [windowsNpm],
    shell: false,
  });
});

test("falls back to npm on PATH when no bundled npm is found", () => {
  const root = makeTempDir("launch-npm-fallback-");
  const execPath = join(root, "node");
  assert.deepEqual(resolveNpmTool(execPath, "linux"), {
    command: "npm",
    args: [],
    shell: false,
  });
  assert.deepEqual(resolveNpmTool(execPath, "win32"), {
    command: "npm.cmd",
    args: [],
    shell: true,
  });
});

test("detects whether dependencies are installed", () => {
  const root = makeTempDir("launch-deps-");
  assert.equal(depsInstalled(root), false);

  mkdirSync(join(root, "node_modules", "vite", "bin"), { recursive: true });
  writeFileSync(join(root, "node_modules", "vite", "bin", "vite.js"), "");
  assert.equal(depsInstalled(root), false);

  writeFileSync(join(root, "node_modules", ".package-lock.json"), "{}");
  assert.equal(depsInstalled(root), true);
});

test("finds executables in PATH and reports missing optional tools", () => {
  const dir = makeTempDir("launch-tools-");
  writeFileSync(join(dir, "yt-dlp"), "");
  assert.equal(
    findExecutable("yt-dlp", "linux", { PATH: dir }),
    join(dir, "yt-dlp"),
  );
  assert.equal(findExecutable("ffmpeg", "linux", { PATH: dir }), null);
  assert.deepEqual(optionalToolsMissing("linux", { PATH: dir }), ["ffmpeg"]);

  writeFileSync(join(dir, "ffmpeg"), "");
  assert.deepEqual(optionalToolsMissing("linux", { PATH: dir }), []);

  writeFileSync(join(dir, "yt-dlp.EXE"), "");
  assert.equal(
    findExecutable("yt-dlp", "win32", { Path: dir, PATHEXT: ".EXE;.CMD" }),
    join(dir, "yt-dlp.EXE"),
  );

  // winget shims land here after `winget install`; find them without a PATH refresh.
  const wingetHome = makeTempDir("launch-winget-");
  const wingetLinks = join(wingetHome, "Microsoft", "WinGet", "Links");
  mkdirSync(wingetLinks, { recursive: true });
  writeFileSync(join(wingetLinks, "ffmpeg.exe"), "");
  assert.equal(
    findExecutable("ffmpeg", "win32", {
      Path: "",
      LOCALAPPDATA: wingetHome,
      PATHEXT: ".exe;.cmd",
    }),
    join(wingetLinks, "ffmpeg.exe"),
  );
});

test("builds tool install plans for Homebrew, winget and Linux package managers", () => {
  const macDir = makeTempDir("launch-brew-");
  writeFileSync(join(macDir, "brew"), "");
  const macPlan = buildToolInstallPlan(["yt-dlp", "ffmpeg"], {
    platform: "darwin",
    env: { PATH: macDir },
  });
  assert.equal(macPlan.manager, "Homebrew");
  assert.equal(macPlan.summary, "brew install yt-dlp ffmpeg");
  assert.deepEqual(macPlan.steps, [
    { command: join(macDir, "brew"), args: ["install", "yt-dlp", "ffmpeg"] },
  ]);

  const winDir = makeTempDir("launch-winget-plan-");
  writeFileSync(join(winDir, "winget.EXE"), "");
  const winPlan = buildToolInstallPlan(["yt-dlp", "ffmpeg"], {
    platform: "win32",
    env: { Path: winDir, PATHEXT: ".EXE", LOCALAPPDATA: join(winDir, "none") },
  });
  assert.equal(winPlan.manager, "winget");
  assert.deepEqual(
    winPlan.steps.map((step) => step.args.slice(0, 4)),
    [
      ["install", "--id", "yt-dlp.yt-dlp", "-e"],
      ["install", "--id", "Gyan.FFmpeg", "-e"],
    ],
  );
  assert.match(winPlan.summary, /winget install --id yt-dlp\.yt-dlp/);

  const linuxDir = makeTempDir("launch-apt-");
  writeFileSync(join(linuxDir, "apt-get"), "");
  writeFileSync(join(linuxDir, "sudo"), "");
  const sudoPlan = buildToolInstallPlan(["ffmpeg"], {
    platform: "linux",
    env: { PATH: linuxDir },
    isRoot: false,
  });
  assert.equal(sudoPlan.manager, "apt");
  assert.equal(
    sudoPlan.summary,
    "sudo apt-get update && sudo apt-get install -y ffmpeg",
  );
  assert.deepEqual(sudoPlan.steps, [
    { command: join(linuxDir, "sudo"), args: ["apt-get", "update"] },
    {
      command: join(linuxDir, "sudo"),
      args: ["apt-get", "install", "-y", "ffmpeg"],
    },
  ]);

  const rootPlan = buildToolInstallPlan(["ffmpeg"], {
    platform: "linux",
    env: { PATH: linuxDir },
    isRoot: true,
  });
  assert.deepEqual(rootPlan.steps, [
    { command: "apt-get", args: ["update"] },
    { command: "apt-get", args: ["install", "-y", "ffmpeg"] },
  ]);

  const pacmanDir = makeTempDir("launch-pacman-");
  writeFileSync(join(pacmanDir, "pacman"), "");
  writeFileSync(join(pacmanDir, "sudo"), "");
  const pacmanPlan = buildToolInstallPlan(["yt-dlp"], {
    platform: "linux",
    env: { PATH: pacmanDir },
  });
  assert.equal(pacmanPlan.manager, "pacman");
  assert.deepEqual(pacmanPlan.steps[0].args, [
    "pacman",
    "-S",
    "--needed",
    "--noconfirm",
    "yt-dlp",
  ]);

  assert.equal(
    buildToolInstallPlan(["yt-dlp"], {
      platform: "freebsd",
      env: { PATH: "" },
    }),
    null,
  );
  assert.equal(buildToolInstallPlan([], { platform: "darwin" }), null);

  assert.equal(
    formatCommand({
      command: "/opt/My Tools/brew",
      args: ["install", "ffmpeg"],
    }),
    '"/opt/My Tools/brew" install ffmpeg',
  );
});

test("waitForApp handles ready, exit and timeout", async () => {
  let calls = 0;
  const ready = await waitForApp("http://127.0.0.1:1/", {
    pollMs: 1,
    ready: async () => {
      calls += 1;
      return calls >= 3;
    },
  });
  assert.deepEqual(ready, { ready: true, exited: false, timedOut: false });
  assert.equal(calls, 3);

  const exited = await waitForApp("http://127.0.0.1:1/", {
    pollMs: 1,
    ready: async () => false,
    hasExited: () => true,
  });
  assert.equal(exited.exited, true);

  const timedOut = await waitForApp("http://127.0.0.1:1/", {
    pollMs: 5,
    timeoutMs: 10,
    ready: async () => false,
  });
  assert.deepEqual(timedOut, { ready: false, exited: false, timedOut: true });
});

test("isAppRunning recognises the broadcast API and rejects other responses", async () => {
  let mode = "ok";
  const server = createServer((request, response) => {
    if (request.url === "/api/broadcast" && mode === "ok") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jobs: [] }));
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  try {
    assert.equal(await isAppRunning(url), true);
    mode = "missing";
    assert.equal(await isAppRunning(url), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("canListenOnPort reflects an occupied wildcard port", async () => {
  const blocker = createNetServer();
  await new Promise((resolve) => blocker.listen(0, "0.0.0.0", resolve));
  const { port } = blocker.address();

  try {
    assert.equal(await canListenOnPort(port), false);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
  assert.equal(await canListenOnPort(port), true);
});

test("isPortFree catches loopback-only listeners that a bind test can miss", async () => {
  const blocker = createNetServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const { port } = blocker.address();

  try {
    assert.equal(await isPortReachable(port), true);
    assert.equal(await isPortFree(port), false);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
  assert.equal(await isPortReachable(port), false);
  assert.equal(await isPortFree(port), true);
});
