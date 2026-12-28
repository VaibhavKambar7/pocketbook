"use client";

import { useCallback, useEffect, useState } from "react";
import { getSession } from "./lib/api";
import { BrandMark } from "./BrandMark";
import { Library } from "./Library";
import { LoginScreen } from "./LoginScreen";
import { Spinner } from "./Spinner";

type Phase = "checking" | "anonymous" | "authenticated" | "unreachable";

/**
 * Root experience: session check → login or library. The library is only
 * mounted while authenticated, so its data never lingers in memory after
 * signing out or when a session expires.
 */
export function PocketbookApp() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setPhase("checking");
    getSession()
      .then((session) => {
        if (cancelled) return;
        setPhase(session.authenticated ? "authenticated" : "anonymous");
      })
      .catch(() => {
        if (!cancelled) setPhase("unreachable");
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const handleAuthenticated = useCallback(() => {
    setNotice(null);
    setPhase("authenticated");
  }, []);

  const handleSignedOut = useCallback(() => {
    setNotice(null);
    setPhase("anonymous");
  }, []);

  const handleSessionExpired = useCallback(() => {
    setNotice("Your session ended. Sign in again to pick up where you left off.");
    setPhase("anonymous");
  }, []);

  if (phase === "authenticated") {
    return (
      <Library onSignedOut={handleSignedOut} onSessionExpired={handleSessionExpired} />
    );
  }

  if (phase === "anonymous") {
    return <LoginScreen onAuthenticated={handleAuthenticated} notice={notice} />;
  }

  if (phase === "unreachable") {
    return (
      <main className="auth-shell">
        <div className="auth-card center-card">
          <div className="auth-brand">
            <BrandMark />
            <span className="brand__name">Pocketbook</span>
          </div>
          <div className="auth-card__box center-card__box">
            <h1 className="auth-title">Can&apos;t reach Pocketbook.</h1>
            <p className="auth-subtitle">
              The app didn&apos;t answer. Check your connection (or your SSH tunnel) and try
              again. Nothing was changed.
            </p>
            <button
              type="button"
              className="btn btn--primary btn--lg btn--block center-card__action"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Try again
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="auth-shell" aria-busy="true">
      <div className="splash" role="status">
        <div className="auth-brand">
          <BrandMark />
          <span className="brand__name">Pocketbook</span>
        </div>
        <p className="splash__text">
          <Spinner size="sm" />
          <span>Opening your library…</span>
        </p>
      </div>
    </main>
  );
}
