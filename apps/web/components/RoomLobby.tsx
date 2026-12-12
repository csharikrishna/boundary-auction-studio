"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  Clock,
  Eye,
  Gavel,
  Info,
  Layers,
  Link2,
  Lock,
  Moon,
  Sun,
  Ticket,
  Trophy,
  User,
  Users,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import { api } from "../lib/api";
import { rememberCreatedRoom } from "../lib/roomBootstrap";
import { getResumeRoom, RESUME_ROOM_KEY } from "../lib/roomRecovery";
import { InstallAppButton } from "./InstallAppButton";
import { EXPANSION_TEAM_PRESETS, IPL_TEAMS } from "../lib/teams";
import type { CustomTeamConfig } from "../lib/types";
import { AppleScrollWheel, InteractiveStepper } from "./ScrollWheelPicker";

const BUDGET_LAKH_OPTIONS = Array.from({ length: 41 }, (_, idx) => (20 + idx * 10) * 100);
const TIMER_SEC_OPTIONS = Array.from({ length: 56 }, (_, idx) => idx + 5);

const FORMAT_META: Record<"mega" | "mini" | "quick", { label: string; sub: string; count: number }> = {
  mega: { label: "Mega", sub: "(All 466)", count: 466 },
  mini: { label: "Mini", sub: "(160)", count: 160 },
  quick: { label: "Quick", sub: "(75 Stars)", count: 75 },
};

