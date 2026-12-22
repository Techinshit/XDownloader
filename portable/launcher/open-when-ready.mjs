// Polls the portable server and opens the default browser once it answers.
// Used by the portable launchers so the browser only opens when the app is up.
import { spawn } from "node:child_process";

const url = process.argv[2] ?? "http://127.0.0.1:8080/";
const timeoutMs = Number(process.env.XDL_OPEN_TIMEOUT_MS ?? 30000);
const skipBrowser = ["1", "true", "yes"].includes(
  (process.env.XDL_NO_BROWSER ?? "").toLowerCase(),
);

function openBrowser(target) {
  const platform = process.platform;
  const command =
    platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", target] : [target];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Best-effort: the launcher already prints the URL.
  }
}

const deadline = Date.now() + timeoutMs;
while (Date.now() < deadline) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (response.ok) {
      if (!skipBrowser) openBrowser(url);
      break;
    }
  } catch {
    // Server not ready yet.
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
}
