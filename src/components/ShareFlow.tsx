"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  NetworkError,
  getSession,
  isUnauthorized,
  saveBookmark,
} from "./lib/api";
import { displayTitle, extractSharedUrl } from "./lib/format";
import { useOnline } from "./lib/hooks";
import type { Bookmark, SharedInput } from "./lib/types";
import { BrandMark } from "./BrandMark";
import { AlertIcon, CheckIcon } from "./Icons";
import { LoginScreen } from "./LoginScreen";
import { Spinner } from "./Spinner";
import { SourceTile } from "./SourceTile";

type Phase =
  | "checking"
  | "login"
  | "confirm"
  | "saving"
  | "saved"
  | "unreachable";

export interface ShareFlowProps {
  shared: SharedInput;
}

function BrandHeader() {
  return (
    <div className="share-brand">
      <BrandMark />
      <span className="brand__name">Pocketbook</span>
    </div>
  );
}

/**
 * Android share target landing page (/share?url=…&text=…&title=…).
 *
 * A GET to this page NEVER creates a bookmark. The shared link is extracted
 * and shown; saving only happens when an authenticated person presses
 * "Save link". If the session is missing, the link is preserved through the
 * login step and the confirmation is shown again afterwards.
 */
export function ShareFlow({ shared }: ShareFlowProps) {
  const online = useOnline();
  const extracted = useMemo(() => extractSharedUrl(shared), [shared]);
  const sharedUrl = extracted.url;

  const [phase, setPhase] = useState<Phase>(sharedUrl ? "checking" : "confirm");
  const [attempt, setAttempt] = useState(0);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState<Bookmark | null>(null);
  const [deduped, setDeduped] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!sharedUrl) return;
    let cancelled = false;
    setPhase("checking");
    getSession()
      .then((info) => {
        if (cancelled) return;
        setPhase(info.authenticated ? "confirm" : "login");
      })
      .catch(() => {
        if (!cancelled) setPhase("unreachable");
      });
    return () => {
      cancelled = true;
    };
  }, [sharedUrl, attempt]);

  async function handleSave() {
    if (!sharedUrl || phase === "saving") return;
    if (!online) {
      setSaveError(
        "You're offline — this link wasn't saved. Reconnect, then try again.",
      );
      return;
    }
    setSaveError(null);
    setPhase("saving");
    try {
      const result = await saveBookmark(sharedUrl);
      setSaved(result.bookmark);
      setDeduped(result.deduped);
      setPhase("saved");
    } catch (err) {
      if (isUnauthorized(err)) {
        setSessionNotice("Your session ended. Sign in again to save this link.");
        setPhase("login");
        return;
      }
      setPhase("confirm");
      if (err instanceof NetworkError) {
        setSaveError(
          "Couldn't confirm the save — Pocketbook didn't answer. Check your connection and try again. If it did go through, saving again won't duplicate it.",
        );
      } else if (err instanceof ApiError) {
        if (err.code === "forbidden_origin") {
          setSaveError(
            "Pocketbook couldn't verify this request, so the link wasn't saved. Open Pocketbook directly and try again.",
          );
        } else if (err.status === 429) {
          setSaveError("Too many saves at once. Wait a moment, then try again.");
        } else {
          setSaveError(err.message || "Couldn't save this link. Try again in a moment.");
        }
      } else {
        setSaveError("Couldn't save this link. Try again in a moment.");
      }
    }
  }

  /* No usable link in what was shared — never guess or create anything. */
  if (!sharedUrl) {
    return (
      <main className="share-shell">
        <div className="share-inner">
          <div className="share-card">
            <BrandHeader />
            <h1 className="share-title">
              {extracted.hadInput ? "No link found." : "Nothing to save."}
            </h1>
            <p className="share-lead">
              {extracted.hadInput
                ? "What you shared didn't include a web link Pocketbook can save. Copy the link and paste it into Pocketbook instead."
                : "Open Pocketbook to paste a link and save it to your library."}
            </p>
            <div className="share-actions">
              <a className="btn btn--primary btn--lg btn--block" href="/">
                Open Pocketbook
              </a>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (phase === "login") {
    return (
      <LoginScreen
        onAuthenticated={() => {
          setSessionNotice(null);
          setSaveError(null);
          setPhase("confirm");
        }}
        title="Sign in to save"
        subtitle="Your library is private. Sign in first — your link will still be here to confirm."
        notice={sessionNotice}
        pendingUrl={sharedUrl}
      />
    );
  }

  if (phase === "checking") {
    return (
      <main className="share-shell">
        <div className="share-inner">
          <div className="share-card share-card--center" aria-busy="true">
            <BrandHeader />
            <p className="share-status" role="status">
              <Spinner size="lg" />
              <span>Checking your session…</span>
            </p>
          </div>
        </div>
      </main>
    );
  }

  if (phase === "unreachable") {
    return (
      <main className="share-shell">
        <div className="share-inner">
          <div className="share-card share-card--center">
            <BrandHeader />
            <h1 className="share-title">Can&apos;t reach Pocketbook.</h1>
            <p className="share-lead share-lead--center">
              The app didn&apos;t answer, so nothing was saved. Check your connection and try
              again.
            </p>
            <div className="share-actions">
              <button
                type="button"
                className="btn btn--primary btn--lg btn--block"
                onClick={() => setAttempt((value) => value + 1)}
              >
                Try again
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (phase === "saved") {
    const savedUrl = saved?.url ?? sharedUrl;
    return (
      <main className="share-shell">
        <div className="share-inner">
          <div className="share-card share-card--saved">
            <BrandHeader />
            <span className="share-success-mark" aria-hidden="true">
              <CheckIcon size={26} />
            </span>
            <h1 className="share-title" role="status">
              {deduped ? "Already in your library." : "Saved."}
            </h1>
            {saved ? <p className="share-saved-title">{displayTitle(saved)}</p> : null}
            <p className="share-lead">
              {deduped
                ? "This link was already saved, so nothing was duplicated. It's waiting in your library."
                : "We'll fetch the details in the background. It'll be in your library shortly."}
            </p>
            <div className="share-url">
              <SourceTile url={savedUrl} source={saved?.source} />
              <p className="share-url__text">{savedUrl}</p>
            </div>
            <div className="share-actions">
              <a className="btn btn--primary btn--lg btn--block" href="/">
                Open Pocketbook
              </a>
            </div>
          </div>
        </div>
      </main>
    );
  }

  /* "confirm" or "saving" — explicit confirmation before any write. */
  const saving = phase === "saving";
  return (
    <main className="share-shell">
      <div className="share-inner">
        <div className="share-card">
          <BrandHeader />
          <h1 className="share-title">Save to Pocketbook</h1>

          <div className="share-url">
            <SourceTile url={sharedUrl} />
            <p className="share-url__text">{sharedUrl}</p>
          </div>

          {!online ? (
            <div className="notice notice--warn share-notice" role="status">
              <AlertIcon size={16} />
              <span>
                You&apos;re offline. Saving is unavailable until you reconnect — this link
                hasn&apos;t been saved yet.
              </span>
            </div>
          ) : null}

          {saveError ? (
            <div className="notice notice--error share-notice" role="alert">
              <AlertIcon size={16} />
              <span>{saveError}</span>
            </div>
          ) : null}

          <div className="share-actions">
            <button
              type="button"
              className="btn btn--primary btn--lg btn--block"
              onClick={() => {
                void handleSave();
              }}
              disabled={!online || saving}
            >
              {saving ? (
                <>
                  <Spinner />
                  Saving…
                </>
              ) : saveError ? (
                "Try again"
              ) : (
                "Save link"
              )}
            </button>
          </div>
          <p className="share-caption">We&apos;ll fetch the details in the background.</p>
          <p className="share-alt">
            <a href="/">Not now — open my library</a>
          </p>
        </div>
      </div>
    </main>
  );
}
