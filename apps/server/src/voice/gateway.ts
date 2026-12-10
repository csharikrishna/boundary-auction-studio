import { randomUUID } from "node:crypto";
import type { Server, Socket } from "socket.io";
import { verifyParticipantCredential, verifyRoomAccessToken, getParticipantTokenId } from "../infra/participantSession.js";
import type { RoomCoordinator } from "../infra/roomCoordinator.js";
import type { CacheClient } from "../infra/redisCache.js";
import { audioDescription, CloudflareVoiceProvider, RemoteBatchFailure, type IceServer, type MediaRef, type Description, type VoiceProvider } from "./provider.js";

import { MeshRegistry, FREE_STUN } from "./mesh.js";

export type VoicePerson = { seat: string; name: string; team: string; host: boolean };
export interface VoiceIdentityProvider {
  hasRoom(roomId: string): boolean;
  getVoiceIdentity(roomId: string, rawParticipantId: string): { privateRoom: boolean; person: VoicePerson } | null;
}
type Person = VoicePerson;
type Member = {
  socket: Socket; room: string; channel: string; raw: string; access: unknown; person: Person;
  generation: number; joinedAt: number; blocked: boolean; busy: boolean; published?: MediaRef; publicationId?: string; readyAt?: number; publishPendingUntil?: number; ice?: Awaited<ReturnType<VoiceProvider["ice"]>>;
  subscriptions: Map<string, MediaRef>; subscriptionPublications: Map<string, string>;
  receiveSession?: string; receivePending?: { id: string; deadline: number }; receiveAllocated: number;
  meshMic: boolean; meshListeners: Set<string>;
  operationDone?: Promise<void>; operations: number; candidateOperations: number; windowAt: number;
};
type Invite = { from: string; to: string; expiresAt: number };
type Ack = (reply: Record<string, unknown>) => void;
const MAX_ROOM = 16, MAX_TOTAL = 48, SESSION_MS = 3 * 60 * 60 * 1000;
// Reserve a full session at admission, rather than counting active speakers optimistically.
// This is a conservative application guard, not a Cloudflare billing limit.
const monthKey = () => new Date().toISOString().slice(0,7);
const maxMonthlyJoins = Math.max(1, Math.min(400, Math.floor(Number(process.env.VOICE_MAX_MONTHLY_JOINS) || 300)));
const ROOM = /^[A-Z0-9-]{4,16}$/;
function parseConfiguredIceServers(): IceServer[] | null {
  const raw = process.env.VOICE_ICE_SERVERS;
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 8) return null;
    const valid: IceServer[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const urls = Array.isArray(entry.urls)
        ? entry.urls.filter((u: unknown): u is string => typeof u === "string" && u.length > 0 && u.length <= 512)
        : typeof entry.urls === "string" && entry.urls.length > 0 && entry.urls.length <= 512
          ? entry.urls
          : null;
      if (!urls || (Array.isArray(urls) && urls.length === 0)) continue;
      const server: IceServer = { urls };
      if (typeof entry.username === "string" && entry.username.length <= 256) server.username = entry.username;
      if (typeof entry.credential === "string" && entry.credential.length <= 256) server.credential = entry.credential;
      valid.push(server);
    }
    return valid.length ? valid : null;
  } catch {
    return null;
  }
}
function stunOnlyServers(servers: IceServer[]): IceServer[] {
  const stun: IceServer[] = [];
  for (const s of servers) {
    const list = Array.isArray(s.urls) ? s.urls : [s.urls];
    const filtered = list.filter((u) => /^stuns?:/i.test(u));
    if (filtered.length) stun.push({ urls: Array.isArray(s.urls) ? filtered : filtered[0] });
  }
  return stun.length ? stun : FREE_STUN;
}
export function registerVoiceGateway(io: Server, deps: {
  engine: VoiceIdentityProvider; coordinator: Pick<RoomCoordinator, "isTokenRevoked" | "onTokenRevoked">; cache: CacheClient;
  restoreRoom: (id: string) => Promise<void>; provider?: VoiceProvider; iceServers?: IceServer[]; enabled?: boolean; mode?: "p2p"|"sfu"; recordBytes?: (bytes: number) => void; recordProviderBytes?: (bytes: number) => void;
}) {
  const mode = deps.mode ?? (process.env.VOICE_MODE === "sfu" || deps.provider ? "sfu" : "p2p");
  const enabled = deps.enabled ?? (process.env.ENABLE_BOUNDARY_VOICE === "true" &&
    process.env.VOICE_SINGLE_INSTANCE === "true" && (mode === "p2p" || Boolean(process.env.CF_SFU_APP_ID && process.env.CF_SFU_APP_SECRET)));
  const ns = io.of("/voice");
  const provider = deps.provider ?? new CloudflareVoiceProvider(process.env.CF_SFU_APP_ID || "", process.env.CF_SFU_APP_SECRET || "",
    process.env.CF_TURN_KEY_ID, process.env.CF_TURN_KEY_SECRET, fetch, deps.recordProviderBytes);
  const members = new Map<string, Member>(), invites = new Map<string, Invite>();
  const blockedSeats = new Map<string, number>(), mutedSeats = new Map<string, number>();
  const closing = new Map<string, MediaRef>();
  const refKey = (ref: MediaRef) => ref.sessionId + ":" + ref.mid;
  let admitting = 0, closed = false, providerFailures = 0, signalingBytes = 0;
  const localMemoryVoice = Boolean(
    enabled &&
    deps.cache.mode === "memory" &&
    process.env.NODE_ENV !== "production" &&
    !process.env.REDIS_URL?.trim()
  );
  const testProvider = Boolean(((deps.provider || deps.mode === "p2p") && deps.enabled && deps.cache.mode !== "redis") || localMemoryVoice);
  const leaseKey = "boundary:voice:singleton:v1", leaseOwner = randomUUID();
  let leaseUntil = 0, leaseRenewal: Promise<boolean> | undefined;
  function ensureLease(force = false): Promise<boolean> {
    if (testProvider) return Promise.resolve(true);
    if (closed || deps.cache.mode !== "redis" || !deps.cache.isConnected()) return Promise.resolve(false);
    if (!force && leaseUntil > Date.now()+5000) return Promise.resolve(true);
    if (leaseRenewal) return leaseRenewal;
    const started = Date.now();
    leaseRenewal = deps.cache.acquireOrRenewLease(leaseKey, leaseOwner, 30000).then(ok=>{
      leaseUntil = ok ? started+25000 : 0; return ok && leaseUntil>Date.now();
    }).catch(()=>{leaseUntil=0;return false;}).finally(()=>{leaseRenewal=undefined;});
    return leaseRenewal;
  }
  const leaseTimer = enabled && !testProvider ? setInterval(async ()=>{
    if (!members.size && !admitting) return;
    if (!await ensureLease(true)) for (const m of members.values()) m.socket.disconnect();
  }, 5000).unref() : undefined;
  const mesh = new MeshRegistry((id,event,payload)=>{
    const target=members.get(id); if(!target)return;
    const bytes=Buffer.byteLength(JSON.stringify(payload)); signalingBytes+=bytes; deps.recordBytes?.(bytes);
    target.socket.emit(event,payload);
  });
  const reconcileMesh=(room:string)=>{
    if(mode!=="p2p")return;
    mesh.reconcile(room,[...members.values()].map(m=>({id:m.socket.id,room:m.room,channel:m.channel,seat:m.person.seat,blocked:m.blocked,mic:m.meshMic,listeners:m.meshListeners})));
  };
  const seatKey = (room: string, seat: string) => room + ":" + seat;
  const roster = (m: Member) => [...members.values()].filter(p => p.room === m.room && p.channel === m.channel)
    .map(p => ({ id: p.socket.id, ...p.person, publishing: Boolean(mode==="p2p" ? p.meshMic : p.published && p.readyAt), publicationId: mode==="p2p" ? (p.meshMic ? p.socket.id : "") : p.readyAt ? p.publicationId || "" : "", blocked: p.blocked }));
  // One projection/serialization per channel, and no unchanged roster fan-out.
  const lastRoster = new Map<string,string>();
  const emitRoster = (room: string) => {
    const groups = new Map<string,Member[]>();
    for (const p of members.values()) if (p.room === room) {
      const group = groups.get(p.channel) ?? []; group.push(p); groups.set(p.channel,group);
    }
    for (const [channel,group] of groups) {
      const payload = { channel, members: group.map(p => ({id:p.socket.id,...p.person,publishing:Boolean(mode==="p2p" ? p.meshMic : p.published && p.readyAt),publicationId:mode==="p2p" ? (p.meshMic ? p.socket.id : "") : p.readyAt ? p.publicationId || "" : "",blocked:p.blocked})) };
      const raw = JSON.stringify(payload), key = room+":"+channel;
      if (lastRoster.get(key) === raw) continue;
      lastRoster.set(key,raw);
      const bytes = Buffer.byteLength(raw)*group.length; signalingBytes += bytes; deps.recordBytes?.(bytes);
      for (const p of group) p.socket.emit("voice:roster",payload);
    }
    for (const key of lastRoster.keys()) if (key.startsWith(room+":") && !groups.has(key.slice(room.length+1))) lastRoster.delete(key);
    reconcileMesh(room);
  };
  const close = async (ref: MediaRef): Promise<boolean> => {
    try { await provider.close(ref); closing.delete(refKey(ref)); return true; }
    catch { providerFailures++; const k = refKey(ref); if (closing.has(k) || closing.size < 512) closing.set(k, ref); else closed = true; return false; }
  };
  const withdrawPublication = async (m: Member) => {
    m.meshMic=false;
    const pub = m.published;
    m.published = undefined; m.publicationId = undefined; m.readyAt = undefined; m.publishPendingUntil = undefined;
    // Closing the source stops forwarding to every listener. Their receiving
    // session owners reconcile obsolete tracks; never mutate another live SDP session.
    emitRoster(m.room);
    if (!pub) return true;
    const stopped = await close(pub);
    if (!stopped) {
      // Receivers must not remain connected to an unconfirmed publication.
      for (const receiver of members.values()) if (receiver.subscriptions.has(m.socket.id)) receiver.socket.disconnect();
    }
    return stopped;
  };
  const closeBatch = async (refs: MediaRef[]): Promise<boolean> => {
    if (!refs.length) return true;
    try { await provider.closeRemote(refs); for (const ref of refs) closing.delete(refKey(ref)); return true; }
    catch {
      providerFailures++;
      for (const ref of refs) { const k = refKey(ref); if (closing.has(k) || closing.size < 512) closing.set(k, ref); else closed = true; }
      return false;
    }
  };
  const withdrawReceiver = async (m: Member) => {
    const refs = [...m.subscriptions.values()];
    m.subscriptions.clear(); m.subscriptionPublications.clear();
    m.receiveSession = undefined; m.receivePending = undefined; m.receiveAllocated = 0;
    return closeBatch(refs);
  };
  const withdraw = async (m: Member) => {
    m.meshListeners.clear();
    return (await Promise.all([withdrawPublication(m), withdrawReceiver(m)])).every(Boolean);
  };
  const remove = async (m: Member) => {
    if (!members.delete(m.socket.id)) return;
    m.generation++;
    for (const [id, invite] of invites) if (invite.from === m.socket.id || invite.to === m.socket.id) invites.delete(id);
    emitRoster(m.room);
    await m.operationDone;
    await withdraw(m);
    if (m.ice) await provider.revokeIce?.(m.ice).catch(() => { providerFailures++; });
  };
  async function identity(room: string, raw: string, access: unknown): Promise<Person> {
    if (!deps.engine.hasRoom(room)) await deps.restoreRoom(room);
    if (!deps.engine.hasRoom(room)) throw new Error("Room unavailable.");
    if (raw && !verifyParticipantCredential(room, raw)) throw new Error("Voice session expired.");
    if (raw && await deps.coordinator.isTokenRevoked(raw)) throw new Error("Voice session revoked.");
    const identity = deps.engine.getVoiceIdentity(room, raw);
    if (!identity) throw new Error("Room or manager seat unavailable.");
    if (!raw && identity.privateRoom && !verifyRoomAccessToken(room, access)) throw new Error("Room access required.");
    return identity.person;
  }
  ns.use(async (socket, next) => {
    if (!enabled || closed) return next(new Error("Voice is unavailable."));
    if (admitting + members.size >= MAX_TOTAL || closing.size >= 32) return next(new Error("Voice capacity reached."));
    admitting++;
    try {
      if (!await ensureLease()) throw new Error("Voice coordination unavailable.");
      const room = String(socket.handshake.auth?.roomId || "").toUpperCase();
      if (!ROOM.test(room)) throw new Error("Invalid room.");
      const address = socket.handshake.address;
      if (!await deps.cache.consumeRateLimit("voice:join:" + address, 30, 60000)) throw new Error("Voice join rate limited.");
      const supplied = socket.handshake.auth?.participantId;
      const raw = verifyParticipantCredential(room, supplied);
      if (supplied && !raw) throw new Error("Invalid manager session.");
      const access = socket.handshake.auth?.roomAccessToken;
      const person = await identity(room, raw, access);
      if (person.seat && (blockedSeats.get(seatKey(room, person.seat)) || 0) > Date.now()) throw new Error("Voice access removed.");
      if (mode === "sfu") {
        const quota = deps.cache.consumeSharedQuota?.bind(deps.cache) ?? (deps.provider && deps.enabled ? deps.cache.consumeRateLimit.bind(deps.cache) : undefined);
        if (!quota || !await quota("voice:monthly:" + monthKey(), maxMonthlyJoins, 32 * 86400000)) throw new Error("Voice allowance unavailable or exhausted.");
      }
      socket.data.voiceIdentity = { room, raw, access, person };
      next();
    } catch { next(new Error("Voice access unavailable.")); }
    finally { admitting--; }
  });
  ns.on("connection", socket => {
    const info = socket.data.voiceIdentity as Pick<Member,"room"|"raw"|"access"|"person">;
    if (closed || members.size >= MAX_TOTAL || [...members.values()].filter(p => p.room === info.room).length >= MAX_ROOM) {
      socket.emit("voice:error", "Voice capacity reached."); socket.disconnect(); return;
    }
    if (info.person.seat && [...members.values()].some(p => p.room === info.room && p.person.seat === info.person.seat)) {
      socket.emit("voice:error", "Voice is already connected in another tab."); socket.disconnect(); return;
    }
    const m: Member = { ...info, socket, channel: "room", generation: 0, joinedAt: Date.now(), blocked: (mutedSeats.get(seatKey(info.room, info.person.seat)) || 0) > Date.now(), busy: false, subscriptions: new Map(), subscriptionPublications: new Map(), receiveAllocated: 0, meshMic:false, meshListeners:new Set(), operations: 0, candidateOperations: 0, windowAt: Date.now() };
    members.set(socket.id, m);
    socket.on("disconnect", () => { void remove(m); });
    socket.on("voice:rpc", async (input: unknown, ack?: Ack) => {
      if (typeof ack !== "function") return;
      const send = ack;
      ack = reply => { const bytes = Buffer.byteLength(JSON.stringify(reply)); signalingBytes += bytes; deps.recordBytes?.(bytes); send(reply); };
      const body = input as Record<string, unknown> | null;
      if (!members.has(socket.id)) return;
      if (Date.now() - m.windowAt >= 60000) { m.windowAt = Date.now(); m.operations = 0; m.candidateOperations = 0; }
      const isCandidateSignal = body?.action === "mesh-signal" && body.candidate !== undefined && body.description === undefined;
      const overLimit = isCandidateSignal ? ++m.candidateOperations > 240 : ++m.operations > 90;
      if (overLimit || closed || (!testProvider && leaseUntil <= Date.now())) { socket.disconnect(); return; }
      if (!body || typeof body.action !== "string" || m.busy) return ack({ ok: false, error: "Voice is busy." });
      m.busy = true;
      let finish!: () => void;
      m.operationDone = new Promise<void>(resolve => { finish = resolve; });
      try {
        const latest = await identity(m.room, m.raw, m.access);
        if (latest.seat !== m.person.seat || latest.team !== m.person.team) { socket.disconnect(); throw new Error("Voice identity changed."); }
        m.person = latest;
        if (!members.has(socket.id)) throw new Error("Voice disconnected.");
        if (m.receivePending && !["receive-answer","receive-reset","unpublish"].includes(body.action)) throw new Error("Receiver negotiation pending.");
        const generation = m.generation;
        const current = () => members.has(socket.id) && generation === m.generation && (testProvider || leaseUntil > Date.now());
        const target = typeof body.target === "string" ? members.get(body.target) : undefined;
        const sameRoom = target && target.room === m.room;
        const sameChannel = sameRoom && target.channel === m.channel;
        let result: Record<string, unknown> = {};
        if (mode === "p2p" && ["publish","publish-ready","receive-update","receive-answer","receive-reset"].includes(body.action)) throw new Error("SFU unavailable in direct mode.");
        if (mode !== "p2p" && body.action.startsWith("mesh-")) throw new Error("Direct voice unavailable.");
        switch (body.action) {
          case "mesh-state": {
            if (body.channel!==m.channel || typeof body.mic!=="boolean" || !Array.isArray(body.listen) || body.listen.length>MAX_ROOM-1) throw Error("Invalid voice state.");
            if(body.mic&&(!m.person.seat||m.blocked))throw Error("Microphone not permitted.");
            const listen = new Set<string>();
            for(const id of body.listen){
              if(typeof id!=="string"||id===socket.id)throw Error("Invalid listener.");
              const peer=members.get(id);if(peer&&peer.room===m.room&&peer.channel===m.channel)listen.add(id);
            }
            if(!current())throw Error("Voice channel changed.");
            m.meshMic=body.mic;m.meshListeners=listen;emitRoster(m.room);break;
          }
          case "mesh-signal": {
            if (!sameChannel || !target || !current() || typeof body.id !== "string") throw Error("Peer unavailable.");
            const gen = typeof body.generation === "number" && Number.isInteger(body.generation) ? body.generation : undefined;
            if (body.description !== undefined) {
              mesh.signal(socket.id, target.socket.id, body.id, body.description, gen, m.channel);
            } else if (body.candidate !== undefined) {
              mesh.signalCandidate(socket.id, target.socket.id, body.id, body.candidate, gen, m.channel);
            } else {
              throw Error("Invalid voice signal payload.");
            }
            break;
          }
          case "mesh-retry": {
            if (!sameChannel || !target || !current() || typeof body.id !== "string") throw Error("Peer unavailable.");
            const gen = typeof body.generation === "number" && Number.isInteger(body.generation) ? body.generation : undefined;
            const retry = mesh.renew(socket.id, target.socket.id, body.id, gen, m.channel);
            if (retry.renewed) reconcileMesh(m.room);
            result = retry;
            break;
          }
          case "mesh-connected": {
            if (!sameChannel || !target || !current() || typeof body.id !== "string") throw Error("Peer unavailable.");
            const gen = typeof body.generation === "number" && Number.isInteger(body.generation) ? body.generation : undefined;
            mesh.confirmConnected(socket.id, target.socket.id, body.id, gen, m.channel);
            break;
          }
          case "init": {
            if (!m.ice) {
              let ice: IceServer[];
              if (mode === "p2p") {
                if (!m.raw) {
                  ice = stunOnlyServers(deps.iceServers ?? parseConfiguredIceServers() ?? FREE_STUN);
                } else if (deps.iceServers) {
                  ice = deps.iceServers;
                } else if (process.env.CF_TURN_KEY_ID && process.env.CF_TURN_KEY_SECRET) {
                  ice = await provider.ice(true);
                } else {
                  ice = parseConfiguredIceServers() ?? FREE_STUN;
                }
              } else {
                ice = await provider.ice(Boolean(m.raw));
              }
              if (!current()) { await provider.revokeIce?.(ice).catch(() => { providerFailures++; }); throw new Error("Voice disconnected."); }
              m.ice = ice;
            }
            result = { mode, iceServers: m.ice, self: socket.id, channel: m.channel, members: roster(m) }; break;
          }
          case "publish": {
            if (!m.person.seat || m.blocked || m.published || typeof body.mid !== "string" || !/^\d{1,3}$/.test(body.mid)) throw new Error("Microphone is not permitted.");
            const pub = await provider.publish(audioDescription(body.description, "offer"), body.mid);
            if (!current() || m.blocked) { await close(pub.ref); throw new Error("Voice channel changed."); }
            m.published = pub.ref; m.publicationId = randomUUID(); m.readyAt = undefined; m.publishPendingUntil = Date.now()+30000;
            result = { description: pub.description, publicationId: m.publicationId }; break;
          }
          case "publish-ready": {
            if (!m.published || m.blocked || body.publicationId !== m.publicationId) throw new Error("Publication unavailable.");
            m.readyAt ??= Date.now(); m.publishPendingUntil = undefined; emitRoster(m.room); break;
          }
          case "unpublish": {
            if (!await withdrawPublication(m)) { socket.disconnect(); throw new Error("Publication closure unconfirmed."); }
            break;
          }
          case "receive-update": {
            if (m.receivePending || !Array.isArray(body.desired) || body.desired.length > MAX_ROOM-1) throw new Error("Receiver negotiation pending or invalid.");
            const desired = new Map<string, { publicationId: string; source: MediaRef; person: Member }>();
            for (const item of body.desired) {
              if (!item || typeof item.target !== "string" || typeof item.publicationId !== "string" || desired.has(item.target)) throw new Error("Invalid subscription.");
              const p = members.get(item.target);
              if (!p || p === m || p.room !== m.room || p.channel !== m.channel || !p.published || !p.readyAt || p.publicationId !== item.publicationId) throw new Error("Audio source changed.");
              desired.set(item.target,{publicationId:item.publicationId,source:p.published,person:p});
            }
            const additions = [...desired].filter(([id,d])=>m.subscriptionPublications.get(id)!==d.publicationId);
            // Forced closure can leave inactive SDP sections. Rotate before
            // accumulating excessive SDP and browser transceivers.
            if (m.receiveAllocated + additions.length > 28) { result = { resetRequired: true }; break; }
            const removals = [...m.subscriptions].filter(([id])=>desired.get(id)?.publicationId!==m.subscriptionPublications.get(id));
            try {
              if (!await closeBatch(removals.map(([,ref])=>ref))) throw new Error("Receiver closure unconfirmed.");
              for (const [id] of removals) { m.subscriptions.delete(id); m.subscriptionPublications.delete(id); }
              if (!current()) throw new Error("Voice channel changed.");
              let description: Description | null = null;
              if (additions.length) {
                const batch = await provider.addRemote(m.receiveSession ?? null, additions.map(([,d])=>d.source));
                m.receiveSession = batch.sessionId;
                for (const entry of batch.tracks) {
                  const found = additions.find(([,d])=>d.source.sessionId===entry.source.sessionId && d.source.trackName===entry.source.trackName);
                  if (!found) throw new Error("Unexpected remote allocation.");
                  const [id,d] = found;
                  m.subscriptions.set(id,entry.ref); m.subscriptionPublications.set(id,d.publicationId);
                }
                m.receiveAllocated += batch.tracks.length;
                if (!current() || additions.some(([,d])=>d.person.published!==d.source || d.person.channel!==m.channel || !members.has(d.person.socket.id))) throw new Error("Audio source changed.");
                description = batch.description;
                if (description) m.receivePending = { id: randomUUID(), deadline: Date.now()+30000 };
              }
              result = { description, negotiationId: m.receivePending?.id, tracks: [...m.subscriptions].map(([id,ref])=>({target:id,mid:ref.mid,publicationId:m.subscriptionPublications.get(id)})) };
            } catch (error) {
              if (error instanceof RemoteBatchFailure) for (const ref of error.unresolved) { const k = refKey(ref); if (closing.has(k) || closing.size < 512) closing.set(k, ref); else closed = true; }
              await withdrawReceiver(m);
              socket.disconnect(); // Never repeat an ambiguous SDP mutation.
              throw error;
            }
            break;
          }
          case "receive-answer": {
            const pending = m.receivePending;
            const ref = m.subscriptions.values().next().value as MediaRef | undefined;
            if (!pending || pending.id !== body.negotiationId || !m.receiveSession || !ref || pending.deadline <= Date.now()) throw new Error("Receiver negotiation unavailable.");
            try {
              await provider.answer(ref,audioDescription(body.description,"answer",32));
              if (!current()) throw new Error("Voice channel changed.");
              m.receivePending = undefined;
            } catch (error) { await withdrawReceiver(m); socket.disconnect(); throw error; }
            break;
          }
          case "receive-reset": {
            if (!await withdrawReceiver(m)) { socket.disconnect(); throw new Error("Receiver closure unconfirmed."); }
            break;
          }
          case "channel": {
            if (m.receivePending || !["room", "team"].includes(String(body.channel))) throw new Error("Invalid channel.");
            if (body.channel === "team" && !m.person.team) throw new Error("Claim a team first.");
            const nextChannel = body.channel === "room" ? "room" : "team:" + m.person.team;
            if (nextChannel === m.channel) break;
            m.generation++; if (!await withdraw(m)) { socket.disconnect(); throw new Error("Previous media closure unconfirmed."); }
            if (!members.has(socket.id)) throw new Error("Voice disconnected.");
            m.channel = nextChannel;
            socket.emit("voice:channel", m.channel); emitRoster(m.room); break;
          }
          case "invite": {
            if (!m.person.seat || !sameRoom || !target?.person.seat || target === m || invites.size >= 100) throw new Error("Manager unavailable.");
            for (const [id, invite] of invites) if (invite.from === socket.id && invite.to === target.socket.id) invites.delete(id);
            const id = randomUUID(); invites.set(id, { from: socket.id, to: target.socket.id, expiresAt: Date.now() + 30000 });
            target.socket.emit("voice:invite", { id, name: m.person.name, team: m.person.team }); break;
          }
          case "decline": {
            const id = String(body.id || ""), invite = invites.get(id);
            if (invite?.to === socket.id) { invites.delete(id); members.get(invite.from)?.socket.emit("voice:notice", "Private call declined."); }
            break;
          }
          case "accept": {
            const id = String(body.id || ""), invite = invites.get(id);
            if (!invite || invite.to !== socket.id || invite.expiresAt < Date.now()) throw new Error("Invitation expired.");
            invites.delete(id); const other = members.get(invite.from);
            if (!other || other.room !== m.room || !m.person.seat || other.busy || m.receivePending || other.receivePending) throw new Error("Manager unavailable.");
            other.busy = true;
            let finishOther!: () => void;
            other.operationDone = new Promise<void>(resolve => { finishOther = resolve; });
            try {
              m.generation++; other.generation++;
              const stopped = await Promise.all([withdraw(m), withdraw(other)]);
              if (!stopped.every(Boolean)) { m.socket.disconnect(); other.socket.disconnect(); throw new Error("Previous media closure unconfirmed."); }
              if (!members.has(m.socket.id) || !members.has(other.socket.id)) throw new Error("Manager disconnected.");
              m.channel = other.channel = "private:" + randomUUID();
              m.socket.emit("voice:channel", m.channel); other.socket.emit("voice:channel", other.channel); emitRoster(m.room);
            } finally { other.busy = false; finishOther(); other.operationDone = undefined; }
            break;
          }
          case "moderate": {
            if (!m.person.host || !sameRoom || !target || target === m || !target.person.seat) throw new Error("Host permission required.");
            if (body.mode === "mute") {
              if (mutedSeats.size >= 512 && !mutedSeats.has(seatKey(m.room, target.person.seat))) throw new Error("Moderation capacity reached.");
              mutedSeats.set(seatKey(m.room, target.person.seat), Date.now() + SESSION_MS);
              target.blocked = true; target.generation++;
              target.socket.emit("voice:muted"); if (!await withdrawPublication(target)) { target.socket.disconnect(); throw new Error("Moderation closure unconfirmed."); }
            } else if (body.mode === "allow") { mutedSeats.delete(seatKey(m.room, target.person.seat)); target.blocked = false; emitRoster(m.room); }
            else if (body.mode === "kick") {
              if (blockedSeats.size >= 512) throw new Error("Moderation capacity reached.");
              blockedSeats.set(seatKey(m.room, target.person.seat), Date.now() + SESSION_MS);
              target.socket.emit("voice:error", "Removed from voice by host."); target.socket.disconnect();
            } else throw new Error("Invalid moderation command.");
            break;
          }
          default: throw new Error("Unknown voice operation.");
        }
        ack({ ok: true, ...result });
      } catch {
        ack({ ok: false, error: "Voice action failed. Check your connection or permissions." });
        if (m.raw && !verifyParticipantCredential(m.room, m.raw)) socket.disconnect();
      }
      finally { m.busy = false; finish(); m.operationDone = undefined; }
    });
    emitRoster(m.room);
  });
  const off = deps.coordinator.onTokenRevoked((id) => {
    for (const m of members.values()) if (m.raw && getParticipantTokenId(m.raw) === id) m.socket.disconnect();
  });
  let sweeping = false;
  const timer = enabled ? setInterval(async () => {
    if (sweeping) return; sweeping = true;
    try {
      const now = Date.now();
      for (const [id, invite] of invites) if (invite.expiresAt < now) invites.delete(id);
      for (const [id, expiry] of blockedSeats) if (expiry < now) blockedSeats.delete(id);
      for (const [id, expiry] of mutedSeats) if (expiry < now) mutedSeats.delete(id);
      for (const m of members.values()) {
        try {
          if (now - m.joinedAt >= SESSION_MS) throw new Error("Voice session expired.");
          if ((m.publishPendingUntil && m.publishPendingUntil <= now) || (m.receivePending && m.receivePending.deadline<=now)) throw new Error("Incomplete media negotiation expired.");
          const next = await identity(m.room, m.raw, m.access);
          if (next.team !== m.person.team || next.seat !== m.person.seat) throw new Error("Voice identity changed.");
          m.person = next;
        } catch { m.socket.disconnect(); }
      }
      const activeSessions = new Set([...members.values()].flatMap(m=>[m.receiveSession,m.published?.sessionId]).filter(Boolean));
      const retryGroups = new Map<string,MediaRef[]>();
      for (const ref of closing.values()) {
        if (activeSessions.has(ref.sessionId)) continue;
        const group = retryGroups.get(ref.sessionId) ?? [];
        group.push(ref); retryGroups.set(ref.sessionId,group);
      }
      await Promise.all([...retryGroups.values()].slice(0, 4).map(closeBatch));
    } finally { sweeping = false; }
  }, 15000).unref() : undefined;
  return { enabled, stats: () => ({ mode, meshPairs:mesh.size, members: members.size, pendingCleanup: closing.size, providerFailures, signalingBytes, maxMonthlyJoins }),
    async close() {
      closed = true; if (timer) clearInterval(timer); if (leaseTimer) clearInterval(leaseTimer); off();
      const all = [...members.values()]; await Promise.all(all.map(remove));
      for (const m of all) m.socket.disconnect();
      // Do not release the singleton early; an in-flight provider request could
      // still be cleaning up. The bounded Redis lease expires automatically.
    } };
}
