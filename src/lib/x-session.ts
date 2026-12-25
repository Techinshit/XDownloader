import { type MediaItem, type MediaKind, type TweetCard } from "@/lib/tweet";

// Public X web-client bearer token (not a user credential). Override with
// VITE_X_BEARER_TOKEN if X rotates it without waiting for an app update.
const DEFAULT_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
const BEARER = import.meta.env.VITE_X_BEARER_TOKEN?.trim() || DEFAULT_BEARER;

const QUERY_IDS = [
  "U8lc5aomF5krJzZ9vJ9wxg",
  "7xflPyRiUxGVbJd4uWmbfg",
  "0b6x52Giengagement",
  "2ICDhaQ7n4__paspirational",
  "VwSCt3_ij9nH6a0f7b3u9Q",
];

const FEATURES: Record<string, boolean> = {
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  tweetypie_unmention_optimization_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  rweb_video_timestamps_enabled: true,
  responsive_web_media_download_video_enabled: true,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  responsive_web_enhance_cards_enabled: false,
};

export type XSession = { cookie: string; ct0: string };

function decodeCookieValue(rawValue: string): string {
  const trimmed = rawValue.trim().replace(/^"|"$/g, "");
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

/**
 * Supports:
 * - Header / semicolon / newline cookie strings: "auth_token=...; ct0=..."
 * - Chrome "Get cookies.txt LOCALLY" / Netscape format:
 *   domain  flag  path  secure  expiration  name  value
 * - JSON array/object exports from Chrome cookie extensions
 */
export function readSession(raw: string): XSession | null {
  const text = raw.trim();
  if (!text) return null;
  if (text.length > 200_000) {
    throw new Error("쿠키 파일이 너무 큽니다. X(x.com / twitter.com) 쿠키만 넣어 주세요.");
  }

  const map = new Map<string, string>();

  // 1) JSON cookie export support
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      const entries = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object"
          ? Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({ name, value }))
          : [];
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const domain = String(rec.domain ?? "");
        if (domain && !domain.includes("x.com") && !domain.includes("twitter.com")) continue;
        const name = String(rec.name ?? "").trim();
        const value = decodeCookieValue(String(rec.value ?? ""));
        if (name && value) map.set(name, value);
      }
    } catch {
      // Fall through to text parsing
    }
  }

  // 2) Netscape / Chrome Get cookies.txt format & key=value lines/semicolons
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const tabs = line.split("\t");
    if (tabs.length >= 7) {
      const domain = (tabs[0] ?? "").trim();
      const name = (tabs[5] ?? "").trim();
      const value = decodeCookieValue(tabs.slice(6).join("\t"));
      if (
        (name === "auth_token" || name === "ct0") &&
        (!domain || domain.includes("x.com") || domain.includes("twitter.com")) &&
        value
      ) {
        map.set(name, value);
      }
      continue;
    }

    for (const part of line.split(";")) {
      const index = part.indexOf("=");
      if (index < 1) continue;
      const key = part.slice(0, index).trim();
      const value = decodeCookieValue(part.slice(index + 1));
      if (key && value) map.set(key, value);
    }
  }

  const auth = map.get("auth_token");
  const ct0 = map.get("ct0");
  if (!auth || !ct0) return null;
  if (!/^[\w%-]{10,300}$/.test(auth) || !/^[\w%-]{10,500}$/.test(ct0)) {
    throw new Error("auth_token 또는 ct0 형식이 올바르지 않습니다.");
  }
  return { cookie: `auth_token=${auth}; ct0=${ct0}`, ct0 };
}

type Variant = { bitrate?: number; content_type?: string; url?: string };
type RawMedia = {
  id_str?: string;
  type?: string;
  media_url_https?: string;
  sizes?: { large?: { w?: number; h?: number } };
  video_info?: { variants?: Variant[] };
};

function kindOf(type: string | undefined): MediaKind {
  if (type === "animated_gif") return "gif";
  if (type === "video") return "video";
  return "photo";
}

function mediaUrl(item: RawMedia): string {
  if (item.type === "photo") {
    const base = item.media_url_https ?? "";
    return base ? `${base}?name=orig` : "";
  }
  const variants = (item.video_info?.variants ?? []).filter(
    (variant) => variant.url && (variant.content_type === "video/mp4" || variant.content_type === "application/x-mpegURL"),
  );
  const mp4s = variants.filter((v) => v.content_type === "video/mp4");
  if (mp4s.length > 0) {
    mp4s.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
    return mp4s[0]?.url ?? "";
  }
  return variants[0]?.url ?? "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function collectMediaRecords(node: unknown, bucket: Record<string, unknown>[]) {
  const record = asRecord(node);
  if (!record) {
    if (Array.isArray(node)) node.forEach((child) => collectMediaRecords(child, bucket));
    return;
  }
  const extended = asRecord(record.extended_entities);
  const entities = asRecord(record.entities);
  const hasMedia =
    (extended && Array.isArray(extended.media) && extended.media.length > 0) ||
    (entities && Array.isArray(entities.media) && entities.media.length > 0);
  if (hasMedia) bucket.push(record);
  for (const value of Object.values(record)) collectMediaRecords(value, bucket);
}

