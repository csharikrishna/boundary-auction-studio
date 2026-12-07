"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  ImageOff,
  Link2,
  Pencil,
  Search,
  Star,
  Trash2,
  Upload,
  UserPlus,
} from "lucide-react";
import { api, resolvePlayerExcelUrl, resolvePlayerImageSrc, resolveStockPlayerImageSrc } from "../lib/api";
import { formatMoney } from "../lib/teams";
import type { AdminPlayerImageRecord, PlayerImageStatus, PlayerUpsertPayload } from "../lib/types";
import { PlayerEditorModal } from "./PlayerEditorModal";

export type ImageReviewFilterMode = "needs-review" | "with-images" | "approved" | "empty" | "all";

const PAGE_SIZE = 8;

export default function ImageReviewPanel({
  onManifestUpdated,
  initialQuery = "",
  initialFilter,
}: {
  onManifestUpdated?: (totals: PlayerImageStatus["totals"]) => void;
  initialQuery?: string;
  initialFilter?: ImageReviewFilterMode;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<ImageReviewFilterMode>(initialFilter || "all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ withImages: 0, needsReview: 0, approved: 0, empty: 0, all: 0 });
  const [items, setItems] = useState<AdminPlayerImageRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [adminKey, setAdminKey] = useState("");
  const [urlEditorPlayerId, setUrlEditorPlayerId] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [editorState, setEditorState] = useState<{ open: boolean; player: AdminPlayerImageRecord | null }>({
    open: false,
    player: null,
  });
  const fileInputsRef = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    const saved = window.sessionStorage.getItem("boundary-admin-key");
    if (saved) setAdminKey(saved);
  }, []);

  useEffect(() => {
    setQuery(initialQuery);
    setDebouncedQuery(initialQuery);
    setOffset(0);
    if (initialQuery) setFilter("all");
  }, [initialQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
      setOffset(0);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadPlayers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.adminPlayerImages(debouncedQuery, filter, PAGE_SIZE, offset, adminKey, roleFilter);
      setItems(result.items);
      setTotal(result.total);
      setCounts(result.counts);
      onManifestUpdated?.(result.totals);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load image review queue.");
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, filter, roleFilter, offset, adminKey, onManifestUpdated]);

  useEffect(() => {
    void loadPlayers();
  }, [loadPlayers]);

  const handleAction = async (playerId: string, action: "set-primary" | "approve" | "reject", rank: number) => {
    const key = `${playerId}:${action}:${rank}`;
    setBusyKey(key);
    setError("");
    setNotice("");
    try {
      const response = await api.reviewPlayerImage(playerId, action, rank, adminKey);
      onManifestUpdated?.(response.totals);
      setNotice(
        action === "set-primary"
          ? "Primary portrait updated & pushed live."
          : action === "approve"
            ? "Image licence approved."
            : "Candidate removed.",
      );
      await loadPlayers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Image review action failed.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleFileUpload = async (playerId: string, playerName: string, file?: File) => {
    if (!file) return;
    setBusyKey(`${playerId}:upload`);
    setError("");
    setNotice("");
    try {
      const response = await api.uploadPlayerImage(playerId, file, adminKey);
      onManifestUpdated?.(response.totals);
      setNotice(`Uploaded primary portrait for ${playerName} & synced live.`);
      await loadPlayers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Image upload failed.");
    } finally {
      setBusyKey(null);
      const input = fileInputsRef.current[playerId];
      if (input) input.value = "";
    }
  };

  const handleUrlSubmit = async (playerId: string, playerName: string, event: React.FormEvent) => {
    event.preventDefault();
    const clean = urlInput.trim();
    if (!clean) return;
    setBusyKey(`${playerId}:url`);
    setError("");
    setNotice("");
    try {
      const response = await api.addPlayerImageUrl(playerId, clean, `${playerName} custom photo`, adminKey);
      onManifestUpdated?.(response.totals);
      setUrlEditorPlayerId(null);
      setUrlInput("");
      setNotice(`Added custom image URL for ${playerName} & synced live.`);
      await loadPlayers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save custom URL.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSavePlayer = async (payload: PlayerUpsertPayload, existingPlayerId?: string) => {
    setBusyKey("player-save");
    setError("");
    setNotice("");
    try {
      if (existingPlayerId) {
        const res = await api.updatePlayer(existingPlayerId, payload, adminKey);
        onManifestUpdated?.(res.totals);
        setNotice(`Updated player record for ${res.player.name} & synced to live pools.`);
      } else {
        const res = await api.createPlayer(payload, adminKey);
        onManifestUpdated?.(res.totals);
        setFilter("all");
        setRoleFilter("all");
        setQuery(res.player.name);
        setDebouncedQuery(res.player.name);
        setOffset(0);
        setNotice(`Added ${res.player.name} to Player Gallery & live pools. Upload or set a photo below!`);
      }
      setEditorState({ open: false, player: null });
      await loadPlayers();
    } finally {
      setBusyKey(null);
    }
  };

  const roleTabs = [
    { id: "all", label: "All Roles" },
    { id: "Batsman", label: "Batsmen" },
    { id: "Bowler", label: "Bowlers" },
    { id: "All-Rounder", label: "All-Rounders" },
    { id: "Wicket-Keeper", label: "Wicket-Keepers" },
  ];

  const filterTabs: Array<{ id: ImageReviewFilterMode; label: string; count: number }> = [
    { id: "all", label: "All players", count: counts.all },
    { id: "with-images", label: "With images", count: counts.withImages },
    { id: "needs-review", label: "Needs review", count: counts.needsReview },
    { id: "approved", label: "Approved", count: counts.approved },
    { id: "empty", label: "No photos", count: counts.empty },
  ];

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(total, offset + items.length);

  return (
    <div className="image-review-shell" id="image-review">
      <div className="image-review-toolbar">
        <div className="image-review-search">
          <Search size={14} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search player name, role, country, specialization or set..."
            aria-label="Search players and data"
          />
        </div>
        <a
          href={resolvePlayerExcelUrl()}
          target="_blank"
          rel="noopener noreferrer"
          className="review-upload-btn ghost"
          title="Download Cloudflare-cached players Excel sheet"
        >
          <Download size={14} /> Players (.xlsx)
        </a>
        <button
          type="button"
          className="primary-cta gallery-add-btn"
          onClick={() => setEditorState({ open: true, player: null })}
        >
          <UserPlus size={14} /> Add New Player
        </button>
      </div>

      <div className="gallery-filter-bars">
        <div className="image-review-tabs" role="tablist" aria-label="Player gallery photo filter">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              className={`review-tab ${filter === tab.id ? "active" : ""}`}
              onClick={() => {
                setFilter(tab.id);
                setOffset(0);
              }}
            >
              <span>{tab.label}</span>
              <b>{tab.count}</b>
            </button>
          ))}
        </div>
        <div className="gallery-role-pills" role="tablist" aria-label="Role filter">
          {roleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`review-tab ${roleFilter === tab.id ? "active" : ""}`}
              onClick={() => {
                setRoleFilter(tab.id);
                setOffset(0);
              }}
            >
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {notice && <div className="image-review-notice">{notice}</div>}

      {error && (
        <div className="image-review-error">
          <span>{error}</span>
          {error.toLowerCase().includes("x-admin-key") && (
            <input
              type="password"
              value={adminKey}
              onChange={(event) => {
                setAdminKey(event.target.value);
                window.sessionStorage.setItem("boundary-admin-key", event.target.value);
              }}
              placeholder="Enter IMPORT_ADMIN_KEY"
              aria-label="Admin key"
            />
          )}
        </div>
      )}

      {loading && !items.length ? (
        <div className="image-review-empty">Loading player image candidates...</div>
      ) : !items.length ? (
        <div className="image-review-empty">No players match the current filter.</div>
      ) : (
        <div className="image-review-list">
          {items.map((player) => {
            const busy = busyKey?.startsWith(`${player.playerId}:`);
            const urlOpen = urlEditorPlayerId === player.playerId;
            return (
              <article key={player.playerId} className="review-player-card">
                <div className="review-player-head">
                  <div>
                    <strong>{player.playerName}</strong>
                    <small>
                      {player.role} · {player.country} {player.isOverseas ? "· OVERSEAS" : "· IND"} · Base{" "}
                      {formatMoney(player.basePrice ?? 50)} · {player.set}
                    </small>
                    <div className="player-meta-chips">
                      {player.specialization && <span>{player.specialization}</span>}
                      {player.battingStyle && <span>Bat: {player.battingStyle}</span>}
                      {player.bowlingCategory && <span>{player.bowlingCategory}</span>}
                      {typeof player.lastLoScore === "number" && <span>LO {player.lastLoScore}</span>}
                      <span>{player.isCapped === false ? "Uncapped" : "Capped"}</span>
                    </div>
                  </div>
                  <div className="review-player-head-actions">
                    <button
                      type="button"
                      className="review-upload-btn ghost"
                      disabled={Boolean(busy)}
                      onClick={() => setEditorState({ open: true, player })}
                      title="Edit player attributes & pricing"
                    >
                      <Pencil size={12} /> Edit Data
                    </button>
                    <input
                      ref={(el) => {
                        fileInputsRef.current[player.playerId] = el;
                      }}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      hidden
                      onChange={(event) =>
                        void handleFileUpload(player.playerId, player.playerName, event.target.files?.[0])
                      }
                    />
                    <button
                      type="button"
                      className="review-upload-btn"
                      disabled={Boolean(busy)}
                      onClick={() => fileInputsRef.current[player.playerId]?.click()}
                      title="Upload custom JPG, PNG, or WebP as #1 primary portrait"
                    >
                      <Upload size={12} /> {busyKey === `${player.playerId}:upload` ? "Uploading..." : "Upload Photo"}
                    </button>
                    <button
                      type="button"
                      className={`review-upload-btn ghost ${urlOpen ? "active" : ""}`}
                      disabled={Boolean(busy)}
                      onClick={() => {
                        setUrlEditorPlayerId(urlOpen ? null : player.playerId);
                        setUrlInput("");
                      }}
                      title="Paste HTTPS image URL as #1 primary portrait"
                    >
                      <Link2 size={12} /> URL
                    </button>
                    <span className={`review-status-pill ${player.hasUnverified ? "warn" : player.images.length ? "ok" : "muted"}`}>
                      {player.hasUnverified ? "REVIEW" : player.images.length ? `${player.images.length} READY` : "NO PHOTOS"}
                    </span>
                  </div>
                </div>

                {urlOpen && (
                  <form className="review-url-form" onSubmit={(e) => void handleUrlSubmit(player.playerId, player.playerName, e)}>
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://example.com/player-portrait.jpg"
                      required
                    />
                    <button type="submit" className="review-upload-btn" disabled={Boolean(busy)}>
                      Save as #1
                    </button>
                  </form>
                )}

                {player.images.length ? (
                  <div className="review-slots-grid">
                    {player.images.map((image) => {
                      const src = resolvePlayerImageSrc(image.localUrl || image.previewUrl);
                      return (
                        <div key={`${player.playerId}-${image.rank}`} className={`review-slot ${image.rank === 1 ? "primary" : ""}`}>
                          <div className="review-slot-media">
                            {src ? (
                              <img
                                src={src}
                                alt={`${player.playerName} candidate ${image.rank}`}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <div className="review-slot-empty"><ImageOff size={16} /></div>
                            )}
                            <span className="review-rank-tag">{image.rank === 1 ? "#1 PRIMARY" : `#${image.rank}`}</span>
                            <span className={`review-license-tag ${image.verifiedLicense ? "verified" : "unverified"}`}>
                              {image.verifiedLicense ? "LICENSED" : "REVIEW"}
                            </span>
                          </div>
                          <div className="review-slot-meta">
                            <div className="review-slot-title" title={image.title}>{image.title}</div>
                            <div className="review-slot-source">
                              <span title={image.license}>{image.license}</span>
                              {image.sourceUrl && !image.sourceUrl.startsWith("/player-images/") && (
                                <a href={image.sourceUrl} target="_blank" rel="noreferrer" title={image.attribution || image.sourceName}>
                                  Source <ExternalLink size={10} />
                                </a>
                              )}
                            </div>
                          </div>
                          <div className="review-slot-actions">
                            <button
                              type="button"
                              className="review-btn"
                              disabled={Boolean(busy) || image.rank === 1}
                              onClick={() => void handleAction(player.playerId, "set-primary", image.rank)}
                              title="Choose as primary portrait"
                            >
                              <Star size={12} /> Primary
                            </button>
                            {!image.verifiedLicense && (
                              <button
                                type="button"
                                className="review-btn approve"
                                disabled={Boolean(busy)}
                                onClick={() => void handleAction(player.playerId, "approve", image.rank)}
                                title="Approve licence for display"
                              >
                                <Check size={12} /> Approve
                              </button>
                            )}
                            <button
                              type="button"
                              className="review-btn reject"
                              disabled={Boolean(busy)}
                              onClick={() => void handleAction(player.playerId, "reject", image.rank)}
                              title="Reject incorrect photo or identity"
                            >
                              <Trash2 size={12} /> Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="review-no-candidates" style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <img
                      src={resolveStockPlayerImageSrc()}
                      alt={`${player.playerName} — No image available`}
                      style={{ width: 46, height: 54, borderRadius: 8, objectFit: "cover", flexShrink: 0 }}
                    />
                    <span>
                      {player.error || "No verified portrait saved — using generated stock image. Use Upload Photo or URL above to set a custom portrait."}
                    </span>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <div className="image-review-footer">
        <small>Showing {pageStart}–{pageEnd} of {total} players</small>
        <div className="image-review-pager">
          <button
            type="button"
            className="secondary-button"
            disabled={offset === 0 || loading}
            onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
          >
            <ChevronLeft size={14} /> Prev
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={offset + PAGE_SIZE >= total || loading}
            onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
          >
            Next <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {editorState.open && (
        <PlayerEditorModal
          editingPlayer={editorState.player}
          busy={busyKey === "player-save"}
          onClose={() => setEditorState({ open: false, player: null })}
          onSubmit={handleSavePlayer}
        />
      )}
    </div>
  );
}
