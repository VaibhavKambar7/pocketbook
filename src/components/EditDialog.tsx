"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ApiError,
  NetworkError,
  errorMessage,
  getBookmark,
  isAbortError,
  isUnauthorized,
  updateBookmark,
  type BookmarkPatch,
} from "./lib/api";
import type { Bookmark, BookmarkDetail } from "./lib/types";
import { CloseIcon, EditIcon } from "./Icons";
import { Modal } from "./Modal";
import { Spinner } from "./Spinner";

export interface EditDialogProps {
  open: boolean;
  bookmark: Bookmark | null;
  onClose: () => void;
  onSaved: (detail: BookmarkDetail) => void;
  onSessionExpired: () => void;
}

type Phase = "idle" | "loading" | "ready" | "error";

interface FieldErrors {
  title?: string;
  content?: string;
  notes?: string;
}

export function EditDialog({
  open,
  bookmark,
  onClose,
  onSaved,
  onSessionExpired,
}: EditDialogProps) {
  const titleId = useId();
  const ids = {
    title: `${titleId}-title`,
    content: `${titleId}-content`,
    notes: `${titleId}-notes`,
    titleErr: `${titleId}-title-err`,
    contentErr: `${titleId}-content-err`,
    notesErr: `${titleId}-notes-err`,
  };

  const [phase, setPhase] = useState<Phase>("idle");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [detail, setDetail] = useState<BookmarkDetail | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [notes, setNotes] = useState("");
  const [original, setOriginal] = useState({ title: "", content: "", notes: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [notFound, setNotFound] = useState(false);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bookmarkId = bookmark?.id ?? null;

  useEffect(() => {
    if (!open || !bookmarkId) {
      setPhase("idle");
      return;
    }
    let cancelled = false;
    setPhase("loading");
    setLoadError(null);
    setSaveError(null);
    setFieldErrors({});
    setNotFound(false);
    setDetail(null);
    getBookmark(bookmarkId)
      .then((loaded) => {
        if (cancelled) return;
        setDetail(loaded);
        const clean = {
          title: loaded.title.trim(),
          content: loaded.content.trim(),
          notes: loaded.notes.trim(),
        };
        setTitle(clean.title);
        setContent(clean.content);
        setNotes(clean.notes);
        setOriginal(clean);
        setPhase("ready");
      })
      .catch((err: unknown) => {
        if (cancelled || isAbortError(err)) return;
        if (isUnauthorized(err)) {
          onSessionExpired();
          return;
        }
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          setLoadError("This bookmark no longer exists. It may have been deleted.");
        } else {
          setLoadError(
            err instanceof NetworkError
              ? "Can't reach Pocketbook to open this bookmark. Check your connection."
              : "Couldn't open this bookmark. Try again in a moment.",
          );
        }
        setPhase("error");
      });
    return () => {
      cancelled = true;
    };
  }, [open, bookmarkId, loadNonce, onSessionExpired]);

  // Once the detail loads, put the cursor in the title field unless the user
  // has already moved focus somewhere else inside the dialog.
  useEffect(() => {
    if (phase !== "ready" || !open) return;
    const active = document.activeElement;
    const panel = panelRef.current;
    if (
      panel &&
      (!active ||
        active === document.body ||
        active === panel.querySelector(".dialog__close"))
    ) {
      titleInputRef.current?.focus();
    }
  }, [phase, open]);

  const handleClose = useCallback(() => {
    if (saving) return;
    onClose();
  }, [saving, onClose]);

  const trimmedTitle = title.trim();
  const trimmedContent = content.trim();
  const trimmedNotes = notes.trim();
  const dirty =
    phase === "ready" &&
    (trimmedTitle !== original.title ||
      trimmedContent !== original.content ||
      trimmedNotes !== original.notes);

  const needsContent = bookmark?.status === "needs_content";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || phase !== "ready" || !detail) return;

    if (!trimmedTitle) {
      setFieldErrors({ title: "Title can't be empty. Enter a short name for this link." });
      titleInputRef.current?.focus();
      return;
    }
    if (trimmedTitle.length > 200) {
      setFieldErrors({ title: "Keep the title to 200 characters or fewer." });
      titleInputRef.current?.focus();
      return;
    }
    if (trimmedContent.length > 100000) {
      setFieldErrors({ content: "That's over the 100,000 character limit. Shorten it a little." });
      return;
    }
    if (trimmedNotes.length > 20000) {
      setFieldErrors({ notes: "Notes can be up to 20,000 characters." });
      return;
    }

    const patch: BookmarkPatch = {};
    if (trimmedTitle !== original.title) patch.title = trimmedTitle;
    if (trimmedContent !== original.content) patch.content = trimmedContent;
    if (trimmedNotes !== original.notes) patch.notes = trimmedNotes;

    setFieldErrors({});
    setSaveError(null);
    if (Object.keys(patch).length === 0) return;

    setSaving(true);
    try {
      const updated = await updateBookmark(detail.id, patch);
      setSaving(false);
      onSaved(updated);
      onClose();
    } catch (err) {
      setSaving(false);
      if (isAbortError(err)) return;
      if (isUnauthorized(err)) {
        onSessionExpired();
        return;
      }
      if (err instanceof NetworkError) {
        setSaveError("Can't reach Pocketbook. Your changes weren't saved — try again.");
      } else if (err instanceof ApiError) {
        if (err.status === 404) {
          setNotFound(true);
          setLoadError("This bookmark no longer exists. It may have been deleted.");
          setPhase("error");
          return;
        }
        setSaveError(err.message || "Couldn't save your changes. Try again in a moment.");
      } else {
        setSaveError(errorMessage(err));
      }
    }
  }

  return (
    <Modal open={open} onClose={handleClose} labelledBy={titleId}>
      <div
        ref={panelRef}
        className="dialog__panel dialog__panel--edit"
        role="document"
      >
        <div className="dialog__head">
          <div>
            <p className="dialog__eyebrow">
              <EditIcon size={14} />
              <span>{needsContent ? "Manual details" : "Bookmark details"}</span>
            </p>
            <h2 id={titleId} className="dialog__title">
              {needsContent ? "Add the details" : "Edit details"}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn dialog__close"
            onClick={handleClose}
            disabled={saving}
            aria-label="Close dialog"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {phase === "loading" || phase === "idle" ? (
          <div className="dialog__body dialog__body--status" role="status">
            <Spinner size="lg" />
            <p className="dialog__text">Opening bookmark…</p>
          </div>
        ) : null}

        {phase === "error" ? (
          <>
            <div className="dialog__body dialog__body--status">
              <p className="dialog__text" role="alert">
                {loadError ?? "Couldn't open this bookmark."}
              </p>
            </div>
            <div className="dialog__foot">
              {notFound ? null : (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setLoadNonce((value) => value + 1)}
                >
                  Try again
                </button>
              )}
              <button
                type="button"
                className="btn btn--quiet"
                onClick={onClose}
                data-autofocus
              >
                Close
              </button>
            </div>
          </>
        ) : null}

        {phase === "ready" && detail ? (
          <form className="dialog__form" onSubmit={handleSubmit} noValidate>
            <div className="dialog__body">
              {needsContent ? (
                <p className="dialog__lead">
                  Pocketbook couldn&apos;t read this page automatically, so there&apos;s no
                  preview yet. Paste the post or article text below and give it a real title —
                  it will appear in your library and be searchable.
                </p>
              ) : null}

              {!needsContent && detail.enrichmentMessage ? (
                <div className="dialog__meta" role="note">
                  <p className="dialog__meta-title">About this capture</p>
                  <p className="dialog__meta-text">{detail.enrichmentMessage}</p>
                </div>
              ) : null}

              <div className={`form-field${fieldErrors.title ? " form-field--error" : ""}`}>
                <label className="form-field__label" htmlFor={ids.title}>
                  <span>Title</span>
                  <span className="form-field__opt">Shown in your library</span>
                </label>
                <input
                  ref={titleInputRef}
                  id={ids.title}
                  name="title"
                  className="input"
                  type="text"
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    if (fieldErrors.title) {
                      setFieldErrors((prev) => ({ ...prev, title: undefined }));
                    }
                  }}
                  maxLength={200}
                  autoComplete="off"
                  placeholder="A short, useful title"
                  aria-invalid={fieldErrors.title ? true : undefined}
                  aria-describedby={fieldErrors.title ? ids.titleErr : undefined}
                  disabled={saving}
                />
                {fieldErrors.title ? (
                  <p id={ids.titleErr} className="form-field__error" role="alert">
                    {fieldErrors.title}
                  </p>
                ) : null}
              </div>

              <div className={`form-field${fieldErrors.content ? " form-field--error" : ""}`}>
                <label className="form-field__label" htmlFor={ids.content}>
                  <span>Text from the page</span>
                  <span className="form-field__opt">Optional · searchable</span>
                </label>
                <textarea
                  id={ids.content}
                  name="content"
                  className="textarea"
                  value={content}
                  onChange={(event) => {
                    setContent(event.target.value);
                    if (fieldErrors.content) {
                      setFieldErrors((prev) => ({ ...prev, content: undefined }));
                    }
                  }}
                  rows={7}
                  maxLength={100000}
                  spellCheck={false}
                  placeholder={
                    needsContent
                      ? "Paste the post or article text here…"
                      : "No saved text yet — paste or edit the page text here…"
                  }
                  aria-invalid={fieldErrors.content ? true : undefined}
                  aria-describedby={fieldErrors.content ? ids.contentErr : undefined}
                  disabled={saving}
                />
                {fieldErrors.content ? (
                  <p id={ids.contentErr} className="form-field__error" role="alert">
                    {fieldErrors.content}
                  </p>
                ) : (
                  <p className="form-field__hint">
                    {needsContent
                      ? "This text is kept as you entered it and is never overwritten automatically."
                      : "Saved text is what search runs over. Edits here are kept on future retries."}
                  </p>
                )}
              </div>

              <div className={`form-field${fieldErrors.notes ? " form-field--error" : ""}`}>
                <label className="form-field__label" htmlFor={ids.notes}>
                  <span>Your notes</span>
                  <span className="form-field__opt">Optional · searchable</span>
                </label>
                <textarea
                  id={ids.notes}
                  name="notes"
                  className="textarea textarea--short"
                  value={notes}
                  onChange={(event) => {
                    setNotes(event.target.value);
                    if (fieldErrors.notes) {
                      setFieldErrors((prev) => ({ ...prev, notes: undefined }));
                    }
                  }}
                  rows={3}
                  maxLength={20000}
                  placeholder="Why you saved it, or what to remember…"
                  aria-invalid={fieldErrors.notes ? true : undefined}
                  aria-describedby={fieldErrors.notes ? ids.notesErr : undefined}
                  disabled={saving}
                />
                {fieldErrors.notes ? (
                  <p id={ids.notesErr} className="form-field__error" role="alert">
                    {fieldErrors.notes}
                  </p>
                ) : null}
              </div>
            </div>

            {saveError ? (
              <p className="dialog__error" role="alert">
                {saveError}
              </p>
            ) : null}

            <div className="dialog__foot">
              <p className="dialog__foot-note" aria-live="polite">
                {saving ? "Saving…" : dirty ? "" : "No changes yet"}
              </p>
              <button
                type="button"
                className="btn btn--quiet"
                onClick={handleClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={saving || !dirty}
              >
                {saving ? (
                  <>
                    <Spinner size="sm" />
                    Saving…
                  </>
                ) : (
                  "Save changes"
                )}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </Modal>
  );
}