function extractMediaFromRecord(record: Record<string, unknown>, tweetId: string): MediaItem[] {
  const extended = asRecord(record.extended_entities);
  const entities = asRecord(record.entities);
  const rawList = (
    Array.isArray(extended?.media)
      ? extended.media
      : Array.isArray(entities?.media)
        ? entities.media
        : []
  ) as RawMedia[];

  return rawList
    .map((item, index): MediaItem | null => {
      const url = mediaUrl(item);
      if (!url) return null;
      const kind = kindOf(item.type);
      return {
        id: item.id_str ?? `${tweetId}-${index}`,
        kind,
        url,
        thumb: kind === "photo" ? url : (item.media_url_https ?? ""),
        width: item.sizes?.large?.w ?? 0,
        height: item.sizes?.large?.h ?? 0,
      };
    })
    .filter((item): item is MediaItem => item !== null);
}

export function tweetFromGraphql(payload: unknown, tweetId: string): TweetCard {
  const records: Record<string, unknown>[] = [];
  collectMediaRecords(payload, records);

  const exact = records.find((item) => item.id_str === tweetId || item.rest_id === tweetId);
  const media = exact ? extractMediaFromRecord(exact, tweetId) : [];

  if (media.length === 0) {
    const seen = new Set<string>();
    for (const rec of records) {
      for (const item of extractMediaFromRecord(rec, tweetId)) {
        if (!seen.has(item.url)) {
          seen.add(item.url);
          media.push(item);
        }
      }
    }
  }

  if (media.length === 0) {
    throw new Error("로그인 세션으로도 미디어를 찾지 못했습니다. 쿠키가 만료됐거나 미디어가 없는 글입니다.");
  }

  let authorName = "";
  let authorHandle = "";
  let avatar = "";
  const users: Record<string, unknown>[] = [];
  const walkUsers = (node: unknown) => {
    const record = asRecord(node);
    if (!record) {
      if (Array.isArray(node)) node.forEach(walkUsers);
      return;
    }
    if (typeof record.screen_name === "string" && typeof record.name === "string") users.push(record);
    for (const value of Object.values(record)) walkUsers(value);
  };
  walkUsers(payload);
  const user = users[0];
  if (user) {
    authorName = String(user.name ?? "");
    authorHandle = String(user.screen_name ?? "");
    avatar = String(user.profile_image_url_https ?? "");
  }

  const legacySource = exact ?? records[0] ?? {};
  return {
    id: tweetId,
    url: authorHandle ? `https://x.com/${authorHandle}/status/${tweetId}` : `https://x.com/i/status/${tweetId}`,
    text: String(legacySource.full_text ?? ""),
    authorName,
    authorHandle,
    avatar,
    items: media,
    needsAuth: true,
  };
}

export async function fetchWithSession(tweetId: string, session: XSession): Promise<TweetCard> {
  const headers = {
    authorization: `Bearer ${BEARER}`,
    "x-csrf-token": session.ct0,
    cookie: session.cookie,
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-active-user": "yes",
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    accept: "application/json",
  };
  const variables = JSON.stringify({
    tweetId,
    withCommunity: false,
    includePromotedContent: false,
    withVoice: false,
  });
  const features = JSON.stringify(FEATURES);
  const fieldToggles = JSON.stringify({ withArticleRichContentState: true, withArticlePlainText: false });
  let lastStatus = 0;
  for (const queryId of QUERY_IDS) {
    const endpoint = new URL(`https://x.com/i/api/graphql/${queryId}/TweetResultByRestId`);
    endpoint.searchParams.set("variables", variables);
    endpoint.searchParams.set("features", features);
    endpoint.searchParams.set("fieldToggles", fieldToggles);
    try {
      const response = await fetch(endpoint, { headers });
      lastStatus = response.status;
      if (response.status === 404 || response.status === 400) continue;
      if (response.status === 401 || response.status === 403) {
        throw new Error("쿠키가 거부됐습니다. x.com에 로그인된 브라우저에서 auth_token과 ct0를 다시 복사해 주세요.");
      }
      if (!response.ok) continue;
      const json: unknown = await response.json();
      return tweetFromGraphql(json, tweetId);
    } catch (error) {
      if (error instanceof Error && error.message.includes("쿠키가 거부됐습니다")) throw error;
    }
  }
  throw new Error(
    lastStatus === 404
      ? "X가 세션 조회를 거절했습니다. 잠시 후 다시 시도해 주세요."
      : "로그인 세션으로 게시물을 열지 못했습니다.",
  );
}

const MEDIA_HOSTS = new Set(["pbs.twimg.com", "video.twimg.com"]);

export function assertMediaUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("주소가 올바르지 않습니다.");
  }
  if (url.protocol !== "https:" || !MEDIA_HOSTS.has(url.hostname)) {
    throw new Error("X 미디어 주소만 받을 수 있습니다.");
  }
  return url;
}
