"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiError,
  BOOKMARK_PAGE_SIZE,
  NetworkError,
  deleteBookmark,
  getBookmark,
  isAbortError,
  isUnauthorized,
  listBookmarks,
  logout,
  retryBookmark,
  saveBookmark,
} from "./lib/api";
import { displayTitle, highlightTerms, hostOf, normalizeUrlInput } from "./lib/format";
import { useOnline } from "./lib/hooks";
import type { Bookmark, BookmarkDetail, LoadPhase, UiBookmark } from "./lib/types";
import { isInFlight } from "./lib/types";
import { BookmarkRow } from "./BookmarkRow";
import { ChatSidebar } from "./ChatSidebar";
import { ConfirmDialog } from "./ConfirmDialog";
import { EditDialog } from "./EditDialog";
import { AlertIcon, SparkleIcon } from "./Icons";
import {
  EmptyState,
  ErrorState,
  ListSkeleton,
  NoResults,
  SearchingState,
} from "./LibraryStates";
import { Notice } from "./Notice";
import { SaveForm } from "./SaveForm";
import { SearchBar } from "./SearchBar";
import { SiteHeader } from "./SiteHeader";
import { Spinner } from "./Spinner";
import { ToastRegion, type ToastData } from "./Toast";

const SEARCH_DEBOUNCE_MS = 260;
const POLL_INITIAL_DELAY_MS = 1000;
const POLL_BASE_DELAY_MS = 1500;
const POLL_MAX_DELAY_MS = 10000;

export interface LibraryProps {
  onSignedOut: () => void;
  onSessionExpired: () => void;
}

let optimisticCounter = 0;

function makeOptimisticBookmark(id: string, url: string): UiBookmark {
  const now = new Date().toISOString();
  return {
    id,
    url,
    title: "",
    description: "",
    author: "",
    source: hostOf(url),
    status: "pending",
    error: null,
    createdAt: now,
    updatedAt: now,
    excerpt: "",
    optimistic: true,
  };
}

function upsertBookmark(
  list: Bookmark[],
  incoming: Bookmark,
  moveToTop: boolean,
): Bookmark[] {
  const exists = list.some((item) => item.id === incoming.id);
  if (!exists) return [incoming, ...list];
  if (moveToTop) {
    return [incoming, ...list.filter((item) => item.id !== incoming.id)];
  }
  return list.map((item) => (item.id === incoming.id ? incoming : item));
}

function toPlainBookmark(bookmark: UiBookmark): Bookmark {
  return {
    id: bookmark.id,
    url: bookmark.url,
    title: bookmark.title,
    description: bookmark.description,
    author: bookmark.author,
    source: bookmark.source,
    status: bookmark.status,
    error: bookmark.error,
    createdAt: bookmark.createdAt,
    updatedAt: bookmark.updatedAt,
    excerpt: bookmark.excerpt,
  };
}

