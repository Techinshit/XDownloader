import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ClipboardPaste,
  Download,
  FolderOpen,
  ImageIcon,
  Link2,
  LoaderCircle,
  Film,
  Radio,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  abortedError,
  fetchMedia,
  imageToWebp,
  isAbortError,
  mediaToWebm,
  saveBlob,
  type SaveDirectory,
} from "@/lib/convert";
import { parseLinks } from "@/lib/links";
import { resolveTweet } from "@/lib/resolve-tweet";
import { broadcastIdFromUrl, type MediaItem, type TweetCard } from "@/lib/tweet";
import type { BroadcastJob } from "@/lib/broadcast-types";

export const Route = createFileRoute("/")({ component: Home });

type RowState = { status: "idle" | "busy" | "done" | "error"; note: string };
type Naming = "author_id_index" | "date_author_id_index" | "id_index";

const HISTORY_KEY = "ori-recent-links";
const COOKIE_KEY = "ori-x-cookie";
const NAMING_KEY = "ori-file-naming";

function tweetDate(tweet: TweetCard): string {
  try {
    const ms = Number((BigInt(tweet.id) >> 22n) + 1288834974657n);
    if (ms > 946684800000 && ms < 4102444800000) {
      return new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
    }
  } catch {
    // Fall back to today's date for non-numeric ids.
  }
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}
const ACTIVE_JOB_STATUSES: BroadcastJob["status"][] = [
  "queued",
  "probing",
  "downloading",
  "converting",
];

function dragHasFiles(event: DragEvent<HTMLElement>) {
  return Array.from(event.dataTransfer.types).includes("Files");
}

function queueUrl(suffix = "") {
  return `/api/broadcast${suffix}`;
}

function formatBytes(bytes: number | null) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatSpeed(bytesPerSecond: number | null) {
  if (!bytesPerSecond || bytesPerSecond <= 0) return "";
  return `${formatBytes(bytesPerSecond)}/s`;
}

function formatEta(seconds: number | null) {
  if (!seconds || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)}초`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}분 ${rest}초`;
  return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

function jobStatusLabel(job: BroadcastJob) {
  const pct = job.progress === null ? "" : ` ${Math.round(job.progress)}%`;
  switch (job.status) {
    case "queued":
      return "대기 중";
    case "probing":
      return "방송 정보 확인 중";
    case "downloading":
      return `${job.isLive ? "라이브 녹화 중" : "받는 중"}${pct}`;
    case "converting":
      return `WEBM 변환 중${pct}`;
    case "done":
      return job.outputKind === "webm" ? "WEBM 준비 완료" : "MP4 준비 완료";
    case "error":
      return "실패";
    case "canceled":
      return "취소됨";
  }
}

function jobDetail(job: BroadcastJob) {
  if (job.status === "downloading") {
    const parts = [];
    if (job.downloadedBytes > 0) parts.push(`${formatBytes(job.downloadedBytes)} 받음`);
    const speed = formatSpeed(job.speedBps);
    if (speed) parts.push(speed);
    const eta = formatEta(job.etaSec);
    if (eta) parts.push(`남은 시간 ${eta}`);
    if (job.isLive) parts.push("라이브 방송은 종료될 때까지 계속 받습니다");
    return parts.join(" · ");
  }
  if (job.status === "done") {
    const parts = [formatBytes(job.fileSize)];
    if (job.durationSec) {
      const total = Math.round(job.durationSec);
      parts.push(`${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`);
    }
    if (job.note) parts.push(job.note);
    return parts.join(" · ");
  }
  return job.note ?? "";
}

function extOf(url: string, fallback: string) {
  const clean = url.split("?")[0] ?? "";
  const part = clean.split(".").pop()?.toLowerCase();
  if (part && part.length <= 4) return part;
  return fallback;
}

function rowKey(tweet: TweetCard, item: MediaItem): string {
  return `${tweet.id}:${item.id}`;
}

function fileBase(tweet: TweetCard, index: number, naming: Naming) {
  const who = tweet.authorHandle || "x";
  if (naming === "date_author_id_index") {
    return `${tweetDate(tweet)}_${who}_${tweet.id}_${index + 1}`;
  }
  if (naming === "id_index") return `${tweet.id}_${index + 1}`;
  return `${who}_${tweet.id}_${index + 1}`;
}

function kindLabel(kind: MediaItem["kind"]) {
  if (kind === "photo") return "이미지";
  if (kind === "gif") return "움짤";
  return "동영상";
}

