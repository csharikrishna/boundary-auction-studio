"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Camera, Gavel, Moon, Sun } from "lucide-react";
import { api } from "../../lib/api";
import type { PlayerImageStatus } from "../../lib/types";
import ImageReviewPanel from "../../components/ImageReviewPanel";

export default function AdminImagesPage() {
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [totals, setTotals] = useState<PlayerImageStatus["totals"] | null>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem("boundary-theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
    void api.playerImageStatus().then((res) => setTotals(res.totals)).catch(() => {});
  }, []);

  useEffect(() => {
    window.localStorage.setItem("boundary-theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const withImages = totals?.withImages ?? 0;
  const totalPlayers = totals?.players ?? 466;
  const downloaded = totals?.downloaded ?? 0;

  return (
    <main className="lobby-shell" data-theme={theme}>
      <header className="lobby-header">
        <div className="lobby-brand">
          <Link href="/" className="arena-icon-btn" title="Back to Lobby" aria-label="Back to Lobby">
            <ArrowLeft size={15} />
          </Link>
          <div className="brand-copy">
            <strong>PLAYER GALLERY</strong>
            <small>PLAYERS, DATA SEARCH &amp; PORTRAIT STUDIO</small>
          </div>
        </div>
        <div className="lobby-header-actions">
          <Link href="/" className="lobby-ghost-link"><Gavel size={13} /> Play Auction</Link>
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
        </div>
      </header>

      <div className="admin-images-page-wrap">
        <section className="arena-card admin-images-hero">
          <div>
            <span className="section-kicker"><Camera size={12} /> PLAYER GALLERY &amp; PORTRAIT STUDIO</span>
            <h1>Search players, edit data, add newcomers &amp; manage portraits</h1>
            <p>
              Search every player record, update roles or pricing, add new players directly into the auction pool,
              or upload &amp; assign portraits—all synced live to active rooms.
            </p>
          </div>
          <div className="admin-images-kpis">
            <div><small>Players Covered</small><strong>{withImages} / {totalPlayers}</strong></div>
            <div><small>Cached / Uploaded</small><strong>{downloaded}</strong></div>
          </div>
        </section>

        <section className="arena-card">
          <ImageReviewPanel onManifestUpdated={setTotals} />
        </section>
      </div>
    </main>
  );
}
