import { randomUUID } from "node:crypto";
import type { Server, Socket } from "socket.io";
import { verifyParticipantCredential, verifyRoomAccessToken, getParticipantTokenId } from "../infra/participantSession.js";
import type { AuctionEngine } from "../auction/engine.js";
import type { RoomCoordinator } from "../infra/roomCoordinator.js";
import type { CacheClient } from "../infra/redisCache.js";
import { audioDescription, CloudflareVoiceProvider, type MediaRef, type VoiceProvider } from "./provider.js";

type Person = { seat: string; name: string; team: string; host: boolean };
type Member = {
  socket: Socket; room: string; channel: string; raw: string; access: unknown; person: Person;
  generation: number; joinedAt: number; blocked: boolean; busy: boolean; published?: MediaRef; publicationId?: string; readyAt?: number; publishPendingUntil?: number; ice?: Awaited<ReturnType<VoiceProvider["ice"]>>;
  subscriptions: Map<string, MediaRef>; subscriptionPending: Map<string, number>; operations: number; windowAt: number;
};
type Invite = { from: string; to: string; expiresAt: number };
type Ack = (reply: Record<string, unknown>) => void;
const MAX_ROOM = 16, MAX_TOTAL = 48, SESSION_MS = 3 * 60 * 60 * 1000;
// Reserve a full session at admission, rather than counting active speakers optimistically.
// This is a conservative application guard, not a Cloudflare billing limit.
const monthKey = () => new Date().toISOString().slice(0,7);
const maxMonthlyJoins = Math.max(1, Math.min(400, Math.floor(Number(process.env.VOICE_MAX_MONTHLY_JOINS) || 300)));
const ROOM = /^[A-Z0-9-]{4,16}$/;
export function registerVoiceGateway(io: Server, deps: {
  engine: AuctionEngine; coordinator: RoomCoordinator; cache: CacheClient;
  restoreRoom: (id: string) => Promise<void>; provider?: VoiceProvider; enabled?: boolean; recordBytes?: (bytes: number) => void; recordProviderBytes?: (bytes: number) => void;
}) {
  const enabled = deps.enabled ?? (process.env.ENABLE_BOUNDARY_VOICE === "true" &&
    process.env.VOICE_SINGLE_INSTANCE === "true" && Boolean(process.env.CF_SFU_APP_ID && process.env.CF_SFU_APP_SECRET));
  const ns = io.of("/voice");
  const provider = deps.provider ?? new CloudflareVoiceProvider(process.env.CF_SFU_APP_ID || "", process.env.CF_SFU_APP_SECRET || "",
    process.env.CF_TURN_KEY_ID, process.env.CF_TURN_KEY_SECRET, fetch, deps.recordProviderBytes);
  const members = new Map<string, Member>(), invites = new Map<string, Invite>();
  const blockedSeats = new Map<string, number>(), mutedSeats = new Map<string, number>();
  const closing = new Set<MediaRef>();
  let admitting = 0, closed = false, providerFailures = 0, signalingBytes = 0;
  const testProvider = Boolean(deps.provider && deps.enabled);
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
  const seatKey = (room: string, seat: string) => room + ":" + seat;
  const roster = (m: Member) => [...members.values()].filter(p => p.room === m.room && p.channel === m.channel)
    .map(p => ({ id: p.socket.id, ...p.person, publishing: Boolean(p.published && p.readyAt), publicationId: p.readyAt ? p.publicationId || "" : "", blocked: p.blocked }));
  const emitRoster = (room: string) => {
    for (const p of members.values()) if (p.room === room) {
      const payload = { channel: p.channel, members: roster(p) };
      const bytes = Buffer.byteLength(JSON.stringify(payload)); signalingBytes += bytes; deps.recordBytes?.(bytes);
      p.socket.emit("voice:roster", payload);
    }
  };
  const close = async (ref: MediaRef): Promise<boolean> => {
    try { await provider.close(ref); closing.delete(ref); return true; }
    catch { providerFailures++; if (closing.size < 512) closing.add(ref); else closed = true; return false; }
  };
  const withdrawPublication = async (m: Member) => {
    const pub = m.published;
    m.published = undefined; m.publicationId = undefined; m.readyAt = undefined; m.publishPendingUntil = undefined;
    const refs: MediaRef[] = [];
    if (pub) {
      refs.push(pub);
      for (const p of members.values()) {
        const sub = p.subscriptions.get(m.socket.id);
        if (sub) { p.subscriptions.delete(m.socket.id); p.subscriptionPending.delete(m.socket.id); refs.push(sub); }
      }
    }
    emitRoster(m.room);
    return (await Promise.all(refs.map(close))).every(Boolean);
  };
  const withdraw = async (m: Member) => {
    const refs = [...m.subscriptions.values()]; m.subscriptions.clear(); m.subscriptionPending.clear();
    return (await Promise.all([withdrawPublication(m), ...refs.map(close)])).every(Boolean);
  };
  const remove = async (m: Member) => {
    if (!members.delete(m.socket.id)) return;
    m.generation++;
    for (const [id, invite] of invites) if (invite.from === m.socket.id || invite.to === m.socket.id) invites.delete(id);
    emitRoster(m.room);
    await withdraw(m);
    if (m.ice) await provider.revokeIce?.(m.ice).catch(() => { providerFailures++; });
  };
  async function identity(room: string, raw: string, access: unknown): Promise<Person> {
    if (!deps.engine.hasRoom(room)) await deps.restoreRoom(room);
    if (!deps.engine.hasRoom(room)) throw new Error("Room unavailable.");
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
      const quota = deps.cache.consumeSharedQuota?.bind(deps.cache) ?? (deps.provider && deps.enabled ? deps.cache.consumeRateLimit.bind(deps.cache) : undefined);
      if (!quota || !await quota("voice:monthly:" + monthKey(), maxMonthlyJoins, 32 * 86400000)) throw new Error("Voice allowance unavailable or exhausted.");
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
    const m: Member = { ...info, socket, channel: "room", generation: 0, joinedAt: Date.now(), blocked: (mutedSeats.get(seatKey(info.room, info.person.seat)) || 0) > Date.now(), busy: false, subscriptions: new Map(), subscriptionPending: new Map(), operations: 0, windowAt: Date.now() };
    members.set(socket.id, m);
    socket.on("disconnect", () => { void remove(m); });
    socket.on("voice:rpc", async (input: unknown, ack?: Ack) => {
      if (typeof ack !== "function") return;
      const send = ack;
      ack = reply => { const bytes = Buffer.byteLength(JSON.stringify(reply)); signalingBytes += bytes; deps.recordBytes?.(bytes); send(reply); };
      const body = input as Record<string, unknown> | null;
      if (!members.has(socket.id)) return;
      if (Date.now() - m.windowAt >= 60000) { m.windowAt = Date.now(); m.operations = 0; }
      if (++m.operations > 90 || closed || (!testProvider && leaseUntil <= Date.now())) { socket.disconnect(); return; }
      if (!body || typeof body.action !== "string" || m.busy) return ack({ ok: false, error: "Voice is busy." });
      m.busy = true;
      try {
        const latest = await identity(m.room, m.raw, m.access);
        if (latest.seat !== m.person.seat || latest.team !== m.person.team) { socket.disconnect(); throw new Error("Voice identity changed."); }
        m.person = latest;
        if (!members.has(socket.id)) throw new Error("Voice disconnected.");
        const generation = m.generation;
        const current = () => members.has(socket.id) && generation === m.generation && (testProvider || leaseUntil > Date.now());
        const target = typeof body.target === "string" ? members.get(body.target) : undefined;
        const sameRoom = target && target.room === m.room;
        const sameChannel = sameRoom && target.channel === m.channel;
        let result: Record<string, unknown> = {};
        switch (body.action) {
          case "init":
            if (!m.ice) {
              const ice = await provider.ice(Boolean(m.raw));
              if (!current()) { await provider.revokeIce?.(ice).catch(() => { providerFailures++; }); throw new Error("Voice disconnected."); }
              m.ice = ice;
            }
            result = { iceServers: m.ice, self: socket.id, channel: m.channel, members: roster(m) }; break;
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
          case "subscribe": {
            if (!target || !sameChannel || target === m || !target.published || !target.readyAt || m.subscriptions.has(target.socket.id)) throw new Error("Audio source unavailable.");
            const source = target.published;
            if (body.publicationId !== target.publicationId) throw new Error("Audio source changed.");
            const sub = await provider.subscribe(source);
            if (!current() || target.published !== source || target.channel !== m.channel) { await close(sub.ref); throw new Error("Audio source changed."); }
            m.subscriptions.set(target.socket.id, sub.ref); m.subscriptionPending.set(target.socket.id,Date.now()+30000); result = { description: sub.description, publicationId: target.publicationId }; break;
          }
          case "answer": {
            const ref = typeof body.target === "string" ? m.subscriptions.get(body.target) : undefined;
            if (!ref || !sameChannel || !m.subscriptionPending.has(String(body.target))) throw new Error("Audio subscription unavailable.");
            await provider.answer(ref, audioDescription(body.description, "answer")); m.subscriptionPending.delete(String(body.target)); break;
          }
          case "unsubscribe": {
            const id = String(body.target || ""), ref = m.subscriptions.get(id);
            m.subscriptions.delete(id); m.subscriptionPending.delete(id); if (ref && !await close(ref)) { socket.disconnect(); throw new Error("Subscription closure unconfirmed."); } break;
          }
          case "channel": {
            if (!["room", "team"].includes(String(body.channel))) throw new Error("Invalid channel.");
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
            if (!other || other.room !== m.room || !m.person.seat || other.busy) throw new Error("Manager unavailable.");
            other.busy = true;
            try {
              m.generation++; other.generation++;
              const stopped = await Promise.all([withdraw(m), withdraw(other)]);
              if (!stopped.every(Boolean)) { m.socket.disconnect(); other.socket.disconnect(); throw new Error("Previous media closure unconfirmed."); }
              if (!members.has(m.socket.id) || !members.has(other.socket.id)) throw new Error("Manager disconnected.");
              m.channel = other.channel = "private:" + randomUUID();
              m.socket.emit("voice:channel", m.channel); other.socket.emit("voice:channel", other.channel); emitRoster(m.room);
            } finally { other.busy = false; }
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
      } catch { ack({ ok: false, error: "Voice action failed. Check your connection or permissions." }); }
      finally { m.busy = false; }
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
          if ((m.publishPendingUntil && m.publishPendingUntil <= now) || [...m.subscriptionPending.values()].some(deadline=>deadline<=now)) throw new Error("Incomplete media negotiation expired.");
          const next = await identity(m.room, m.raw, m.access);
          if (next.team !== m.person.team || next.seat !== m.person.seat) throw new Error("Voice identity changed.");
          m.person = next;
        } catch { m.socket.disconnect(); }
      }
      await Promise.all([...closing].slice(0, 8).map(close));
    } finally { sweeping = false; }
  }, 15000).unref() : undefined;
  return { enabled, stats: () => ({ members: members.size, pendingCleanup: closing.size, providerFailures, signalingBytes, maxMonthlyJoins }),
    async close() {
      closed = true; if (timer) clearInterval(timer); if (leaseTimer) clearInterval(leaseTimer); off();
      const all = [...members.values()]; await Promise.all(all.map(remove));
      for (const m of all) m.socket.disconnect();
      // Do not release the singleton early; an in-flight provider request could
      // still be cleaning up. The bounded Redis lease expires automatically.
    } };
}
