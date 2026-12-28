"use client";

import { BrandMark } from "./BrandMark";
import { LockIcon, LogOutIcon } from "./Icons";
import { Spinner } from "./Spinner";

export interface SiteHeaderProps {
  onSignOut: () => void;
  signingOut: boolean;
}

export function SiteHeader({ onSignOut, signingOut }: SiteHeaderProps) {
  return (
    <header className="site-header">
      <div className="site-header__inner">
        <a className="brand" href="/" aria-label="Pocketbook — reload your library">
          <BrandMark />
          <span className="brand__name">Pocketbook</span>
        </a>
        <div className="site-header__right">
          <span className="privacy-chip">
            <LockIcon size={15} />
            <span>Private</span>
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--sm signout-btn"
            onClick={onSignOut}
            disabled={signingOut}
          >
            {signingOut ? <Spinner size="sm" /> : <LogOutIcon size={16} />}
            <span>{signingOut ? "Signing out…" : "Sign out"}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
