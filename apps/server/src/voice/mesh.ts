import { randomUUID } from "node:crypto";
import { audioDescription } from "./provider.js";

export type MeshMember = {
  id: string;
  room: string;
  channel: string;
  seat: string;
  blocked: boolean;
  mic: boolean;
  listeners: Set<string>;
};

export type MeshGrant = {
  id: string;
  peer: string;
  initiator: boolean;
  send: boolean;
  receive: boolean;
  generation: number;
};

export type IceCandidatePayload = {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
} | null;

type Edge = {
  id: string;
  room: string;
  channel: string;
  a: string;
  b: string;
  ab: boolean;
  ba: boolean;
  generation: number;
  phase: 0 | 1 | 2;
  created: number;
  retries: number;
  nextRetryAt: number;
  pendingCandidatesA: IceCandidatePayload[];
  pendingCandidatesB: IceCandidatePayload[];
};

export const FREE_STUN = [{ urls: "stun:stun.cloudflare.com:3478" }];

const NEGOTIATION_TIMEOUT_MS = 30_000;
const MAX_BUFFERED_CANDIDATES = 64;
const MAX_RETRIES = 5;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const JITTER_RATIO = 0.25;

function validateIceCandidate(raw: unknown): IceCandidatePayload {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid ICE candidate.");
  }
  const v = raw as Record<string, unknown>;
  if (typeof v.candidate !== "string" || v.candidate.length > 2048) {
    throw new Error("Invalid ICE candidate.");
  }
  const out: NonNullable<IceCandidatePayload> = { candidate: v.candidate };
  if (v.sdpMid !== undefined) {
    if (v.sdpMid !== null && (typeof v.sdpMid !== "string" || v.sdpMid.length > 64)) {
      throw new Error("Invalid ICE candidate sdpMid.");
    }
    out.sdpMid = v.sdpMid;
  }
  if (v.sdpMLineIndex !== undefined) {
    if (
      v.sdpMLineIndex !== null &&
      (typeof v.sdpMLineIndex !== "number" || !Number.isInteger(v.sdpMLineIndex) || v.sdpMLineIndex < 0 || v.sdpMLineIndex > 16)
    ) {
      throw new Error("Invalid ICE candidate sdpMLineIndex.");
    }
    out.sdpMLineIndex = v.sdpMLineIndex;
  }
  if (v.usernameFragment !== undefined) {
    if (v.usernameFragment !== null && (typeof v.usernameFragment !== "string" || v.usernameFragment.length > 128)) {
      throw new Error("Invalid ICE candidate usernameFragment.");
    }
    out.usernameFragment = v.usernameFragment;
  }
  return out;
}

