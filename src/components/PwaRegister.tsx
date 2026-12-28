"use client";

import { useEffect } from "react";

/**
 * Registers the static service worker in public/sw.js.
 * The worker only keeps a static offline fallback page and icons in its
 * cache — never API responses, page HTML, or library data.
 */
export function PwaRegister() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }
    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        /* Service workers need a secure context (HTTPS or localhost). The app works without one. */
      });
    };
    if (document.readyState === "complete") {
      register();
      return;
    }
    window.addEventListener("load", register);
    return () => window.removeEventListener("load", register);
  }, []);

  return null;
}
