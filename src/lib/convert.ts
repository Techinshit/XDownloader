import { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";

const CORE_CANDIDATES = [
  "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm",
  "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm",
];

let ffmpegPromise: Promise<FFmpeg> | null = null;
let convertQueue: Promise<unknown> = Promise.resolve();

export type FetchMediaOptions = {
  cookie?: string;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number | null) => void;
};

export type SaveDirectory = {
  name?: string;
  queryPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

export function abortedError(): DOMException {
  return new DOMException("작업이 취소되었습니다.", "AbortError");
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function disposeFfmpeg(ffmpeg: FFmpeg) {
  try {
    ffmpeg.terminate();
  } catch {
    // Already disposed after a wasm crash.
  }
}

function resetFfmpeg() {
  const stale = ffmpegPromise;
  ffmpegPromise = null;
  stale?.then(disposeFfmpeg).catch(() => {});
}

/** FFmpeg.wasm uses a single worker: run one conversion at a time. */
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = convertQueue.then(task, task);
  convertQueue = next.catch(() => {});
  return next;
}

function loadFfmpeg(): Promise<FFmpeg> {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      let lastError: unknown = null;
      for (const base of CORE_CANDIDATES) {
        const ffmpeg = new FFmpeg();
        try {
          await ffmpeg.load({
            coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
            wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
          });
          return ffmpeg;
        } catch (err) {
          lastError = err;
          disposeFfmpeg(ffmpeg);
        }
      }
      throw lastError ?? new Error("FFmpeg 코어를 불러오지 못했습니다.");
    })().catch((error: unknown) => {
      ffmpegPromise = null;
      throw error;
    });
  }
  return ffmpegPromise;
}

async function readBlobWithProgress(
  response: Response,
  options: FetchMediaOptions,
): Promise<Blob> {
  const { signal, onProgress } = options;
  const rawTotal = Number(response.headers.get("content-length") ?? "");
  const total = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : null;
  if (!response.body) {
    const blob = await response.blob();
    if (signal?.aborted) throw abortedError();
    onProgress?.(blob.size, total ?? blob.size);
    return blob;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw abortedError();
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
      }
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // Already closed/cancelled.
    }
    if (signal?.aborted) throw abortedError();
    throw error;
  }
  if (signal?.aborted) throw abortedError();
  const type = response.headers.get("content-type") ?? "application/octet-stream";
  return new Blob(chunks as BlobPart[], { type });
}

export async function fetchMedia(url: string, options: FetchMediaOptions = {}): Promise<Blob> {
  const { cookie, signal } = options;
  if (signal?.aborted) throw abortedError();

  // Same-origin proxy first: video.twimg.com rejects browser fetches without
  // the x.com referer that the server route sends.
  let proxyError = "";
  try {
    const proxyResponse = await fetch("/api/media", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, cookie }),
      signal,
    });
    if (proxyResponse.ok) return await readBlobWithProgress(proxyResponse, options);
    proxyError = (await proxyResponse.text()).trim();
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw abortedError();
    // Proxy unreachable -> try the media host directly below.
  }

  if (signal?.aborted) throw abortedError();
  try {
    const response = await fetch(url, { signal });
    if (response.ok) return await readBlobWithProgress(response, options);
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw abortedError();
    // CORS or network block.
  }

  throw new Error(proxyError || "파일을 받지 못했습니다. 잠시 후 다시 시도해 주세요.");
}

export async function imageToWebp(src: Blob, signal?: AbortSignal): Promise<Blob> {
  if (signal?.aborted) throw abortedError();
  const bitmap = await createImageBitmap(src);
  if (signal?.aborted) {
    bitmap.close();
    throw abortedError();
  }
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("변환할 수 없습니다.");
  }
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const out = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((value) => resolve(value), "image/webp", 0.9);
  });
  if (signal?.aborted) throw abortedError();
  if (!out) throw new Error("이 브라우저는 WEBP 저장을 지원하지 않습니다.");
  return out;
}

