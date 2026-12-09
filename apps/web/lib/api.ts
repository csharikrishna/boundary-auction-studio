import type {
  AdminPlayerImagesResponse,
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

const ENV_API_URL = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");
const ENV_SOCKET_URL = (process.env.NEXT_PUBLIC_SOCKET_URL || "").replace(/\/$/, "");
const ENV_CDN_URL = (process.env.NEXT_PUBLIC_CDN_URL || "").replace(/\/$/, "");

function resolveLocalUrlWithPort(envUrl: string, fallbackUrl?: string): string {
  if (typeof window !== "undefined") {
    if (!envUrl) {
      return fallbackUrl || `${window.location.protocol}//${window.location.hostname}:4000`;
    }
    try {
      const parsed = new URL(envUrl);
      const isLocalHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
      if (!isLocalHost) return envUrl;
      const port = parsed.port || "4000";
      return `${window.location.protocol}//${window.location.hostname}:${port}`;
    } catch {
      return envUrl;
    }
  }
  return envUrl || fallbackUrl || "http://localhost:4000";
}

export function resolveApiUrl(): string {
  return resolveLocalUrlWithPort(ENV_API_URL);
}

export function resolveSocketUrl(): string {
  return resolveLocalUrlWithPort(ENV_SOCKET_URL, resolveApiUrl());
}

/** Optional Cloudflare Image Cache / CDN base URL (falls back to same-origin/API when unset). */
export function resolveCdnUrl(): string {
  return ENV_CDN_URL;
}

export const API_URL = resolveApiUrl();
export const SOCKET_URL = resolveSocketUrl();

/** Stock portrait served from web public / Cloudflare CDN assets when a player has no verified photo. */
export const STOCK_PLAYER_IMAGE_PATH = "/player-images/_stock/no-image-available.webp";

/** Resolves `/player-images/...` via Cloudflare CDN (if set) or the live API static mount across localhost & LAN. */
export function resolvePlayerImageSrc(url?: string | null): string {
  if (!url) return "";
  if (url === STOCK_PLAYER_IMAGE_PATH || url.startsWith("/player-images/_stock/")) {
    return ENV_CDN_URL ? `${ENV_CDN_URL}${url}` : url;
  }
  if (url.startsWith("/player-images/")) {
    return ENV_CDN_URL ? `${ENV_CDN_URL}${url}` : `${resolveApiUrl()}${url}`;
  }
  return url;
}

/** Returns the browser path for the generated "No Image Available" stock portrait. */
export function resolveStockPlayerImageSrc(): string {
  return ENV_CDN_URL ? `${ENV_CDN_URL}${STOCK_PLAYER_IMAGE_PATH}` : STOCK_PLAYER_IMAGE_PATH;
}

export class ApiError extends Error {
  status: number;
  requiresPasscode?: boolean;
  revoked?: boolean;
  code?: string;
  disbanded?: boolean;
  constructor(
    message: string,
    status: number,
    extra?: { requiresPasscode?: boolean; revoked?: boolean; code?: string; disbanded?: boolean },
  ) {
    super(message);
    this.status = status;
    this.requiresPasscode = extra?.requiresPasscode;
    this.revoked = extra?.revoked;
    this.code = extra?.code;
    this.disbanded = extra?.disbanded;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Private, tab-local conditional response cache. Never share credentials or data at the CDN.
const poolValidators = new Map<string, { etag: string; body: string; bytes: number }>();
const inFlightGets = new Map<string, Promise<unknown>>();
let poolValidatorBytes = 0;
const poolValidatorBudget = 2 * 1024 * 1024;
function removePoolValidator(key: string) {
  const previous = poolValidators.get(key);
  if (previous) poolValidatorBytes -= previous.bytes;
  poolValidators.delete(key);
}
function savePoolValidator(key: string, etag: string, body: string) {
  removePoolValidator(key);
  const bytes = 2 * (key.length + etag.length + body.length) + 128;
  if (bytes > poolValidatorBudget) return;
  while (poolValidators.size >= 48 || poolValidatorBytes + bytes > poolValidatorBudget) {
    const oldest = poolValidators.keys().next().value;
    if (oldest === undefined) break;
    removePoolValidator(oldest);
  }
  poolValidators.set(key, { etag, body, bytes });
  poolValidatorBytes += bytes;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  if (method === "GET" && typeof window !== "undefined" && !init?.signal) {
    const roomMatch = path.match(/^\/api\/rooms\/([^/?#]+)/i);
    const pid = roomMatch ? window.localStorage.getItem(`boundary-pid-${decodeURIComponent(roomMatch[1]).toUpperCase()}`) || "" : "";
    const access = roomMatch ? window.sessionStorage.getItem(`boundary-access-${decodeURIComponent(roomMatch[1]).toUpperCase()}`) || "" : "";
    const dedupKey = `${resolveApiUrl()}|${path}|${pid}|${access}`;
    const active = inFlightGets.get(dedupKey);
    if (active) return active as Promise<T>;
    const promise = executeRequest<T>(path, init).finally(() => {
      if (inFlightGets.get(dedupKey) === promise) inFlightGets.delete(dedupKey);
    });
    inFlightGets.set(dedupKey, promise);
    return promise;
  }
  return executeRequest<T>(path, init);
}

async function executeRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 3 : 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const roomMatch = path.match(/^\/api\/rooms\/([^/?#]+)/i);
      const pidHeaders: Record<string, string> = {};
      if (roomMatch && typeof window !== "undefined") {
        const roomKey = decodeURIComponent(roomMatch[1]).toUpperCase();
        const pid = window.localStorage.getItem(`boundary-pid-${roomKey}`);
        if (pid) pidHeaders["x-participant-id"] = pid;
        const access = window.sessionStorage.getItem(`boundary-access-${roomKey}`);
        if (access) pidHeaders["x-room-access"] = access;
      }
      const headers = new Headers({ "Content-Type": "application/json", ...pidHeaders });
      new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
      const isRoomRead = /^\/api\/rooms\/[^/?#]+$/i.test(path);
      const poolKey = method === "GET" && typeof window !== "undefined" && (isRoomRead || /^\/api\/rooms\/[^/?#]+\/pool(?:\?|$)/i.test(path))
        ? JSON.stringify([resolveApiUrl(), path, headers.get("x-participant-id"), headers.get("x-room-access")]) : "";
      const cached = poolKey ? poolValidators.get(poolKey) : undefined;
      if (cached) headers.set("If-None-Match", cached.etag);
      const response = await fetch(`${resolveApiUrl()}${path}`, {
        ...init,
        headers,
        cache: "no-store",
        signal: init?.signal ?? AbortSignal.timeout(10000),
      });
      if (response.status === 304 && cached) {
        const parsed = JSON.parse(cached.body);
        const serverNow = Number(response.headers.get("X-Room-Server-Now"));
        if (isRoomRead && Number.isFinite(serverNow) && serverNow > 0) parsed.serverNow = serverNow;
        return parsed as T;
      }
      if (!response.ok) {
        if (poolKey && (response.status === 401 || response.status === 403 || response.status === 404)) removePoolValidator(poolKey);
        if (method === "GET" && (response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxAttempts) {
          await sleep(450 * attempt);
          continue;
        }
        const body = await response.json().catch(() => ({}));
        throw new ApiError(body.error || `Request failed (${response.status})`, response.status, {
          requiresPasscode: Boolean(body.requiresPasscode),
          revoked: Boolean(body.revoked),
          code: typeof body.code === "string" ? body.code : undefined,
          disbanded: Boolean(body.disbanded) || response.status === 410,
        });
      }
      if (poolKey) {
        const body = await response.text();
        const parsed = JSON.parse(body) as T;
        const etag = response.headers.get("ETag");
        if (etag) savePoolValidator(poolKey, etag, body); else removePoolValidator(poolKey);
        return parsed;
      }
      return response.json() as Promise<T>;
    } catch (error) {
      lastError = error;
      const isNetworkRetry = method === "GET" && attempt < maxAttempts && error instanceof TypeError;
      if (!isNetworkRetry) throw error;
      await sleep(450 * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Network request failed.");
}

async function edgeRequest<T>(path: string): Promise<T> {
  if (ENV_CDN_URL && path.startsWith("/api/")) {
    try {
      const edgePath = path.replace(/^\/api/, "/edge-api");
      const response = await fetch(`${ENV_CDN_URL}${edgePath}`, {
        headers: { Accept: "application/json" },
      });
      if (response.ok) return (await response.json()) as T;
    } catch {
      /* Fall back to origin API when edge cache is unreachable. */
    }
  }
  return request<T>(path);
}

export type ArchiveResult = {roomId:string;completedAt:string|null;expiresAt:string|null;mode:string;startingPurseLakh:number;teams:Array<{code:string;name:string;color?:string;manager:string;purseLakh:number;spentLakh:number;maxSquadSize?:number;maxOverseasPlayers?:number;squad:Array<{id:string;name:string;role:string;country:string;overseas:boolean;priceLakh:number;imageUrl?:string|null}>;lineup:Array<{id:string;name:string;role:string;overseas?:boolean;imageUrl?:string|null}>;lineupStatus:string}>;rankings:Array<{rank:number;code:string;name:string;score:number;grade:string}>;trades:Array<{id?:string;kind?:"cash"|"swap";player:string;from:string;to:string;cashPayer?:string;cashRecipient?:string;priceLakh:number;at:string}>};
let pendingCreate: {body:string;key:string;expiresAt:number}|undefined;
export const api = {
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
    const key=id.toUpperCase(), headers:Record<string,string>={};
    const pid=localStorage.getItem("boundary-pid-"+key),access=sessionStorage.getItem("boundary-access-"+key);
    if(pid)headers["x-participant-id"]=pid;if(access)headers["x-room-access"]=access;
    const response=await fetch(resolveApiUrl()+`/api/rooms/${encodeURIComponent(key)}/archive/exports/${format}`,{headers,cache:"no-store",signal:AbortSignal.timeout(20000)});
    if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error||"Export failed.");}
    const url=URL.createObjectURL(await response.blob());const link=document.createElement("a");link.href=url;link.download=`Boundary-${key}.${format}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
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
    const state = await request<RoomState>(`/api/rooms/${encodeURIComponent(roomId)}/join`, { method: "POST", body: JSON.stringify({ managerName: payload.managerName, teamCode: payload.teamCode }) });
    if (state.participantCredential && typeof window !== "undefined") window.localStorage.setItem(`boundary-pid-${roomId.toUpperCase()}`, state.participantCredential);
    return state;
  },
  logoutSession: async (roomId: string) => {
    const code = roomId.trim().toUpperCase();
    const res = await request<{ ok: boolean; state: RoomState }>(`/api/rooms/${encodeURIComponent(code)}/sessions/logout`, { method: "POST" });
    if (typeof window !== "undefined") window.localStorage.removeItem(`boundary-pid-${code}`);
    return res;
  },
  revokeParticipantSession: (roomId: string, seatId: string) =>
    request<{ ok: boolean; state: RoomState }>(`/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(seatId)}/revoke`, { method: "POST" }),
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
