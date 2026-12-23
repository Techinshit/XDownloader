// XDownloader portable launcher
//
// Starts the bundled Nitro server, waits until it answers, then opens the
// browser. Runs under the bundled Node runtime (runtime/node[.exe]).
//
// Why this exists instead of "node app/server/index.mjs" directly:
// - The Nitro/srvx server exits silently (code 0, no message) when its port
//   is already taken, which looked like "the server stopped before starting".
//   Here we probe the port first, reuse a running XDownloader if one is found,
//   or pick the next free port.
// - If the server dies before becoming ready we print a clear Korean error and
//   a non-zero exit code, so the Windows .bat keeps the window open with pause.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, "..");
const SERVER = join(DIR, "app", "server", "index.mjs");

const HOST = process.env.XDL_HOST || process.env.HOST || "127.0.0.1";
const requestedPort = Number.parseInt(
  process.env.XDL_PORT || process.env.PORT || "8080",
  10,
);
const BASE_PORT = Number.isFinite(requestedPort) && requestedPort > 0 ? requestedPort : 8080;
const PORT_TRIES = 20;
const READY_TIMEOUT_MS = Number(process.env.XDL_OPEN_TIMEOUT_MS ?? 30_000);
const SKIP_BROWSER = ["1", "true", "yes"].includes(
  (process.env.XDL_NO_BROWSER ?? "").toLowerCase(),
);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function urlFor(port) {
  const host = HOST.includes(":") && !HOST.startsWith("[") ? `[${HOST}]` : HOST;
  return `http://${host}:${port}/`;
}

function isPortReachable(port, host, timeoutMs = 600) {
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

function canListen(port, host) {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

/** A bind test alone is not enough: also probe loopback listeners. */
async function isPortFree(port) {
  if (await isPortReachable(port, "127.0.0.1")) return false;
  if (await isPortReachable(port, "::1")) return false;
  return canListen(port, HOST);
}

async function isXDownloader(baseUrl) {
  try {
    const response = await fetch(new URL("/api/broadcast", baseUrl), {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return false;
    const data = await response.json();
    return Array.isArray(data?.jobs);
  } catch {
    return false;
  }
}

function openBrowser(target) {
  const platform = process.platform;
  let command;
  let args;
  if (platform === "darwin") {
    command = "open";
    args = [target];
  } else if (platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", target];
  } else {
    command = "xdg-open";
    args = [target];
  }
  try {
    const child = spawn(command, args, {
      stdio: "ignore",
      detached: platform !== "win32",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Best-effort: the URL is already printed.
  }
}

function waitForServer(url, childState) {
  return new Promise((resolve) => {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    const poll = async () => {
      for (;;) {
        if (childState.exited) return resolve("exited");
        try {
          const response = await fetch(url, {
            cache: "no-store",
            signal: AbortSignal.timeout(1500),
          });
          if (response.ok) return resolve("ready");
        } catch {
          // Not listening yet.
        }
        if (childState.exited) return resolve("exited");
        if (Date.now() >= deadline) return resolve("timeout");
        await delay(300);
      }
    };
    void poll();
  });
}

async function main() {
  if (!existsSync(SERVER)) {
    console.error(`서버 파일을 찾을 수 없습니다: ${SERVER}`);
    console.error("압축을 풀 때 파일이 빠졌을 수 있습니다. ZIP을 다시 풀어 주세요.");
    return 1;
  }

  let port = BASE_PORT;
  let baseUrl = urlFor(port);

  if (!(await isPortFree(port))) {
    if (await isXDownloader(baseUrl)) {
      console.log(`이미 실행 중인 XDownloader가 있습니다: ${baseUrl}`);
      if (!SKIP_BROWSER) openBrowser(baseUrl);
      return 0;
    }
    let chosen = null;
    for (let offset = 1; offset <= PORT_TRIES; offset += 1) {
      if (await isPortFree(port + offset)) {
        chosen = port + offset;
        break;
      }
    }
    if (chosen === null) {
      console.error(
        `포트 ${port}~${port + PORT_TRIES}을 모두 다른 프로그램이 사용 중입니다.`,
      );
      console.error("실행 중인 다른 프로그램을 끄거나, PORT 환경변수로 다른 포트를 지정해 주세요.");
      return 1;
    }
    console.log(`포트 ${port}이(가) 사용 중이라 ${chosen}(으)로 시작합니다.`);
    port = chosen;
    baseUrl = urlFor(port);
  }

  console.log(`XDownloader를 시작합니다... (${baseUrl})`);
  console.log("종료하려면 이 창에서 Ctrl+C를 누르세요.");
  console.log("");

  const childState = { exited: false, code: null };
  let child;
  try {
    child = spawn(process.execPath, [SERVER], {
      cwd: DIR,
      env: { ...process.env, HOST, PORT: String(port) },
      stdio: "inherit",
    });
  } catch (error) {
    console.error(`서버를 실행하지 못했습니다: ${error instanceof Error ? error.message : error}`);
    return 1;
  }

  let spawnError = null;
  child.on("error", (error) => {
    spawnError = error;
    childState.exited = true;
  });
  child.on("exit", (code, signal) => {
    childState.exited = true;
    childState.code = code ?? (signal ? 1 : 0);
  });

  // Keep the wrapper alive while the server shuts down after Ctrl+C; the
  // server itself handles SIGINT (same console / process group). SIGTERM is
  // forwarded explicitly.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  });

  const outcome = await waitForServer(baseUrl, childState);

  if (outcome === "exited") {
    if (spawnError) {
      console.error(`\n서버를 실행하지 못했습니다: ${spawnError.message}`);
    } else {
      console.error(
        `\n서버가 시작되지 못했습니다. (종료 코드 ${childState.code ?? "알 수 없음"})`,
      );
      console.error("같은 포트를 다른 프로그램이 쓰고 있거나 백신이 실행을 막았을 수 있습니다.");
      console.error("이 창 위쪽의 오류 메시지를 확인해 주세요.");
    }
    return childState.code && childState.code !== 0 ? childState.code : 1;
  }

  if (outcome === "timeout") {
    console.error(`\n서버 응답을 기다리는 중입니다. 브라우저에서 직접 열어 보세요: ${baseUrl}`);
  } else if (!SKIP_BROWSER) {
    openBrowser(baseUrl);
  }

  const code = await new Promise((resolve) => {
    if (childState.exited) resolve(childState.code ?? 0);
    else child.once("exit", (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
  });

  console.log("\n서버가 종료되었습니다.");
  return code;
}

process.exitCode = await main();
