import { Clipboard } from "@capacitor/clipboard";
import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import licenseText from "../../LICENSE?raw";
import thirdPartyNotices from "../../THIRD_PARTY_NOTICES.txt?raw";
import { abortedError, isAbortError } from "./lib/convert";
import { parseLinks } from "./lib/links";
import { resolveTweet } from "./lib/resolve";
import { saveMedia, type SaveStage } from "./lib/save";
import { consumeSharedText, onAppActive } from "./lib/share";
import type { MediaItem, TweetCard } from "./lib/types";

const COOKIE_KEY = "xdl-mobile-cookie";
const HISTORY_KEY = "xdl-mobile-history";
const PREFS_KEY = "xdl-mobile-prefs";
const HISTORY_LIMIT = 6;

type Prefs = { webp: boolean; webm: boolean };

type ItemState = {
  status: "idle" | "busy" | "done" | "error";
  stage: SaveStage | null;
  ratio: number;
  note: string;
};

const IDLE: ItemState = { status: "idle", stage: null, ratio: 0, note: "" };

function readStore(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStore(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private mode or full storage: settings just won't persist.
  }
}

function readPrefs(): Prefs {
  const raw = readStore(PREFS_KEY);
  if (!raw) return { webp: true, webm: false };
  try {
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return { webp: parsed.webp !== false, webm: parsed.webm === true };
  } catch {
    return { webp: true, webm: false };
  }
}

function readHistory(): string[] {
  const raw = readStore(HISTORY_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string").slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "알 수 없는 오류가 발생했습니다.";
}

function kindLabel(item: MediaItem): string {
  if (item.kind === "photo") return "사진";
  if (item.kind === "gif") return "움짤";
  return "영상";
}

function itemKey(tweetId: string, itemId: string): string {
  return `${tweetId}:${itemId}`;
}

function stageNote(stage: SaveStage, ratio: number): string {
  const percent = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  if (stage === "download") return percent > 0 ? `받는 중 ${percent}%` : "받는 중";
  if (stage === "convert") return `변환 중 ${percent}%`;
  return "갤러리에 저장 중";
}

function IconLink() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2" />
    </svg>
  );
}

function IconPaste() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="8" y="3" width="8" height="4" rx="1.5" />
      <path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2" />
    </svg>
  );
}

function IconDownload() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4v10" />
      <path d="m7 11 5 5 5-5" />
      <path d="M5 20h14" />
    </svg>
  );
}

function IconLoader() {
  return (
    <svg className="spin" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 13 4 4L19 7" />
    </svg>
  );
}

function IconX() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function IconShare() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="19" r="2.5" />
      <path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5" />
    </svg>
  );
}

