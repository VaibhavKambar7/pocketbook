"use client";

import type { FormEvent, RefObject } from "react";
import { useIsNarrowPhone, useMediaQuery } from "./lib/hooks";
import { CloseIcon, SearchIcon } from "./Icons";
import { Spinner } from "./Spinner";

export interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  onSubmit: () => void;
  searching: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SearchBar({
  value,
  onChange,
  onClear,
  onSubmit,
  searching,
  inputRef,
}: SearchBarProps) {
  const narrow = useIsNarrowPhone();
  const finePointer = useMediaQuery("(hover: hover) and (pointer: fine)");
  const showShortcut = finePointer && !narrow && value.length === 0 && !searching;
  const placeholder = narrow ? "Search your links" : "Find something you saved…";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <form className="search-form" role="search" onSubmit={handleSubmit}>
      <div className={`field field--search${value ? " field--has-value" : ""}`}>
        <span className="field__icon" aria-hidden="true">
          <SearchIcon size={18} />
        </span>
        <input
          ref={inputRef}
          id="search-bookmarks"
          name="q"
          className="field__input"
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && value) {
              event.preventDefault();
              onClear();
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          maxLength={200}
          aria-label="Search your saved links"
        />
        {searching ? (
          <span className="field__spinner">
            <Spinner size="sm" />
          </span>
        ) : null}
        {value ? (
          <button
            type="button"
            className="field__clear"
            onClick={onClear}
            aria-label="Clear search"
          >
            <CloseIcon size={17} />
          </button>
        ) : showShortcut ? (
          <kbd className="field__kbd" aria-hidden="true">
            /
          </kbd>
        ) : null}
      </div>
    </form>
  );
}
