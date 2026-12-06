"use client";

import { X } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { formatMoney } from "../../lib/teams";
import { PlayerAvatar } from "./PlayerAvatar";

/** Modal displaying complete cricket player dossier, role traits, and historical auction record. */
export function PlayerDossierModal({ ctrl }: { ctrl: AuctionRoomController }) {
  const { dossierPlayer, setDossierPlayer } = ctrl;
  if (!dossierPlayer) return null;

  return (
    <div className="controls-sheet-backdrop" onClick={() => setDossierPlayer(null)}>
      <div
        className="insight-modal-card dossier"
        role="dialog"
        aria-modal="true"
        aria-label={dossierPlayer.name}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="insight-modal-head">
          <div className="insight-team-id">
            <PlayerAvatar
              playerName={dossierPlayer.name}
              imageUrl={dossierPlayer.primaryImage?.url}
              className="dossier-avatar"
              fallbackClassName="team-badge-sq"
              loading="eager"
            />
            <div>
              <strong>{dossierPlayer.name}</strong>
              <small>
                {dossierPlayer.role} · {dossierPlayer.country} · {dossierPlayer.set}
              </small>
            </div>
          </div>
          <button
            type="button"
            className="arena-icon-btn"
            onClick={() => setDossierPlayer(null)}
            aria-label="Close player dossier"
          >
            <X size={15} />
          </button>
        </div>
        <div className="insight-modal-body">
          <div className="dossier-grid">
            <div>
              <small>Specialization</small>
              <strong>{dossierPlayer.specialization || dossierPlayer.role}</strong>
            </div>
            <div>
              <small>Batting Style</small>
              <strong>{dossierPlayer.battingStyle || "—"}</strong>
            </div>
            <div>
              <small>Bowling Style</small>
              <strong>{dossierPlayer.bowlingStyle || "—"}</strong>
            </div>
            <div>
              <small>Bowling Type</small>
              <strong>{dossierPlayer.bowlingCategory || "—"}</strong>
            </div>
            <div>
              <small>Base Price</small>
              <strong>{formatMoney(dossierPlayer.basePrice)}</strong>
            </div>
            <div>
              <small>Capped / Overseas</small>
              <strong>
                {dossierPlayer.isCapped ? "Capped" : "Uncapped"} ·{" "}
                {dossierPlayer.isOverseas ? "Overseas" : "Domestic"}
              </strong>
            </div>
            <div>
              <small>IPL Matches (Excel)</small>
              <strong>{typeof dossierPlayer.stats?.matches === "number" ? dossierPlayer.stats.matches : "—"}</strong>
            </div>
            <div>
              <small>Last LO Score</small>
              <strong>{typeof dossierPlayer.lastLoScore === "number" ? dossierPlayer.lastLoScore : "—"}</strong>
            </div>
            <div>
              <small>Prior Auction Benchmark</small>
              <strong>
                {dossierPlayer.lastAuctionPriceLakh
                  ? `${formatMoney(dossierPlayer.lastAuctionPriceLakh)} (${dossierPlayer.lastAuctionBidCount || 0} bids)`
                  : dossierPlayer.auctionStatus === "unsold"
                    ? "Unsold"
                    : "Fresh Pool"}
              </strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
