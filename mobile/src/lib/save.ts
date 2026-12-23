import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Media } from "@capacitor-community/media";
import { imageToWebp, mediaToWebm } from "./convert";
import type { MediaItem } from "./types";

export type SaveStage = "download" | "convert" | "gallery";
export type SaveReporter = (stage: SaveStage, ratio: number) => void;

const FOLDER = "xdl";
const ALBUM_NAME = "XDownloader";
const UA =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

let albumId: string | null = null;

function safeId(id: string): string {
  return id.replace(/[^\w.-]/g, "").slice(0, 48) || "media";
}

function baseName(item: MediaItem): string {
  return `${item.kind === "photo" ? "xdl-photo" : "xdl-video"}-${safeId(item.id)}`;
}

function sourceExtension(item: MediaItem): string {
  if (item.kind !== "photo") return "mp4";
  try {
    const url = new URL(item.url);
    const format = url.searchParams.get("format");
    if (format && /^[a-z0-9]{2,5}$/i.test(format)) return format.toLowerCase();
    const match = url.pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (match) return match[1].toLowerCase();
  } catch {
    // Fall through to the default.
  }
  return "jpg";
}

function mimeFor(ext: string): string {
  switch (ext) {
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "webm":
      return "video/webm";
    case "mp4":
      return "video/mp4";
    default:
      return "image/jpeg";
  }
}

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("파일을 읽지 못했습니다."));
    reader.readAsDataURL(blob);
  });
}

async function readCacheBlob(path: string, mime: string): Promise<Blob> {
  const file = await Filesystem.readFile({ path, directory: Directory.Cache });
  if (typeof file.data !== "string") return file.data;
  return base64ToBlob(file.data, mime);
}

async function writeCacheBlob(path: string, blob: Blob): Promise<string> {
  const data = await blobToBase64(blob);
  await Filesystem.writeFile({ path, directory: Directory.Cache, data, recursive: true });
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
  return uri;
}

async function ensureAlbum(): Promise<string> {
  if (albumId) return albumId;
  const first = await Media.getAlbums();
  const found = first.albums.find((album) => album.name === ALBUM_NAME);
  if (found) {
    albumId = found.identifier;
    return albumId;
  }
  await Media.createAlbum({ name: ALBUM_NAME });
  const second = await Media.getAlbums();
  const created = second.albums.find((album) => album.name === ALBUM_NAME);
  if (!created) {
    throw new Error("갤러리에 XDownloader 앨범을 만들지 못했습니다. 저장 공간을 확인해 주세요.");
  }
  albumId = created.identifier;
  return albumId;
}

async function downloadToCache(
  item: MediaItem,
  fileName: string,
  report: SaveReporter,
): Promise<string> {
  await Filesystem.mkdir({
    path: FOLDER,
    directory: Directory.Cache,
    recursive: true,
  }).catch(() => {});

  const handle: PluginListenerHandle = await Filesystem.addListener("progress", (status) => {
    if (status.url !== item.url) return;
    const total = status.contentLength ?? 0;
    if (total > 0) report("download", Math.min(1, status.bytes / total));
  });

  try {
    await Filesystem.downloadFile({
      url: item.url,
      path: `${FOLDER}/${fileName}`,
      directory: Directory.Cache,
      progress: true,
      recursive: true,
      headers: { "user-agent": UA, referer: "https://x.com/" },
    });
    const { uri } = await Filesystem.getUri({
      path: `${FOLDER}/${fileName}`,
      directory: Directory.Cache,
    });
    return uri;
  } finally {
    await handle.remove().catch(() => {});
  }
}

async function cleanup(paths: string[]) {
  for (const path of paths) {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {});
  }
}

/** Browser fallback for `npm run dev` (no Capacitor plugins available). */
async function saveInBrowser(item: MediaItem, report: SaveReporter): Promise<void> {
  report("download", 0);
  const response = await fetch(item.url);
  if (!response.ok) throw new Error(`파일을 받지 못했습니다 (${response.status})`);
  const blob = await response.blob();
  report("download", 1);

  let output = blob;
  const ext = sourceExtension(item);
  if (item.kind === "photo") {
    report("convert", 0.5);
    output = await imageToWebp(blob);
  }
  const name = `${baseName(item)}.${item.kind === "photo" ? "webp" : ext}`;
  const href = URL.createObjectURL(output);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
  report("gallery", 1);
}

/**
 * Downloads one media item, optionally converts it (photo → WEBP,
 * video/gif → WEBM) and puts the result in the gallery album.
 */
export async function saveMedia(
  item: MediaItem,
  options: { webp: boolean; webm: boolean },
  report: SaveReporter = () => {},
): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    await saveInBrowser(item, report);
    return;
  }

  const ext = sourceExtension(item);
  const sourceName = `${baseName(item)}.${ext}`;
  const temporary: string[] = [`${FOLDER}/${sourceName}`];

  report("download", 0);
  const sourceUri = await downloadToCache(item, sourceName, report);
  report("download", 1);

  let saveUri = sourceUri;

  const wantsConvert = item.kind === "photo" ? options.webp : options.webm;

  if (wantsConvert) {
    report("convert", 0);
    const source = await readCacheBlob(`${FOLDER}/${sourceName}`, mimeFor(ext));
    if (item.kind === "photo") {
      const webp = await imageToWebp(source);
      saveUri = await writeCacheBlob(`${FOLDER}/${baseName(item)}.webp`, webp);
      temporary.push(`${FOLDER}/${baseName(item)}.webp`);
    } else {
      const webm = await mediaToWebm(source, (ratio) => report("convert", ratio));
      saveUri = await writeCacheBlob(`${FOLDER}/${baseName(item)}.webm`, webm);
      temporary.push(`${FOLDER}/${baseName(item)}.webm`);
    }
    report("convert", 1);
  }

  report("gallery", 0);
  const album = await ensureAlbum();
  const fileName = `${baseName(item)}-${Date.now().toString(36)}`;

  try {
    if (item.kind === "photo") {
      await Media.savePhoto({ path: saveUri, albumIdentifier: album, fileName });
    } else {
      await Media.saveVideo({ path: saveUri, albumIdentifier: album, fileName });
    }
  } finally {
    await cleanup(temporary);
  }

  report("gallery", 1);
}
