import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import type { TransferListing } from "../../../lib/types";
import { formatMoney } from "../../../lib/teams";

/** Presentation-only estimate; server trade validation remains authoritative. */
export function getCashTradeTeamMetrics(room: NonNullable<AuctionRoomController["room"]>, teamLookup: AuctionRoomController["teamLookup"], teamCode:string) {
    const t = teamLookup.get(teamCode);
    const lot =
      room.status === "active" && room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === teamCode
        ? room.currentAuction
        : null;
    const purse = t?.purseLakh ?? 0;
    const reserved = lot?.currentBidLakh ?? 0;
    const squadCount = t?.squad.length ?? 0;
    const osCount = t?.squad.filter((p) => p.isOverseas).length ?? 0;
    return {
      team: t,
      purse,
      reserved,
      available: purse - reserved,
      squadCount,
      maxSquadSize: t?.maxSquadSize ?? 25,
      osCount,
      maxOverseas: t?.maxOverseasPlayers ?? 8,
      hasLiveLot: Boolean(lot),
      liveLotOs: Boolean(lot?.player.isOverseas),
    };
  }
export type CashTradeTeamMetrics=ReturnType<typeof getCashTradeTeamMetrics>;

/** Evaluate the proposed final agreement against the currently visible squads and purse. */
export function getCashTradeEligibilityError(listing:TransferListing, isTradeWindow:boolean, getTeamMetrics:(teamCode:string)=>CashTradeTeamMetrics, buyerCode:string, priceLakh:number):string {
    if (!isTradeWindow) return "Trade window closed";
    const s = getTeamMetrics(listing.sellerTeamCode);
    const b = getTeamMetrics(buyerCode);
    if (!s.team || !b.team) return "Team unavailable";
    if (!s.team.squad.some((p) => p.playerId === listing.playerId)) return "Player already committed or moved";
    if (b.available < priceLakh) return `${buyerCode} has insufficient purse (${formatMoney(b.available)} available)`;
    if (b.squadCount + Number(b.hasLiveLot) >= b.maxSquadSize) return `${buyerCode} squad limit reached`;
    if (listing.isOverseas && b.osCount + Number(b.liveLotOs) >= b.maxOverseas) return `${buyerCode} overseas limit reached`;
    return "";
  }
