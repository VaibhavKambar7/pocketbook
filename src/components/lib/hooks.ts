"use client";

import { useEffect, useState } from "react";

/** Tracks navigator.onLine. Defaults to true on the server / first paint. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => {
      setOnline(typeof navigator === "undefined" ? true : navigator.onLine !== false);
    };
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/** SSR-safe media query hook (false until mounted). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setMatches(mql.matches);
    update();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
      return () => mql.removeEventListener("change", update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, [query]);
  return matches;
}

/** True on phone-width viewports. */
export function useIsNarrowPhone(): boolean {
  return useMediaQuery("(max-width: 560px)");
}
