import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";

const CORE_CANDIDATES = [
  "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm",
  "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm",
];

let ffmpegPromise: Promise<FFmpeg> | null = null;
let convertQueue: Promise<unknown> = Promise.resolve();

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

export async function fetchMedia(url: string, cookie?: string): Promise<Blob> {
  const prefix = previewPathPrefix(location.hostname, location.pathname) ?? "";
  // Same-origin proxy first: video.twimg.com rejects browser fetches without
  // the x.com referer that the server route sends.
  let proxyError = "";
  try {
    const proxyResponse = await fetch(`${prefix}/api/media`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, cookie }),
    });
    if (proxyResponse.ok) return proxyResponse.blob();
    proxyError = (await proxyResponse.text()).trim();
  } catch {
    // Proxy unreachable -> try the media host directly below.
  }

  try {
    const response = await fetch(url);
    if (response.ok) return response.blob();
  } catch {
    // CORS or network block.
  }

  throw new Error(proxyError || "파일을 받지 못했습니다. 잠시 후 다시 시도해 주세요.");
}

export async function imageToWebp(src: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(src);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("변환할 수 없습니다.");
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const out = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((value) => resolve(value), "image/webp", 0.9);
  });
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

export function mediaToWebm(src: Blob, onProgress: (ratio: number) => void): Promise<Blob> {
  return runExclusive(async () => {
    const bytes = new Uint8Array(await src.arrayBuffer());
    let lastError: unknown = null;

    for (const args of WEBM_ATTEMPTS) {
      let ffmpeg: FFmpeg | null = null;
      let broken = false;
      const handler = ({ progress }: { progress: number }) => onProgress(progress);
      try {
        ffmpeg = await loadFfmpeg();
        ffmpeg.on("progress", handler);
        await ffmpeg.writeFile("in.mp4", bytes);
        const code = await ffmpeg.exec(args);
        if (code !== 0) {
          lastError = new Error(`FFmpeg 종료 코드 ${code}`);
          continue;
        }
        const data = await ffmpeg.readFile("out.webm");
        const output = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
        if (output.byteLength === 0) {
          lastError = new Error("빈 WEBM 파일이 만들어졌습니다.");
          continue;
        }
        const copy = new Uint8Array(output.byteLength);
        copy.set(output);
        return new Blob([copy], { type: "video/webm" });
      } catch (error) {
        // A wasm trap (memory access out of bounds, abort) leaves the instance unusable.
        lastError = error;
        broken = true;
        resetFfmpeg();
      } finally {
        if (ffmpeg && !broken) {
          ffmpeg.off("progress", handler);
          await ffmpeg.deleteFile("in.mp4").catch(() => {});
          await ffmpeg.deleteFile("out.webm").catch(() => {});
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error("WEBM 변환에 실패했습니다.");
  });
}

export function saveBlob(blob: Blob, filename: string) {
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
