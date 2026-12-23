import { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";

const CORE_BASE = `${import.meta.env.BASE_URL}ffmpeg`;

let ffmpegPromise: Promise<FFmpeg> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function dispose(ffmpeg: FFmpeg) {
  try {
    ffmpeg.terminate();
  } catch {
    // Already disposed after a wasm crash.
  }
}

function reset() {
  const stale = ffmpegPromise;
  ffmpegPromise = null;
  stale?.then(dispose).catch(() => {});
}

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

function loadFfmpeg(): Promise<FFmpeg> {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const ffmpeg = new FFmpeg();
      await ffmpeg.load({
        coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, "text/javascript"),
        wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, "application/wasm"),
      });
      return ffmpeg;
    })().catch((error: unknown) => {
      ffmpegPromise = null;
      throw error;
    });
  }
  return ffmpegPromise;
}

/** PNG/JPG → WEBP through the platform encoder (fast, no wasm). */
export async function imageToWebp(src: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(src);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("이미지를 변환할 수 없습니다.");
  }
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const output = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((value) => resolve(value), "image/webp", 0.9);
  });
  if (!output) throw new Error("이 기기에서는 WEBP 저장을 지원하지 않습니다.");
  return output;
}

const WEBM_ATTEMPTS: string[][] = [
  // VP8 + Vorbis is the reliable pair in the single-thread wasm core.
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
  // Audio-less input, or audio codecs Vorbis cannot take.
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
        const output =
          data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
        if (output.byteLength === 0) {
          lastError = new Error("빈 WEBM 파일이 만들어졌습니다.");
          continue;
        }
        const copy = new Uint8Array(output.byteLength);
        copy.set(output);
        return new Blob([copy], { type: "video/webm" });
      } catch (error) {
        lastError = error;
        broken = true;
        reset();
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
