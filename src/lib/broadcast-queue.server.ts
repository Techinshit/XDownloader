import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { BroadcastJob } from "@/lib/broadcast-types";
import { broadcastIdFromUrl } from "@/lib/tweet";

type Entry = {
  job: BroadcastJob;
  dir: string;
  filePath: string | null;
  child: ChildProcess | null;
  cancelRequested: boolean;
};

type QueueState = {
  jobs: Map<string, Entry>;
  draining: boolean;
};

type GlobalWithQueue = typeof globalThis & {
  __xdlBroadcastQueue?: QueueState;
  __xdlBroadcastExitHooked?: boolean;
};

const BASE_DIR = join(tmpdir(), "xdl-broadcasts");
const MAX_ACTIVE_JOBS = 8;
const FINISHED_TTL_MS = 2 * 60 * 60 * 1000;

type YtDlpInfo = {
  title?: string;
  uploader?: string;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string }>;
  duration?: number;
  is_live?: boolean;
  live_status?: string;
  formats?: unknown[];
  release_timestamp?: number;
};

type YtDlpProgress = {
  downloaded_bytes?: number;
  total_bytes?: number | null;
  total_bytes_estimate?: number | null;
  speed?: number | null;
  eta?: number | null;
  fragment_index?: number | null;
  fragment_count?: number | null;
  _percent?: number | null;
};

type RunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

