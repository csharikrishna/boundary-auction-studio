import type {
  AdminPlayerImagesResponse,
  AuctionResult,
  LeaderboardEntry,
  CustomTeamConfig,
  DashboardSummary,
  OpenRoomSummary,
  Player,
  PlayerImageCollection,
  PlayerImageStatus,
  PlayerUpsertPayload,
  Purchase,
  RoomPoolResponse,
  RoomState,
  TeamSummary,
} from "./types";

import { resolveApiUrl } from "./apiUrls";
import { request, edgeRequest, requestDeadline, ApiError } from "./apiTransport";
import { clearPendingCredential, confirmPendingCredential, forgetResumeRoom, readPendingCredential, stagePendingCredential, withSeatEnrollment } from "./roomRecovery";

// Keep the existing public import surface stable for application callers.
export { resolveApiUrl, resolveSocketUrl, resolveCdnUrl, API_URL, SOCKET_URL, STOCK_PLAYER_IMAGE_PATH, resolvePlayerImageSrc, resolveStockPlayerImageSrc } from "./apiUrls";
export { ApiError } from "./apiTransport";

export type ArchiveSale = {id:string;name:string;role:string;currentTeam:string;originalTeam:string|null;auctionPriceLakh:number|null;basePriceLakh:number|null;bidCount:number|null;catalogueIndex:number|null;saleSequence:number|null};
export type ArchiveAnalytics = {soldCount:number|null;unsoldCount:number|null;remainingCount:number|null;totalBids:number|null;knownSales:number;missingSales:number;knownAuctionSpendLakh:number;sales:ArchiveSale[];teams:Array<{code:string;name:string;knownAuctionSpendLakh:number;knownAuctionBuys:number;netSpentLakh:number;remainingLakh:number;adjustedBudgetLakh:number;tradeNetLakh:number;budgetUsedPct:number|null;bids:number|null;squadSize:number}>;roles?:Array<{role:string;count:number;spendLakh:number}>;highlights:{highest:ArchiveSale[];bargains:ArchiveSale[];lowestMarkup:number|null;contested?:ArchiveSale[];maxSaleBids?:number;highestSpend?:number;topSpenders?:string[];mostActive:string[];maxBids:number;mostTrades:string[];maxTrades:number};cashTrades:number;swaps:number};
export type ArchiveResult = {canExport?:boolean;analytics?:ArchiveAnalytics;roomId:string;completedAt:string|null;expiresAt:string|null;mode:string;startingPurseLakh:number;result?:AuctionResult;teams:Array<{code:string;name:string;color?:string;manager:string;purseLakh:number;spentLakh:number;maxSquadSize?:number;maxOverseasPlayers?:number;squad:Array<{id:string;name:string;role:string;country:string;overseas:boolean;priceLakh:number;imageUrl?:string|null}>;lineup:Array<{id:string;name:string;role:string;overseas?:boolean;imageUrl?:string|null}>;lineupStatus:string}>;rankings:Array<{rank:number;code:string;name:string;score:number;grade:string;manager?:string;playersCount?:number;verifiedPlayers?:number;breakdown?:LeaderboardEntry["breakdown"];scoringLineup?:Array<{id:string;name:string;role:string;overseas:boolean}>;strengths?:string[];gaps?:string[]}>;trades:Array<{id?:string;kind?:"cash"|"swap";player:string;from:string;to:string;cashPayer?:string;cashRecipient?:string;priceLakh:number;at:string}>};
/** The complete package uses exactly the same authorized export endpoints. */
export async function fetchArchiveFile(id:string,format:"pdf"|"xlsx"):Promise<Blob>{
  const key=id.toUpperCase(),headers:Record<string,string>={};
  const pid=localStorage.getItem("boundary-pid-"+key),access=sessionStorage.getItem("boundary-access-"+key);
  if(pid)headers["x-participant-id"]=pid;if(access)headers["x-room-access"]=access;
  const deadline=requestDeadline(20000);
  try{
    const response=await fetch(resolveApiUrl()+`/api/rooms/${encodeURIComponent(key)}/archive/exports/${format}`,{headers,cache:"no-store",redirect:"error",signal:deadline.signal});
    if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error||"Export failed.");}
    const blob=await response.blob();
    if(blob.size>10*1024*1024)throw new Error("Export exceeds size limit.");
    return blob;
  }finally{deadline.dispose();}
}
let pendingCreate: {body:string;key:string;expiresAt:number}|undefined;
type RecoveredSession = { participantCredential: string; state: RoomState };
function confirmedMember(state: RoomState, code: string): boolean {
  const seat = state.viewerSeatId;
  return state.roomId === code && Boolean(seat && (state.status === "complete" ||
    (state.participants?.some(p => p.id === seat) && state.teams.some(t => t.ownerParticipantId === seat))));
}
async function recoverPreparedSession(code: string): Promise<RecoveredSession | null> {
  if (typeof window === "undefined") return null;
  const storage = window.localStorage;
  const pending = readPendingCredential(storage, code);
  if (!pending) return null;
  try {
    const state = await request<RoomState>(`/api/rooms/${encodeURIComponent(code)}`, {
      method: "GET", cache: "no-store", headers: { "x-participant-id": pending.credential },
    });
    if (!confirmedMember(state, code)) return null;
    return confirmPendingCredential(storage, code, pending.credential, true)
      ? { participantCredential: pending.credential, state } : null;
  } catch (error) {
    // An unclaimed candidate does not unlock a private room. Do not infer ownership.
    if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) return null;
    throw error;
  }
}
async function prepareSeatCredential(code: string): Promise<string | undefined> {
  if (typeof window === "undefined") return undefined;
  const storage = window.localStorage;
  const previous = storage.getItem("boundary-pid-" + code) || "";
  const pending = readPendingCredential(storage, code);
  if (pending) {
    if (pending.previous !== previous && previous) throw new Error("Previous seat recovery is unresolved. Reopen the room.");
    return pending.credential;
  }
  const prepared = await request<{participantCredential:string}>(`/api/rooms/${encodeURIComponent(code)}/sessions/prepare`, { method: "POST" });
  // Must succeed before the mutation. If storage is blocked, no seat is changed.
  return stagePendingCredential(storage, code, prepared.participantCredential, previous).credential;
}
function saveConfirmedCredential(code: string, prepared: string | undefined, actual: string | undefined) {
  if (!actual || typeof window === "undefined") return;
  const storage = window.localStorage;
  if (prepared === actual) {
    if (!confirmPendingCredential(storage, code, actual, true)) throw new Error("Session changed in another tab. Reopen the room.");
  } else {
    // The server may reuse an existing still-valid credential. Never replace a newer tab identity.
    const pending = prepared ? readPendingCredential(storage, code) : null;
    const current = storage.getItem("boundary-pid-" + code) || "";
    if (current && current !== actual && pending && current !== pending.previous) throw new Error("Session changed in another tab.");
    storage.setItem("boundary-pid-" + code, actual);
    if (prepared) clearPendingCredential(storage, code, prepared);
  }
}
export const api = {
  recoverSession: (roomId: string) => {
    const code = roomId.trim().toUpperCase();
    return withSeatEnrollment(code, () => recoverPreparedSession(code));
  },
  openRooms: () => request<{ rooms: OpenRoomSummary[] }>("/api/open-rooms"),
  autoJoinOpenRoom: async (managerName: string, roomId?: string) => {
    const existingPid =
      roomId && typeof window !== "undefined"
        ? window.localStorage.getItem(`boundary-pid-${roomId.trim().toUpperCase()}`) || undefined
        : undefined;
    const state = await request<RoomState>("/api/open-rooms/autojoin", {
      method: "POST",
      body: JSON.stringify({ managerName, roomId, participantId: existingPid }),
    });
    if (state.participantCredential && typeof window !== "undefined") {
      window.localStorage.setItem(`boundary-pid-${state.roomId}`, state.participantCredential);
      window.localStorage.setItem("boundary-manager-name", managerName);
    }
    return state;
  },
  archive: (id:string)=>request<ArchiveResult>(`/api/rooms/${encodeURIComponent(id)}/archive`),
  saveLineup: (id:string,code:string,playerIds:string[])=>request<RoomState>(`/api/rooms/${encodeURIComponent(id)}/teams/${encodeURIComponent(code)}/playing-xi`,{method:"PUT",body:JSON.stringify({playerIds})}),
  exportArchive: async(id:string,format:"pdf"|"xlsx")=>{
    const blob=await fetchArchiveFile(id,format);
    const url=URL.createObjectURL(blob);
    try {
      const link=document.createElement("a");link.href=url;link.download=`Boundary-${id.toUpperCase()}.${format}`;
      document.body.appendChild(link);try{link.click();}finally{link.remove();}
    }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
  },
  health: () => request<{ ok: boolean; service: string; status: string }>("/health"),
  summary: () => edgeRequest<DashboardSummary>("/api/dashboard"),
  playerImageStatus: () => edgeRequest<PlayerImageStatus>("/api/player-images/status"),
  adminPlayerImages: (query = "", filter = "with-images", limit = 12, offset = 0, adminKey = "", role = "all") => {
    const path = `/api/admin/player-images?q=${encodeURIComponent(query)}&filter=${encodeURIComponent(filter)}&role=${encodeURIComponent(role)}&limit=${limit}&offset=${offset}`;
    return request<AdminPlayerImagesResponse>(path, adminKey ? { headers: { "x-admin-key": adminKey } } : undefined);
  },
  createPlayer: (payload: PlayerUpsertPayload, adminKey = "") =>
    request<{ player: Player; record: PlayerImageCollection; totals: PlayerImageStatus["totals"] }>(
      "/api/admin/players",
      {
        method: "POST",
        body: JSON.stringify(payload),
        headers: adminKey ? { "x-admin-key": adminKey } : undefined,
      },
    ),
  updatePlayer: (playerId: string, payload: PlayerUpsertPayload, adminKey = "") =>
    request<{ player: Player; record: PlayerImageCollection; totals: PlayerImageStatus["totals"] }>(
      `/api/admin/players/${encodeURIComponent(playerId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
        headers: adminKey ? { "x-admin-key": adminKey } : undefined,
      },
    ),
  reviewPlayerImage: (playerId: string, action: "set-primary" | "approve" | "reject", rank: number, adminKey = "") =>
    request<{ record: PlayerImageCollection; totals: PlayerImageStatus["totals"] }>(
      `/api/admin/player-images/${encodeURIComponent(playerId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ action, rank }),
        headers: adminKey ? { "x-admin-key": adminKey } : undefined,
      },
    ),
  uploadPlayerImage: async (playerId: string, file: File, adminKey = "") => {
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(`${resolveApiUrl()}/api/admin/player-images/${encodeURIComponent(playerId)}/upload`, {
      method: "POST",
      body: form,
      headers: adminKey ? { "x-admin-key": adminKey } : undefined,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Upload failed (${response.status})`);
    }
    return response.json() as Promise<{ record: PlayerImageCollection; totals: PlayerImageStatus["totals"] }>;
  },
  addPlayerImageUrl: (playerId: string, url: string, title = "", adminKey = "") =>
    request<{ record: PlayerImageCollection; totals: PlayerImageStatus["totals"] }>(
      `/api/admin/player-images/${encodeURIComponent(playerId)}/url`,
      {
        method: "POST",
        body: JSON.stringify({ url, title }),
        headers: adminKey ? { "x-admin-key": adminKey } : undefined,
      },
    ),
  teams: () => edgeRequest<TeamSummary[]>("/api/teams"),
  players: (query = "", limit = 30, offset = 0) => edgeRequest<{ total: number; items: Player[] }>(`/api/players?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}`),
  purchases: () => edgeRequest<Purchase[]>("/api/purchases?limit=12"),
  room: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}`),
  roomPool: (
    roomId: string,
    params: { status?: string; category?: string; q?: string; sortBy?: string; limit?: number; offset?: number;set?:string;origin?:string;capped?:string;ids?:string[] } = {},
  ) =>
    request<RoomPoolResponse>(
      `/api/rooms/${encodeURIComponent(roomId)}/pool?status=${encodeURIComponent(params.status || "pending")}&category=${encodeURIComponent(params.category || "all")}&q=${encodeURIComponent(params.q || "")}&sortBy=${encodeURIComponent(params.sortBy || "order")}&limit=${Math.min(24, params.limit || 24)}&offset=${Math.max(0, params.offset || 0)}&set=${encodeURIComponent(params.set??"")}&origin=${encodeURIComponent(params.origin??"all")}&capped=${encodeURIComponent(params.capped??"all")}${params.ids!==undefined?`&ids=${encodeURIComponent(params.ids.join(","))}`:""}`,
    ),
  createRoom: async (payload: {
    creator?: {managerName:string;teamCode:string};
    roomId?: string;
    bidTimerSeconds: number;
    startingPurseLakh: number;
    bidIncrementLakh: number;
    maxSquadSize: number;
    maxOverseasPlayers: number;
    auctionMode: "mega" | "mini" | "quick";
    bidIncrementMode: "fixed" | "ipl";
    autoAdvanceSeconds: number;
    aiBotsEnabled: boolean;
    aiDifficulty?: "beginner" | "pro" | "elite";
    isPrivate?: boolean;
    isOpenMatchmaking?: boolean;
    isTestRoom?: boolean;
    roomPasscode?: string;
    webhookUrl?: string;
    extraTeams?: CustomTeamConfig[];
  }) => {
    const body=JSON.stringify(payload);
    if(!pendingCreate||pendingCreate.body!==body||pendingCreate.expiresAt<=Date.now()){
      const key=typeof crypto!=="undefined"&&typeof crypto.randomUUID==="function"?crypto.randomUUID():`${Date.now()}-${Math.random().toString(36).slice(2,10)}`;
      pendingCreate={body,key,expiresAt:Date.now()+55000};
    }
    const attempt=pendingCreate;
    const state=await request<RoomState>("/api/rooms",{method:"POST",headers:{"x-idempotency-key":attempt.key},body});
    if(pendingCreate===attempt)pendingCreate=undefined;
    if (typeof window !== "undefined") {
      if (state.participantCredential) window.localStorage.setItem("boundary-pid-" + state.roomId, state.participantCredential);
      if (state.roomAccessToken) window.sessionStorage.setItem("boundary-access-" + state.roomId, state.roomAccessToken);
    }
    return state;
  },
  unlockRoom: async (roomId: string, passcode: string) => {
    const code = roomId.trim().toUpperCase();
    const res = await request<{ ok: boolean; roomAccessToken?: string }>(`/api/rooms/${encodeURIComponent(code)}/unlock`, {
      method: "POST",
      body: JSON.stringify({ passcode }),
    });
    if (res.roomAccessToken && typeof window !== "undefined") {
      window.sessionStorage.setItem(`boundary-access-${code}`, res.roomAccessToken);
    }
    return res;
  },
  addExpansionTeam: (roomId: string, payload: CustomTeamConfig) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/teams`, { method: "POST", body: JSON.stringify(payload) }),
  joinRoom: async (roomId: string, payload: { participantId: string; managerName: string; teamCode: string }) => {
    const code = roomId.trim().toUpperCase();
    return withSeatEnrollment(code, async () => {
      const recovered = await recoverPreparedSession(code);
      if (recovered) return { ...recovered.state, participantCredential: recovered.participantCredential };
      const prepared = await prepareSeatCredential(code);
      const state = await request<RoomState>(`/api/rooms/${encodeURIComponent(code)}/join`, { method: "POST", body: JSON.stringify({ managerName: payload.managerName, teamCode: payload.teamCode, preparedCredential: prepared }) });
      saveConfirmedCredential(code, prepared, state.participantCredential);
      return state;
    });
  },
  rotateSession: async (roomId: string) => {
    const code = roomId.trim().toUpperCase();
    return withSeatEnrollment(code, async () => {
      const recovered = await recoverPreparedSession(code);
      if (recovered) return { ok: true, ...recovered };
      const prepared = await prepareSeatCredential(code);
      const res = await request<{ ok: boolean; participantCredential: string; state: RoomState }>(`/api/rooms/${encodeURIComponent(code)}/sessions/rotate`, { method: "POST", body: JSON.stringify({ preparedCredential: prepared }) });
      saveConfirmedCredential(code, prepared, res.participantCredential);
      return res;
    });
  },
  logoutSession: async (roomId: string) => {
    const code = roomId.trim().toUpperCase();
    return withSeatEnrollment(code, async () => {
      await recoverPreparedSession(code);
      const res = await request<{ ok: boolean; state: RoomState }>(`/api/rooms/${encodeURIComponent(code)}/sessions/logout`, { method: "POST" });
      if (typeof window !== "undefined") { window.localStorage.removeItem(`boundary-pid-${code}`); clearPendingCredential(window.localStorage, code); forgetResumeRoom(window.localStorage, code); }
      return res;
    });
  },
  revokeParticipantSession: (roomId: string, seatId: string, onlyAway = false) =>
    request<{ ok: boolean; state: RoomState }>(`/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(seatId)}/revoke`, { method: "POST", body: JSON.stringify({ onlyAway }) }),
  voteKickParticipant: (roomId: string, seatId: string) =>
    request<{ ok: boolean; kicked: boolean; voteCount: number; requiredVotes: number; state: RoomState }>(
      `/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(seatId)}/vote-kick`,
      { method: "POST" },
    ),
  postChat: (roomId: string, payload: { participantId: string; message: string }) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/chat`, { method: "POST", body: JSON.stringify(payload) }),
  start: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/start`, { method: "POST" }),
  pause: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/pause`, { method: "POST" }),
  resume: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/resume`, { method: "POST" }),
  endAuction: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/end`, { method: "POST" }),
  updateSettings: (roomId: string, payload: { bidTimerSeconds: number; participantId?: string }) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/settings`, { method: "PATCH", body: JSON.stringify(payload) }),
  bid: (roomId: string, teamCode: string, playerId: string, amountLakh: number) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/bid`, { method: "POST", body: JSON.stringify({ teamCode, playerId, amountLakh }) }),
  next: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/next`, { method: "POST" }),
  skip: (roomId: string) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/skip`, { method: "POST" }),
  listTradePlayer: (
    roomId: string,
    payload: { sellerTeamCode: string; playerId: string; askingPriceLakh: number; allowNegotiation?: boolean; note?: string; participantId?: string },
  ) => request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/transfers`, { method: "POST", body: JSON.stringify(payload) }),
  updateTradePrice: (
    roomId: string,
    listingId: string,
    payload: { sellerTeamCode: string; askingPriceLakh: number; expectedRevision:string; allowNegotiation?: boolean; note?: string; participantId?: string },
  ) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/transfers/${encodeURIComponent(listingId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  cancelTradeListing: (
    roomId: string,
    listingId: string,
    payload: { sellerTeamCode: string; participantId?: string;expectedRevision:string },
  ) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/transfers/${encodeURIComponent(listingId)}`, {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),
  buyTradeListing: (
    roomId: string,
    listingId: string,
    payload: { buyerTeamCode: string; participantId?: string; expectedPriceLakh?:number; expectedRevision?:string },
  ) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/transfers/${encodeURIComponent(listingId)}/buy`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  submitTradeOffer: (
    roomId: string,
    listingId: string,
    payload: { buyerTeamCode: string; offerPriceLakh: number; expectedRevision:string; expectedOfferRevision?:string; note?: string; participantId?: string },
  ) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/transfers/${encodeURIComponent(listingId)}/offer`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  respondTradeOffer: (
    roomId: string,
    listingId: string,
    offerId: string,
    payload: {
      actorTeamCode: string;
      action: "accept" | "counter" | "reject" | "withdraw" | "accept_counter" | "confirm" | "cancel_agreement";
      expectedPriceLakh?:number;expectedRevision?:string;
      counterPriceLakh?: number;
      participantId?: string;
    },
  ) =>
    request<RoomState>(
      `/api/rooms/${encodeURIComponent(roomId)}/transfers/${encodeURIComponent(listingId)}/offers/${encodeURIComponent(offerId)}/respond`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  proposeSwap: (
    roomId: string,
    payload: {
      fromTeamCode: string;
      fromPlayerId: string;
      toTeamCode: string;
      toPlayerId: string;
      cashDeltaLakh?: number;
      reviewedTerms?:boolean;
      note?: string;
      participantId?: string;
    },
  ) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/swaps`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  respondSwap: (
    roomId: string,
    swapId: string,
    payload: {
      actorTeamCode: string;
      action: "accept" | "reject" | "cancel";
      expectedRevision?: string;
      participantId?: string;
    },
  ) =>
    request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/swaps/${encodeURIComponent(swapId)}/respond`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
