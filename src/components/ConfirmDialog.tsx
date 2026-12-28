"use client";

import { useId } from "react";
import { CloseIcon } from "./Icons";
import { Modal } from "./Modal";
import { Spinner } from "./Spinner";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  busyLabel?: string;
  busy: boolean;
  error?: string | null;
  tone?: "danger" | "primary";
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  busyLabel = "Working…",
  busy,
  error,
  tone = "danger",
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const titleId = useId();

  const requestClose = () => {
    if (!busy) onClose();
  };

  return (
    <Modal open={open} onClose={requestClose} labelledBy={titleId}>
      <div className="dialog__panel dialog__panel--confirm" role="document">
        <div className="dialog__head">
          <h2 id={titleId} className="dialog__title">
            {title}
          </h2>
          <button
            type="button"
            className="icon-btn dialog__close"
            onClick={requestClose}
            disabled={busy}
            aria-label="Close dialog"
          >
            <CloseIcon size={18} />
          </button>
        </div>
        <div className="dialog__body">
          <p className="dialog__text">{message}</p>
          {error ? (
            <p className="form-field__error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="dialog__foot">
          <button
            type="button"
            className="btn btn--quiet"
            onClick={requestClose}
            disabled={busy}
            data-autofocus
          >
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${tone === "danger" ? "btn--danger" : "btn--primary"}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? (
              <>
                <Spinner size="sm" />
                {busyLabel}
              </>
            ) : (
              confirmLabel
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
