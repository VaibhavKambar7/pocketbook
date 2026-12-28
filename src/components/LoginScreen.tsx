"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { ApiError, NetworkError, login } from "./lib/api";
import { BrandMark } from "./BrandMark";
import { AlertIcon, EyeIcon, EyeOffIcon, LockIcon } from "./Icons";
import { Spinner } from "./Spinner";
import { SourceTile } from "./SourceTile";

export interface LoginScreenProps {
  onAuthenticated: () => void;
  title?: string;
  subtitle?: string;
  notice?: string | null;
  pendingUrl?: string | null;
}

function waitCopy(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "Wait a moment and try again.";
  if (seconds < 90) return `Try again in ${seconds} seconds.`;
  const minutes = Math.ceil(seconds / 60);
  return `Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.code === "invalid_credentials") {
      return "That password didn't work. Try again.";
    }
    if (err.status === 429 || err.code === "rate_limited") {
      return `Too many attempts. ${waitCopy(err.retryAfterSeconds)}`;
    }
    if (err.code === "forbidden_origin") {
      return "This page couldn't sign you in. Open Pocketbook at its usual address and try again.";
    }
    if (err.status === 400) {
      return err.message || "Enter your password.";
    }
    if (err.status >= 500) {
      return "Pocketbook hit a snag while signing in. Try again in a moment.";
    }
    return err.message || "Couldn't sign in right now. Try again in a moment.";
  }
  if (err instanceof NetworkError) {
    return "Can't reach Pocketbook. Check your connection and try again.";
  }
  return "Couldn't sign in right now. Try again in a moment.";
}

export function LoginScreen({
  onAuthenticated,
  title = "Welcome back.",
  subtitle = "Your library is private. Enter your password to open it.",
  notice,
  pendingUrl,
}: LoginScreenProps) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const inputId = `${id}-password`;
  const errorId = `${id}-error`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!password) {
      setError("Enter your password.");
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await login(password);
      setPassword("");
      onAuthenticated();
    } catch (err) {
      setError(loginErrorMessage(err));
      setSubmitting(false);
      inputRef.current?.focus();
    }
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <a className="auth-brand" href="/" aria-label="Pocketbook home">
          <BrandMark />
          <span className="brand__name">Pocketbook</span>
        </a>
        <div className="auth-card__box">
          <h1 className="auth-title">{title}</h1>
          <p className="auth-subtitle">{subtitle}</p>

          {notice ? (
            <div className="auth-notice" role="status">
              <AlertIcon size={15} />
              <span>{notice}</span>
            </div>
          ) : null}

          {pendingUrl ? (
            <div className="pending-link">
              <p className="pending-link__label">Link waiting to be saved</p>
              <div className="pending-link__row">
                <SourceTile url={pendingUrl} />
                <span className="pending-link__url">{pendingUrl}</span>
              </div>
            </div>
          ) : null}

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <input
              type="text"
              name="username"
              autoComplete="username"
              value="pocketbook"
              readOnly
              tabIndex={-1}
              aria-hidden="true"
              className="sr-only"
            />
            <div className={`form-field${error ? " form-field--error" : ""}`}>
              <label className="form-field__label" htmlFor={inputId}>
                Password
              </label>
              <div className="password-field">
                <input
                  ref={inputRef}
                  id={inputId}
                  name="password"
                  className="input password-field__input"
                  type={show ? "text" : "password"}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (error) setError(null);
                  }}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  placeholder="Enter your password"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  disabled={submitting}
                  autoFocus
                />
                <button
                  type="button"
                  className="icon-btn password-field__toggle"
                  onClick={() => setShow((value) => !value)}
                  aria-label={show ? "Hide password" : "Show password"}
                  aria-pressed={show}
                >
                  {show ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                </button>
              </div>
              {error ? (
                <p id={errorId} className="form-field__error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <button
              type="submit"
              className="btn btn--primary btn--lg btn--block"
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <Spinner />
                  Opening…
                </>
              ) : (
                "Open Pocketbook"
              )}
            </button>
          </form>
        </div>
        <p className="auth-foot">
          <LockIcon size={14} />
          <span>Private by default — only you can open this library.</span>
        </p>
      </div>
    </main>
  );
}
