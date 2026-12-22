import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { createFileRoute } from "@tanstack/react-router";
import {
  cancelBroadcast,
  enqueueBroadcast,
  getBroadcastDownload,
  listBroadcasts,
  removeBroadcast,
} from "@/lib/broadcast-queue.server";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function contentDisposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export const Route = createFileRoute("/api/broadcast")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const downloadId = url.searchParams.get("download");
        if (downloadId) {
          const file = getBroadcastDownload(downloadId);
          if (!file) {
            return new Response("파일을 찾을 수 없습니다. 대기열이 초기화됐거나 아직 준비되지 않았습니다.", {
              status: 404,
              headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
            });
          }
          const size = statSync(file.path).size;
          const stream = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": file.kind === "webm" ? "video/webm" : "video/mp4",
              "content-length": String(size),
              "content-disposition": contentDisposition(file.name),
              "cache-control": "no-store",
            },
          });
        }
        return json({ jobs: listBroadcasts() });
      },

      POST: async ({ request }) => {
        let body: { action?: string; url?: string; id?: string; webm?: boolean };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return json({ error: "요청 형식이 올바르지 않습니다." }, 400);
        }

        try {
          switch (body.action) {
            case "enqueue": {
              const inputUrl = typeof body.url === "string" ? body.url.trim() : "";
              if (inputUrl.length < 8 || inputUrl.length > 600) {
                return json({ error: "방송 링크를 확인해 주세요." }, 400);
              }
              const job = enqueueBroadcast(inputUrl, { webm: body.webm === true });
              return json({ job, jobs: listBroadcasts() });
            }
            case "cancel": {
              if (!body.id) return json({ error: "취소할 방송 id가 없습니다." }, 400);
              const job = cancelBroadcast(body.id);
              return json({ job, jobs: listBroadcasts() });
            }
            case "remove": {
              if (!body.id) return json({ error: "지울 방송 id가 없습니다." }, 400);
              removeBroadcast(body.id);
              return json({ jobs: listBroadcasts() });
            }
            default:
              return json({ error: "알 수 없는 요청입니다." }, 400);
          }
        } catch (error) {
          return json({ error: errorMessage(error, "방송 대기열 처리에 실패했습니다.") }, 400);
        }
      },
    },
  },
});
