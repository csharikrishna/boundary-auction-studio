"use client";

import { useEffect, useState } from "react";
type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
/** Only prompt from an explicit user gesture; Safari provides its own Share menu. */
export function InstallAppButton() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [ios, setIos] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    setInstalled(standalone);
    setIos(/iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
    const available = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPrompt); };
    const done = () => { setInstalled(true); setPrompt(null); setHelp(false); };
    window.addEventListener("beforeinstallprompt", available);
    window.addEventListener("appinstalled", done);
    return () => { window.removeEventListener("beforeinstallprompt", available); window.removeEventListener("appinstalled", done); };
  }, []);
  if (installed || (!prompt && !ios)) return null;
  const install = async () => {
    if (!prompt) { setHelp(value => !value); return; }
    const current = prompt;
    setPrompt(null);
    try { await current.prompt(); await current.userChoice; } catch {}
  };
  return <span><button type="button" className="join-link-btn" onClick={() => void install()}>Install app</button>
    {help && <small role="status">In Safari, tap Share, then Add to Home Screen.</small>}</span>;
}
