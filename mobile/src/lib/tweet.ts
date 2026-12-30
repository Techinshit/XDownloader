import type { MediaItem, MediaKind, TweetCard } from "./types";

export function tweetIdFromUrl(raw: string): string | null {
  const match = raw.match(/status(?:es)?\/([A-Za-z0-9_-]{5,})/);
  const candidate = match?.[1] ?? null;
  if (!candidate || !/^\d{5,}$/.test(candidate)) return null;
  return candidate;
}

export function isBroadcastUrl(raw: string): boolean {
  return /broadcasts\//.test(raw);
}

type FxFormat = {
  url?: string;
  bitrate?: number;
  container?: string;
  content_type?: string;
};

type FxMedia = {
  id?: string;
  type?: string;
  url?: string;
  thumbnail_url?: string;
  width?: number;
  height?: number;
  formats?: FxFormat[];
};

/** Force X photo URLs to the original-resolution variant. */
export function originalPhotoUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.hostname === "pbs.twimg.com" && url.pathname.startsWith("/media/")) {
      url.searchParams.set("name", "orig");
      return url.toString();
    }
  } catch {
    // Keep the URL as-is if it cannot be parsed.
  }
  return raw;
}

function bestUrl(item: FxMedia): string {
  const formats = (item.formats ?? []).filter(
    (format) =>
      format.url &&
      (format.container === "mp4" ||
        format.content_type === "video/mp4" ||
        /\.mp4(\?|$)/i.test(format.url)),
  );
  if (formats.length === 0) return item.url ?? "";
  formats.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return formats[0]?.url ?? item.url ?? "";
}

function kindOf(type: string | undefined): MediaKind {
  if (type === "gif" || type === "animated_gif") return "gif";
  if (type === "video") return "video";
  return "photo";
}

function collectFxMedia(status: Record<string, unknown>, baseId: string): MediaItem[] {
  const media = (status.media ?? {}) as {
    all?: FxMedia[];
    photos?: FxMedia[];
    videos?: FxMedia[];
  };
  const list: FxMedia[] = [
    ...(media.all ?? []),
    ...(media.photos ?? []),
    ...(media.videos ?? []),
  ];

  const quote = status.quote as Record<string, unknown> | undefined;
  if (list.length === 0 && quote) {
    const quoted = (quote.media ?? {}) as {
      all?: FxMedia[];
      photos?: FxMedia[];
      videos?: FxMedia[];
    };
    list.push(...(quoted.all ?? []), ...(quoted.photos ?? []), ...(quoted.videos ?? []));
  }

  const seen = new Set<string>();
  const items: MediaItem[] = [];
  list.forEach((item, index) => {
    const isPhoto = item.type === "photo" || item.type === "image";
    const url = isPhoto ? originalPhotoUrl(item.url ?? "") : bestUrl(item);
    if (!url || seen.has(url)) return;
    seen.add(url);
    const kind = kindOf(item.type);
    items.push({
      id: String(item.id ?? `${baseId}-${index}`),
      kind,
      url,
      thumb: item.thumbnail_url || (kind === "photo" ? url : ""),
      width: item.width ?? 0,
      height: item.height ?? 0,
    });
  });
  return items;
}

export function parseFxStatus(payload: unknown): TweetCard {
  if (!payload || typeof payload !== "object") throw new Error("응답을 읽지 못했습니다.");
  const root = payload as { status?: Record<string, unknown>; tweet?: Record<string, unknown> };
  const status = (root.status ?? root.tweet) as Record<string, unknown> | undefined;
  if (!status) throw new Error("공개 게시물을 찾지 못했습니다.");

  const author = (status.author ?? {}) as Record<string, unknown>;
  const id = String(status.id ?? "");
  const items = collectFxMedia(status, id);
  if (items.length === 0) throw new Error("이 게시물에는 이미지·영상·움짤이 없습니다.");

  return {
    id,
    url: String(status.url ?? ""),
    text: String(status.text ?? ""),
    authorName: String(author.name ?? ""),
    authorHandle: String(author.screen_name ?? author.username ?? ""),
    avatar: String(author.avatar_url ?? ""),
    items,
  };
}

/** vxtwitter fallback response shape. */
export function parseVxStatus(payload: unknown, id: string): TweetCard {
  const vx = payload as {
    tweetID?: string;
    text?: string;
    user_name?: string;
    user_screen_name?: string;
    media_extended?: Array<{
      type?: string;
      url?: string;
      thumbnail_url?: string;
      size?: { width?: number; height?: number };
    }>;
  };

  const items = (vx.media_extended ?? [])
    .filter((media) => media.url)
    .map((media, index) => ({
      id: `${id}-${index}`,
      kind: kindOf(media.type),
      url:
        media.type === "image" || media.type === "photo" || !media.type
          ? originalPhotoUrl(media.url!)
          : media.url!,
      thumb: media.thumbnail_url || (media.type === "image" || media.type === "photo" ? media.url! : ""),
      width: media.size?.width ?? 0,
      height: media.size?.height ?? 0,
    }));

  if (items.length === 0) throw new Error("이 게시물에는 이미지·영상·움짤이 없습니다.");

  return {
    id: vx.tweetID ?? id,
    url: `https://x.com/i/status/${id}`,
    text: vx.text ?? "",
    authorName: vx.user_name ?? "",
    authorHandle: vx.user_screen_name ?? "",
    avatar: "",
    items,
  };
}