const WEBM_ATTEMPTS: string[][] = [
  // VP8 + Vorbis is the reliable combination in the single-thread wasm core.
  // (libvpx-vp9 runs out of bounds in ffmpeg-core 0.12.6, so it is not tried.)
  [
    "-i",
    "in.mp4",
    "-c:v",
    "libvpx",
    "-crf",
    "12",
    "-b:v",
    "2M",
    "-deadline",
    "realtime",
    "-cpu-used",
    "4",
    "-c:a",
    "libvorbis",
    "-b:a",
    "128k",
    "out.webm",
  ],
  // Audio-less input or a source whose audio codec Vorbis cannot take.
  [
    "-i",
    "in.mp4",
    "-c:v",
    "libvpx",
    "-crf",
    "12",
    "-b:v",
    "2M",
    "-deadline",
    "realtime",
    "-cpu-used",
    "4",
    "-an",
    "out.webm",
  ],
];

export function mediaToWebm(
  src: Blob,
  onProgress: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  return runExclusive(async () => {
    if (signal?.aborted) throw abortedError();
    const bytes = new Uint8Array(await src.arrayBuffer());
    let lastError: unknown = null;

    for (const args of WEBM_ATTEMPTS) {
      if (signal?.aborted) throw abortedError();
      let ffmpeg: FFmpeg | null = null;
      let broken = false;
      let aborted = false;
      const handler = ({ progress }: { progress: number }) => {
        if (!aborted) onProgress(progress);
      };
      const onAbort = () => {
        aborted = true;
        broken = true;
        if (ffmpeg) disposeFfmpeg(ffmpeg);
      };
      try {
        ffmpeg = await loadFfmpeg();
        if (signal?.aborted) throw abortedError();
        ffmpeg.on("progress", handler);
        await ffmpeg.writeFile("in.mp4", bytes);
        if (signal?.aborted) throw abortedError();
        signal?.addEventListener("abort", onAbort, { once: true });
        const code = await ffmpeg.exec(args);
        if (aborted || signal?.aborted) throw abortedError();
        if (code !== 0) {
          lastError = new Error(`FFmpeg 종료 코드 ${code}`);
          continue;
        }
        const data = await ffmpeg.readFile("out.webm");
        if (aborted || signal?.aborted) throw abortedError();
        const output = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
        if (output.byteLength === 0) {
          lastError = new Error("빈 WEBM 파일이 만들어졌습니다.");
          continue;
        }
        const copy = new Uint8Array(output.byteLength);
        copy.set(output);
        return new Blob([copy], { type: "video/webm" });
      } catch (error) {
        if (aborted || signal?.aborted || isAbortError(error)) {
          broken = true;
          resetFfmpeg();
          throw abortedError();
        }
        // A wasm trap (memory access out of bounds, abort) leaves the instance unusable.
        lastError = error;
        broken = true;
        resetFfmpeg();
      } finally {
        signal?.removeEventListener("abort", onAbort);
        if (ffmpeg && !broken) {
          ffmpeg.off("progress", handler);
          await ffmpeg.deleteFile("in.mp4").catch(() => {});
          await ffmpeg.deleteFile("out.webm").catch(() => {});
        }
      }
    }

    if (signal?.aborted) throw abortedError();
    throw lastError instanceof Error ? lastError : new Error("WEBM 변환에 실패했습니다.");
  });
}

export async function saveBlob(
  blob: Blob,
  filename: string,
  directory?: SaveDirectory | null,
): Promise<void> {
  if (directory) {
    if (directory.queryPermission) {
      let permission = await directory.queryPermission({ mode: "readwrite" });
      if (permission !== "granted" && directory.requestPermission) {
        permission = await directory.requestPermission({ mode: "readwrite" });
      }
      if (permission !== "granted") {
        throw new Error("저장 폴더에 쓰기 권한이 없습니다. 폴더를 다시 선택해 주세요.");
      }
    }
    const handle = await directory.getFileHandle(filename, { create: true });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return;
  }

  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
