"use client";

import { AlertIcon, CheckIcon } from "./Icons";

export interface ToastData {
  id: number;
  message: string;
  tone: "success" | "error" | "info";
}

export function ToastRegion({ toast }: { toast: ToastData | null }) {
  return (
    <div
      className="toast-region"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {toast ? (
        <div
          key={toast.id}
          className={`toast${toast.tone === "error" ? " toast--error" : ""}`}
        >
          <span className="toast__icon" aria-hidden="true">
            {toast.tone === "error" ? (
              <AlertIcon size={13} strokeWidth={2.1} />
            ) : (
              <CheckIcon size={13} />
            )}
          </span>
          <span>{toast.message}</span>
        </div>
      ) : null}
    </div>
  );
}
