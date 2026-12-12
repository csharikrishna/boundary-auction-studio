"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { RELEASE_CHECK_MS, RELEASE_MIN_GAP_MS, canAutoUpdate, newRelease, recentAutoReload } from "../lib/pwaUpdate";

const CURRENT = process.env.NEXT_PUBLIC_BOUNDARY_RELEASE || "development";
const RELOAD_KEY = "boundary-update-attempt-v1";
const RELOAD_TIME_KEY = "boundary-update-time-v1";

/** The worker is not an app-version oracle. */
export function ServiceWorkerRegistrar() {
  const pathname = usePathname();
  const [available, setAvailable] = useState("");
  const interacted = useRef(false);
  const attempted = useRef("");
  const dismissed = useRef("");
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  useEffect(() => {
    let disposed = false;
    let lastCheck = -Infinity;
    let running = false;
    let controller: AbortController | null = null;
    const mark = () => { interacted.current = true; };
    const check = async () => {
      if (disposed || running || document.hidden || navigator.onLine === false ||
          Date.now() - lastCheck < RELEASE_MIN_GAP_MS) return;
      running = true;
      lastCheck = Date.now();
      const abort = new AbortController();
      controller = abort;
      const timeout = window.setTimeout(() => abort.abort(), 5000);
      try {
        const response = await fetch("/boundary-release.json", { cache: "no-store", signal: abort.signal });
        if (response.ok && response.headers.get("content-type")?.includes("json")) {
          const version = newRelease(CURRENT, await response.json());
          if (!disposed) setAvailable(version && version !== dismissed.current ? version : "");
        }
      } catch { /* An unavailable update check must never block an auction. */ }
      finally { window.clearTimeout(timeout); if (controller === abort) controller = null; running = false; }
      if (!disposed) void registration.current?.update().catch(() => {});
    };
    const register = () => {
      if ("serviceWorker" in navigator) {
        void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
          .then(reg => { if (!disposed) registration.current = reg; }).catch(() => {});
      }
      void check();
    };
    document.addEventListener("pointerdown", mark, { capture: true, passive: true });
    document.addEventListener("keydown", mark, true);
    document.addEventListener("input", mark, true);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    window.addEventListener("pageshow", check);
    const interval = window.setInterval(check, RELEASE_CHECK_MS);
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => {
      disposed = true;
      controller?.abort();
      window.clearInterval(interval);
      window.removeEventListener("load", register);
      document.removeEventListener("pointerdown", mark, true);
      document.removeEventListener("keydown", mark, true);
      document.removeEventListener("input", mark, true);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.removeEventListener("pageshow", check);
    };
  }, []);
  const reload = (version: string, auto: boolean) => {
    if (navigator.onLine === false) return;
    if (auto) {
      try {
        if (sessionStorage.getItem(RELOAD_KEY) === version || attempted.current === version || recentAutoReload(sessionStorage.getItem(RELOAD_TIME_KEY), Date.now())) return;
        sessionStorage.setItem(RELOAD_TIME_KEY, String(Date.now()));
        sessionStorage.setItem(RELOAD_KEY, version);
      } catch { return; } // Storage unavailable: never risk an automatic refresh loop.
    } else {
      try { sessionStorage.setItem(RELOAD_TIME_KEY, String(Date.now())); sessionStorage.setItem(RELOAD_KEY, version); } catch {}
    }
    attempted.current = version;
    window.location.reload();
  };
  useEffect(() => {
    if (!available || !canAutoUpdate(pathname, !document.hidden, navigator.onLine !== false, interacted.current, false)) return;
    const timer = window.setTimeout(() => {
      if (canAutoUpdate(pathRef.current, !document.hidden, navigator.onLine !== false, interacted.current, attempted.current === available)) reload(available, true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [available, pathname]);
  if (!available) return null;
  const inRoom = pathname.startsWith("/room/");
  return <aside className="boundary-update-notice" role="status" style={{position:"fixed",right:12,top:12,zIndex:1200,maxWidth:"min(340px, calc(100vw - 24px))",padding:10,borderRadius:12,background:"var(--surface, #fff)",color:"var(--text, #172554)",border:"1px solid var(--border-strong, #94a3b8)",boxShadow:"0 4px 18px #0002",display:"flex",alignItems:"center",gap:10}}>
    <div><strong>Update available</strong><div style={{fontSize:12}}>{inRoom ? "Finish your current action before updating." : "Get the latest version of Boundary."}</div></div>
    <button type="button" className="secondary-button" onClick={() => {
      if (!window.confirm(inRoom ? "Reload now? Unsaved messages or trade drafts may be lost. Finish any pending action first." : "Update Boundary now? Unsaved changes may be lost.")) return;
      reload(available, false);
    }}>Update</button>
    <button type="button" aria-label="Dismiss update notice" onClick={() => { dismissed.current = available; setAvailable(""); }} style={{background:"transparent",border:0,color:"inherit",fontSize:20}}>×</button>
  </aside>;
}