export default function App() {
  const [link, setLink] = useState("");
  const [cookie, setCookie] = useState(() => readStore(COOKIE_KEY));
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [history, setHistory] = useState<string[]>(readHistory);
  const [cards, setCards] = useState<TweetCard[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, ItemState>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<"project" | "third-party" | null>(null);
  const [sharedText, setSharedText] = useState("");
  const cookieRef = useRef(cookie);
  const statesRef = useRef<Record<string, ItemState>>({});
  const controllers = useRef<Record<string, AbortController>>({});
  const busyRef = useRef(false);
  const savingRef = useRef(false);
  const saveRunRef = useRef(0);

  useEffect(() => {
    cookieRef.current = cookie;
    writeStore(COOKIE_KEY, cookie.trim());
  }, [cookie]);

  useEffect(() => {
    if (!notice) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNotice(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notice]);

  useEffect(() => {
    writeStore(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  useEffect(() => {
    writeStore(HISTORY_KEY, JSON.stringify(history));
  }, [history]);

  useEffect(() => {
    return () => {
      for (const controller of Object.values(controllers.current)) controller.abort();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const checkShared = async () => {
      const text = await consumeSharedText();
      if (alive && text) setSharedText(text);
    };
    void checkShared();
    const off = onAppActive(() => {
      void checkShared();
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const updateItem = useCallback((key: string, patch: Partial<ItemState>) => {
    setStates((previous) => {
      const next = { ...previous, [key]: { ...(previous[key] ?? IDLE), ...patch } };
      statesRef.current = next;
      return next;
    });
  }, []);

  const load = useCallback(async (raw: string) => {
    const links = parseLinks(raw);
    if (links.length === 0) {
      setError("X 게시물 링크를 찾지 못했습니다. 링크를 확인해 주세요.");
      return;
    }
    if (busyRef.current) return;

    for (const controller of Object.values(controllers.current)) controller.abort();
    controllers.current = {};
    saveRunRef.current += 1;
    savingRef.current = false;
    setSavingKey(null);

    busyRef.current = true;
    setBusy(true);
    setError(null);
    setCards([]);
    setStates({});
    statesRef.current = {};
    const found: TweetCard[] = [];
    const failures: string[] = [];
    try {
      for (let index = 0; index < links.length; index += 1) {
        const target = links[index]!;
        setProgress(links.length > 1 ? `${index + 1}/${links.length} 확인 중` : null);
        try {
          const result = await resolveTweet(target, cookieRef.current);
          if (!found.some((card) => card.id === result.id)) found.push(result);
          setCards([...found]);
          setHistory((previous) => [target, ...previous.filter((item) => item !== target)].slice(0, HISTORY_LIMIT));
        } catch (caught) {
          failures.push(`${target}: ${errorMessage(caught)}`);
        }
      }
      if (failures.length > 0) setError(failures.join("\n"));
    } finally {
      busyRef.current = false;
      setBusy(false);
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    if (!sharedText || busy) return;
    const text = sharedText;
    setSharedText("");
    setLink(text);
    void load(text);
  }, [busy, load, sharedText]);

  const save = useCallback(
    async (item: MediaItem, tweetId: string) => {
      const key = itemKey(tweetId, item.id);
      if (controllers.current[key]) return;
      const controller = new AbortController();
      controllers.current[key] = controller;
      const { signal } = controller;
      updateItem(key, { status: "busy", stage: "download", ratio: 0, note: "받는 중" });
      try {
        await saveMedia(
          item,
          { webp: prefs.webp, webm: prefs.webm, signal },
          (stage, ratio) => {
            if (signal.aborted) return;
            updateItem(key, { status: "busy", stage, ratio, note: stageNote(stage, ratio) });
          },
        );
        if (signal.aborted) throw abortedError();
        updateItem(key, { status: "done", stage: null, ratio: 1, note: "갤러리에 저장됨" });
      } catch (caught) {
        if (signal.aborted || isAbortError(caught)) {
          updateItem(key, { status: "idle", stage: null, ratio: 0, note: "취소됨" });
        } else {
          updateItem(key, { status: "error", stage: null, ratio: 0, note: errorMessage(caught) });
        }
      } finally {
        if (controllers.current[key] === controller) delete controllers.current[key];
      }
    },
    [prefs.webp, prefs.webm, updateItem],
  );

  const cancel = useCallback(
    (tweetId: string, itemId: string) => {
      const key = itemKey(tweetId, itemId);
      const controller = controllers.current[key];
      if (!controller) return;
      controller.abort();
      updateItem(key, { status: "busy", stage: null, ratio: 0, note: "취소 중…" });
    },
    [updateItem],
  );

  const saveAll = useCallback(
    async (card: TweetCard) => {
      if (savingRef.current) return;
      savingRef.current = true;
      const run = ++saveRunRef.current;
      setSavingKey(card.id);
      try {
        for (const item of card.items) {
          if (saveRunRef.current !== run) break;
          const key = itemKey(card.id, item.id);
          const status = statesRef.current[key]?.status;
          if (status === "done" || status === "busy") continue;
          await save(item, card.id);
        }
      } finally {
        if (saveRunRef.current === run) {
          savingRef.current = false;
          setSavingKey(null);
        }
      }
    },
    [save],
  );

  async function paste() {
    try {
      if (Capacitor.isNativePlatform()) {
        const { value } = await Clipboard.read();
        if (value) setLink(value.trim());
        return;
      }
      const value = await navigator.clipboard.readText();
      if (value) setLink(value.trim());
    } catch {
      setError("클립보드를 읽지 못했습니다. 직접 붙여넣어 주세요.");
    }
  }

  const cardSummaries = useMemo(
    () =>
      cards.map((card) => {
        const pending = card.items.filter(
          (item) => states[itemKey(card.id, item.id)]?.status !== "done",
        ).length;
        return { pending };
      }),
    [cards, states],
  );

  return (
    <div className="app">
      <header className="header">
        <p className="eyebrow">XDownloader</p>
        <h1>사진·영상 저장</h1>
        <p className="sub">
          공개 글은 그대로, 민감 글은 쿠키를 넣으면 됩니다. X 앱에서 공유하거나 여러 링크를 한 번에
          넣을 수 있고, 저장은 XDownloader 앨범에 들어갑니다.
        </p>
      </header>

      <section className="card">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void load(link);
          }}
        >
          <label className="field">
            <IconLink />
            <textarea
              inputMode="url"
              rows={link.includes("\n") ? 3 : 1}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="x.com/…/status/… (여러 링크는 줄바꿈)"
              value={link}
              onChange={(event) => setLink(event.target.value)}
              aria-label="X 게시물 링크"
            />
            <button type="button" className="icon-btn" onClick={() => void paste()} aria-label="붙여넣기">
              <IconPaste />
            </button>
          </label>

          <button type="submit" className="primary" disabled={busy || !link.trim()}>
            {busy ? <IconLoader /> : <IconLink />}
            {busy ? progress ?? "게시물 확인 중" : "미디어 찾기"}
          </button>
        </form>

        <div className="options">
          <label className="toggle">
            <input
              type="checkbox"
              checked={prefs.webp}
              onChange={(event) => setPrefs((previous) => ({ ...previous, webp: event.target.checked }))}
            />
            사진을 WEBP로 변환
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={prefs.webm}
              onChange={(event) => setPrefs((previous) => ({ ...previous, webm: event.target.checked }))}
            />
            영상·움짤을 WEBM으로 변환
          </label>
          {prefs.webm ? (
            <p className="hint">WEBM 변환은 기기에서 직접 처리해서 오래 걸릴 수 있습니다. 큰 영상은 끄고 원본(MP4)으로 받는 편이 빠릅니다.</p>
          ) : null}
        </div>

        <details className="cookie">
          <summary>
            민감 게시물 쿠키{" "}
            {cookie.trim() ? <span className="badge">저장됨</span> : <span className="hint" style={{ display: "inline" }}>선택</span>}
          </summary>
          <p className="hint">
            x.com에 로그인한 브라우저에서 <code>auth_token</code>과 <code>ct0</code>를 복사해 넣으세요. 값은 이 기기에만 저장되고
            X 외에는 전송되지 않습니다.
          </p>
          <textarea
            value={cookie}
            onChange={(event) => setCookie(event.target.value)}
            placeholder="auth_token=…; ct0=…"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          {cookie.trim() ? (
            <button type="button" className="ghost" style={{ marginTop: 8 }} onClick={() => setCookie("")}>
              저장된 쿠키 삭제
            </button>
          ) : null}
        </details>
      </section>

      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}

      {cards.map((card, index) => {
        const pending = cardSummaries[index]?.pending ?? 0;
        const cardSaving = savingKey === card.id;
        return (
          <section key={card.id} className="card tweet" aria-label="게시물">
            <div className="author">
              {card.avatar ? <img src={card.avatar} alt="" loading="lazy" /> : null}
              <div className="who">
                <div className="name">{card.authorName || "작성자"}</div>
                <div className="handle">{card.authorHandle ? `@${card.authorHandle}` : ""}</div>
              </div>
            </div>

            {card.text ? <p className="text">{card.text}</p> : null}

            <div className="row between">
              <p className="section-title" style={{ margin: 0 }}>
                미디어 {card.items.length}개
              </p>
              <button
                type="button"
                className="ghost"
                onClick={() => void saveAll(card)}
                disabled={savingKey !== null || pending === 0}
              >
                {cardSaving ? <IconLoader /> : <IconDownload />}
                {pending === 0 ? "모두 저장됨" : cardSaving ? "저장 중…" : "모두 저장"}
              </button>
            </div>

            <div className="media-grid">
              {card.items.map((item) => {
                const key = itemKey(card.id, item.id);
                const state = states[key] ?? IDLE;
                const label =
                  state.status === "done"
                    ? "저장됨"
                    : state.status === "error"
                      ? "다시 시도"
                      : state.status === "busy"
                        ? "저장 중"
                        : "저장";
                const blocked = savingKey !== null && !cardSaving;
                return (
                  <div className="media" key={item.id}>
                    <div className="thumb">
                      {item.thumb ? <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}
                      <span className="kind">{kindLabel(item)}</span>
                    </div>
                    {state.status === "busy" ? (
                      <button type="button" className="save cancel" onClick={() => cancel(card.id, item.id)}>
                        <IconX />
                        취소
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`save${state.status === "done" ? " done" : ""}${state.status === "error" ? " error" : ""}`}
                        onClick={() => void save(item, card.id)}
                        disabled={blocked}
                      >
                        {state.status === "done" ? <IconCheck /> : <IconDownload />}
                        {label}
                      </button>
                    )}
                    {state.status === "busy" ? (
                      <div className="bar" aria-hidden="true">
                        <span style={{ width: `${Math.round(Math.min(1, Math.max(0, state.ratio)) * 100)}%` }} />
                      </div>
                    ) : null}
                    <p className="item-note">{state.note}</p>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {history.length > 0 ? (
        <section className="card">
          <div className="row between">
            <p className="section-title" style={{ margin: 0 }}>
              최근 링크
            </p>
            <button type="button" className="ghost" onClick={() => setHistory([])}>
              지우기
            </button>
          </div>
          <div className="history" style={{ marginTop: 10 }}>
            {history.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => {
                  setLink(item);
                  void load(item);
                }}
              >
                <IconLink />
                <span>{item}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <footer className="footer">
        <span className="share-hint">
          <IconShare /> X 앱에서 공유 → XDownloader를 선택하면 링크가 바로 열립니다.
        </span>
        Broadcast(라이브·다시보기)는 모바일에서 지원하지 않습니다.
        <br />
        저장한 파일은 갤러리의 XDownloader 앨범에서 볼 수 있습니다.
        <div className="footer-license">
          <button type="button" className="license-link" onClick={() => setNotice("project")}>
            라이선스
          </button>
          <span>PolyForm Noncommercial 1.0.0</span>
          <span aria-hidden="true">·</span>
          <button type="button" className="license-link" onClick={() => setNotice("third-party")}>
            제3자 고지
          </button>
        </div>
      </footer>

      {notice ? (
        <div className="modal" role="presentation" onClick={() => setNotice(null)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-label={notice === "project" ? "XDownloader 라이선스" : "제3자 라이선스 고지"}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <strong>{notice === "project" ? "PolyForm Noncommercial 1.0.0" : "제3자 라이선스 고지"}</strong>
              <button type="button" className="ghost" onClick={() => setNotice(null)}>
                닫기
              </button>
            </div>
            {notice === "project" ? (
              <p className="hint">
                Required Notice: Copyright 2026 Techinshit (https://github.com/Techinshit)
              </p>
            ) : (
              <p className="hint">
                이 앱에는 FFmpeg.wasm, Capacitor 등 오픈소스 구성 요소가 포함되어 있습니다.
              </p>
            )}
            <pre className="license-text">{notice === "project" ? licenseText : thirdPartyNotices}</pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}
