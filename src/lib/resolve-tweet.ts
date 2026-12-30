import { createServerFn } from "@tanstack/react-start";
import { fetchWithSession, readSession } from "@/lib/x-session";
import {
  broadcastIdFromUrl,
  originalPhotoUrl,
  parseFxStatus,
  tweetIdFromUrl,
  type TweetCard,
} from "@/lib/tweet";

async function resolveTarget(input: string): Promise<{ kind: "status" | "broadcast"; id: string }> {
  const trimmed = input.trim();
  const directStatus = tweetIdFromUrl(trimmed);
  if (directStatus) return { kind: "status", id: directStatus };

  const directBroadcast = broadcastIdFromUrl(trimmed);
  if (directBroadcast) return { kind: "broadcast", id: directBroadcast };

  let current = trimmed;
  if (!/^https?:\/\//i.test(current)) current = `https://${current}`;

  for (let hop = 0; hop < 5; hop += 1) {
    const foundStatus = tweetIdFromUrl(current);
    if (foundStatus) return { kind: "status", id: foundStatus };
    const foundBroadcast = broadcastIdFromUrl(current);
    if (foundBroadcast) return { kind: "broadcast", id: foundBroadcast };

    const response = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": "Mozilla/5.0" },
    });
    const location = response.headers.get("location");
    if (!location || response.status < 300 || response.status >= 400) break;
    current = new URL(location, current).toString();
  }

  const foundStatus = tweetIdFromUrl(current);
  if (foundStatus) return { kind: "status", id: foundStatus };
  const foundBroadcast = broadcastIdFromUrl(current);
  if (foundBroadcast) return { kind: "broadcast", id: foundBroadcast };

  throw new Error("X 게시물 링크가 아닙니다. x.com/…/status/… 형태를 넣어 주세요.");
}

async function fetchPublic(id: string): Promise<TweetCard> {
  const endpoints = [
    `https://api.fxtwitter.com/2/status/${id}`,
    `https://api.vxtwitter.com/Twitter/status/${id}`,
  ];

  let lastError: Error | null = null;
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        headers: { accept: "application/json", "user-agent": "Mozilla/5.0" },
      });
      if (response.status === 404) {
        lastError = new Error(
          "게시물을 찾지 못했습니다. 삭제되었거나 비공개/성인·민감 글일 수 있습니다. 쿠키를 넣고 다시 시도해 주세요.",
        );
        continue;
      }
      if (!response.ok) {
        lastError = new Error("게시물 정보를 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.");
        continue;
      }
      const json: unknown = await response.json();
      if (endpoint.includes("vxtwitter.com")) {
        const vx = json as {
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
          .filter((m) => m.url)
          .map((m, idx) => ({
            id: `${id}-${idx}`,
            kind: (m.type === "gif" ? "gif" : m.type === "video" ? "video" : "photo") as "photo" | "video" | "gif",
            url:
              m.type === "image" || m.type === "photo" || !m.type
                ? originalPhotoUrl(m.url!)
                : m.url!,
            thumb: m.thumbnail_url || (m.type === "image" || m.type === "photo" ? m.url! : ""),
            width: m.size?.width ?? 0,
            height: m.size?.height ?? 0,
          }));
        if (items.length > 0) {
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
      } else {
        return parseFxStatus(json);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error("게시물 정보를 가져오지 못했습니다.");
    }
  }
  throw lastError ?? new Error("게시물 정보를 가져오지 못했습니다.");
}

async function fetchBroadcast(broadcastId: string): Promise<TweetCard> {
  const response = await fetch(
    `https://api.fxtwitter.com/i/broadcasts/${encodeURIComponent(broadcastId)}`,
    { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } },
  );
  if (response.ok) {
    try {
      const json: unknown = await response.json();
      return parseFxStatus(json);
    } catch {
      // Fallback below
    }
  }
  throw new Error(
    "X Broadcast(라이브/스페이스 방송) 링크는 일반 게시물 API로 직접 내려받기 어렵습니다. 방송이 트윗으로 공유된 status 링크나 yt-dlp / 스트림 캡처를 사용해 주세요.",
  );
}

export const resolveTweet = createServerFn({ method: "POST" })
  .validator((data: { url: string; cookie?: string }) => {
    const url = data?.url?.trim() ?? "";
    if (url.length < 8 || url.length > 600) throw new Error("링크를 확인해 주세요.");
    const cookie = (data?.cookie ?? "").trim();
    if (cookie.length > 200_000) throw new Error("쿠키 파일이 너무 큽니다.");
    return { url, cookie };
  })
  .handler(async ({ data }): Promise<TweetCard> => {
    const target = await resolveTarget(data.url);
    if (target.kind === "broadcast") {
      return fetchBroadcast(target.id);
    }

    const session = data.cookie ? readSession(data.cookie) : null;
    if (data.cookie && !session) {
      throw new Error(
        "쿠키에서 auth_token과 ct0를 찾지 못했습니다. Chrome Get cookies.txt 파일이나 auth_token=…; ct0=… 형식을 확인해 주세요.",
      );
    }
    if (session) {
      try {
        return await fetchWithSession(target.id, session);
      } catch (error) {
        try {
          return await fetchPublic(target.id);
        } catch {
          throw error;
        }
      }
    }
    return fetchPublic(target.id);
  });
