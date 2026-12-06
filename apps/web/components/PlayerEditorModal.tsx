"use client";

import { useState, type FormEvent } from "react";
import { Save, UserPlus, X } from "lucide-react";
import type { AdminPlayerImageRecord, PlayerUpsertPayload } from "../lib/types";

const ROLE_OPTIONS = ["Batsman", "Bowler", "All-Rounder", "Wicket-Keeper"] as const;

type PlayerEditorModalProps = {
  editingPlayer: AdminPlayerImageRecord | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: PlayerUpsertPayload, existingPlayerId?: string) => Promise<void>;
};

export function PlayerEditorModal({ editingPlayer, busy, onClose, onSubmit }: PlayerEditorModalProps) {
  const isEdit = Boolean(editingPlayer);
  const [name, setName] = useState(editingPlayer?.playerName || "");
  const [role, setRole] = useState(editingPlayer?.role || "All-Rounder");
  const [country, setCountry] = useState(editingPlayer?.country || "IND");
  const [basePrice, setBasePrice] = useState(String(editingPlayer?.basePrice ?? 50));
  const [setLabel, setSetLabel] = useState(editingPlayer?.set || "Custom / Added Pool");
  const [isCapped, setIsCapped] = useState(editingPlayer?.isCapped ?? true);
  const [isOverseas, setIsOverseas] = useState(
    editingPlayer?.isOverseas ?? (country.trim().toUpperCase() !== "IND" && country.trim().toUpperCase() !== "INDIA"),
  );
  const [battingStyle, setBattingStyle] = useState(editingPlayer?.battingStyle || "Right-handed");
  const [bowlingStyle, setBowlingStyle] = useState(editingPlayer?.bowlingStyle || "");
  const [bowlingCategory, setBowlingCategory] = useState(editingPlayer?.bowlingCategory || "");
  const [specialization, setSpecialization] = useState(editingPlayer?.specialization || "");
  const [lastLoScore, setLastLoScore] = useState(String(editingPlayer?.lastLoScore ?? 80));
  const [formError, setFormError] = useState("");

  const handleCountryChange = (next: string) => {
    setCountry(next);
    const upper = next.trim().toUpperCase();
    if (upper === "IND" || upper === "INDIA") {
      setIsOverseas(false);
    } else if (upper.length >= 2) {
      setIsOverseas(true);
    }
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setFormError("");
    const parsedPrice = Number(basePrice);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 10 || parsedPrice > 5000) {
      setFormError("Base price must be between ₹10 L and ₹5000 L (₹50 Cr).");
      return;
    }
    const parsedLo = Number(lastLoScore);
    if (lastLoScore && (!Number.isFinite(parsedLo) || parsedLo < 1 || parsedLo > 100)) {
      setFormError("Last LO Rating must be between 1 and 100.");
      return;
    }

    try {
      await onSubmit(
        {
          name: name.trim(),
          role,
          country: country.trim().toUpperCase() || "IND",
          basePrice: Math.round(parsedPrice),
          set: setLabel.trim() || "Custom / Added Pool",
          isCapped,
          isOverseas,
          battingStyle: battingStyle.trim() || null,
          bowlingStyle: bowlingStyle.trim() || null,
          bowlingCategory: bowlingCategory.trim() || null,
          specialization: specialization.trim() || role,
          lastLoScore: lastLoScore ? Math.round(parsedLo) : undefined,
        },
        editingPlayer?.playerId,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save player.");
    }
  };

  return (
    <div className="insight-modal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="insight-modal-card player-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isEdit ? `Edit ${editingPlayer?.playerName}` : "Add New Player"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="player-editor-head">
          <div>
            <span className="section-kicker">
              {isEdit ? "EDIT PLAYER RECORD" : "ADD NEW PLAYER TO GALLERY & POOL"}
            </span>
            <h3>{isEdit ? editingPlayer?.playerName : "New Franchise Auction Player"}</h3>
          </div>
          <button type="button" className="arena-icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form className="player-editor-form" onSubmit={(e) => void handleSave(e)}>
          <div className="player-editor-grid">
            <label>
              <span>Full Name *</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Priyansh Arya"
                minLength={2}
                maxLength={60}
                required
              />
            </label>

            <label>
              <span>Role *</span>
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>Country Code *</span>
              <input
                type="text"
                value={country}
                onChange={(e) => handleCountryChange(e.target.value)}
                placeholder="IND / AUS / ENG / SA"
                maxLength={12}
                required
              />
            </label>

            <label>
              <span>Base Price (₹ Lakh) *</span>
              <input
                type="number"
                value={basePrice}
                onChange={(e) => setBasePrice(e.target.value)}
                min={10}
                max={5000}
                step={5}
                required
              />
            </label>

            <label>
              <span>Auction Set</span>
              <input
                type="text"
                value={setLabel}
                onChange={(e) => setSetLabel(e.target.value)}
                placeholder="Marquee Set 1 / Uncapped"
                maxLength={60}
              />
            </label>

            <label>
              <span>Last LO Rating (1–100)</span>
              <input
                type="number"
                value={lastLoScore}
                onChange={(e) => setLastLoScore(e.target.value)}
                min={1}
                max={100}
              />
            </label>

            <label>
              <span>Batting Style</span>
              <input
                type="text"
                value={battingStyle}
                onChange={(e) => setBattingStyle(e.target.value)}
                placeholder="Right-handed / Left-handed"
                maxLength={40}
              />
            </label>

            <label>
              <span>Bowling Classification</span>
              <input
                type="text"
                value={bowlingCategory}
                onChange={(e) => setBowlingCategory(e.target.value)}
                placeholder="Fast · Seam/Swing / Spin · Leg-spin"
                maxLength={60}
              />
            </label>

            <label className="span-2">
              <span>Bowling Style</span>
              <input
                type="text"
                value={bowlingStyle}
                onChange={(e) => setBowlingStyle(e.target.value)}
                placeholder="e.g. Right-arm Fast Medium"
                maxLength={60}
              />
            </label>

            <label className="span-2">
              <span>Specialization Tagline</span>
              <input
                type="text"
                value={specialization}
                onChange={(e) => setSpecialization(e.target.value)}
                placeholder="e.g. LHB · Aggressive Opener · Powerplay"
                maxLength={80}
              />
            </label>
          </div>

          <div className="player-editor-toggles">
            <label className="editor-check">
              <input type="checkbox" checked={isCapped} onChange={(e) => setIsCapped(e.target.checked)} />
              <span>Capped International Player</span>
            </label>
            <label className="editor-check">
              <input type="checkbox" checked={isOverseas} onChange={(e) => setIsOverseas(e.target.checked)} />
              <span>Overseas Slot (counts toward 8 OS limit)</span>
            </label>
          </div>

          {formError && <div className="image-review-error">{formError}</div>}

          <div className="player-editor-actions">
            <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="primary-cta" disabled={busy}>
              {isEdit ? <Save size={14} /> : <UserPlus size={14} />}
              {busy ? "Saving..." : isEdit ? "Save Changes" : "Add Player to Pool"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