function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/\/room\/([a-zA-Z0-9-]{4,16})(?:[/?#]|$)/i);
  if (urlMatch?.[1]) return urlMatch[1].toUpperCase();
  return trimmed.toUpperCase();
}

export default function RoomLobby() {
  const router = useRouter();
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [managerName, setManagerName] = useState("");
  const [teamCode, setTeamCode] = useState("CSK");
  const [extraTeams, setExtraTeams] = useState<CustomTeamConfig[]>([]);
  const [customCode, setCustomCode] = useState("");
  const [customName, setCustomName] = useState("");
  const [customColor, setCustomColor] = useState("#16a34a");
  const [auctionMode, setAuctionMode] = useState<"mega" | "mini" | "quick">("mega");
  const [startingPurseLakh, setStartingPurseLakh] = useState(12000);
  const [bidTimerSeconds, setBidTimerSeconds] = useState(10);
  const [bidIncrementMode, setBidIncrementMode] = useState<"ipl" | "fixed">("ipl");
  const [aiBotsEnabled, setAiBotsEnabled] = useState(false);
  const [aiDifficulty, setAiDifficulty] = useState<"beginner" | "pro" | "elite">("pro");
  const [isPrivate, setIsPrivate] = useState(false);
  const [isOpenMatchmaking, setIsOpenMatchmaking] = useState(false);
  const [roomPasscode, setRoomPasscode] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showCustomTeam, setShowCustomTeam] = useState(false);
  const [howItWorksOpen, setHowItWorksOpen] = useState(false);
  const [customRoomId, setCustomRoomId] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [resumeRoom, setResumeRoom] = useState("");
  const [busy, setBusy] = useState(false);
  const creatingRef = useRef(false);
  const [error, setError] = useState("");
  const joinInputRef = useRef<HTMLInputElement | null>(null);
  const themeReadyRef = useRef(false);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("boundary-theme");
    if (savedTheme === "light" || savedTheme === "dark") setTheme(savedTheme);
    const savedName = window.localStorage.getItem("boundary-manager-name");
    if (savedName) setManagerName(savedName);
    themeReadyRef.current = true;
  }, []);

  useEffect(() => {
    const refresh = () => { try { setResumeRoom(getResumeRoom(window.localStorage)); } catch { setResumeRoom(""); } };
    const changed = (event: StorageEvent) => { if (event.key === null || event.key === RESUME_ROOM_KEY || event.key?.startsWith("boundary-pid-")) refresh(); };
    refresh();
    window.addEventListener("storage", changed);
    window.addEventListener("pageshow", refresh);
    return () => { window.removeEventListener("storage", changed); window.removeEventListener("pageshow", refresh); };
  }, []);

  useEffect(() => {
    if (!themeReadyRef.current) return;
    window.localStorage.setItem("boundary-theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const allTeams = [
    ...IPL_TEAMS.map((t) => ({
      code: t.code,
      name: t.fullName,
      shortName: t.shortName,
      color: t.color,
      logoUrl: t.logoUrl,
      isDefault: true,
    })),
    ...extraTeams.map((t) => ({
      code: t.code,
      name: t.name,
      shortName: t.name.split(" ")[0],
      color: t.color || "#16a34a",
      logoUrl: undefined,
      isDefault: false,
    })),
  ];

  const budgetCr = Math.round(startingPurseLakh / 100);
  const selectedFormat = FORMAT_META[auctionMode];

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
    if (teamCode === code) setTeamCode("CSK");
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingRef.current) return;
    const cleanName = managerName.trim();
    if (cleanName.length < 2) {
      setError("Enter your manager name (at least 2 characters).");
      return;
    }
    if (isPrivate && roomPasscode.trim().length < 4) {
      setError("Private rooms require a passcode of at least 4 characters.");
      return;
    }
    creatingRef.current = true;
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
        ...(aiBotsEnabled ? { aiDifficulty } : {}),
        isPrivate,
        isOpenMatchmaking: isPrivate ? false : isOpenMatchmaking,
        roomPasscode: isPrivate ? roomPasscode.trim() : undefined,
        webhookUrl: webhookUrl.trim() || undefined,
        extraTeams,
        creator: {managerName:cleanName,teamCode},
      });
      rememberCreatedRoom(room);
      router.push(`/room/${room.roomId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create auction room.");
      creatingRef.current = false;
      setBusy(false);
    }
  };

  const handleJoin = (event: React.FormEvent) => {
    event.preventDefault();
    const code = extractRoomCode(joinCode);
    if (!/^[A-Z0-9-]{4,16}$/.test(code)) {
      setError("Enter a valid 4–16 character room code or room URL.");
      return;
    }
    router.push(`/room/${code}`);
  };

  const handlePasteRoomLink = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      const extracted = extractRoomCode(clip);
      if (/^[A-Z0-9-]{4,16}$/.test(extracted)) {
        setJoinCode(extracted);
        router.push(`/room/${extracted}`);
        return;
      }
      if (clip.trim()) setJoinCode(clip.trim());
    } catch {
      /* Fallback to focusing the room input when clipboard read is blocked. */
    }
    joinInputRef.current?.focus();
  };

  return (
    <main className="lobby-shell" data-theme={theme}>
      <div className="lobby-stadium-backdrop" aria-hidden="true" />
      <img
        src="/brand/accent-corner-br.webp"
        alt=""
        aria-hidden="true"
        className="lobby-corner-wave"
      />

      <header className="lobby-header">
        <div className="lobby-brand">
          <img
            src="/brand/boundary-wordmark.webp"
            alt="Boundary — IPL Auction Studio"
            className="brand-wordmark-img"
          />
        </div>
        <div className="lobby-header-actions">
          <button
            type="button"
            className="lobby-pill-btn"
            onClick={() => setHowItWorksOpen(true)}
          >
            <Info size={14} />
            <span>How it Works</span>
          </button>
          <button
            type="button"
            className="lobby-icon-toggle"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <section className="lobby-stage">
        <div className="lobby-hero-band">
          <div className="lobby-hero-copy">
            <div className="lobby-eyebrow">
              <span>THE IPL AUCTION EXPERIENCE</span>
              <i aria-hidden="true" />
            </div>
            <h1>Create an Auction Room</h1>
            <p>
              Run a multiplayer IPL auction with up to 15 franchises, real-time bidding and live trade dynamics.
            </p>
          </div>
        </div>

        <div className="lobby-grid">
          <form className="lobby-card lobby-create-card" onSubmit={handleCreate}>
            {/* Step 1: Room Identity */}
            <section className="lobby-step-block">
              <div className="lobby-step-head">
                <div className="lobby-step-title">
                  <span className="step-num-badge">1</span>
                  <h2>Room Identity</h2>
                </div>
                <span className="lobby-step-hint">
                  <Link2 size={13} /> A shareable room link will be generated
                </span>
              </div>

              <div className="lobby-input-icon-wrap">
                <User size={16} className="lobby-input-icon" aria-hidden="true" />
                <input
                  id="manager-name"
                  type="text"
                  maxLength={24}
                  value={managerName}
                  onChange={(e) => setManagerName(e.target.value)}
                  placeholder="Manager name (e.g. Hari, Captain...)"
                  aria-label="Manager name"
                  required
                />
              </div>
            </section>

            {/* Step 2: Select Franchises */}
            <section className="lobby-step-block">
              <div className="lobby-step-head">
                <div className="lobby-step-title">
                  <span className="step-num-badge">2</span>
                  <h2>Select Franchises</h2>
                  <span className="lobby-step-sub">Choose 10–15 teams · Pick yours</span>
                </div>
                <span className="lobby-count-pill">{allTeams.length} selected</span>
              </div>

              <div className="team-picker-grid">
                {allTeams.map((team) => {
                  const isManaged = teamCode === team.code;
                  return (
                    <div key={team.code} className="team-pick-wrap">
                      <button
                        type="button"
                        className={`team-pick-btn ${isManaged ? "selected" : "included"}`}
                        style={{ "--team-color": team.color } as React.CSSProperties}
                        onClick={() => setTeamCode(team.code)}
                        title={`Manage ${team.name}`}
                      >
                        <span className="team-logo-slot">
                          {team.logoUrl ? (
                            <img src={team.logoUrl} alt={team.code} className="team-logo-img" loading="lazy" />
                          ) : (
                            <span className="team-pick-dot">{team.code.slice(0, 2)}</span>
                          )}
                        </span>
                        <div className="team-pick-copy">
                          <strong>{team.code}</strong>
                          <small>{team.shortName}</small>
                        </div>
                        <span className={`team-check-circle ${isManaged ? "managed" : ""}`} aria-hidden="true">
                          <Check size={11} strokeWidth={3} />
                        </span>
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
                  );
                })}
              </div>

              {extraTeams.length < 5 && (
                <div className="expansion-bar">
                  <span className="expansion-label">
                    + Add up to {5 - extraTeams.length} expansion team(s):
                  </span>
                  <div className="expansion-presets">
                    {EXPANSION_TEAM_PRESETS.filter((p) => !allTeams.some((t) => t.code === p.code)).map((preset) => (
                      <button
                        key={preset.code}
                        type="button"
                        className="expansion-chip"
                        onClick={() => addPresetTeam(preset)}
                      >
                        + {preset.code}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`expansion-chip ${showCustomTeam ? "active" : ""}`}
                      onClick={() => setShowCustomTeam((s) => !s)}
                    >
                      {showCustomTeam ? "Close" : "+ Custom"}
                    </button>
                  </div>
                </div>
              )}

              {showCustomTeam && extraTeams.length < 5 && (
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
                    placeholder="Team name (e.g. Vizag Kings)"
                    aria-label="Custom team name"
                  />
                  <input
                    type="color"
                    value={customColor}
                    onChange={(e) => setCustomColor(e.target.value)}
                    aria-label="Custom team color"
                    className="expansion-color-input"
                  />
                  <button type="button" className="lobby-add-btn" onClick={addCustomTeam}>
                    Add
                  </button>
                </div>
              )}
            </section>

            {/* Step 3: Auction Configuration */}
            <section className="lobby-step-block">
              <div className="lobby-step-head">
                <div className="lobby-step-title">
                  <span className="step-num-badge">3</span>
                  <h2>Auction Configuration</h2>
                </div>
              </div>

              <div className="lobby-config-row">
                <div className="config-group config-format">
                  <label>
                    <Layers size={13} /> Format
                  </label>
                  <div className="segmented-box">
                    {(["mega", "mini", "quick"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`seg-btn ${auctionMode === mode ? "active" : ""}`}
                        onClick={() => setAuctionMode(mode)}
                      >
                        <strong>{FORMAT_META[mode].label}</strong>
                        <span>{FORMAT_META[mode].sub}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="config-group">
                  <label htmlFor="budget-cr-input">
                    <Wallet size={13} /> Initial Budget (₹ Cr)
                  </label>
                  <InteractiveStepper
                    id="budget-cr-input"
                    value={budgetCr}
                    min={10}
                    max={500}
                    step={5}
                    onChange={(nextCr) => setStartingPurseLakh(nextCr * 100)}
                    ariaLabel="Initial budget in crore"
                  />
                </div>

                <div className="config-group">
                  <label htmlFor="bid-timer-input">
                    <Clock size={13} /> Bid Timer
                  </label>
                  <InteractiveStepper
                    id="bid-timer-input"
                    value={bidTimerSeconds}
                    min={5}
                    max={60}
                    step={1}
                    suffix="s"
                    onChange={setBidTimerSeconds}
                    ariaLabel="Bid timer in seconds"
                  />
                </div>

                <div className="config-group config-increment">
                  <label>
                    <Gavel size={13} /> Bid Increment Rule
                  </label>
                  <div className="segmented-box segmented-two">
                    <button
                      type="button"
                      className={`seg-btn ${bidIncrementMode === "ipl" ? "active" : ""}`}
                      onClick={() => setBidIncrementMode("ipl")}
                    >
                      <strong>IPL Tiers</strong>
                      <span>(+5L/+10L/+20L/+25L)</span>
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${bidIncrementMode === "fixed" ? "active" : ""}`}
                      onClick={() => setBidIncrementMode("fixed")}
                    >
                      <strong>Flat</strong>
                      <span>+20L</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Mobile Side-by-Side iOS Scroll Wheels */}
              <div className="dial-mobile-only">
                <div className="dual-wheel-labels">
                  <span><Wallet size={11} /> BUDGET (₹{budgetCr} Cr)</span>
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

              <div className="lobby-suboptions-row">
                <div className="ai-toggle-inline">
                  <span className="subopt-label">Unclaimed teams:</span>
                  <button
                    type="button"
                    className={`subopt-pill ${!aiBotsEnabled ? "active" : ""}`}
                    onClick={() => setAiBotsEnabled(false)}
                  >
                    Friends Only
                  </button>
                  <button
                    type="button"
                    className={`subopt-pill ${aiBotsEnabled ? "active" : ""}`}
                    onClick={() => setAiBotsEnabled(true)}
                  >
                    AI Rivals (Optional)
                  </button>
                  <button
                    type="button"
                    className={`subopt-pill ${isOpenMatchmaking && !isPrivate ? "active" : ""}`}
                    aria-pressed={isOpenMatchmaking && !isPrivate}
                    onClick={() => {
                      setIsOpenMatchmaking((v) => {
                        const next = !v;
                        if (next) setIsPrivate(false);
                        return next;
                      });
                    }}
                  >
                    <Users size={12} style={{ display: "inline", verticalAlign: "-1px", marginRight: 4 }} />
                    {isOpenMatchmaking && !isPrivate ? "Open Matchmaking On" : "List in Open Rooms"}
                  </button>
                  <button
                    type="button"
                    className={`subopt-pill ${isPrivate ? "active" : ""}`}
                    aria-pressed={isPrivate}
                    onClick={() => {
                      setIsPrivate((v) => {
                        const next = !v;
                        if (next) setIsOpenMatchmaking(false);
                        return next;
                      });
                    }}
                  >
                    <Lock size={12} style={{ display: "inline", verticalAlign: "-1px", marginRight: 4 }} />
                    {isPrivate ? "Private Passcode On" : "Private Room"}
                  </button>
                </div>
                <button
                  type="button"
                  className="advanced-toggle"
                  onClick={() => setShowAdvanced((s) => !s)}
                >
                  {showAdvanced ? "Hide Advanced" : "Custom Room / Webhook"}
                </button>
              </div>

              {aiBotsEnabled && (
                <div className="lobby-suboptions-row" role="group" aria-label="AI rival difficulty">
                  <div className="ai-toggle-inline">
                    <span className="subopt-label">AI Intelligence:</span>
                    {(
                      [
                        { id: "beginner", label: "Beginner" },
                        { id: "pro", label: "Pro" },
                        { id: "elite", label: "Elite" },
                      ] as const
                    ).map((tier) => (
                      <button
                        key={tier.id}
                        type="button"
                        aria-pressed={aiDifficulty === tier.id}
                        className={`subopt-pill ${aiDifficulty === tier.id ? "active" : ""}`}
                        onClick={() => setAiDifficulty(tier.id)}
                      >
                        {tier.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(isPrivate || showAdvanced) && (
                <div className="lobby-advanced-grid">
                  {isPrivate && (
                    <div className="lobby-field">
                      <label htmlFor="room-passcode">ROOM PASSCODE (REQUIRED FOR PRIVATE)</label>
                      <input
                        id="room-passcode"
                        type="password"
                        maxLength={32}
                        value={roomPasscode}
                        onChange={(e) => setRoomPasscode(e.target.value)}
                        placeholder="Min 4 characters..."
                      />
                    </div>
                  )}
                  {showAdvanced && (
                    <>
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
                        <label htmlFor="webhook-url">DISCORD OR SLACK WEBHOOK (OPTIONAL)</label>
                        <input
                          id="webhook-url"
                          type="url"
                          maxLength={300}
                          value={webhookUrl}
                          onChange={(e) => setWebhookUrl(e.target.value)}
                          placeholder="https://discord.com/api/webhooks/..."
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>

            {error && <div className="lobby-error" role="alert">{error}</div>}

            <button type="submit" className="lobby-cta-primary" disabled={busy} aria-busy={busy}>
              <Gavel size={17} className="cta-gavel-gold" />
              <span>{busy ? "CREATING ROOM · KEEP THIS PAGE OPEN" : `CREATE AUCTION ROOM (${allTeams.length} TEAMS)`}</span>
              <ArrowRight size={16} />
              <span className="cta-gold-stripes" aria-hidden="true" />
            </button>
          </form>

          {/* Right Column */}
          <div className="lobby-side-col">
            <div className="join-card-trophy-wrap">
              <img
                src="/brand/ipl-trophy.webp"
                alt="IPL Championship Trophy"
                className="join-trophy-img"
              />
              <form className="lobby-join-card" onSubmit={handleJoin}>
                <div className="join-card-head">
                  <Users size={18} className="join-card-icon" />
                  <h2>Join Existing Room</h2>
                </div>
                <div className="lobby-join-row">
                  <div className="join-input-wrap">
                    <Ticket size={15} className="join-input-icon" aria-hidden="true" />
                    <input
                      ref={joinInputRef}
                      type="text"
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      placeholder="Room code (e.g. R6Y88C)"
                      maxLength={64}
                      aria-label="Room code"
                    />
                  </div>
                  <button type="submit" className="join-gold-btn">
                    <span>Join</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
                {resumeRoom && <Link href={`/room/${resumeRoom}`} className="join-open-rooms-cta" prefetch={false}>
                   <span className="join-open-copy"><strong>Resume your auction</strong><small>Room {resumeRoom} · verify your seat online</small></span>
                   <ArrowRight size={16} className="join-open-arrow" />
                 </Link>}
                 <div className="join-card-links">
                   <InstallAppButton />
                  <Link href="/archive" className="join-link-btn">My auctions</Link>
                  <button type="button" className="join-link-btn" onClick={handlePasteRoomLink}>
                    <Link2 size={12} />
                    <span>Or paste a room link</span>
                  </button>
                  <Link href="/room/STARTER" className="join-demo-link">
                    Demo Room →
                  </Link>
                </div>
                <div className="join-open-divider" />
                <Link href="/open-rooms" className="join-open-rooms-cta">
                  <span className="join-open-dot" aria-hidden="true" />
                  <span className="join-open-copy">
                    <strong>Play with others</strong>
                    <small>Browse open rooms or claim a free team instantly</small>
                  </span>
                  <ArrowRight size={16} className="join-open-arrow" />
                </Link>
              </form>
            </div>

            <section className="lobby-card lobby-preview-card" aria-label="Room preview">
              <div className="preview-card-head">
                <div className="preview-title">
                  <Eye size={16} className="preview-eye-icon" />
                  <h3>Room Preview</h3>
                </div>
                <span className="preview-ready-pill">Ready</span>
              </div>
              <div className="preview-metrics-grid">
                <div className="preview-metric">
                  <Users size={16} className="metric-ico navy" />
                  <strong>{allTeams.length}</strong>
                  <span>Teams</span>
                </div>
                <div className="preview-metric">
                  <User size={16} className="metric-ico navy" />
                  <strong>{selectedFormat.count}</strong>
                  <span>Players</span>
                </div>
                <div className="preview-metric">
                  <Wallet size={16} className="metric-ico gold" />
                  <strong>₹{budgetCr} Cr</strong>
                  <span>Budget</span>
                </div>
                <div className="preview-metric">
                  <Zap size={16} className="metric-ico gold" />
                  <strong>{bidTimerSeconds}s</strong>
                  <span>Bid Timer</span>
                </div>
                <div className="preview-metric">
                  <Layers size={16} className="metric-ico gold" />
                  <strong>{bidIncrementMode === "ipl" ? "IPL Tiers" : "Flat +20L"}</strong>
                  <span>Increment</span>
                </div>
              </div>
            </section>
          </div>
        </div>
      </section>

      {howItWorksOpen && (
        <div className="how-modal-backdrop" role="dialog" aria-modal="true" aria-label="How Boundary Auction works">
          <div className="how-modal-card">
            <div className="how-modal-head">
              <div className="how-modal-title">
                <Trophy size={18} />
                <h3>How Boundary Auction Works</h3>
              </div>
              <button
                type="button"
                className="how-modal-close"
                onClick={() => setHowItWorksOpen(false)}
                aria-label="Close guide"
              >
                <X size={16} />
              </button>
            </div>
            <ol className="how-steps-list">
              <li>
                <b>1. Create &amp; Share:</b> Enter your manager name, pick your franchise (plus optional expansion teams), and generate an instant room link.
              </li>
              <li>
                <b>2. Real-Time Bidding:</b> Bid live via sub-5ms WebSockets with official IPL tier increments (+5L / +10L / +20L / +25L) and customizable timer.
              </li>
              <li>
                <b>3. AI Rivals or Friends Only:</b> Let smart franchise AI fill empty tables or invite up to 15 managers to draft together.
              </li>
              <li>
                <b>4. Live Trade Desk &amp; Rankings:</b> List signed players for outright buyout or counter-negotiation and compare live balanced squad ratings.
              </li>
            </ol>
          </div>
        </div>
      )}
    </main>
  );
}
