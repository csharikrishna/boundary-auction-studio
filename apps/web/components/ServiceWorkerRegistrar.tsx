"use client";

import { useEffect } from "react";

/** Registers the lightweight CacheFirst Service Worker dedicated strictly to `/player-images/` assets (< 50 MB). */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    const register = () => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .catch(() => {
          // Graceful no-op in unsupported private tabs or non-HTTPS LAN origins.
        });
    };

    if (document.readyState === "complete") {
      register();
    } else {
      window.addEventListener("load", register, { once: true });
      return () => window.removeEventListener("load", register);
    }
  }, []);

  return null;
}
