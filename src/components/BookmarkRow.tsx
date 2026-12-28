"use client";

import type { UiBookmark } from "./lib/types";
import { isInFlight } from "./lib/types";
import {
  authorLabel,
  displayTitle,
  formatDate,
  safeHttpUrl,
  snippetText,
  sourceLabel,
} from "./lib/format";
import { HighlightedText } from "./HighlightedText";
import { AlertIcon, EditIcon, ExternalIcon, RetryIcon, TrashIcon } from "./Icons";
import { RowMenu, type MenuAction } from "./RowMenu";
import { SourceTile } from "./SourceTile";
import { Spinner } from "./Spinner";

export interface BookmarkRowProps {
  bookmark: UiBookmark;
  terms: string[];
  retrying: boolean;
  onEdit: (bookmark: UiBookmark) => void;
  onDelete: (bookmark: UiBookmark) => void;
  onRetry: (bookmark: UiBookmark) => void;
}

export function BookmarkRow({
  bookmark: b,
  terms,
  retrying,
  onEdit,
  onDelete,
  onRetry,
}: BookmarkRowProps) {
  const optimistic = Boolean(b.optimistic);
  const title = displayTitle(b);
  const href = optimistic ? null : safeHttpUrl(b.url);
  const source = sourceLabel(b);
  const author = authorLabel(b);
  const inFlight = !optimistic && isInFlight(b.status);
  const isFailed = !optimistic && b.status === "failed";
  const isBlocked = !optimistic && b.status === "needs_content";
  const showProblem = isFailed || isBlocked;
  const date = formatDate(b.createdAt);

  const rawSnippet = optimistic ? "" : snippetText(b);
  const snippet =
    rawSnippet && rawSnippet.toLowerCase() !== title.toLowerCase() ? rawSnippet : "";
  const hasText = Boolean(snippet);

  const highlightedTitle = terms.length ? (
    <HighlightedText text={title} terms={terms} />
  ) : (
    title
  );

  const actions: MenuAction[] = [];
  if (href) {
    actions.push({
      key: "open",
      label: "Open link",
      icon: <ExternalIcon size={16} />,
      href,
    });
  }
  actions.push({
    key: "edit",
    label: hasText ? "Edit details" : "Add details",
    icon: <EditIcon size={16} />,
    onSelect: () => onEdit(b),
  });
  if (showProblem) {
    actions.push({
      key: "retry",
      label: retrying ? "Retrying…" : "Retry fetch",
      icon: <RetryIcon size={16} />,
      onSelect: () => onRetry(b),
      disabled: retrying,
    });
  }
  actions.push({
    key: "delete",
    label: "Delete",
    icon: <TrashIcon size={16} />,
    onSelect: () => onDelete(b),
    tone: "danger",
    separatorBefore: true,
  });

  const shortTitle = title.length > 80 ? `${title.slice(0, 77)}…` : title;

  return (
    <li
      className={`bm${optimistic ? " bm--optimistic" : ""}${showProblem ? " bm--problem" : ""}`}
    >
      <div className="bm__tile" aria-hidden="true">
        <SourceTile url={b.url} source={b.source} />
      </div>

      <div className="bm__main">
        <h3 className="bm__title">
          {href ? (
            <a
              className="bm__link"
              href={href}
              target="_blank"
              rel="noopener noreferrer nofollow"
            >
              {highlightedTitle}
            </a>
          ) : (
            <span className="bm__title-text">{highlightedTitle}</span>
          )}
        </h3>

        <p className="bm__meta">
          <span className="bm__source">{source}</span>
          {author ? (
            <>
              <span className="bm__dot" aria-hidden="true">
                ·
              </span>
              <span className="bm__author">{author}</span>
            </>
          ) : null}
        </p>

        {optimistic ? (
          <p className="bm__url">{b.url}</p>
        ) : hasText ? (
          <p className="bm__excerpt">
            <HighlightedText text={snippet} terms={terms} />
          </p>
        ) : null}

        {showProblem ? (
          <div className="bm__notice">
            <p className="bm__notice-text">
              {isBlocked
                ? "This site couldn't be read automatically, so there's no preview yet."
                : "We couldn't fetch the details for this link."}
            </p>
            {b.error ? <p className="bm__notice-detail">{b.error}</p> : null}
            <div className="bm__notice-actions">
              <button
                type="button"
                className="text-btn"
                onClick={() => onRetry(b)}
                disabled={retrying}
              >
                {retrying ? <Spinner size="sm" /> : <RetryIcon size={14} />}
                <span>{retrying ? "Retrying…" : "Retry"}</span>
              </button>
              <button type="button" className="text-btn" onClick={() => onEdit(b)}>
                <EditIcon size={14} />
                <span>{hasText ? "Edit details" : "Add details"}</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="bm__side">
        {optimistic ? (
          <span className="bm__state bm__state--pending">
            <Spinner size="sm" />
            <span>Saving…</span>
          </span>
        ) : inFlight ? (
          <span className="bm__state bm__state--pending">
            <Spinner size="sm" />
            <span>Saved · fetching details</span>
          </span>
        ) : isFailed ? (
          <span className="bm__state bm__state--failed">
            <AlertIcon size={14} />
            <span>Couldn&apos;t fetch</span>
          </span>
        ) : isBlocked ? (
          <span className="bm__state bm__state--blocked">
            <AlertIcon size={14} />
            <span>Blocked</span>
          </span>
        ) : date ? (
          <time className="bm__date" dateTime={b.createdAt}>
            {date}
          </time>
        ) : null}

        {showProblem && date ? (
          <time className="bm__date bm__date--sub" dateTime={b.createdAt}>
            {date}
          </time>
        ) : null}
      </div>

      {optimistic ? null : (
        <div className="bm__actions">
          <RowMenu label={`More actions for ${shortTitle}`} actions={actions} />
        </div>
      )}
    </li>
  );
}
