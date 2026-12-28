"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { MoreIcon } from "./Icons";

export interface MenuAction {
  key: string;
  label: string;
  icon: ReactNode;
  href?: string;
  onSelect?: () => void;
  tone?: "default" | "danger";
  disabled?: boolean;
  separatorBefore?: boolean;
}

export interface RowMenuProps {
  /** Accessible name for the trigger, e.g. "More actions for Post by @handle". */
  label: string;
  actions: MenuAction[];
}

const MENU_GAP = 6;
const VIEWPORT_MARGIN = 8;

/**
 * Compact kebab menu. Rendered inline (so DOM focus order follows the row) but
 * positioned with fixed coordinates so it is never clipped by the list.
 */
export function RowMenu({ label, actions }: RowMenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback((refocusTrigger: boolean) => {
    setOpen(false);
    setPos(null);
    if (refocusTrigger) buttonRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!button || !menu) return;
    const rect = button.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const width = menuRect.width || 208;
    const height = menuRect.height || 210;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.right - width;
    left = Math.min(Math.max(VIEWPORT_MARGIN, left), Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN));

    let top = rect.bottom + MENU_GAP;
    if (top + height > vh - VIEWPORT_MARGIN && rect.top - MENU_GAP - height >= VIEWPORT_MARGIN) {
      top = rect.top - MENU_GAP - height;
    }
    top = Math.min(Math.max(VIEWPORT_MARGIN, top), Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN));

    setPos({ top, left });
  }, [open]);

  // Move focus to the first action once the menu is positioned.
  useEffect(() => {
    if (!open || !pos) return;
    const menu = menuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)',
    );
    first?.focus();
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node | null)) {
        setOpen(false);
        setPos(null);
      }
    };
    const onViewportChange = () => {
      setOpen(false);
      setPos(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, close]);

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)',
      ),
    );
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = (current + 1) % items.length;
        break;
      case "ArrowUp":
        next = (current - 1 + items.length) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    items[next]?.focus();
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
    }
  }

  function select(action: MenuAction) {
    if (action.disabled) return;
    setOpen(false);
    setPos(null);
    action.onSelect?.();
  }

  return (
    <div
      ref={containerRef}
      className="row-menu"
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setPos(null);
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="icon-btn row-menu__btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        onClick={() => {
          if (open) close(false);
          else setOpen(true);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <MoreIcon size={20} />
      </button>

      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          className="menu"
          style={
            pos
              ? { top: pos.top, left: pos.left }
              : { top: 0, left: 0, visibility: "hidden" }
          }
          onKeyDown={handleMenuKeyDown}
        >
          {actions.map((action) => (
            <Fragment key={action.key}>
              {action.separatorBefore ? (
                <div className="menu__sep" role="separator" />
              ) : null}
              {action.href ? (
                <a
                  role="menuitem"
                  tabIndex={-1}
                  className={`menu__item${action.tone === "danger" ? " menu__item--danger" : ""}`}
                  href={action.href}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  aria-disabled={action.disabled ? true : undefined}
                  onClick={() => {
                    setOpen(false);
                    setPos(null);
                  }}
                >
                  {action.icon}
                  <span>{action.label}</span>
                </a>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={`menu__item${action.tone === "danger" ? " menu__item--danger" : ""}`}
                  disabled={action.disabled}
                  onClick={() => select(action)}
                >
                  {action.icon}
                  <span>{action.label}</span>
                </button>
              )}
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}
