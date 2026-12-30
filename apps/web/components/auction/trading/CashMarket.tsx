"use client";
import { useState } from "react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import type { TransferListing } from "../../../lib/types";
import { ListingComposer } from "./ListingComposer";
import { CashListingCard } from "./CashListingCard";
import { listingNeedsUserAction } from "./useTradeContext";

export function CashMarket({
  ctrl,
  openListings,
}: {
  ctrl: AuctionRoomController;
  openListings: TransferListing[];
}) {
  const [filter, setFilter] = useState<"all" | "mine" | "action">("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(24);
  const code = ctrl.myTeam?.code;
  const needsAction = (l: TransferListing) => listingNeedsUserAction(l, code);
  const actionCount = openListings.filter(needsAction).length;

  const visible = openListings
    .filter(
      (l) =>
        (filter === "all" || (filter === "mine" && l.sellerTeamCode === code) || (filter === "action" && needsAction(l))) &&
        `${l.playerName} ${l.sellerTeamCode} ${l.role}`.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => Number(needsAction(b)) - Number(needsAction(a)) || b.updatedAt.localeCompare(a.updatedAt));

  return (
    <>
      <ListingComposer ctrl={ctrl} openListings={openListings} />
      {openListings.length > 0 && (
        <div className="trade-section-bar">
          <div className="trade-section-title">
            <h3>Market listings</h3>
            <small>
              {visible.length} of {openListings.length}
              {actionCount > 0 ? ` · ${actionCount} need your decision` : ""}
            </small>
          </div>
          <div className="trade-section-filters">
            <input
              type="search"
              aria-label="Search market listings"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(24);
              }}
              placeholder="Search player or team"
            />
            <select
              aria-label="Filter market listings"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as typeof filter);
                setLimit(24);
              }}
            >
              <option value="all">All listings</option>
              <option value="action" disabled={!code}>
                Needs your decision ({actionCount})
              </option>
              <option value="mine" disabled={!code}>
                My listings
              </option>
            </select>
          </div>
        </div>
      )}
      <div className="trade-listings-grid">
        {visible.length ? (
          visible.slice(0, limit).map((l) => <CashListingCard key={l.id} listing={l} ctrl={ctrl} openListings={openListings} />)
        ) : (
          <div className="arena-card feed-empty">
            {openListings.length ? "No listings match your filters." : "No players listed yet."}
          </div>
        )}
      </div>
      {visible.length > limit && (
        <button type="button" className="secondary-button" onClick={() => setLimit((n) => n + 24)}>
          Show more listings ({visible.length - limit})
        </button>
      )}
    </>
  );
}
