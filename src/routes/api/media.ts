import { createFileRoute } from "@tanstack/react-router";
import { assertMediaUrl, readSession } from "@/lib/x-session";

export const Route = createFileRoute("/api/media")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: { url?: string; cookie?: string };
        try {
          body = (await request.json()) as { url?: string; cookie?: string };
        } catch {
          return new Response("요청 형식이 올바르지 않습니다.", { status: 400 });
        }
        let target: URL;
        try {
          target = assertMediaUrl(body.url ?? "");
        } catch (error) {
          const message = error instanceof Error ? error.message : "주소 오류";
          return new Response(message, { status: 400 });
        }
        const headers: Record<string, string> = {
          "user-agent": "Mozilla/5.0",
          referer: "https://x.com/",
        };
        if (body.cookie?.trim()) {
          const session = readSession(body.cookie);
          if (!session) return new Response("auth_token과 ct0가 필요합니다.", { status: 400 });
          headers.cookie = session.cookie;
        }
        const upstream = await fetch(target, { headers });
        if (!upstream.ok || !upstream.body) {
          return new Response("미디어를 받지 못했습니다. 쿠키가 필요하거나 만료됐을 수 있습니다.", {
            status: upstream.status || 502,
          });
        }
        const type = upstream.headers.get("content-type") ?? "application/octet-stream";
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "content-type": type,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
