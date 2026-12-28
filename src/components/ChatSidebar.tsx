"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ApiError,
  NetworkError,
  askLibrary,
  isAbortError,
  isUnauthorized,
} from "./lib/api";
import { authorLabel, displayTitle, safeHttpUrl, sourceLabel } from "./lib/format";
import { useOnline } from "./lib/hooks";
import type { ChatReply, ChatResult, ChatTurnMessage } from "./lib/types";
import {
  AlertIcon,
  ArrowUpIcon,
  CloseIcon,
  ExternalIcon,
  PlusIcon,
  SparkleIcon,
} from "./Icons";
import { Modal } from "./Modal";
import { SourceTile } from "./SourceTile";
import { Spinner } from "./Spinner";

/** Client-side budget for one question; the backend bounds AI calls well below this. */
const CHAT_TIMEOUT_MS = 45_000;
const MAX_QUESTION_CHARS = 500;
const MAX_ENTRIES_SENT = 10;
const MAX_HISTORY_CHARS = 5900;

const EXAMPLE_QUESTIONS = [
  "What did I save recently?",
  "Posts about AI",
  "Links about building software",
  "Posts about good tasks",
];

interface UserEntry {
  id: string;
  role: "user";
  text: string;
}

interface AssistantEntry {
  id: string;
  role: "assistant";
  text: string;
  reply: ChatReply;
}

type ErrorReason = "canceled" | "timeout" | "network" | "rate" | "server";

interface ErrorEntry {
  id: string;
  role: "error";
  reason: ErrorReason;
  text: string;
  retryText: string;
}

type Entry = UserEntry | AssistantEntry | ErrorEntry;

let entrySeq = 0;
function nextEntryId(prefix: string): string {
  entrySeq += 1;
  return `${prefix}-${Date.now()}-${entrySeq}`;
}

