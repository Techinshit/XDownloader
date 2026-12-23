import { httpRequest } from "./http";
import { isBroadcastUrl, parseFxStatus, parseVxStatus, tweetIdFromUrl } from "./tweet";
import type { TweetCard } from "./types";
import { fetchWithSession, readSession } from "./xsession";

const UA =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

/** Resolves x.com links (including t.co and /i/ redirects) to a tweet id. */
async function resolveTweetId(input: string): Promise<string> {
  const trimmed = input.trim();
  const direct = tweetIdFromUrl(trimmed);
  if (direct) return direct;
  if (isBroadcastUrl(trimmed)) throw broadcastError();

  let current = trimmed;
  if (!/^https?:\/\//i.test(current)) current = `https://${current}`;

  // Native HTTP follows redirects and reports the final URL, so a single
  // request is enough for t.co / /i/ links.
  for (let hop = 0; hop < 4; hop += 1) {
    const found = tweetIdFromUrl(current);
    if (found) return found;
    if (isBroadcastUrl(current)) throw broadcastError();

    const response = await httpRequest(current, {
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" },
      timeoutMs: 15_000,
    });
    const finalUrl = response.url || current;
    const fromFinal = tweetIdFromUrl(finalUrl);
    if (fromFinal) return fromFinal;

    // Some redirects land on an HTML page that links to the status.
    if (typeof response.data === "string") {
      const fromHtml = response.data.match(/status(?:es)?\/(\d{5,})/);
      if (fromHtml?.[1]) return fromHtml[1];
    }
    if (finalUrl === current) break;
    current = finalUrl;
  }

  throw new Error("X 게시물 링크가 아닙니다. x.com/…/status/… 형태를 넣어 주세요.");
}

function broadcastError(): Error {
  return new Error(
    "Broadcast(라이브/다시보기)는 모바일 앱에서 지원하지 않습니다. 일반 게시물 링크를 사용해 주세요.",
  );
}

async function fetchPublic(id: string): Promise<TweetCard> {
  const endpoints = [
    `https://api.fxtwitter.com/2/status/${id}`,
    `https://api.vxtwitter.com/Twitter/status/${id}`,
  ];

  let lastError: Error | null = null;
  for (const endpoint of endpoints) {
    try {
      const response = await httpRequest(endpoint, {
        headers: { accept: "application/json", "user-agent": UA },
        timeoutMs: 15_000,
      });

      if (response.status === 404) {
        lastError = new Error(
          "게시물을 찾지 못했습니다. 삭제되었거나 비공개/성인·민감 글일 수 있습니다. 쿠키를 넣고 다시 시도해 주세요.",
        );
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        lastError = new Error("게시물 정보를 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.");
        continue;
      }

      if (endpoint.includes("vxtwitter.com")) {
        try {
          return parseVxStatus(response.data, id);
        } catch (error) {
          lastError = error instanceof Error ? error : lastError;
          continue;
        }
      }
      return parseFxStatus(response.data);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("게시물 정보를 가져오지 못했습니다.");
    }
  }

  throw lastError ?? new Error("게시물 정보를 가져오지 못했습니다.");
}

/**
 * Public APIs first; when a cookie is supplied the authenticated GraphQL call
 * runs first so sensitive/age-gated posts resolve, then falls back to public.
 */
export async function resolveTweet(input: string, rawCookie = ""): Promise<TweetCard> {
  const cookie = rawCookie.trim();
  if (cookie.length > 200_000) throw new Error("쿠키 내용이 너무 큽니다.");

  const id = await resolveTweetId(input);
  const session = cookie ? readSession(cookie) : null;

  if (cookie && !session) {
    throw new Error(
      "쿠키에서 auth_token과 ct0를 찾지 못했습니다. auth_token=…; ct0=… 형식이나 cookies.txt 파일을 사용해 주세요.",
    );
  }

  if (session) {
    try {
      return await fetchWithSession(id, session);
    } catch (error) {
      try {
        return await fetchPublic(id);
      } catch {
        throw error;
      }
    }
  }

  return fetchPublic(id);
}
