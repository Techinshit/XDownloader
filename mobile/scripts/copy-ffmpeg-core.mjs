// Copies the FFmpeg.wasm single-thread core into public/ffmpeg so the APK
// works offline and never depends on a CDN.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const coreDir = join(root, "node_modules", "@ffmpeg", "core", "dist", "esm");
const outDir = join(root, "public", "ffmpeg");

if (!existsSync(coreDir)) {
  console.log("[copy-ffmpeg] @ffmpeg/core 가 아직 설치되지 않았습니다. 건너뜁니다.");
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });

const wanted = ["ffmpeg-core.js", "ffmpeg-core.wasm"];
for (const name of wanted) {
  const from = join(coreDir, name);
  if (!existsSync(from)) {
    console.warn(`[copy-ffmpeg] ${name} 이(가) 없습니다.`);
    continue;
  }
  copyFileSync(from, join(outDir, name));
  console.log(`[copy-ffmpeg] ${name}`);
}

// The jspi/multithread variants are not used (single-thread core only), so
// they are left out to keep the APK smaller.
