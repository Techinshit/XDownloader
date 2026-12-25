import { Clipboard } from "@capacitor/clipboard";
import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import licenseText from "../../LICENSE.txt?raw";
import { resolveTweet } from "./lib/resolve";
import { saveMedia, type SaveStage } from "./lib/save";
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

export default function App() {
  const [link, setLink] = useState("");
  const [cookie, setCookie] = useState(() => readStore(COOKIE_KEY));
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [history, setHistory] = useState<string[]>(readHistory);
  const [card, setCard] = useState<TweetCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, ItemState>>({});
  const [savingAll, setSavingAll] = useState(false);
  const [licenseOpen, setLicenseOpen] = useState(false);
  const cookieRef = useRef(cookie);

  useEffect(() => {
    cookieRef.current = cookie;
    writeStore(COOKIE_KEY, cookie.trim());
  }, [cookie]);

  useEffect(() => {
    if (!licenseOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLicenseOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [licenseOpen]);

  useEffect(() => {
    writeStore(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  useEffect(() => {
    writeStore(HISTORY_KEY, JSON.stringify(history));
  }, [history]);

  const updateItem = useCallback((id: string, patch: Partial<ItemState>) => {
    setStates((previous) => ({ ...previous, [id]: { ...(previous[id] ?? IDLE), ...patch } }));
  }, []);

  const load = useCallback(async (raw: string) => {
    const target = raw.trim();
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    setCard(null);
    setStates({});
    try {
      const result = await resolveTweet(target, cookieRef.current);
      setCard(result);
      setHistory((previous) => [target, ...previous.filter((item) => item !== target)].slice(0, HISTORY_LIMIT));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const save = useCallback(
    async (item: MediaItem) => {
      updateItem(item.id, { status: "busy", stage: "download", ratio: 0, note: "받는 중" });
      try {
        await saveMedia(item, { webp: prefs.webp, webm: prefs.webm }, (stage, ratio) => {
          updateItem(item.id, { status: "busy", stage, ratio, note: stageNote(stage, ratio) });
        });
        updateItem(item.id, { status: "done", stage: null, ratio: 1, note: "갤러리에 저장됨" });
      } catch (caught) {
        updateItem(item.id, { status: "error", stage: null, ratio: 0, note: errorMessage(caught) });
      }
    },
    [prefs.webp, prefs.webm, updateItem],
  );

  const pending = useMemo(
    () => (card ? card.items.filter((item) => states[item.id]?.status !== "done") : []),
    [card, states],
  );

  const saveAll = useCallback(async () => {
    if (savingAll || pending.length === 0) return;
    setSavingAll(true);
    try {
      for (const item of pending) await save(item);
    } finally {
      setSavingAll(false);
    }
  }, [pending, save, savingAll]);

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

  return (
    <div className="app">
      <header className="header">
        <p className="eyebrow">XDownloader</p>
        <h1>사진·영상 저장</h1>
        <p className="sub">공개 글은 그대로, 민감 글은 쿠키를 넣으면 됩니다. 저장은 XDownloader 앨범에 들어갑니다.</p>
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
            <input
              type="url"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="x.com/…/status/…"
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
            {busy ? "게시물 확인 중" : "미디어 찾기"}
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
              쿠키 지우기
            </button>
          ) : null}
        </details>
      </section>

      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}

      {card ? (
        <section className="card tweet" aria-label="게시물">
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
              onClick={() => void saveAll()}
              disabled={savingAll || pending.length === 0}
            >
              {savingAll ? <IconLoader /> : <IconDownload />}
              {pending.length === 0 ? "모두 저장됨" : "모두 저장"}
            </button>
          </div>

          <div className="media-grid">
            {card.items.map((item) => {
              const state = states[item.id] ?? IDLE;
              const label =
                state.status === "done"
                  ? "저장됨"
                  : state.status === "error"
                    ? "다시 시도"
                    : state.status === "busy"
                      ? "저장 중"
                      : "저장";
              return (
                <div className="media" key={item.id}>
                  <div className="thumb">
                    {item.thumb ? <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}
                    <span className="kind">{kindLabel(item)}</span>
                  </div>
                  <button
                    type="button"
                    className={`save${state.status === "done" ? " done" : ""}${state.status === "error" ? " error" : ""}`}
                    onClick={() => void save(item)}
                    disabled={state.status === "busy" || savingAll}
                  >
                    {state.status === "done" ? <IconCheck /> : state.status === "busy" ? <IconLoader /> : <IconDownload />}
                    {label}
                  </button>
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
      ) : null}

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
        Broadcast(라이브·다시보기)는 모바일에서 지원하지 않습니다.
        <br />
        저장한 파일은 갤러리의 XDownloader 앨범에서 볼 수 있습니다.
        <div className="footer-license">
          <button type="button" className="license-link" onClick={() => setLicenseOpen(true)}>
            라이선스
          </button>
          <span>PolyForm Noncommercial 1.0.0</span>
        </div>
      </footer>

      {licenseOpen ? (
        <div className="modal" role="presentation" onClick={() => setLicenseOpen(false)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="XDownloader 라이선스"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <strong>PolyForm Noncommercial 1.0.0</strong>
              <button type="button" className="ghost" onClick={() => setLicenseOpen(false)}>
                닫기
              </button>
            </div>
            <p className="hint">
              Required Notice: Copyright 2026 Techinshit (https://github.com/Techinshit)
            </p>
            <pre className="license-text">{licenseText}</pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}