function getState(): QueueState {
  const g = globalThis as GlobalWithQueue;
  if (!g.__xdlBroadcastQueue) {
    // Old temp files are unreachable after a server restart.
    rmSync(BASE_DIR, { recursive: true, force: true });
    mkdirSync(BASE_DIR, { recursive: true });
    g.__xdlBroadcastQueue = { jobs: new Map(), draining: false };
  }
  const state = g.__xdlBroadcastQueue;
  if (!g.__xdlBroadcastExitHooked) {
    g.__xdlBroadcastExitHooked = true;
    process.once("exit", () => {
      for (const entry of state.jobs.values()) {
        try {
          entry.child?.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
    });
  }
  return state;
}

function findBinary(name: string, extraDirs: string[] = []): string | null {
  const isWindows = process.platform === "win32";
  const localAppData = process.env.LOCALAPPDATA;
  const dirs = [
    ...extraDirs,
    ...(process.env.PATH ?? "").split(delimiter),
    ...(isWindows && localAppData ? [join(localAppData, "Microsoft", "WinGet", "Links")] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ];
  const fileNames = isWindows ? [`${name}.exe`, name] : [name];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const fileName of fileNames) {
      const candidate = join(dir, fileName);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Try the next candidate.
      }
    }
  }
  return null;
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

function friendlyYtDlpError(raw: string): string {
  const lines = stripAnsi(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLine = [...lines].reverse().find((line) => /error/i.test(line)) ?? lines.at(-1) ?? "";
  const message = errorLine
    .replace(/^ERROR:\s*/i, "")
    .replace(/^\[twitter:[a-z]+\]\s*/i, "")
    .trim();
  if (/no longer available/i.test(message)) {
    return "이 방송은 종료되었고 다시보기가 제공되지 않습니다.";
  }
  if (/scheduled to start|has not started/i.test(message)) {
    return "아직 시작하지 않은 방송입니다. 방송이 시작된 뒤 다시 추가해 주세요.";
  }
  if (/geo.?restrict|not available in your (country|region)/i.test(message)) {
    return "이 지역에서는 내려받을 수 없는 방송입니다.";
  }
  if (/unable to extract|failed to parse|unexpected response/i.test(message)) {
    return `yt-dlp 오류: ${message} (yt-dlp를 최신 버전으로 업데이트해 보세요: brew upgrade yt-dlp)`;
  }
  return message ? `yt-dlp 오류: ${message}` : "yt-dlp가 방송을 처리하지 못했습니다.";
}

function sanitizeName(raw: string): string {
  const cleaned = raw
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return cleaned.slice(0, 80) || "x";
}

function runProcess(
  entry: Entry,
  bin: string,
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs?: number;
    captureStdout?: boolean;
    onStdoutLine?: (line: string) => void;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        cwd: opts.cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        code: -1,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
      });
      return;
    }

    entry.child = child;
    let stdout = "";
    let stderr = "";
    let stdoutBuffer = "";
    let timedOut = false;
    let settled = false;

    const killTimer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 2000).unref();
        }, opts.timeoutMs)
      : null;
    killTimer?.unref();

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    child.stdout?.on("data", (chunk: string) => {
      if (opts.captureStdout && stdout.length < 8 * 1024 * 1024) stdout += chunk;
      stdoutBuffer += chunk;
      let index = stdoutBuffer.indexOf("\n");
      while (index >= 0) {
        const line = stdoutBuffer.slice(0, index).replace(/\r$/, "");
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        opts.onStdoutLine?.(line);
        index = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
    });

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (stdoutBuffer) opts.onStdoutLine?.(stdoutBuffer.replace(/\r$/, ""));
      if (entry.child === child) entry.child = null;
      resolve({ code, stdout, stderr, timedOut });
    };

    child.on("error", (error) => {
      stderr += `\n${error.message}`;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}

function cleanupDir(entry: Entry) {
  if (!entry.dir) return;
  try {
    rmSync(entry.dir, { recursive: true, force: true });
  } catch {
    // Best effort; the OS temp cleaner will pick it up eventually.
  }
}

function removeEntry(entry: Entry) {
  cleanupDir(entry);
  getState().jobs.delete(entry.job.id);
}

function finishWithError(entry: Entry, error: unknown) {
  const job = entry.job;
  if (entry.cancelRequested) return;
  job.status = "error";
  job.error = error instanceof Error ? error.message : String(error);
  job.finishedAt = Date.now();
  job.speedBps = null;
  job.etaSec = null;
  job.progress = null;
  entry.filePath = null;
  cleanupDir(entry);
}

function applyDownloadProgress(job: BroadcastJob, progress: YtDlpProgress) {
  let percent: number | null = null;
  if (typeof progress.fragment_count === "number" && progress.fragment_count > 0) {
    const index = typeof progress.fragment_index === "number" ? progress.fragment_index : 0;
    percent = (index / progress.fragment_count) * 100;
  } else if (typeof progress._percent === "number") {
    percent = progress._percent;
  } else if (progress.total_bytes && progress.downloaded_bytes) {
    percent = (progress.downloaded_bytes / progress.total_bytes) * 100;
  }
  job.progress = percent === null ? null : Math.max(0, Math.min(99, percent));
  if (typeof progress.downloaded_bytes === "number") job.downloadedBytes = progress.downloaded_bytes;
  const total = progress.total_bytes ?? progress.total_bytes_estimate;
  if (typeof total === "number" && total > 0) job.totalBytes = total;
  if (typeof progress.speed === "number" && progress.speed > 0) job.speedBps = progress.speed;
  if (typeof progress.eta === "number" && progress.eta > 0) job.etaSec = progress.eta;
}

async function probeDuration(
  entry: Entry,
  ffmpegPath: string,
  inputPath: string,
): Promise<number | null> {
  const ffprobe = findBinary("ffprobe", [dirname(ffmpegPath)]);
  if (!ffprobe) return null;
  const result = await runProcess(
    entry,
    ffprobe,
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", inputPath],
    { timeoutMs: 15_000, captureStdout: true },
  );
  if (entry.cancelRequested || result.code !== 0) return null;
  const value = Number.parseFloat(result.stdout.trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

function findDownloadedFile(dir: string): string | null {
  const files = readdirSync(dir).filter(
    (name) => name.startsWith("source.") && !name.endsWith(".part") && !name.endsWith(".ytdl"),
  );
  const preferred = files.find((name) => name.endsWith(".mp4")) ?? files[0];
  return preferred ? join(dir, preferred) : null;
}

async function runJob(entry: Entry): Promise<void> {
  const job = entry.job;
  job.status = "probing";
  job.startedAt = Date.now();
  job.error = null;
  job.note = null;
  if (entry.cancelRequested) return;

  const ytdlp = findBinary("yt-dlp");
  if (!ytdlp) {
    throw new Error(
      "yt-dlp가 설치되어 있지 않습니다. 터미널에서 `brew install yt-dlp`를 실행한 뒤 다시 시도해 주세요.",
    );
  }

  // 1) Metadata (also tells us whether this is a replay, a live stream, or upcoming).
  const probe = await runProcess(entry, ytdlp, ["--no-warnings", "--no-playlist", "-J", job.url], {
    timeoutMs: 60_000,
    captureStdout: true,
  });
  if (entry.cancelRequested) return;
  if (probe.timedOut) throw new Error("방송 정보를 확인하는 시간이 너무 오래 걸립니다.");
  if (probe.code !== 0) throw new Error(friendlyYtDlpError(probe.stderr || probe.stdout));

  let info: YtDlpInfo;
  try {
    info = JSON.parse(probe.stdout) as YtDlpInfo;
  } catch {
    throw new Error("방송 정보를 읽지 못했습니다.");
  }

  if (info.live_status === "is_upcoming") {
    const when =
      typeof info.release_timestamp === "number"
        ? ` (예정: ${new Date(info.release_timestamp * 1000).toLocaleString("ko-KR")})`
        : "";
    throw new Error(`아직 시작하지 않은 방송입니다${when}. 방송이 시작된 뒤 다시 추가해 주세요.`);
  }
  if (!Array.isArray(info.formats) || info.formats.length === 0) {
    throw new Error("내려받을 수 있는 방송 스트림을 찾지 못했습니다.");
  }

  job.title = info.title?.trim() || "X Broadcast";
  job.uploader = info.uploader?.trim() || "";
  job.thumbnail =
    info.thumbnail || info.thumbnails?.map((item) => item.url).filter(Boolean).at(-1) || "";
  job.isLive = info.live_status === "is_live" || info.is_live === true;
  job.durationSec = typeof info.duration === "number" ? info.duration : null;

  // 2) Download with yt-dlp (best MP4; HLS replay/live stream capture).
  job.status = "downloading";
  job.progress = 0;
  job.downloadedBytes = 0;
  job.totalBytes = null;
  job.speedBps = null;
  job.etaSec = null;

  const download = await runProcess(
    entry,
    ytdlp,
    [
      "--no-warnings",
      "--no-playlist",
      "--newline",
      "--progress-template",
      "download:xdl-progress:%(progress)j",
      "-f",
      "best[ext=mp4]/best",
      "-o",
      "source.%(ext)s",
      job.url,
    ],
    {
      cwd: entry.dir,
      onStdoutLine(line) {
        if (!line.startsWith("xdl-progress:")) return;
        try {
          applyDownloadProgress(job, JSON.parse(line.slice("xdl-progress:".length)) as YtDlpProgress);
        } catch {
          // Ignore a malformed progress line and wait for the next one.
        }
      },
    },
  );
  if (entry.cancelRequested) return;
  if (download.code !== 0) throw new Error(friendlyYtDlpError(download.stderr));

  const sourcePath = findDownloadedFile(entry.dir);
  if (!sourcePath) throw new Error("yt-dlp가 파일을 만들지 못했습니다.");
  const sourceSize = statSync(sourcePath).size;
  if (sourceSize === 0) throw new Error("내려받은 파일이 비어 있습니다.");

  entry.filePath = sourcePath;
  job.outputKind = "mp4";
  job.downloadedBytes = sourceSize;
  job.totalBytes = sourceSize;
  job.fileSize = sourceSize;
  job.progress = 100;
  job.speedBps = null;
  job.etaSec = null;

  // 3) Optional WEBM conversion on the server with ffmpeg.
  if (job.webm) {
    job.status = "converting";
    job.progress = 0;

    const ffmpeg = findBinary("ffmpeg");
    if (!ffmpeg) {
      job.note = "ffmpeg가 없어 WEBM으로 변환하지 못했습니다. MP4로 제공합니다.";
    } else {
      const duration = job.durationSec ?? (await probeDuration(entry, ffmpeg, sourcePath));
      if (entry.cancelRequested) return;
      if (duration !== null) job.durationSec = duration;

      const outPath = join(entry.dir, "output.webm");
      const conversion = await runProcess(
        entry,
        ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-nostdin",
          "-y",
          "-i",
          sourcePath,
          "-c:v",
          "libvpx-vp9",
          "-crf",
          "32",
          "-b:v",
          "0",
          "-deadline",
          "good",
          "-cpu-used",
          "2",
          "-row-mt",
          "1",
          "-c:a",
          "libopus",
          "-b:a",
          "128k",
          "-progress",
          "pipe:1",
          "-nostats",
          outPath,
        ],
        {
          cwd: entry.dir,
          onStdoutLine(line) {
            const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
            if (!match || !duration) return;
            const seconds = Number(match[1]) / 1_000_000;
            const ratio = seconds / duration;
            job.progress = Math.max(0, Math.min(99, ratio * 100));
            job.downloadedBytes = Math.min(sourceSize, Math.round(Math.max(0, ratio) * sourceSize));
          },
        },
      );
      if (entry.cancelRequested) return;

      const converted = existsSync(outPath) ? statSync(outPath).size : 0;
      if (conversion.code !== 0 || converted === 0) {
        rmSync(outPath, { force: true });
        job.note = "WEBM 변환에 실패해 MP4로 제공합니다.";
      } else {
        rmSync(sourcePath, { force: true });
        entry.filePath = outPath;
        job.outputKind = "webm";
        job.fileSize = converted;
        job.progress = 100;
      }
    }
  }

  job.outputName = `${sanitizeName(job.uploader || "x")}_${job.broadcastId}.${job.outputKind ?? "mp4"}`;
  job.status = "done";
  job.finishedAt = Date.now();
  job.progress = 100;
  job.speedBps = null;
  job.etaSec = null;
}

async function drain(state: QueueState) {
  if (state.draining) return;
  state.draining = true;
  try {
    for (;;) {
      const next = [...state.jobs.values()].find(
        (entry) => entry.job.status === "queued" && !entry.cancelRequested,
      );
      if (!next) break;
      try {
        await runJob(next);
      } catch (error) {
        finishWithError(next, error);
      }
      if (next.cancelRequested) cleanupDir(next);
    }
  } finally {
    state.draining = false;
  }
}

function purgeOld(state: QueueState) {
  const now = Date.now();
  for (const entry of [...state.jobs.values()]) {
    const { status, finishedAt } = entry.job;
    if (status === "done" || status === "error" || status === "canceled") {
      if (finishedAt && now - finishedAt > FINISHED_TTL_MS) removeEntry(entry);
    }
  }
}

function parseBroadcastUrl(raw: string): { broadcastId: string; url: string } {
  const broadcastId = broadcastIdFromUrl(raw.trim());
  if (!broadcastId || !/^[A-Za-z0-9_-]{5,}$/.test(broadcastId)) {
    throw new Error("X Broadcast 링크가 아닙니다. x.com/i/broadcasts/… 형태를 넣어 주세요.");
  }
  return { broadcastId, url: `https://x.com/i/broadcasts/${broadcastId}` };
}

export function enqueueBroadcast(inputUrl: string, options: { webm: boolean }): BroadcastJob {
  const state = getState();
  purgeOld(state);
  const { broadcastId, url } = parseBroadcastUrl(inputUrl);

  const active = [...state.jobs.values()].find(
    (entry) =>
      entry.job.broadcastId === broadcastId &&
      ["queued", "probing", "downloading", "converting"].includes(entry.job.status),
  );
  if (active) return { ...active.job };

  const activeCount = [...state.jobs.values()].filter((entry) =>
    ["queued", "probing", "downloading", "converting"].includes(entry.job.status),
  ).length;
  if (activeCount >= MAX_ACTIVE_JOBS) {
    throw new Error(`대기열이 가득 찼습니다. 최대 ${MAX_ACTIVE_JOBS}개까지 동시에 대기할 수 있습니다.`);
  }

  const dir = mkdtempSync(join(BASE_DIR, "job-"));
  const job: BroadcastJob = {
    id: randomUUID(),
    broadcastId,
    url,
    status: "queued",
    title: "",
    uploader: "",
    thumbnail: "",
    durationSec: null,
    isLive: false,
    webm: options.webm,
    progress: null,
    downloadedBytes: 0,
    totalBytes: null,
    speedBps: null,
    etaSec: null,
    fileSize: null,
    outputKind: null,
    outputName: null,
    note: null,
    error: null,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
  };
  state.jobs.set(job.id, { job, dir, filePath: null, child: null, cancelRequested: false });
  void drain(state);
  return { ...job };
}

export function listBroadcasts(): BroadcastJob[] {
  const state = getState();
  purgeOld(state);
  return [...state.jobs.values()].map((entry) => ({ ...entry.job }));
}

export function cancelBroadcast(id: string): BroadcastJob {
  const state = getState();
  const entry = state.jobs.get(id);
  if (!entry) throw new Error("대기열에서 해당 방송을 찾을 수 없습니다.");
  const job = entry.job;
  if (job.status === "done" || job.status === "error" || job.status === "canceled") return { ...job };

  const wasQueued = job.status === "queued";
  entry.cancelRequested = true;
  job.status = "canceled";
  job.finishedAt = Date.now();
  job.progress = null;
  job.speedBps = null;
  job.etaSec = null;
  job.note = "사용자가 취소했습니다.";

  const child = entry.child;
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 3000);
    timer.unref();
  }
  if (wasQueued) cleanupDir(entry);
  return { ...job };
}

export function removeBroadcast(id: string): void {
  const state = getState();
  const entry = state.jobs.get(id);
  if (!entry) return;
  if (["queued", "probing", "downloading", "converting"].includes(entry.job.status)) {
    throw new Error("진행 중인 방송은 먼저 취소해 주세요.");
  }
  removeEntry(entry);
}

export function getBroadcastDownload(
  id: string,
): { path: string; name: string; kind: "webm" | "mp4" } | null {
  const entry = getState().jobs.get(id);
  if (!entry || entry.job.status !== "done" || !entry.filePath || !entry.job.outputKind) return null;
  if (!existsSync(entry.filePath)) return null;
  return {
    path: entry.filePath,
    name: entry.job.outputName ?? `${entry.job.broadcastId}.${entry.job.outputKind}`,
    kind: entry.job.outputKind,
  };
}