function waitCopy(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "Wait a moment and try again.";
  if (seconds < 90) return `Try again in ${seconds} seconds.`;
  const minutes = Math.ceil(seconds / 60);
  return `Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/**
 * Builds the request payload within the chat contract bounds: 1–10 entries,
 * last entry is the question (role user, ≤500 chars), each content 1–600 chars,
 * total ≤ 6000 chars. Error entries are never sent back to the server.
 */
function buildChatMessages(base: Entry[], question: string): ChatTurnMessage[] {
  const latest: ChatTurnMessage = {
    role: "user",
    content: question.slice(0, MAX_QUESTION_CHARS),
  };
  const prior: ChatTurnMessage[] = [];
  for (const entry of base) {
    if (entry.role === "user") {
      const content = entry.text.replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION_CHARS);
      if (content) prior.push({ role: "user", content });
    } else if (entry.role === "assistant") {
      const content = entry.text.trim().slice(0, 600);
      if (content) prior.push({ role: "assistant", content });
    }
  }
  let used = latest.content.length;
  const kept: ChatTurnMessage[] = [];
  for (let i = prior.length - 1; i >= 0 && kept.length < MAX_ENTRIES_SENT - 1; i -= 1) {
    const message = prior[i];
    if (used + message.content.length > MAX_HISTORY_CHARS) break;
    kept.unshift(message);
    used += message.content.length;
  }
  return [...kept, latest];
}

export interface ChatSidebarProps {
  open: boolean;
  onClose: () => void;
  onSessionExpired: () => void;
}

/**
 * Right-hand "Ask Pocketbook" drawer. Read-only Q&A over the saved library via
 * POST /api/chat. The transcript lives only in React state (memory) for as
 * long as the signed-in Library stays mounted — nothing is written to storage
 * or cached by the service worker.
 */
export function ChatSidebar({ open, onClose, onSessionExpired }: ChatSidebarProps) {
  const online = useOnline();
  const onlineRef = useRef(online);
  const sessionExpiredRef = useRef(onSessionExpired);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);
  useEffect(() => {
    sessionExpiredRef.current = onSessionExpired;
  }, [onSessionExpired]);

  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [isPending, setIsPending] = useState(false);

  const entriesRef = useRef<Entry[]>([]);
  const pendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const epochRef = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const id = useId();
  const titleId = `${id}-title`;
  const inputId = `${id}-input`;
  const hintId = `${id}-hint`;

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  // Auto-grow the composer textarea between one and ~5 lines.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight || 0, 132)}px`;
  }, [draft, open]);

  // Keep the newest turn in view whenever the drawer is open.
  useEffect(() => {
    if (!open) return;
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = body.scrollHeight;
  }, [open, entries, isPending]);

  const focusComposer = useCallback(() => {
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const sendQuestion = useCallback(
    async (raw: string, baseEntries?: Entry[], opts?: { clearDraft?: boolean }) => {
      if (pendingRef.current) return;
      const question = raw.replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION_CHARS);
      if (!question) return;

      const epoch = epochRef.current;
      const base = baseEntries ?? entriesRef.current;
      const messages = buildChatMessages(base, question);
      const clearDraft = opts?.clearDraft ?? true;

      const userEntry: UserEntry = { id: nextEntryId("u"), role: "user", text: question };
      const nextEntries: Entry[] = [...base, userEntry];
      entriesRef.current = nextEntries;
      setEntries(nextEntries);
      if (clearDraft) {
        setDraft("");
        focusComposer();
      }

      pendingRef.current = true;
      setIsPending(true);
      const controller = new AbortController();
      abortRef.current = controller;
      let timedOut = false;
      const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, CHAT_TIMEOUT_MS);

      const makeError = (reason: ErrorReason, text: string): ErrorEntry => ({
        id: nextEntryId("e"),
        role: "error",
        reason,
        text,
        retryText: question,
      });

      try {
        const reply = await askLibrary(messages, { signal: controller.signal });
        if (epochRef.current !== epoch) return;
        const text = reply.message.trim() || "Here is what I found in your saved library.";
        const assistantEntry: AssistantEntry = {
          id: nextEntryId("a"),
          role: "assistant",
          text,
          reply,
        };
        setEntries((prev) => [...prev, assistantEntry]);
      } catch (err) {
        if (epochRef.current !== epoch) return;
        if (isUnauthorized(err)) {
          sessionExpiredRef.current();
          return;
        }
        let errorEntry: ErrorEntry;
        if (timedOut || (err instanceof NetworkError && /took too long/i.test(err.message))) {
          errorEntry = makeError(
            "timeout",
            "That took too long, so I stopped waiting. Try again.",
          );
        } else if (isAbortError(err)) {
          errorEntry = makeError("canceled", "Canceled — no answer yet.");
        } else if (err instanceof NetworkError) {
          errorEntry = makeError(
            "network",
            onlineRef.current
              ? "Couldn't reach Pocketbook. Check your connection and try again."
              : "You're offline — the question didn't reach Pocketbook. Reconnect and try again.",
          );
        } else if (err instanceof ApiError) {
          if (err.status === 429 || err.code === "rate_limited") {
            errorEntry = makeError("rate", `Too many questions at once. ${waitCopy(err.retryAfterSeconds)}`);
          } else if (err.status === 400) {
            errorEntry = makeError(
              "server",
              err.message || "That question couldn't be sent. Try shortening it.",
            );
          } else if (err.status === 413) {
            errorEntry = makeError("server", "That question is too long to send. Try shortening it.");
          } else {
            errorEntry = makeError(
              "server",
              err.message || "Pocketbook hit a snag while searching your library. Try again in a moment.",
            );
          }
        } else {
          errorEntry = makeError(
            "server",
            "Something went wrong while searching your library. Try again in a moment.",
          );
        }
        setEntries((prev) => [...prev, errorEntry]);
      } finally {
        window.clearTimeout(timer);
        if (abortRef.current === controller) {
          abortRef.current = null;
          pendingRef.current = false;
          setIsPending(false);
        }
      }
    },
    [focusComposer],
  );

  const cancelPending = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const requestClose = useCallback(() => {
    abortRef.current?.abort();
    onClose();
  }, [onClose]);

  const startNewChat = useCallback(() => {
    if (pendingRef.current) {
      epochRef.current += 1;
      const controller = abortRef.current;
      abortRef.current = null;
      pendingRef.current = false;
      setIsPending(false);
      controller?.abort();
    } else {
      epochRef.current += 1;
    }
    entriesRef.current = [];
    setEntries([]);
    setDraft("");
    focusComposer();
  }, [focusComposer]);

  const retryEntry = useCallback(
    (entry: ErrorEntry) => {
      if (pendingRef.current) return;
      const list = entriesRef.current;
      const errorIndex = list.findIndex((item) => item.id === entry.id);
      if (errorIndex < 0) return;
      let userIndex = -1;
      for (let i = errorIndex - 1; i >= 0; i -= 1) {
        if (list[i].role === "user") {
          userIndex = i;
          break;
        }
      }
      const base = userIndex >= 0 ? list.slice(0, userIndex) : list.slice(0, errorIndex);
      void sendQuestion(entry.retryText, base, { clearDraft: false });
    },
    [sendQuestion],
  );

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingRef.current || !online || !draft.trim()) return;
    void sendQuestion(draft);
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (!pendingRef.current && onlineRef.current && draft.trim()) {
        void sendQuestion(draft);
      }
    }
  }

  const canSend = online && !isPending && draft.trim().length > 0;
  const showIntro = entries.length === 0 && !isPending;

  return (
    <Modal open={open} onClose={requestClose} labelledBy={titleId} className="chat-dialog">
      <div className="chat-panel">
        <header className="chat-head">
          <div className="chat-head__main">
            <span className="chat-head__badge" aria-hidden="true">
              <SparkleIcon size={17} />
            </span>
            <div className="chat-head__text">
              <h2 id={titleId} className="chat-head__title">
                Ask Pocketbook
              </h2>
              <p className="chat-head__sub">Find saved links by describing them</p>
            </div>
          </div>
          <div className="chat-head__actions">
            {entries.length > 0 ? (
              <button
                type="button"
                className="icon-btn"
                onClick={startNewChat}
                disabled={isPending}
                aria-label="Start a new chat"
                title="New chat"
              >
                <PlusIcon size={18} />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              onClick={requestClose}
              aria-label="Close chat"
            >
              <CloseIcon size={19} />
            </button>
          </div>
        </header>

        <div
          ref={bodyRef}
          className="chat-body"
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-label="Conversation with Pocketbook"
          aria-busy={isPending || undefined}
        >
          {showIntro ? (
            <div className="chat-intro">
              <span className="chat-intro__mark" aria-hidden="true">
                <SparkleIcon size={22} />
              </span>
              <h3 className="chat-intro__title">What are you looking for?</h3>
              <p className="chat-intro__text">
                Describe a saved video or link — a topic, a phrase, or who posted it. I search
                saved titles, text and notes; I don&apos;t watch or transcribe videos.
              </p>
              <div className="chat-examples">
                <p className="chat-examples__label">Try asking</p>
                <div className="chat-examples__list" role="group" aria-label="Example questions">
                  {EXAMPLE_QUESTIONS.map((example) => (
                    <button
                      key={example}
                      type="button"
                      className="chat-example"
                      onClick={() => {
                        void sendQuestion(example);
                      }}
                      disabled={!online || isPending}
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          {entries.map((entry) => {
            if (entry.role === "user") {
              return (
                <div key={entry.id} className="chat-row chat-row--user">
                  <div className="chat-bubble chat-bubble--user">{entry.text}</div>
                </div>
              );
            }
            if (entry.role === "error") {
              return (
                <div key={entry.id} className="chat-row chat-row--error">
                  <div className="chat-error" role="alert">
                    <p className="chat-error__text">
                      <AlertIcon size={15} />
                      <span>{entry.text}</span>
                    </p>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => retryEntry(entry)}
                      disabled={isPending || !online}
                    >
                      Retry
                    </button>
                  </div>
                </div>
              );
            }
            return <AssistantTurn key={entry.id} entry={entry} />;
          })}

          {isPending ? (
            <div className="chat-row chat-row--assistant">
              <div className="chat-bubble chat-bubble--assistant chat-bubble--pending" role="status">
                <Spinner size="sm" />
                <span>Looking through your saved links…</span>
              </div>
            </div>
          ) : null}
        </div>

        <footer className="chat-foot">
          {!online ? (
            <div className="notice notice--warn chat-offline" role="status">
              <AlertIcon size={15} />
              <span>You&apos;re offline. Questions need a connection to search your library.</span>
            </div>
          ) : null}
          <form className="chat-composer" onSubmit={handleSubmit}>
            <label className="sr-only" htmlFor={inputId}>
              Ask about your saved links
            </label>
            <div className="chat-composer__box">
              <textarea
                ref={inputRef}
                id={inputId}
                name="question"
                className="chat-input"
                rows={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Ask about something you saved…"
                maxLength={MAX_QUESTION_CHARS}
                enterKeyHint="send"
                autoComplete="off"
                autoCapitalize="sentences"
                autoCorrect="off"
                spellCheck={false}
                disabled={!online}
                data-autofocus
                aria-describedby={hintId}
              />
              <button
                type="submit"
                className="chat-send"
                disabled={!canSend}
                aria-label="Send question"
                title="Send question"
              >
                {isPending ? <Spinner size="sm" /> : <ArrowUpIcon size={18} />}
              </button>
            </div>
            <div className="chat-composer__meta">
              <p id={hintId} className="chat-hint">
                Enter to send · Shift+Enter for a new line
              </p>
              {isPending ? (
                <button type="button" className="text-btn chat-cancel" onClick={cancelPending}>
                  Cancel
                </button>
              ) : null}
            </div>
          </form>
          <p className="chat-disclaimer">
            Searches only your saved library — never the web.
          </p>
        </footer>
      </div>
    </Modal>
  );
}

function AssistantTurn({ entry }: { entry: AssistantEntry }) {
  const { reply, text } = entry;
  const isAi = reply.mode === "ai";
  const hasResults = reply.results.length > 0;
  const modeLabel = hasResults
    ? "AI unavailable — matching saved links"
    : "AI unavailable — saved-library search only";

  const citationLinks = isAi
    ? reply.citations
        .map((citation) => ({ citation, href: safeHttpUrl(citation.url) }))
        .filter((item): item is { citation: (typeof reply.citations)[number]; href: string } =>
          Boolean(item.href),
        )
    : [];

  return (
    <div className="chat-row chat-row--assistant">
      {!isAi ? (
        <div className="chat-mode">
          <span className="chat-mode__tag" title={reply.unavailableReason ?? undefined}>
            <SparkleIcon size={11} />
            <span>{modeLabel}</span>
          </span>
          {reply.unavailableReason ? (
            <span className="chat-mode__why" title={reply.unavailableReason}>
              {reply.unavailableReason}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="chat-bubble chat-bubble--assistant">{text}</div>

      {citationLinks.length > 0 ? (
        <div className="chat-citations" aria-label="Sources cited in this answer">
          <span className="chat-citations__label">Cited</span>
          {citationLinks.map(({ citation, href }) => (
            <a
              key={citation.id || href}
              className="chat-cite"
              href={href}
              target="_blank"
              rel="noopener noreferrer nofollow"
            >
              <span className="chat-cite__title">
                {displayTitle({ url: citation.url, title: citation.title, source: citation.source })}
              </span>
              <ExternalIcon size={12} />
            </a>
          ))}
        </div>
      ) : null}

      {hasResults ? (
        <ul className="chat-results" aria-label="Matching saved links">
          {reply.results.map((result) => (
            <ChatResultCard key={result.id || result.url} result={result} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ChatResultCard({ result }: { result: ChatResult }) {
  const href = safeHttpUrl(result.url);
  const title = displayTitle({
    url: result.url,
    title: result.title,
    author: result.author,
    source: result.source,
    excerpt: result.excerpt,
  });
  const source = sourceLabel({ url: result.url, source: result.source });
  const author = authorLabel({ url: result.url, author: result.author, source: result.source });
  const excerpt = (result.excerpt ?? "").replace(/\s+/g, " ").trim();
  const snippet = excerpt && excerpt.toLowerCase() !== title.toLowerCase() ? excerpt : "";
  const why = (result.whyMatched ?? "").replace(/\s+/g, " ").trim();

  return (
    <li className="chat-result">
      <div className="chat-result__tile" aria-hidden="true">
        <SourceTile url={result.url} source={result.source} />
      </div>
      <div className="chat-result__main">
        <h3 className="chat-result__title">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
              <span>{title}</span>
              <ExternalIcon size={13} className="chat-result__ext" />
            </a>
          ) : (
            <span>{title}</span>
          )}
        </h3>
        <p className="chat-result__meta">
          <span>{source}</span>
          {author ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{author}</span>
            </>
          ) : null}
        </p>
        {snippet ? <p className="chat-result__snippet">{snippet}</p> : null}
        {why ? (
          <p className="chat-result__why">
            <span className="chat-result__why-label">Why:</span> {why}
          </p>
        ) : null}
      </div>
    </li>
  );
}
