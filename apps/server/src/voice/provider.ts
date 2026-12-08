export type Description = { type: "offer" | "answer"; sdp: string };
export type MediaRef = { sessionId: string; mid: string; trackName: string };
export type RemoteTrack = { source: MediaRef; ref: MediaRef };
export type RemoteBatch = { sessionId: string; tracks: RemoteTrack[]; description: Description | null };
export class RemoteBatchFailure extends Error {
  constructor(readonly unresolved: MediaRef[]) { super("Remote session outcome uncertain."); }
}
export type IceServer = { urls: string | string[]; username?: string; credential?: string };
export interface VoiceProvider {
  ice(allowRelay: boolean): Promise<IceServer[]>;
  publish(offer: Description, mid: string): Promise<{ ref: MediaRef; description: Description }>;
  addRemote(sessionId: string | null, sources: MediaRef[]): Promise<RemoteBatch>;
  closeRemote(refs: MediaRef[]): Promise<void>;
  answer(ref: MediaRef, description: Description): Promise<void>;
  close(ref: MediaRef): Promise<void>;
  revokeIce?(servers: IceServer[]): Promise<void>;
}
export function audioDescription(value: unknown, type: Description["type"], maxAudio = 1): Description {
  const v = value as Partial<Description> | null;
  if (!v || v.type !== type || typeof v.sdp !== "string" || v.sdp.length > (maxAudio === 1 ? 16000 : 30000) || !v.sdp.startsWith("v=0")) throw new Error("Invalid audio description.");
  const media = v.sdp.split(/\r?\n/).filter(line => line.startsWith("m="));
  if (media.length < 1 || media.length > maxAudio || media.some(line => !line.startsWith("m=audio ")) || /\b(?:TCP|UDP)\/DTLS\/SCTP\b/.test(v.sdp)) throw new Error("Invalid audio-only media sections.");
  return { type, sdp: v.sdp };
}
export class CloudflareVoiceProvider implements VoiceProvider {
  constructor(private readonly appId: string, private readonly secret: string,
    private readonly turnId = "", private readonly turnSecret = "", private readonly transport: typeof fetch = fetch, private readonly recordBytes: (bytes: number) => void = () => undefined) {}
  private async request(path: string, method: string, body?: unknown, token = this.secret): Promise<any> {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    if (raw) this.recordBytes(Buffer.byteLength(raw));
    const response = await this.transport("https://rtc.live.cloudflare.com/v1/" + path, {
      method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: raw, signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error("Voice provider unavailable."); }
    const data = response.status === 204 ? {} : await response.json();
    if (data.errorCode) throw new Error("Voice negotiation rejected.");
    return data;
  }
  private path(session = "") { return "apps/" + encodeURIComponent(this.appId) + "/sessions/" + session; }
  private async session(): Promise<string> {
    const data = await this.request(this.path("new"), "POST");
    if (typeof data.sessionId !== "string" || !data.sessionId) throw new Error("Voice session unavailable.");
    return data.sessionId;
  }
  async ice(allowRelay: boolean): Promise<IceServer[]> {
    if (!allowRelay || !this.turnId || !this.turnSecret) return [{ urls: "stun:stun.cloudflare.com:3478" }];
    const data = await this.request("turn/keys/" + encodeURIComponent(this.turnId) + "/credentials/generate-ice-servers",
      "POST", { ttl: 14400 }, this.turnSecret);
    if (!Array.isArray(data.iceServers)) throw new Error("Voice network configuration unavailable.");
    return data.iceServers;
  }
  async publish(offer: Description, mid: string) {
    const sessionId = await this.session();
    const ref = { sessionId, mid, trackName: "mic-" + sessionId };
    try {
      const data = await this.request(this.path(encodeURIComponent(sessionId) + "/tracks/new"), "POST",
        { sessionDescription: audioDescription(offer, "offer"), tracks: [{ location: "local", mid, trackName: ref.trackName }] });
      if (data.tracks?.length !== 1 || data.tracks[0].errorCode || data.tracks[0].mid !== mid) throw new Error("Microphone publication failed.");
      return { ref, description: audioDescription(data.sessionDescription, "answer") };
    } catch (error) { await this.close(ref).catch(() => undefined); throw error; }
  }
  async addRemote(existing: string | null, sources: MediaRef[]): Promise<RemoteBatch> {
    if (!sources.length || sources.length > 15 || new Set(sources.map(s => s.trackName)).size !== sources.length) throw new Error("Invalid remote batch.");
    const sessionId = existing ?? await this.session();
    const refs: RemoteTrack[] = [];
    try {
      const data = await this.request(this.path(encodeURIComponent(sessionId) + "/tracks/new"), "POST",
        { tracks: sources.map(source => ({ location: "remote", sessionId: source.sessionId, trackName: source.trackName })) });
      const results = Array.isArray(data.tracks) ? data.tracks : [];
      const mids = new Set<string>();
      for (const t of results) {
        if (t.errorCode || typeof t.mid !== "string" || !/^\d{1,3}$/.test(t.mid)) continue;
        const source = sources.find(s => s.trackName === t.trackName && (!t.sessionId || s.sessionId === t.sessionId));
        if (!source || mids.has(t.mid) || refs.some(r => r.source === source)) continue;
        mids.add(t.mid);
        refs.push({ source, ref: { sessionId, mid: t.mid, trackName: source.trackName } });
      }
      // Partial/ambiguous results cannot advance the session. Retire it rather
      // than retry an offer or assign a track to the wrong participant.
      if (refs.length !== sources.length || results.length !== sources.length) throw new Error("Remote batch incomplete.");
      const description = data.sessionDescription ? audioDescription(data.sessionDescription, "offer", 32) : null;
      if (data.requiresImmediateRenegotiation && !description) throw new Error("Missing SFU offer.");
      if (!existing && !description) throw new Error("Missing initial SFU offer.");
      return { sessionId, tracks: refs, description };
    } catch {
      // The response might have been lost after allocation. Inspect once, keep
      // known mids even if inspection fails, and discard this session. Do not
      // retry tracks/new or infer success from a session inspection.
      const known = new Map(refs.map(t => [t.ref.mid,t.ref]));
      try {
        const state = await this.request(this.path(encodeURIComponent(sessionId)), "GET");
        for (const track of Array.isArray(state.tracks) ? state.tracks : []) {
          if (track.location !== "remote" || typeof track.mid !== "string" || track.status === "inactive") continue;
          if (!known.has(track.mid) && known.size < 64) known.set(track.mid,{sessionId,mid:track.mid,trackName:String(track.trackName || "")});
        }
      } catch { /* endpoint closure/expiry handles allocations not visible here */ }
      const unresolved = [...known.values()];
      try { await this.closeRemote(unresolved); }
      catch { throw new RemoteBatchFailure(unresolved); }
      throw new RemoteBatchFailure([]);
    }
  }
  async answer(ref: MediaRef, description: Description) {
    await this.request(this.path(encodeURIComponent(ref.sessionId) + "/renegotiate"), "PUT",
      { sessionDescription: audioDescription(description, "answer", 32) });
  }
  async closeRemote(refs: MediaRef[]) {
    if (!refs.length) return;
    const sessionId = refs[0].sessionId;
    if (refs.some(ref => ref.sessionId !== sessionId)) throw new Error("Mixed close sessions.");
    const data = await this.request(this.path(encodeURIComponent(sessionId) + "/tracks/close"), "PUT",
      { tracks: [...new Set(refs.map(ref => ref.mid))].map(mid => ({ mid })), force: true });
    if (data.requiresImmediateRenegotiation || refs.some(ref => {
      const result = Array.isArray(data.tracks) && data.tracks.find((t: any) => t.mid === ref.mid);
      return !result || (result.errorCode && result.errorCode !== "close_track_error");
    })) throw new Error("Voice track cleanup unconfirmed.");
  }
  async revokeIce(servers: IceServer[]) {
    const usernames = new Set(servers.map(server => server.username).filter((name): name is string => Boolean(name)));
    if (!this.turnId || !this.turnSecret) return;
    for (const name of usernames) await this.request("turn/keys/" + encodeURIComponent(this.turnId) + "/credentials/" + encodeURIComponent(name) + "/revoke", "POST", undefined, this.turnSecret);
  }
  async close(ref: MediaRef) { await this.closeRemote([ref]); }
}