export class MeshRegistry {
  private edges = new Map<string, Edge>();
  private last = new Map<string, string>();
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    private emit: (id: string, event: string, payload: unknown) => void,
    opts: { now?: () => number; random?: () => number } = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.random = opts.random ?? (() => Math.random());
  }

  reconcile(room: string, members: MeshMember[]) {
    const group = members
      .filter((m) => m.room === room)
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const allIds = new Set(members.map((m) => m.id));
    const next = new Map<string, Edge>();

    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (a.channel !== b.channel) continue;
        // Edge identity & capabilities depend only on authorized peer relationship, never transient mic/speaker/deafen state.
        const ab = Boolean(a.seat && !a.blocked);
        const ba = Boolean(b.seat && !b.blocked);
        if (!ab && !ba) continue;

        const key = `${a.id}:${b.id}`;
        const old = this.edges.get(key);
        if (old && old.room === room && old.channel === a.channel && old.ab === ab && old.ba === ba) {
          next.set(key, old);
        } else {
          next.set(key, {
            id: randomUUID(),
            room,
            channel: a.channel,
            a: a.id,
            b: b.id,
            ab,
            ba,
            generation: 1,
            phase: 0,
            created: this.now(),
            retries: 0,
            nextRetryAt: 0,
            pendingCandidatesA: [],
            pendingCandidatesB: [],
          });
        }
      }
    }

    for (const [key, e] of this.edges) {
      if ((e.room === room && !next.has(key)) || !allIds.has(e.a) || !allIds.has(e.b)) {
        this.edges.delete(key);
      }
    }
    for (const [key, e] of next) {
      this.edges.set(key, e);
    }

    for (const m of group) {
      const grants: MeshGrant[] = [];
      for (const e of next.values()) {
        if (e.a === m.id) {
          grants.push({ id: e.id, peer: e.b, initiator: true, send: e.ab, receive: e.ba, generation: e.generation });
        } else if (e.b === m.id) {
          grants.push({ id: e.id, peer: e.a, initiator: false, send: e.ba, receive: e.ab, generation: e.generation });
        }
      }
      grants.sort((x, y) => (x.peer < y.peer ? -1 : x.peer > y.peer ? 1 : 0));
      const payload = { channel: m.channel, grants };
      const raw = JSON.stringify(payload);
      if (this.last.get(m.id) !== raw) {
        this.last.set(m.id, raw);
        this.emit(m.id, "voice:mesh-plan", payload);
      }
    }

    for (const id of this.last.keys()) {
      if (!allIds.has(id)) this.last.delete(id);
    }
  }

  private getValidatedEdge(from: string, target: string, id: string, generation?: number, channel?: string): Edge {
    const key = from < target ? `${from}:${target}` : `${target}:${from}`;
    const edge = this.edges.get(key);
    if (!edge || edge.id !== id) throw new Error("Peer negotiation expired.");
    if (generation !== undefined && edge.generation !== generation) throw new Error("Stale peer generation.");
    if (channel !== undefined && edge.channel !== channel) throw new Error("Cross-channel signaling rejected.");
    if (edge.phase < 2 && this.now() - edge.created > NEGOTIATION_TIMEOUT_MS) {
      throw new Error("Peer negotiation expired.");
    }
    return edge;
  }

  signal(from: string, target: string, id: string, value: unknown, generation?: number, channel?: string): void {
    const edge = this.getValidatedEdge(from, target, id, generation, channel);
    const initiator = edge.a === from;
    const type = initiator ? "offer" : "answer";
    if (edge.phase !== (initiator ? 0 : 1)) throw new Error("Invalid negotiation order.");
    const description = audioDescription(value, type);
    const lines = description.sdp.split(/\r?\n/);
    const directions = lines.filter((l) => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(l));
    const send = initiator ? edge.ab : edge.ba;
    const receive = initiator ? edge.ba : edge.ab;
    const expected = "a=" + (send ? (receive ? "sendrecv" : "sendonly") : "recvonly");
    if (directions.length !== 1 || directions[0] !== expected) {
      throw new Error("Peer media direction not authorized.");
    }
    edge.phase = initiator ? 1 : 2;
    this.emit(target, "voice:mesh-signal", { peer: from, id, generation: edge.generation, description });

    const pending = initiator ? edge.pendingCandidatesA : edge.pendingCandidatesB;
    if (pending.length) {
      const flushed = pending.splice(0, pending.length);
      for (const candidate of flushed) {
        this.emit(target, "voice:mesh-signal", { peer: from, id, generation: edge.generation, candidate });
      }
    }
  }

  signalCandidate(from: string, target: string, id: string, rawCandidate: unknown, generation?: number, channel?: string): void {
    const edge = this.getValidatedEdge(from, target, id, generation, channel);
    const candidate = validateIceCandidate(rawCandidate);
    const initiator = edge.a === from;
    const sdpRelayed = initiator ? edge.phase >= 1 : edge.phase === 2;
    if (!sdpRelayed) {
      const buffer = initiator ? edge.pendingCandidatesA : edge.pendingCandidatesB;
      if (buffer.length >= MAX_BUFFERED_CANDIDATES) {
        throw new Error("Too many buffered ICE candidates.");
      }
      buffer.push(candidate);
      return;
    }
    this.emit(target, "voice:mesh-signal", { peer: from, id, generation: edge.generation, candidate });
  }

  renew(
    from: string,
    target: string,
    id: string,
    generation?: number,
    channel?: string,
  ): { renewed: boolean; retryAfterMs?: number; edgeId?: string; generation?: number } {
    const key = from < target ? `${from}:${target}` : `${target}:${from}`;
    const edge = this.edges.get(key);
    if (!edge || edge.id !== id) return { renewed: false };
    if (generation !== undefined && edge.generation !== generation) return { renewed: false };
    if (channel !== undefined && edge.channel !== channel) return { renewed: false };

    const now = this.now();
    if (edge.retries >= MAX_RETRIES) return { renewed: false };
    if (now < edge.nextRetryAt) {
      return { renewed: false, retryAfterMs: edge.nextRetryAt - now };
    }

    const exp = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * Math.pow(2, edge.retries));
    const delay = exp + Math.floor(exp * JITTER_RATIO * this.random());
    edge.retries++;
    edge.generation++;
    edge.id = randomUUID();
    edge.phase = 0;
    edge.created = now;
    edge.nextRetryAt = now + delay;
    edge.pendingCandidatesA = [];
    edge.pendingCandidatesB = [];

    return { renewed: true, retryAfterMs: delay, edgeId: edge.id, generation: edge.generation };
  }

  confirmConnected(from: string, target: string, id: string, generation?: number, channel?: string): boolean {
    const edge = this.getValidatedEdge(from, target, id, generation, channel);
    edge.retries = 0;
    edge.nextRetryAt = 0;
    return true;
  }

  get size() {
    return this.edges.size;
  }
}
