import { Capacitor, CapacitorHttp } from "@capacitor/core";

export type HttpResult = {
  status: number;
  /** Final URL after redirects (native only; falls back to the request URL). */
  url: string;
  /** Parsed JSON when the body is JSON, otherwise the raw text. */
  data: unknown;
  text: string;
};

export type HttpOptions = {
  method?: string;
  headers?: Record<string, string>;
  /** JSON body. */
  data?: unknown;
  /** Defaults to 20s. */
  timeoutMs?: number;
};

/**
 * Single request helper that works on Android (CapacitorHttp, no CORS) and in
 * the browser (fetch, for `npm run dev`). x.com does not send CORS headers, so
 * the native path is what makes cookie-authenticated requests possible.
 */
export async function httpRequest(
  url: string,
  options: HttpOptions = {},
): Promise<HttpResult> {
  const method = options.method ?? "GET";
  const timeoutMs = options.timeoutMs ?? 20_000;

  if (Capacitor.isNativePlatform()) {
    const response = await CapacitorHttp.request({
      url,
      method,
      headers: {
        accept: "application/json, text/plain, */*",
        ...options.headers,
      },
      data: options.data,
      responseType: "text",
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    const text = typeof response.data === "string" ? response.data : JSON.stringify(response.data ?? "");
    return {
      status: response.status,
      url: response.url || url,
      data: parseJson(text),
      text,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers: options.headers,
      body: options.data === undefined ? undefined : JSON.stringify(options.data),
      signal: controller.signal,
      redirect: "follow",
    });
    const text = await response.text();
    return {
      status: response.status,
      url: response.url || url,
      data: parseJson(text),
      text,
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return trimmed;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}
