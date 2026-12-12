"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
export function InstallAppButton() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [platform, setPlatform] = useState<"ios"|"android"|"desktop">("desktop");
  const [installed, setInstalled] = useState(false);
  const [ready, setReady] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    const detect = () => setInstalled(media.matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    detect();
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    setPlatform(ios ? "ios" : /Android/i.test(navigator.userAgent) ? "android" : "desktop");
    setReady(true);
    const available = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPrompt); };
    const done = () => { setInstalled(true); setPrompt(null); setHelp(false); };
    media.addEventListener?.("change", detect);
    window.addEventListener("beforeinstallprompt", available);
    window.addEventListener("appinstalled", done);
    return () => { media.removeEventListener?.("change", detect); window.removeEventListener("beforeinstallprompt", available); window.removeEventListener("appinstalled", done); };
  }, []);
  if (!ready || installed) return null;
  const install = async () => {
    if (!prompt) { setHelp(value => !value); return; }
    const current = prompt;
    setPrompt(null);
    try { await current.prompt(); const choice = await current.userChoice; if (choice.outcome === "accepted") setInstalled(true); }
    catch { setHelp(true); }
  };
  return <span style={{display:"inline-flex",flexDirection:"column",gap:4}}>
    <button type="button" className="join-link-btn" onClick={() => void install()} aria-expanded={help}>
      <Download size={14} aria-hidden="true"/> Save as app
    </button>
    {help && <small role="status">{platform === "ios" ? "Open in Safari, tap Share, then Add to Home Screen." : platform === "android" ? "Open your browser menu and choose Install app or Add to Home screen." : "In Chrome or Edge, open the browser menu and choose Install app or Create shortcut, if offered."} No app store needed.</small>}
  </span>;
}
