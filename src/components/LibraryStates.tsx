import { AlertIcon, BookIcon, SearchIcon } from "./Icons";
import { Spinner } from "./Spinner";

export function ListSkeleton() {
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">
        Loading your library…
      </p>
      <ul className="bookmarks bookmarks--skeleton" aria-hidden="true">
        {[0, 1, 2].map((index) => (
          <li key={index} className="sk-row">
            <div className="sk-block sk-tile" />
            <div className="sk-lines">
              <div
                className="sk-block sk-block--title"
                style={{ width: index === 0 ? "44%" : index === 1 ? "56%" : "36%" }}
              />
              <div className="sk-block sk-block--meta" />
              <div className="sk-block sk-block--line" />
              {index === 1 ? <div className="sk-block sk-block--line sk-block--short" /> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function EmptyState() {
  return (
    <div className="state">
      <span className="state__icon" aria-hidden="true">
        <BookIcon size={26} />
      </span>
      <h2 className="state__title">Nothing saved yet.</h2>
      <p className="state__text">
        Paste a link in the box above and press Enter. We&apos;ll fetch the title and a short
        snippet in the background — it&apos;ll be waiting right here.
      </p>
    </div>
  );
}

export function NoResults({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="state">
      <span className="state__icon" aria-hidden="true">
        <SearchIcon size={24} />
      </span>
      <h2 className="state__title">No matches for “{query}”</h2>
      <p className="state__text">
        Try a different word, or clear the search to see everything you&apos;ve saved.
      </p>
      <div className="state__actions">
        <button type="button" className="btn btn--quiet" onClick={onClear}>
          Clear search
        </button>
      </div>
    </div>
  );
}

export function SearchingState() {
  return (
    <div className="state state--searching" role="status">
      <Spinner size="sm" />
      <span>Searching your library…</span>
    </div>
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="state" role="alert">
      <span className="state__icon state__icon--warn" aria-hidden="true">
        <AlertIcon size={24} />
      </span>
      <h2 className="state__title">{title}</h2>
      <p className="state__text">{message}</p>
      <div className="state__actions">
        <button type="button" className="btn btn--primary" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}