export function Library({ onSignedOut, onSessionExpired }: LibraryProps) {
  const online = useOnline();

  /* ----------------------------- data state ----------------------------- */
  const [items, setItems] = useState<Bookmark[]>([]);
  const [pinned, setPinned] = useState<Bookmark[]>([]);
  const [optimistic, setOptimistic] = useState<UiBookmark[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [listState, setListState] = useState<LoadPhase>("loading");
  const [listError, setListError] = useState<string | null>(null);
  const [searching, setSearching] = useState(true);
  const [query, setQuery] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  /* ----------------------------- ui state ------------------------------- */
  const [saveText, setSaveText] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);
  const [retryingIds, setRetryingIds] = useState<string[]>([]);
  const [editTarget, setEditTarget] = useState<Bookmark | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Bookmark | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const handleChatClose = useCallback(() => setChatOpen(false), []);

  /* ------------------------------- refs --------------------------------- */
  const itemsRef = useRef(items);
  const pinnedRef = useRef(pinned);
  const queryRef = useRef(query);
  const loadedOnceRef = useRef(loadedOnce);
  const listErrorRef = useRef(listError);
  const listStateRef = useRef(listState);
  const onlineRef = useRef(online);
  const onSessionExpiredRef = useRef(onSessionExpired);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const saveInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(() => {
    pinnedRef.current = pinned;
  }, [pinned]);
  useEffect(() => {
    queryRef.current = query;
  }, [query]);
  useEffect(() => {
    loadedOnceRef.current = loadedOnce;
  }, [loadedOnce]);
  useEffect(() => {
    listErrorRef.current = listError;
  }, [listError]);
  useEffect(() => {
    listStateRef.current = listState;
  }, [listState]);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);
  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired;
  }, [onSessionExpired]);

  /* ------------------------------ toasts -------------------------------- */
  const showToast = useCallback(
    (message: string, tone: ToastData["tone"] = "success") => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastIdRef.current += 1;
      setToast({ id: toastIdRef.current, message, tone });
      toastTimerRef.current = window.setTimeout(
        () => {
          setToast(null);
          toastTimerRef.current = null;
        },
        tone === "error" ? 4800 : 3400,
      );
    },
    [],
  );

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

  /* --------------------- list + debounced search fetch ------------------ */
  useEffect(() => {
    const q = query.trim();
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSearching(true);
    setNextCursor(null);
    setLoadMoreError(null);
    if (!loadedOnceRef.current) setListState("loading");

    const delay = q === "" ? 0 : SEARCH_DEBOUNCE_MS;
    const timer = window.setTimeout(() => {
      if (seq !== seqRef.current) return;
      setPinned([]);
      listBookmarks({
        q: q || undefined,
        limit: BOOKMARK_PAGE_SIZE,
        signal: controller.signal,
      })
        .then((res) => {
          if (seq !== seqRef.current) return;
          loadedOnceRef.current = true;
          setLoadedOnce(true);
          setListState("ready");
          setListError(null);
          setItems(res.items);
          setNextCursor(res.nextCursor);
          setSearching(false);
        })
        .catch((err: unknown) => {
          if (seq !== seqRef.current || isAbortError(err)) return;
          setSearching(false);
          if (isUnauthorized(err)) {
            onSessionExpiredRef.current();
            return;
          }
          const message = q
            ? "Search isn't working right now."
            : "Couldn't refresh your library.";
          setListError(message);
          if (!loadedOnceRef.current) setListState("error");
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, reloadNonce]);

  /* ------------------- auto-retry list once back online ------------------ */
  const prevOnlineRef = useRef(online);
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = online;
    if (!wasOnline && online && (listError || listState === "error")) {
      setReloadNonce((value) => value + 1);
    }
  }, [online, listError, listState]);

  /* ----------------------------- derived -------------------------------- */
  const visible = useMemo<UiBookmark[]>(() => {
    const itemIds = new Set(items.map((item) => item.id));
    const seen = new Set<string>();
    const out: UiBookmark[] = [];
    for (const row of optimistic) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
    for (const row of pinned) {
      if (itemIds.has(row.id) || seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
    for (const row of items) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
    return out;
  }, [optimistic, pinned, items]);

  const trimmedQuery = query.trim();
  const searchTerms = useMemo(() => highlightTerms(trimmedQuery), [trimmedQuery]);

  /* --------------------------- bookmark updates -------------------------- */
  const applyBookmarkUpdate = useCallback((incoming: Bookmark) => {
    const inItems = itemsRef.current.some((item) => item.id === incoming.id);
    if (inItems || queryRef.current.trim() === "") {
      setItems((prev) => upsertBookmark(prev, incoming, false));
    }
    setPinned((prev) =>
      prev.some((item) => item.id === incoming.id)
        ? prev.map((item) => (item.id === incoming.id ? incoming : item))
        : prev,
    );
  }, []);

  const removeBookmarkById = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
    setPinned((prev) => prev.filter((item) => item.id !== id));
    setOptimistic((prev) => prev.filter((item) => item.id !== id));
    setDeleteTarget((prev) => (prev && prev.id === id ? null : prev));
    setEditTarget((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  /* ---------------------- polling while jobs are pending ----------------- */
  const pendingKey = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const bookmark of [...pinned, ...items]) {
      if (isInFlight(bookmark.status) && !seen.has(bookmark.id)) {
        seen.add(bookmark.id);
        ids.push(bookmark.id);
      }
    }
    return ids.join(",");
  }, [pinned, items]);

  useEffect(() => {
    if (!pendingKey) return;
    const ids = pendingKey.split(",").filter(Boolean);
    let cancelled = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    let attempts = 0;

    const schedule = () => {
      if (cancelled) return;
      const delay =
        attempts === 0
          ? POLL_INITIAL_DELAY_MS
          : Math.min(POLL_BASE_DELAY_MS * Math.pow(1.45, attempts - 1), POLL_MAX_DELAY_MS);
      timer = window.setTimeout(() => {
        void tick();
      }, delay);
    };

    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) {
        schedule();
        return;
      }
      attempts += 1;
      controller = new AbortController();
      const signal = controller.signal;
      const results = await Promise.all(
        ids.map(async (id) => {
          try {
            const bookmark = await getBookmark(id, { signal });
            return { id, bookmark, error: null as unknown };
          } catch (error) {
            return { id, bookmark: null, error };
          }
        }),
      );
      if (cancelled) return;
      let unauthorized = false;
      for (const result of results) {
        if (result.bookmark) {
          applyBookmarkUpdate(result.bookmark);
        } else if (result.error) {
          if (isAbortError(result.error)) continue;
          if (isUnauthorized(result.error)) {
            unauthorized = true;
            continue;
          }
          if (result.error instanceof ApiError && result.error.status === 404) {
            removeBookmarkById(result.id);
          }
        }
      }
      if (unauthorized) {
        onSessionExpiredRef.current();
        return;
      }
      schedule();
    };

    const onVisibility = () => {
      if (cancelled || document.hidden) return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      attempts = 0;
      void tick();
    };

    document.addEventListener("visibilitychange", onVisibility);
    schedule();

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pendingKey, applyBookmarkUpdate, removeBookmarkById]);

  /* ------------------------------- saving -------------------------------- */
  async function handleSave(raw: string) {
    if (!onlineRef.current) {
      setSaveError("You're offline — this link wasn't saved. Reconnect and try again.");
      return;
    }
    const parsed = normalizeUrlInput(raw);
    if ("error" in parsed) {
      setSaveError(parsed.error);
      saveInputRef.current?.focus();
      return;
    }
    const url = parsed.url;
    const rawText = raw.trim();
    setSaveError(null);

    optimisticCounter += 1;
    const tempId = `optimistic-${Date.now()}-${optimisticCounter}`;
    setOptimistic((prev) => [makeOptimisticBookmark(tempId, url), ...prev]);
    setSaveText("");

    try {
      const result = await saveBookmark(url);
      setOptimistic((prev) => prev.filter((row) => row.id !== tempId));
      const alreadyListed =
        itemsRef.current.some((item) => item.id === result.bookmark.id) ||
        pinnedRef.current.some((item) => item.id === result.bookmark.id);
      setItems((prev) => upsertBookmark(prev, result.bookmark, true));
      setPinned((prev) => [
        result.bookmark,
        ...prev.filter((item) => item.id !== result.bookmark.id),
      ]);
      if (alreadyListed || result.deduped) {
        showToast("Already in your library.");
      } else {
        showToast("Saved. You can keep browsing.");
      }
    } catch (err) {
      setOptimistic((prev) => prev.filter((row) => row.id !== tempId));
      if (isAbortError(err)) return;
      if (isUnauthorized(err)) {
        onSessionExpiredRef.current();
        return;
      }
      let message: string;
      if (err instanceof NetworkError) {
        message = onlineRef.current
          ? "Couldn't confirm the save — Pocketbook didn't answer. Your link is back in the box; try again."
          : "You're offline — this link wasn't saved. Reconnect and try again.";
      } else if (err instanceof ApiError) {
        if (err.code === "forbidden_origin") {
          message =
            "Pocketbook couldn't verify this request, so the link wasn't saved. Reload the page and try again.";
        } else if (err.status === 429) {
          message = "Too many saves at once. Wait a moment, then try again.";
        } else if (err.status === 413) {
          message = "That link is too large for Pocketbook to accept.";
        } else {
          message = err.message || "Couldn't save this link. Try again in a moment.";
        }
      } else {
        message = "Couldn't save this link. Try again in a moment.";
      }
      setSaveError(message);
      // Restore the link only if the box is still empty — never clobber fresh typing.
      setSaveText((prev) => (prev.trim() === "" ? rawText : prev));
    }
  }

  /* -------------------------------- retry -------------------------------- */
  async function handleRetry(bookmark: UiBookmark) {
    if (bookmark.optimistic) return;
    if (!onlineRef.current) {
      showToast("You're offline. Reconnect, then try again.", "error");
      return;
    }
    if (retryingIds.includes(bookmark.id)) return;
    setRetryingIds((prev) => [...prev, bookmark.id]);
    try {
      const updated = await retryBookmark(bookmark.id);
      applyBookmarkUpdate(updated);
      showToast("Retrying — this bookmark will update on its own.");
    } catch (err) {
      if (isUnauthorized(err)) {
        onSessionExpiredRef.current();
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        removeBookmarkById(bookmark.id);
        showToast("That bookmark no longer exists.", "error");
        return;
      }
      const message =
        err instanceof NetworkError
          ? "Couldn't reach Pocketbook. Retrying needs a connection."
          : err instanceof ApiError && err.message
            ? err.message
            : "Couldn't retry right now. Try again in a moment.";
      showToast(message, "error");
    } finally {
      setRetryingIds((prev) => prev.filter((id) => id !== bookmark.id));
    }
  }

  /* ------------------------------ edit/delete ---------------------------- */
  const handleEditRequest = useCallback((bookmark: UiBookmark) => {
    setEditTarget(toPlainBookmark(bookmark));
  }, []);

  const handleDeleteRequest = useCallback((bookmark: UiBookmark) => {
    setDeleteError(null);
    setDeleteTarget(toPlainBookmark(bookmark));
  }, []);

  const handleEditSaved = useCallback(
    (detail: BookmarkDetail) => {
      applyBookmarkUpdate(detail);
      showToast("Details saved.");
    },
    [applyBookmarkUpdate, showToast],
  );

  async function handleConfirmDelete() {
    const target = deleteTarget;
    if (!target || deleting) return;
    if (!onlineRef.current) {
      setDeleteError("You're offline. Reconnect to delete this bookmark.");
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteBookmark(target.id);
      removeBookmarkById(target.id);
      setDeleteTarget(null);
      showToast("Bookmark deleted.");
    } catch (err) {
      if (isUnauthorized(err)) {
        onSessionExpiredRef.current();
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        removeBookmarkById(target.id);
        setDeleteTarget(null);
        showToast("That bookmark was already deleted.");
        return;
      }
      setDeleteError(
        err instanceof NetworkError
          ? "Couldn't reach Pocketbook. Nothing was deleted."
          : err instanceof ApiError && err.message
            ? err.message
            : "Couldn't delete this bookmark. Try again.",
      );
    } finally {
      setDeleting(false);
    }
  }

  /* ------------------------------- sign out ------------------------------ */
  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      onSignedOut();
    } catch (err) {
      setSigningOut(false);
      if (isUnauthorized(err)) {
        onSignedOut();
        return;
      }
      showToast(
        err instanceof NetworkError
          ? "Couldn't reach Pocketbook. You're still signed in."
          : "Couldn't sign out right now. Try again.",
        "error",
      );
    }
  }

  /* ------------------------------- load more ----------------------------- */
  async function handleLoadMore() {
    if (loadingMore) return;
    const cursor = nextCursor;
    if (!cursor) return;
    const q = query.trim();
    const seq = seqRef.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const res = await listBookmarks({
        q: q || undefined,
        cursor,
        limit: BOOKMARK_PAGE_SIZE,
      });
      if (seq !== seqRef.current) return;
      setItems((prev) => {
        const existing = new Set(prev.map((item) => item.id));
        return [...prev, ...res.items.filter((item) => !existing.has(item.id))];
      });
      setNextCursor(res.nextCursor);
    } catch (err) {
      if (seq !== seqRef.current) return;
      if (isAbortError(err)) return;
      if (isUnauthorized(err)) {
        onSessionExpiredRef.current();
        return;
      }
      if (err instanceof ApiError && err.code === "invalid_cursor") {
        // The result set moved under us; start this query over instead of looping.
        setNextCursor(null);
        setReloadNonce((value) => value + 1);
        return;
      }
      setLoadMoreError(
        err instanceof NetworkError
          ? "Couldn't reach Pocketbook to load more."
          : err instanceof ApiError && err.message
            ? err.message
            : "Couldn't load more bookmarks. Try again.",
      );
    } finally {
      setLoadingMore(false);
    }
  }

  /* --------------------------- keyboard shortcut ------------------------- */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
          return;
        }
      }
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const retryBaseList = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  const clearSearch = useCallback(() => {
    setQuery("");
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }, []);

  /* -------------------------------- render ------------------------------- */
  let content: ReactNode;
  if (!loadedOnce && listState === "loading") {
    content = <ListSkeleton />;
  } else if (!loadedOnce && listState === "error") {
    content = (
      <ErrorState
        title="We couldn't load your library."
        message={
          listError
            ? `${listError} Check your connection and try again.`
            : "Check your connection and try again."
        }
        onRetry={retryBaseList}
      />
    );
  } else if (visible.length === 0) {
    if (searching) {
      content = <SearchingState />;
    } else if (listError) {
      content = (
        <ErrorState
          title={trimmedQuery ? "Search isn't working right now." : "We couldn't refresh your library."}
          message={
            trimmedQuery
              ? "Your saved links are safe. Check your connection and try again."
              : "Check your connection and try again."
          }
          onRetry={retryBaseList}
        />
      );
    } else if (trimmedQuery) {
      content = <NoResults query={trimmedQuery} onClear={clearSearch} />;
    } else {
      content = <EmptyState />;
    }
  } else {
    content = (
      <>
        {listError ? (
          <div className="inline-alert" role="alert">
            <p className="inline-alert__text">
              <AlertIcon size={16} />
              <span>
                {trimmedQuery
                  ? "Search isn't working right now. Showing what we already have."
                  : "Couldn't refresh your library. Showing what we already have."}
              </span>
            </p>
            <button type="button" className="text-btn" onClick={retryBaseList}>
              Try again
            </button>
          </div>
        ) : null}

        <ul
          className={`bookmarks${searching ? " bookmarks--dimmed" : ""}`}
          aria-busy={searching || undefined}
        >
          {visible.map((bookmark) => (
            <BookmarkRow
              key={bookmark.id}
              bookmark={bookmark}
              terms={searchTerms}
              retrying={retryingIds.includes(bookmark.id)}
              onEdit={handleEditRequest}
              onDelete={handleDeleteRequest}
              onRetry={handleRetry}
            />
          ))}
        </ul>

        {loadingMore || loadMoreError || nextCursor ? (
          <div className="load-more">
            {loadMoreError ? (
              <p className="load-more__error" role="alert">
                {loadMoreError}
              </p>
            ) : null}
            {loadingMore ? (
              <span className="load-more__busy" role="status">
                <Spinner size="sm" />
                <span>Loading more…</span>
              </span>
            ) : nextCursor || loadMoreError ? (
              <button type="button" className="btn btn--quiet" onClick={handleLoadMore}>
                {loadMoreError ? "Try again" : "Load more"}
              </button>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  const deleteTitle = deleteTarget ? displayTitle(deleteTarget) : "";

  return (
    <div className="app">
      <a className="skip-link" href="#library">
        Skip to your library
      </a>
      <SiteHeader onSignOut={handleSignOut} signingOut={signingOut} />
      <main className="page" id="main">
        <section className="hero" aria-labelledby="page-title">
          <h1 className="hero__title" id="page-title">
            <span className="hero__title-long">Good things, kept.</span>
            <span className="hero__title-short">Saved</span>
          </h1>
        </section>

        <div className="capture">
          <SaveForm
            value={saveText}
            onChange={(value) => {
              setSaveText(value);
              if (saveError) setSaveError(null);
            }}
            onSubmit={(value) => {
              void handleSave(value);
            }}
            error={saveError}
            offline={!online}
            inputRef={saveInputRef}
          />
          <SearchBar
            value={query}
            onChange={setQuery}
            onClear={clearSearch}
            onSubmit={retryBaseList}
            searching={searching}
            inputRef={searchInputRef}
          />
        </div>

        <section
          className="library"
          id="library"
          aria-label="Saved bookmarks"
          aria-busy={searching || listState === "loading" || undefined}
        >
          {!online ? (
            <Notice>
              You&apos;re offline. Saving, searching and syncing are unavailable until you
              reconnect — nothing new will be saved while you&apos;re disconnected.
            </Notice>
          ) : null}
          {content}
        </section>
      </main>

      <EditDialog
        open={editTarget !== null}
        bookmark={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={handleEditSaved}
        onSessionExpired={onSessionExpired}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete this bookmark?"
        message={
          deleteTarget
            ? `“${deleteTitle}” will be removed from your library for good. This can't be undone.`
            : ""
        }
        confirmLabel="Delete"
        busyLabel="Deleting…"
        busy={deleting}
        error={deleteError}
        tone="danger"
        onConfirm={() => {
          void handleConfirmDelete();
        }}
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
      />

      <button
        type="button"
        className={`ai-trigger${chatOpen ? " ai-trigger--hidden" : ""}`}
        onClick={() => setChatOpen(true)}
        aria-label="Ask AI about your saved links"
        aria-haspopup="dialog"
        title="Ask AI about your saved links"
      >
        <SparkleIcon size={16} />
        <span className="ai-trigger__label">Ask AI</span>
      </button>

      <ChatSidebar
        open={chatOpen}
        onClose={handleChatClose}
        onSessionExpired={onSessionExpired}
      />

      <ToastRegion toast={toast} />
    </div>
  );
}
