"use client";

import type { FormEvent, RefObject } from "react";
import { useIsNarrowPhone } from "./lib/hooks";
import { AlertIcon, LinkIcon } from "./Icons";

export interface SaveFormProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  error: string | null;
  offline: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SaveForm({
  value,
  onChange,
  onSubmit,
  error,
  offline,
  inputRef,
}: SaveFormProps) {
  const narrow = useIsNarrowPhone();
  const placeholder = narrow ? "Paste a link…" : "Paste a link. Press Enter. Done.";
  const canSubmit = value.trim().length > 0 && !offline;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (offline) return;
    onSubmit(value);
  }

  return (
    <form className="save-form" onSubmit={handleSubmit} noValidate>
      <div className="save-row">
        <div className={`field${error ? " field--error" : ""}`}>
          <span className="field__icon" aria-hidden="true">
            <LinkIcon size={18} />
          </span>
          <input
            ref={inputRef}
            id="save-url"
            name="url"
            className="field__input"
            type="text"
            inputMode="url"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            aria-label="Link to save"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "save-error" : undefined}
            disabled={offline}
          />
        </div>
        <button type="submit" className="btn btn--primary save-btn" disabled={!canSubmit}>
          Save
        </button>
      </div>
      {error ? (
        <p className="field-error" id="save-error" role="alert">
          <AlertIcon size={15} />
          <span>{error}</span>
        </p>
      ) : null}
    </form>
  );
}
