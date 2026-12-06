"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, Bot, Clock, Gavel, Moon, Plus, Sparkles, Sun, Trophy, Users, Wallet, X } from "lucide-react";
import { api } from "../lib/api";
import { EXPANSION_TEAM_PRESETS, IPL_TEAMS } from "../lib/teams";
import type { CustomTeamConfig } from "../lib/types";
import { AppleScrollWheel, SmoothScrubSlider } from "./ScrollWheelPicker";

const BUDGET_LAKH_OPTIONS = Array.from({ length: 31 }, (_, idx) => (50 + idx * 5) * 100);
const TIMER_SEC_OPTIONS = Array.from({ length: 56 }, (_, idx) => idx + 5);

export default function RoomLobby() {
  const router = useRouter();
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [managerName, setManagerName] = useState("");
  const [teamCode, setTeamCode] = useState("PBKS");
  const [extraTeams, setExtraTeams] = useState<CustomTeamConfig[]>([]);
  const [customCode, setCustomCode] = useState("");
  const [customName, setCustomName] = useState("");
  const [customColor, setCustomColor] = useState("#16a34a");
  const [auctionMode, setAuctionMode] = useState<"quick" | "mini" | "mega">("mega");
  const [startingPurseLakh, setStartingPurseLakh] = useState(12000);
  const [bidTimerSeconds, setBidTimerSeconds] = useState(10);
  const [bidIncrementMode, setBidIncrementMode] = useState<"ipl" | "fixed">("ipl");
  const [aiBotsEnabled, setAiBotsEnabled] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showCustomTeam, setShowCustomTeam] = useState(false);
  const [customRoomId, setCustomRoomId] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const themeReadyRef = useRef(false);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("boundary-theme");
    if (savedTheme === "light" || savedTheme === "dark") setTheme(savedTheme);
    const savedName = window.localStorage.getItem("boundary-manager-name");
    if (savedName) setManagerName(savedName);
    themeReadyRef.current = true;
  }, []);

  useEffect(() => {
    if (!themeReadyRef.current) return;
    window.localStorage.setItem("boundary-theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const allTeams = [
    ...IPL_TEAMS.map((t) => ({ code: t.code, name: t.fullName, shortName: t.shortName, color: t.color, isDefault: true })),
    ...extraTeams.map((t) => ({ code: t.code, name: t.name, shortName: t.name.split(" ")[0], color: t.color || "#16a34a", isDefault: false })),
  ];

  const addPresetTeam = (preset: { code: string; fullName: string; color: string }) => {
    if (extraTeams.length >= 5) return;
    if (allTeams.some((t) => t.code === preset.code)) return;
    setExtraTeams((prev) => [...prev, { code: preset.code, name: preset.fullName, color: preset.color }]);
  };

  const addCustomTeam = () => {
    const code = customCode.trim().toUpperCase();
    const name = customName.trim().replace(/\s+/g, " ");
    if (!/^[A-Z0-9]{2,5}$/.test(code)) {
      setError("Expansion team code must be 2–5 letters or numbers.");
      return;
    }
    if (name.length < 2 || name.length > 32) {
      setError("Expansion team name must be 2–32 characters.");
      return;
    }
    if (allTeams.some((t) => t.code === code)) {
      setError(`Team code ${code} is already in the room.`);
      return;
    }
    if (extraTeams.length >= 5) {
      setError("You can add up to 5 expansion teams (15 total).");
      return;
    }
    setError("");
    setExtraTeams((prev) => [...prev, { code, name, color: customColor }]);
    setTeamCode(code);
    setCustomCode("");
    setCustomName("");
    setShowCustomTeam(false);
  };

  const removeExtraTeam = (code: string) => {
    setExtraTeams((prev) => prev.filter((t) => t.code !== code));
    if (teamCode === code) setTeamCode("PBKS");
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = managerName.trim();
    if (cleanName.length < 2) {
      setError("Enter your unique manager name (at least 2 characters).");
      return;
    }
    setBusy(true);
    setError("");
    try {
      window.localStorage.setItem("boundary-manager-name", cleanName);
      const room = await api.createRoom({
        roomId: customRoomId.trim() ? customRoomId.trim().toUpperCase() : undefined,
        bidTimerSeconds,
        startingPurseLakh,
        bidIncrementLakh: 20,
        maxSquadSize: 25,
        maxOverseasPlayers: 8,
        auctionMode,
        bidIncrementMode,
        autoAdvanceSeconds: 3,
        aiBotsEnabled,
        webhookUrl: webhookUrl.trim() || undefined,
        extraTeams,
      });
      const participantId = window.crypto?.randomUUID?.() || `mgr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      window.localStorage.setItem(`boundary-pid-${room.roomId}`, participantId);
      await api.joinRoom(room.roomId, { participantId, managerName: cleanName, teamCode });
      router.push(`/room/${room.roomId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create auction room.");
      setBusy(false);
    }
  };

  const handleJoin = (event: React.FormEvent) => {
    event.preventDefault();
    const code = joinCode.trim().toUpperCase();
    if (!/^[A-Z0-9-]{4,16}$/.test(code)) {
      setError("Enter a valid 4–16 character room code.");
      return;
    }
    router.push(`/room/${code}`);
  };

  return (
    <main className="lobby-shell" data-theme={theme}>
      <header className="lobby-header">
        <div className="lobby-brand">
          <img src="/brand/boundary-mark.webp" alt="Boundary Auction Studio" className="brand-logo-img" />
          <div className="brand-copy">
            <strong>BOUNDARY</strong>
            <small>AUCTION WAR ROOM</small>
          </div>
        </div>
        <div className="lobby-header-actions">
          <Link href="/images" className="lobby-ghost-link">Player Gallery</Link>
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

      <section className="lobby-hero lobby-hero-compact">
        <div className="lobby-hero-copy">
          <div className="lobby-hero-badge"><Gavel size={12} /> CRICKET AUCTION WAR ROOM · UP TO 15 FRANCHISES</div>
          <h1>Command your franchise table. <em>Outbid the arena.</em></h1>
          <p>
            Launch live multiplayer auctions with 10–15 teams, open player trading &amp; price negotiation,
            Last LO scores, spin/seam classifications, and instant rankings.
          </p>
        </div>
        <div className="lobby-hero-kpis">
          <span><b>466</b> Auction Pool Players</span>
          <span><b>283</b> Spin &amp; Pace Profiles</span>
          <span><b>10–15</b> Franchise Tables</span>
          <span><b>&lt; 5ms</b> Live WS Sync</span>
        </div>
      </section>

      <div className="lobby-grid">
        <form className="lobby-card lobby-create-card" onSubmit={handleCreate}>
          <div className="lobby-card-head">
            <h2><Sparkles size={16} /> Create Auction Room</h2>
            <span>Shareable invite link generated instantly</span>
          </div>

          <div className="lobby-field">
            <label htmlFor="manager-name">YOUR UNIQUE MANAGER NAME</label>
            <input
              id="manager-name"
              type="text"
              maxLength={24}
              value={managerName}
              onChange={(e) => setManagerName(e.target.value)}
              placeholder="e.g. Hari, Manas, Captain..."
              required
            />
          </div>

          <div className="lobby-field">
            <label>PICK YOUR FRANCHISE ({allTeams.length}/15 TEAMS IN ROOM)</label>
            <div className="team-picker-grid">
              {allTeams.map((team) => (
                <div key={team.code} className="team-pick-wrap">
                  <button
                    type="button"
                    className={`team-pick-btn ${teamCode === team.code ? "selected" : ""}`}
                    style={{ "--team-color": team.color } as React.CSSProperties}
                    onClick={() => setTeamCode(team.code)}
                  >
                    <span className="team-pick-dot">{team.code.slice(0, 1)}</span>
                    <div className="team-pick-copy">
                      <strong>{team.code}</strong>
                      <small>{team.shortName}</small>
                    </div>
                  </button>
                  {!team.isDefault && (
                    <button
                      type="button"
                      className="team-remove-x"
                      onClick={() => removeExtraTeam(team.code)}
                      aria-label={`Remove ${team.code}`}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {extraTeams.length < 5 && (
              <div className="expansion-builder">
                <div className="expansion-head">
                  <span>+ Add up to {5 - extraTeams.length} expansion team(s):</span>
                  <div className="expansion-presets">
                    {EXPANSION_TEAM_PRESETS.filter((p) => !allTeams.some((t) => t.code === p.code)).map((preset) => (
                      <button
                        key={preset.code}
                        type="button"
                        className="expansion-preset-btn"
                        onClick={() => addPresetTeam(preset)}
                      >
                        <Plus size={11} /> {preset.code}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="expansion-preset-btn"
                      onClick={() => setShowCustomTeam((s) => !s)}
                    >
                      {showCustomTeam ? "Close Custom" : "+ Custom Team"}
                    </button>
                  </div>
                </div>
                {showCustomTeam && (
                  <div className="expansion-custom-row">
                    <input
                      type="text"
                      maxLength={5}
                      value={customCode}
                      onChange={(e) => setCustomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                      placeholder="Code (e.g. VZG)"
                      aria-label="Custom team code"
                    />
                    <input
                      type="text"
                      maxLength={32}
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder="Custom team name (e.g. Vizag Kings)"
                      aria-label="Custom team name"
                    />
                    <input
                      type="color"
                      value={customColor}
                      onChange={(e) => setCustomColor(e.target.value)}
                      aria-label="Custom team color"
                      className="expansion-color-input"
                    />
                    <button type="button" className="secondary-button" onClick={addCustomTeam}>
                      Add
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="lobby-settings-grid">
            <div className="lobby-field">
              <label><Trophy size={12} /> AUCTION FORMAT</label>
              <div className="pill-group">
                {([
                  ["mega", "Mega (All 466)"],
                  ["mini", "Mini (160)"],
                  ["quick", "Quick (75 Stars)"],
                ] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`choice-pill ${auctionMode === mode ? "active" : ""}`}
                    onClick={() => setAuctionMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="lobby-field">
              <label><Bot size={12} /> UNCLAIMED TEAMS</label>
              <div className="pill-group">
                <button
                  type="button"
                  className={`choice-pill ${aiBotsEnabled ? "active" : ""}`}
                  onClick={() => setAiBotsEnabled(true)}
                >
                  AI Rivals On
                </button>
                <button
                  type="button"
                  className={`choice-pill ${!aiBotsEnabled ? "active" : ""}`}
                  onClick={() => setAiBotsEnabled(false)}
                >
                  Friends Only
                </button>
              </div>
            </div>

            {/* Desktop Smooth Scrub Sliders (Side-by-Side Row) */}
            <div className="lobby-field dial-desktop-only">
              <label><Wallet size={12} /> INITIAL BUDGET (₹ {(startingPurseLakh / 100).toFixed(0)} Cr)</label>
              <SmoothScrubSlider
                min={5000}
                max={20000}
                step={500}
                value={startingPurseLakh}
                onChange={setStartingPurseLakh}
                readout={`₹${(startingPurseLakh / 100).toFixed(0)}Cr`}
                ticks={["₹50Cr", "₹100Cr", "₹150Cr", "₹200Cr"]}
                ariaLabel="Initial budget in crore"
              />
            </div>

            <div className="lobby-field dial-desktop-only">
              <label><Clock size={12} /> BID TIMER ({bidTimerSeconds}s)</label>
              <SmoothScrubSlider
                min={5}
                max={60}
                step={1}
                value={bidTimerSeconds}
                onChange={setBidTimerSeconds}
                readout={`${bidTimerSeconds}s`}
                ticks={["5s", "15s", "30s", "45s", "60s"]}
                ariaLabel="Bid timer duration in seconds"
              />
            </div>

            {/* Mobile Side-by-Side Apple iOS Dual Scroll Wheel Console */}
            <div className="lobby-field dial-mobile-only">
              <div className="dual-wheel-labels">
                <span><Wallet size={11} /> BUDGET (₹{(startingPurseLakh / 100).toFixed(0)} Cr)</span>
                <span><Clock size={11} /> TIMER ({bidTimerSeconds}s)</span>
              </div>
              <div className="ios-wheel-deck dual">
                <div className="ios-wheel-center-pill" aria-hidden="true" />
                <AppleScrollWheel
                  options={BUDGET_LAKH_OPTIONS}
                  value={startingPurseLakh}
                  onChange={setStartingPurseLakh}
                  unitLabel="CR"
                  formatValue={(lakh) => `₹${(lakh / 100).toFixed(0)}`}
                  ariaLabel="Initial budget in crore wheel"
                />
                <span className="ios-wheel-divider" aria-hidden="true" />
                <AppleScrollWheel
                  options={TIMER_SEC_OPTIONS}
                  value={bidTimerSeconds}
                  onChange={setBidTimerSeconds}
                  unitLabel="SEC"
                  ariaLabel="Bid timer seconds wheel"
                />
              </div>
            </div>
          </div>

          <div className="lobby-field-inline">
            <div className="lobby-field" style={{ flex: 1 }}>
              <label>BID INCREMENT RULE</label>
              <div className="pill-group">
                <button
                  type="button"
                  className={`choice-pill ${bidIncrementMode === "ipl" ? "active" : ""}`}
                  onClick={() => setBidIncrementMode("ipl")}
                >
                  IPL Tiers (+5L/+10L/+20L/+25L)
                </button>
                <button
                  type="button"
                  className={`choice-pill ${bidIncrementMode === "fixed" ? "active" : ""}`}
                  onClick={() => setBidIncrementMode("fixed")}
                >
                  Flat +₹20L
                </button>
              </div>
            </div>
            <button
              type="button"
              className="advanced-toggle"
              onClick={() => setShowAdvanced((s) => !s)}
            >
              {showAdvanced ? "Hide Advanced" : "Custom Room / Webhook"}
            </button>
          </div>

          {showAdvanced && (
            <div className="lobby-settings-grid">
              <div className="lobby-field">
                <label htmlFor="custom-room-code">CUSTOM ROOM CODE (OPTIONAL)</label>
                <input
                  id="custom-room-code"
                  type="text"
                  maxLength={16}
                  value={customRoomId}
                  onChange={(e) => setCustomRoomId(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))}
                  placeholder="Auto-generated if blank"
                />
              </div>
              <div className="lobby-field">
                <label htmlFor="webhook-url">HTTPS WEBHOOK URL (OPTIONAL)</label>
                <input
                  id="webhook-url"
                  type="text"
                  maxLength={300}
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://discord.com/api/webhooks/..."
                />
              </div>
            </div>
          )}

          {error && <div className="lobby-error">{error}</div>}

          <button type="submit" className="primary-cta lobby-submit" disabled={busy}>
            <Gavel size={17} />
            <span>{busy ? "CREATING WAR ROOM..." : `CREATE AUCTION ROOM (${allTeams.length} TEAMS)`}</span>
            <ArrowRight size={16} />
          </button>
        </form>

        <div className="lobby-side-col">
          <form className="lobby-card" onSubmit={handleJoin}>
            <div className="lobby-card-head">
              <h2><Users size={16} /> Join with Room Code</h2>
              <span>Got a friend&apos;s room ID or link?</span>
            </div>
            <div className="lobby-join-row">
              <input
                type="text"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="Enter code (e.g. R6Y88C)"
                maxLength={16}
                aria-label="Room code"
              />
              <button type="submit" className="secondary-button">JOIN</button>
            </div>
            <div className="lobby-quick-demo">
              <span>Want to practice solo right away?</span>
              <Link href="/room/STARTER" className="demo-link">Open Demo Room STARTER →</Link>
            </div>
          </form>

          <div className="lobby-card lobby-features-card">
            <h3>What makes Boundary War Room stand out</h3>
            <ul>
              <li><strong>Flexible 10–15 Franchises:</strong> Start with 10 IPL teams and add up to 5 expansion teams.</li>
              <li><strong>360° Orbital Broadcast Ring:</strong> Illuminated franchise desks with raised paddles &amp; Max Safe Bid.</li>
              <li><strong>466 Players &amp; Pro Tags:</strong> Spin/Seam splits, Last LO score, &amp; full compressed WebP/stock portraits.</li>
              <li><strong>Open Player Trade Desk:</strong> Sell signed players mid-auction, edit prices live, &amp; negotiate deals.</li>
              <li><strong>Zero-Freeze Real-Time Sync:</strong> Socket.IO deltas, Redis hot cache, &amp; persistent room restore.</li>
            </ul>
          </div>
        </div>
      </div>
    </main>
  );
}
