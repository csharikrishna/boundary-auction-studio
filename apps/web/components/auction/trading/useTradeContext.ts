import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import type { TransferListing } from "../../../lib/types";

export function useTradeContext(ctrl: AuctionRoomController, openListings: TransferListing[] = []) {
  const { room, myTeam } = ctrl;
  const liveReservation =
    room?.status === "active" &&
    room.currentAuction?.status === "active" &&
    room.currentAuction.highestTeamCode === myTeam?.code
      ? room.currentAuction
      : null;

  const isTradeWindow = room?.status === "active" || room?.status === "ready";
  const availablePurse = (myTeam?.purseLakh ?? 0) - (liveReservation?.currentBidLakh ?? 0);
  const myOverseas =
    (myTeam?.squad.filter((p) => p.isOverseas).length ?? 0) + Number(!!liveReservation?.player.isOverseas);
  const mySquadCount = (myTeam?.squad.length ?? 0) + (liveReservation ? 1 : 0);
  const committedPlayerIds = new Set(
    openListings.filter((l) => Boolean(l.agreement)).map((l) => l.playerId),
  );

  return {
    isTradeWindow,
    liveReservation,
    availablePurse,
    myOverseas,
    mySquadCount,
    committedPlayerIds,
  };
}

export function listingNeedsUserAction(listing: TransferListing, myTeamCode?: string): boolean {
  if (!myTeamCode) return false;
  if (listing.agreement) {
    return (
      (listing.sellerTeamCode === myTeamCode && !listing.agreement.sellerConfirmed) ||
      (listing.agreement.buyerTeamCode === myTeamCode && !listing.agreement.buyerConfirmed)
    );
  }
  return (
    (listing.sellerTeamCode === myTeamCode && listing.offers.some((o) => o.status === "pending")) ||
    listing.offers.some((o) => o.buyerTeamCode === myTeamCode && o.status === "countered")
  );
}
