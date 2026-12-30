export type MediaKind = "photo" | "video" | "gif";

export type MediaItem = {
  id: string;
  kind: MediaKind;
  url: string;
  thumb: string;
  width: number;
  height: number;
};

export type TweetCard = {
  id: string;
  url: string;
  text: string;
  authorName: string;
  authorHandle: string;
  avatar: string;
  items: MediaItem[];
  needsAuth?: boolean;
};

export function tweetIdFromUrl(raw: string): string | null {
  const match = raw.match(/(?:status(?:es)?|broadcasts)\/([A-Za-z0-9_-]{5,})/);
  const candidate = match?.[1] ?? null;
  if (!candidate || !/^\d{5,}$/.test(candidate)) return null;
  return candidate;
}

export function broadcastIdFromUrl(raw: string): string | null {
  const match = raw.match(/broadcasts\/([A-Za-z0-9_-]{5,})/);
  return match?.[1] ?? null;
}

type FxFormat = { url?: string; bitrate?: number; container?: string; content_type?: string };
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
    (f) =>
      f.url &&
      (f.container === "mp4" ||
        f.content_type === "video/mp4" ||
        /\.mp4(\?|$)/i.test(f.url)),
  );
  if (formats.length === 0) return item.url ?? "";
  formats.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return formats[0]?.url ?? item.url ?? "";
}

function kindOf(type: string | undefined): MediaKind {
  if (type === "gif") return "gif";
  if (type === "video" || type === "animated_gif") return type === "animated_gif" ? "gif" : "video";
  return "photo";
}

function collectFxMediaFromStatus(status: Record<string, unknown>, baseId: string): MediaItem[] {
  const media = (status.media ?? {}) as {
    all?: FxMedia[];
    photos?: FxMedia[];
    videos?: FxMedia[];
    mosaic?: { formats?: FxFormat[] };
  };
  const list: FxMedia[] = [
    ...(media.all ?? []),
    ...(media.photos ?? []),
    ...(media.videos ?? []),
  ];

  // Also check quote tweet media if main tweet has none
  const quote = status.quote as Record<string, unknown> | undefined;
  if (list.length === 0 && quote) {
    const qMedia = (quote.media ?? {}) as { all?: FxMedia[]; photos?: FxMedia[]; videos?: FxMedia[] };
    list.push(...(qMedia.all ?? []), ...(qMedia.photos ?? []), ...(qMedia.videos ?? []));
  }

  const seen = new Set<string>();
  const items: MediaItem[] = [];
  list.forEach((item, index) => {
    const url =
      item.type === "photo" || item.type === "image"
        ? originalPhotoUrl(item.url ?? "")
        : bestUrl(item);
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
  const items = collectFxMediaFromStatus(status, id);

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