function Home() {
  const lookup = useServerFn(resolveTweet);
  const [url, setUrl] = useState("");
  const [webp, setWebp] = useState(true);
  const [webm, setWebm] = useState(true);
  const [busy, setBusy] = useState(false);
  const [lookupProgress, setLookupProgress] = useState("");
  const [error, setError] = useState("");
  const [tweets, setTweets] = useState<TweetCard[]>([]);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [recent, setRecent] = useState<string[]>([]);
  const [cookie, setCookie] = useState("");
  const [jobs, setJobs] = useState<BroadcastJob[]>([]);
  const [queueActionId, setQueueActionId] = useState("");
  const [cookieOpen, setCookieOpen] = useState(false);
  const [cookieDragOver, setCookieDragOver] = useState(false);
  const [cookieNote, setCookieNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [naming, setNaming] = useState<Naming>("author_id_index");
  const [dirHandle, setDirHandle] = useState<SaveDirectory | null>(null);
  const controllers = useRef<Record<string, AbortController>>({});

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
      if (Array.isArray(saved)) setRecent(saved.filter((item) => typeof item === "string").slice(0, 6));
      setCookie(sessionStorage.getItem(COOKIE_KEY) ?? "");
      const savedNaming = localStorage.getItem(NAMING_KEY);
      if (
        savedNaming === "author_id_index" ||
        savedNaming === "date_author_id_index" ||
        savedNaming === "id_index"
      ) {
        setNaming(savedNaming);
      }
    } catch {
      setRecent([]);
    }
    const activeControllers = controllers.current;
    return () => {
      for (const controller of Object.values(activeControllers)) controller.abort();
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(NAMING_KEY, naming);
  }, [naming]);

  useEffect(() => {
    let alive = true;
    async function refreshQueue() {
      try {
        const response = await fetch(queueUrl());
        if (!response.ok) return;
        const data = (await response.json()) as { jobs?: BroadcastJob[] };
        if (alive && Array.isArray(data.jobs)) setJobs(data.jobs);
      } catch {
        // Server restarting or offline; the next poll will retry.
      }
    }
    void refreshQueue();
    const timer = setInterval(() => {
      if (!document.hidden) void refreshQueue();
    }, 1500);
    const onVisible = () => {
      if (!document.hidden) void refreshQueue();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    // Dropping a file outside the cookie box should not navigate the tab to that file.
    const preventFileDrop = (event: globalThis.DragEvent) => {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileDrop);
    window.addEventListener("drop", preventFileDrop);
    return () => {
      window.removeEventListener("dragover", preventFileDrop);
      window.removeEventListener("drop", preventFileDrop);
    };
  }, []);

  async function queueRequest(payload: Record<string, unknown>) {
    const response = await fetch(queueUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data: { jobs?: BroadcastJob[]; job?: BroadcastJob; error?: string } = {};
    try {
      data = (await response.json()) as typeof data;
    } catch {
      // Non-JSON error body.
    }
    if (Array.isArray(data.jobs)) setJobs(data.jobs);
    if (!response.ok) throw new Error(data.error || "방송 대기열 요청에 실패했습니다.");
    return data;
  }

  async function cancelBroadcastJob(id: string) {
    setQueueActionId(id);
    try {
      await queueRequest({ action: "cancel", id });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "방송 취소에 실패했습니다.");
    } finally {
      setQueueActionId("");
    }
  }

  async function removeBroadcastJob(id: string) {
    setQueueActionId(id);
    try {
      await queueRequest({ action: "remove", id });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "방송 삭제에 실패했습니다.");
    } finally {
      setQueueActionId("");
    }
  }

  async function applyCookieContent(content: string, sourceLabel?: string) {
    if (!content.trim()) {
      setCookieNote({ tone: "error", text: "내용이 비어 있습니다. auth_token과 ct0가 들어 있는 쿠키 파일이나 텍스트를 넣어 주세요." });
      return;
    }
    const { readSession } = await import("@/lib/x-session");
    try {
      const parsed = readSession(content);
      if (parsed) {
        setCookie(parsed.cookie);
        sessionStorage.setItem(COOKIE_KEY, parsed.cookie);
        setCookieNote({
          tone: "ok",
          text: `auth_token·ct0를 읽었습니다${sourceLabel ? ` (${sourceLabel})` : ""}. 이 탭에만 보관됩니다.`,
        });
      } else {
        const trimmed = content.trim();
        setCookie(trimmed);
        sessionStorage.setItem(COOKIE_KEY, trimmed);
        setCookieNote({
          tone: "error",
          text: "파일에서 auth_token과 ct0를 찾지 못했습니다. x.com 쿠키가 맞는지 확인해 주세요.",
        });
      }
    } catch (err) {
      setCookieNote({ tone: "error", text: err instanceof Error ? err.message : "쿠키 파일 파싱 실패" });
    }
  }

  async function handleCookieFile(file: File) {
    if (file.size > 2 * 1024 * 1024) {
      setCookieNote({
        tone: "error",
        text: "쿠키 파일이 너무 큽니다. x.com 쿠키만 내보낸 .txt/.json 파일을 넣어 주세요.",
      });
      return;
    }
    const name = file.name.toLowerCase();
    const looksText =
      name.endsWith(".txt") ||
      name.endsWith(".json") ||
      file.type === "text/plain" ||
      file.type === "application/json";
    if (!looksText) {
      setCookieNote({
        tone: "error",
        text: "지원하지 않는 파일입니다. Get cookies.txt 등으로 내보낸 .txt 또는 .json 파일을 넣어 주세요. (브라우저 쿠키 DB 파일은 지원하지 않습니다)",
      });
      return;
    }
    try {
      await applyCookieContent(await file.text(), file.name);
    } catch {
      setCookieNote({ tone: "error", text: "파일을 읽지 못했습니다. 다시 시도해 주세요." });
    }
  }

  function handleCookieDragEnter(event: DragEvent<HTMLElement>) {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    setCookieOpen(true);
    setCookieDragOver(true);
  }

  function handleCookieDragOver(event: DragEvent<HTMLElement>) {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setCookieDragOver(true);
  }

  function handleCookieDragLeave(event: DragEvent<HTMLElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setCookieDragOver(false);
  }

  function handleCookieDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setCookieDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleCookieFile(file);
      return;
    }
    const text = event.dataTransfer.getData("text/plain");
    if (text) void applyCookieContent(text, "끌어온 텍스트");
  }

  function remember(link: string) {
    const next = [link, ...recent.filter((item) => item !== link)].slice(0, 6);
    setRecent(next);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  }

  async function pasteLink() {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) setUrl(text.trim());
      else setError("클립보드가 비어 있습니다.");
    } catch {
      setError("클립보드를 읽지 못했습니다. 직접 붙여넣어 주세요.");
    }
  }

  async function pickDirectory() {
    const picker = (
      window as unknown as { showDirectoryPicker?: () => Promise<SaveDirectory> }
    ).showDirectoryPicker;
    if (!picker) {
      setError("이 브라우저는 저장 폴더 선택을 지원하지 않습니다. 기본 다운로드 폴더를 사용합니다.");
      return;
    }
    try {
      const handle = await picker();
      if (handle.requestPermission) {
        const permission = await handle.requestPermission({ mode: "readwrite" });
        if (permission !== "granted") {
          setError("저장 폴더에 쓰기 권한이 필요합니다.");
          return;
        }
      }
      setDirHandle(handle);
      setError("");
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError("저장 폴더를 선택하지 못했습니다.");
    }
  }

  async function search(raw: string) {
    const links = parseLinks(raw);
    if (links.length === 0) {
      setError("X 게시물 또는 방송 링크를 찾지 못했습니다. 링크를 확인해 주세요.");
      return;
    }
    setBusy(true);
    setError("");
    setTweets([]);
    setRows({});
    const cards: TweetCard[] = [];
    const failures: string[] = [];
    try {
      for (let index = 0; index < links.length; index += 1) {
        const trimmed = links[index]!;
        setLookupProgress(links.length > 1 ? `${index + 1}/${links.length} 조회 중` : "");
        try {
          if (broadcastIdFromUrl(trimmed)) {
            // Broadcast links are recorded server-side with yt-dlp in a queue.
            await queueRequest({ action: "enqueue", url: trimmed, webm });
            remember(trimmed);
            continue;
          }
          const card = await lookup({ data: { url: trimmed, cookie } });
          cards.push(card);
          setTweets([...cards]);
          remember(trimmed);
        } catch (cause) {
          failures.push(
            `${trimmed}: ${cause instanceof Error ? cause.message : "가져오기에 실패했습니다."}`,
          );
        }
      }
      if (failures.length > 0) setError(failures.join("\n"));
    } finally {
      setLookupProgress("");
      setBusy(false);
    }
  }

  function setRow(id: string, state: RowState) {
    setRows((current) => ({ ...current, [id]: state }));
  }

  function cancelDownload(key: string) {
    controllers.current[key]?.abort();
    setRows((current) =>
      current[key]?.status === "busy" ? { ...current, [key]: { status: "busy", note: "취소 중…" } } : current,
    );
  }

  async function downloadOne(tweet: TweetCard, item: MediaItem, index: number) {
    const key = rowKey(tweet, item);
    const base = fileBase(tweet, index, naming);
    const session = tweet.needsAuth ? cookie : "";
    if (controllers.current[key]) return;
    const controller = new AbortController();
    controllers.current[key] = controller;
    const { signal } = controller;
    setRow(key, { status: "busy", note: "받는 중" });
    try {
      const file = await fetchMedia(item.url, {
        cookie: session || undefined,
        signal,
        onProgress: (loaded, total) => {
          if (signal.aborted) return;
          const note =
            total && total > 0
              ? `받는 중 ${Math.min(99, Math.round((loaded / total) * 100))}% (${formatBytes(loaded)} / ${formatBytes(total)})`
              : `받는 중 ${formatBytes(loaded)}`;
          setRow(key, { status: "busy", note });
        },
      });
      if (signal.aborted) throw abortedError();
      if (item.kind === "photo" && webp) {
        setRow(key, { status: "busy", note: "WEBP로 변환 중" });
        const converted = await imageToWebp(file, signal);
        await saveBlob(converted, `${base}.webp`, dirHandle);
      } else if (item.kind !== "photo" && webm) {
        setRow(key, { status: "busy", note: "WEBM 준비 중" });
        try {
          const blob = await mediaToWebm(
            file,
            (ratio) => {
              if (signal.aborted) return;
              const pct = Math.min(99, Math.round(ratio * 100));
              setRow(key, { status: "busy", note: `WEBM ${pct}%` });
            },
            signal,
          );
          if (signal.aborted) throw abortedError();
          await saveBlob(blob, `${base}.webm`, dirHandle);
        } catch (cause) {
          if (signal.aborted || isAbortError(cause)) throw abortedError();
          // Fallback to original mp4 if browser/wasm lacks VP9/Opus support
          await saveBlob(file, `${base}.mp4`, dirHandle);
          setRow(key, { status: "done", note: "WEBM 변환 불가 → MP4 저장됨" });
          return;
        }
      } else {
        const ext = item.kind === "photo" ? extOf(item.url, "jpg") : "mp4";
        await saveBlob(file, `${base}.${ext}`, dirHandle);
      }
      if (signal.aborted) throw abortedError();
      setRow(key, { status: "done", note: "저장됨" });
    } catch (cause) {
      if (signal.aborted || isAbortError(cause)) {
        setRow(key, { status: "idle", note: "취소됨" });
      } else {
        setRow(key, {
          status: "error",
          note: cause instanceof Error ? cause.message : "저장 실패",
        });
      }
    } finally {
      if (controllers.current[key] === controller) delete controllers.current[key];
    }
  }

  async function downloadAll(tweet: TweetCard) {
    for (let index = 0; index < tweet.items.length; index += 1) {
      const item = tweet.items[index];
      if (item) await downloadOne(tweet, item, index);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-5 py-10 sm:px-8">
      <header className="mb-8">
        <p className="text-sm font-medium tracking-wide text-accent">공개 글, 로그인 필요한 글</p>
        <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight text-ink sm:text-5xl">
          링크만 넣으면
          <br />
          미디어가 내려옵니다
        </h1>
        <p className="mt-4 max-w-xl text-base text-muted">
          X(트위터) 게시물 링크에서 이미지, 동영상, 움짤을 찾습니다. 원하면 이미지는 WEBP,
          영상과 움짤은 WEBM으로 바꾼 뒤 저장합니다. Broadcast(라이브·다시보기) 링크는 서버
          대기열에서 yt-dlp로 받습니다. 성인·민감 글은 브라우저의 X 쿠키가 있어야 열립니다.
        </p>
      </header>

      <form
        className="rounded-2xl border border-line bg-surface p-4 shadow-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void search(url);
        }}
      >
        <label className="mb-2 block text-sm font-medium text-ink" htmlFor="link">
          게시물·방송 링크 (여러 개는 줄바꿈으로 구분)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="flex min-h-12 flex-1 items-start gap-2 rounded-xl border border-line bg-bg px-3 py-1">
            <Link2 className="mt-3 size-4 shrink-0 text-muted" aria-hidden="true" />
            <textarea
              id="link"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void search(url);
                }
              }}
              rows={url.includes("\n") ? 3 : 1}
              placeholder="https://x.com/user/status/… 또는 x.com/i/broadcasts/…"
              className="min-h-11 w-full resize-none bg-transparent py-2.5 text-base text-ink outline-none placeholder:text-muted"
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={() => void pasteLink()}
              className="mt-2 inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-line px-2 text-xs text-muted hover:text-ink"
              aria-label="클립보드에서 붙여넣기"
            >
              <ClipboardPaste className="size-3.5" aria-hidden="true" />
              붙여넣기
            </button>
          </div>
          <button
            type="submit"
            disabled={busy || url.trim().length < 8}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-base font-medium text-accent-ink disabled:opacity-50"
          >
            {busy ? <LoaderCircle className="size-4 animate-spin" /> : null}
            {busy ? lookupProgress || "찾는 중" : "찾기"}
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:gap-6">
          <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={webp}
              onChange={(event) => setWebp(event.target.checked)}
              className="size-4 accent-accent"
            />
            이미지를 WEBP로
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={webm}
              onChange={(event) => setWebm(event.target.checked)}
              className="size-4 accent-accent"
            />
            영상·움짤을 WEBM으로
          </label>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Broadcast 링크를 넣으면 서버 대기열에 추가됩니다. WEBM 체크 여부는 추가할 때 적용되고,
          방송은 서버의 ffmpeg로 변환합니다.
        </p>
        <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3 sm:flex-row sm:flex-wrap sm:items-center">
          <label className="flex min-h-10 items-center gap-2 text-xs text-muted">
            파일 이름
            <select
              value={naming}
              onChange={(event) => setNaming(event.target.value as Naming)}
              className="h-9 rounded-lg border border-line bg-bg px-2 text-xs text-ink outline-none"
            >
              <option value="author_id_index">@작성자_게시물ID_번호 (기본)</option>
              <option value="date_author_id_index">날짜_@작성자_게시물ID_번호</option>
              <option value="id_index">게시물ID_번호</option>
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void pickDirectory()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-bg"
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
              저장 폴더 선택
            </button>
            {dirHandle ? (
              <>
                <span className="max-w-40 truncate text-xs text-muted" title={dirHandle.name}>
                  {dirHandle.name || "선택한 폴더"}
                </span>
                <button
                  type="button"
                  onClick={() => setDirHandle(null)}
                  className="h-9 rounded-lg border border-line px-3 text-xs text-muted hover:text-ink"
                >
                  해제
                </button>
              </>
            ) : (
              <span className="text-xs text-muted">기본 다운로드 폴더 사용</span>
            )}
          </div>
        </div>
        <details
          className={`mt-4 rounded-xl transition-shadow ${cookieDragOver ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : ""}`}
          open={cookieOpen}
          onToggle={(event) => setCookieOpen(event.currentTarget.open)}
          onDragEnter={handleCookieDragEnter}
          onDragOver={handleCookieDragOver}
          onDragLeave={handleCookieDragLeave}
          onDrop={handleCookieDrop}
        >
          <summary className="cursor-pointer text-sm font-medium text-ink">
            성인·민감 게시물 쿠키
            {cookie && !cookieOpen ? (
              <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-[11px] font-normal text-ok">
                쿠키 적용됨
              </span>
            ) : null}
          </summary>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            x.com에 로그인한 뒤 개발자 도구 → Application → Cookies에서 auth_token과 ct0만 복사해 넣으세요.
            이 값은 로그인 세션이라 계정 전체가 열립니다. 이 탭에만 잠깐 두고, 서버에는 저장하지 않습니다.
          </p>
          <div
            className={`mt-2 rounded-xl border border-dashed px-3 py-3 transition-colors ${
              cookieDragOver ? "border-accent bg-accent/10" : "border-line bg-bg/60"
            }`}
          >
            <p
              className={`text-xs font-medium ${cookieDragOver ? "text-accent" : "text-muted"}`}
              data-testid="cookie-drop-hint"
            >
              {cookieDragOver
                ? "여기에 놓으면 쿠키 파일을 읽습니다"
                : "쿠키 .txt / .json 파일을 여기로 끌어다 놓으세요"}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-bg">
                <span>또는 파일 선택 (.txt / .json)</span>
                <input
                  type="file"
                  accept=".txt,.json,text/plain,application/json"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void handleCookieFile(file);
                    event.target.value = "";
                  }}
                />
              </label>
              {cookie ? (
                <button
                  type="button"
                  onClick={() => {
                    setCookie("");
                    sessionStorage.removeItem(COOKIE_KEY);
                    setCookieNote(null);
                  }}
                  className="h-9 rounded-lg border border-line px-3 text-xs text-muted hover:text-ink"
                >
                  저장된 쿠키 삭제
                </button>
              ) : null}
            </div>
            <textarea
              value={cookie}
              onChange={(event) => {
                const next = event.target.value;
                setCookie(next);
                setCookieNote(null);
                if (next.trim()) sessionStorage.setItem(COOKIE_KEY, next);
                else sessionStorage.removeItem(COOKIE_KEY);
              }}
              placeholder="auth_token=…; ct0=… 를 붙여넣거나, 파일/텍스트를 여기로 끌어다 놓아도 됩니다."
              className="mt-2 h-24 w-full resize-y rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-muted"
              autoComplete="off"
              spellCheck={false}
            />
            {cookieNote ? (
              <p
                className={`mt-2 text-xs leading-relaxed ${cookieNote.tone === "ok" ? "text-ok" : "text-accent"}`}
                role={cookieNote.tone === "error" ? "alert" : "status"}
              >
                {cookieNote.text}
              </p>
            ) : null}
          </div>
        </details>
      </form>

      {error ? (
        <p
          className="mt-4 rounded-xl border border-line bg-surface px-4 py-3 text-sm whitespace-pre-line text-accent"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {jobs.length > 0 ? (
        <section className="mt-8" aria-label="방송 대기열">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h2 className="flex items-center gap-2 text-sm font-medium text-muted">
              <Radio className="size-4" aria-hidden="true" />
              방송 대기열
            </h2>
            <p className="text-xs text-muted">한 번에 하나씩 처리 · 서버 재시작 시 초기화됨</p>
          </div>
          <ul className="flex flex-col gap-2">
            {jobs.map((job) => {
              const active = ACTIVE_JOB_STATUSES.includes(job.status);
              const showBar =
                job.status === "probing" || job.status === "downloading" || job.status === "converting";
              const actionBusy = queueActionId === job.id;
              const pct =
                job.progress === null ? null : Math.max(0, Math.min(100, Math.round(job.progress)));
              const detail = jobDetail(job);
              const badgeTone =
                job.status === "done"
                  ? "text-ok"
                  : job.status === "error"
                    ? "text-accent"
                    : "text-muted";
              return (
                <li key={job.id} className="rounded-2xl border border-line bg-surface p-3">
                  <div className="flex items-start gap-3">
                    <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-bg text-muted">
                      {job.thumbnail ? (
                        <img src={job.thumbnail} alt="" className="size-full object-cover" />
                      ) : (
                        <Radio className="size-6" aria-hidden="true" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <p className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                          {job.title || "X Broadcast"}
                        </p>
                        <span
                          className={`rounded-full border border-line px-2 py-0.5 text-[11px] font-medium ${badgeTone}`}
                        >
                          {jobStatusLabel(job)}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted">
                        {job.uploader ? `@${job.uploader}` : "X Broadcast"}
                        {job.status === "done" && job.outputName ? ` · ${job.outputName}` : ""}
                      </p>
                      {showBar ? (
                        <div
                          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-line"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={pct ?? undefined}
                        >
                          <div
                            className={
                              pct === null
                                ? "h-full w-1/3 animate-pulse rounded-full bg-accent"
                                : "h-full rounded-full bg-accent transition-[width] duration-700"
                            }
                            style={pct === null ? undefined : { width: `${pct}%` }}
                          />
                        </div>
                      ) : null}
                      {detail ? <p className="mt-1.5 text-xs text-muted">{detail}</p> : null}
                      {job.error ? (
                        <p className="mt-1.5 text-xs leading-relaxed text-accent" role="alert">
                          {job.error}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col items-stretch gap-1.5">
                      {active ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void cancelBroadcastJob(job.id)}
                          className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-line px-2.5 text-xs font-medium text-ink hover:bg-bg disabled:opacity-50"
                        >
                          {actionBusy ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <X className="size-3.5" aria-hidden="true" />
                          )}
                          취소
                        </button>
                      ) : null}
                      {job.status === "done" ? (
                        <a
                          href={queueUrl(`?download=${encodeURIComponent(job.id)}`)}
                          download={job.outputName ?? ""}
                          className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-ink px-2.5 text-xs font-medium text-bg"
                        >
                          <Download className="size-3.5" aria-hidden="true" />
                          저장
                        </a>
                      ) : null}
                      {!active ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void removeBroadcastJob(job.id)}
                          className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-line px-2.5 text-xs text-muted hover:text-ink disabled:opacity-50"
                          aria-label="대기열에서 지우기"
                        >
                          {actionBusy ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          )}
                          지우기
                        </button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {recent.length > 0 && tweets.length === 0 && !busy ? (
        <section className="mt-8">
          <h2 className="text-sm font-medium text-muted">최근 링크</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {recent.map((item) => (
              <li key={item}>
                <button
                  type="button"
                  onClick={() => {
                    setUrl(item);
                    void search(item);
                  }}
                  className="w-full truncate rounded-xl border border-line bg-surface px-3 py-3 text-left text-sm text-ink"
                >
                  {item}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tweets.map((tweet, tweetIndex) => (
        <section key={`${tweet.id}-${tweetIndex}`} className="mt-8">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              {tweet.avatar ? (
                <img src={tweet.avatar} alt="" className="size-11 rounded-full object-cover" />
              ) : null}
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{tweet.authorName}</p>
                <p className="truncate text-sm text-muted">@{tweet.authorHandle}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void downloadAll(tweet)}
              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-sm font-medium text-ink"
            >
              <Download className="size-4" aria-hidden="true" />
              모두 저장
            </button>
          </div>
          <p className="mb-4 line-clamp-4 text-sm text-muted">{tweet.text}</p>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {tweet.items.map((item, index) => {
              const key = rowKey(tweet, item);
              const row = rows[key];
              return (
                <li key={key} className="overflow-hidden rounded-2xl border border-line bg-surface">
                  <div className="relative aspect-square bg-bg">
                    {item.thumb ? (
                      <img src={item.thumb} alt="" className="size-full object-cover" />
                    ) : (
                      <div className="flex size-full items-center justify-center text-muted">
                        {item.kind === "photo" ? (
                          <ImageIcon className="size-8" />
                        ) : (
                          <Film className="size-8" />
                        )}
                      </div>
                    )}
                    <span className="absolute top-3 left-3 rounded-full bg-ink px-2 py-1 text-xs text-bg">
                      {kindLabel(item.kind)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-3">
                    <p className="min-w-0 truncate text-xs text-muted">
                      {row?.note ?? (item.width ? `${item.width}×${item.height}` : "원본 화질")}
                    </p>
                    {row?.status === "busy" ? (
                      <button
                        type="button"
                        onClick={() => cancelDownload(key)}
                        className="inline-flex h-11 shrink-0 items-center gap-1 rounded-xl border border-line bg-surface px-3 text-sm font-medium text-ink"
                      >
                        <X className="size-4" aria-hidden="true" />
                        취소
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void downloadOne(tweet, item, index)}
                        className="inline-flex h-11 shrink-0 items-center gap-1 rounded-xl bg-ink px-3 text-sm font-medium text-bg"
                      >
                        <Download className="size-4" aria-hidden="true" />
                        {row?.status === "error" ? "다시 시도" : "저장"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {tweets.length > 0 ? (
        <p className="mt-4 text-xs leading-relaxed text-muted">
          게시물의 WEBM 변환은 브라우저에서, 방송(Broadcast)은 서버의 yt-dlp·ffmpeg로 처리합니다.
          긴 영상은 시간이 걸립니다. 비공개·민감 게시물은 열리지 않을 수 있습니다. 저작권이 있는
          파일은 허용된 범위에서만 저장하세요.
        </p>
      ) : null}

      <footer className="mt-12 border-t border-line pt-4 text-center text-xs leading-relaxed text-muted">
        XDownloader는{" "}
        <a
          href="https://github.com/Techinshit/XDownloader/blob/main/LICENSE"
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          PolyForm Noncommercial License 1.0.0
        </a>
        에 따라 비상업적 용도로만 제공됩니다.
        <br />
        Required Notice: Copyright 2026 Techinshit (https://github.com/Techinshit)
      </footer>
    </main>
  );
}
