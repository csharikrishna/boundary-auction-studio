export type Description = { type: "offer" | "answer"; sdp: string };
export type MediaRef = { sessionId: string; mid: string; trackName: string };
export type IceServer = { urls: string | string[]; username?: string; credential?: string };
export interface VoiceProvider {
  ice(allowRelay: boolean): Promise<IceServer[]>;
  publish(offer: Description, mid: string): Promise<{ ref: MediaRef; description: Description }>;
  subscribe(source: MediaRef): Promise<{ ref: MediaRef; description: Description }>;
  answer(ref: MediaRef, description: Description): Promise<void>;
  close(ref: MediaRef): Promise<void>;
  revokeIce?(servers: IceServer[]): Promise<void>;
}
export function audioDescription(value: unknown, type: Description["type"]): Description {
  const v = value as Partial<Description> | null;
  if (!v || v.type !== type || typeof v.sdp !== "string" || v.sdp.length > 16000 || !v.sdp.startsWith("v=0")) throw new Error("Invalid audio description.");
  const media = v.sdp.split(/\r?\n/).filter(line => line.startsWith("m="));
  if (media.length !== 1 || !media[0].startsWith("m=audio ") || /\b(?:TCP|UDP)\/DTLS\/SCTP\b/.test(v.sdp)) throw new Error("Only one audio track is supported.");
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
    const ref = { sessionId, mid, trackName: "microphone" };
    try {
      const data = await this.request(this.path(encodeURIComponent(sessionId) + "/tracks/new"), "POST",
        { sessionDescription: audioDescription(offer, "offer"), tracks: [{ location: "local", mid, trackName: ref.trackName }] });
      if (data.tracks?.length !== 1 || data.tracks[0].errorCode || data.tracks[0].mid !== mid) throw new Error("Microphone publication failed.");
      return { ref, description: audioDescription(data.sessionDescription, "answer") };
    } catch (error) { await this.close(ref).catch(() => undefined); throw error; }
  }
  async subscribe(source: MediaRef) {
    const sessionId = await this.session();
    let ref: MediaRef | undefined;
    try {
      const data = await this.request(this.path(encodeURIComponent(sessionId) + "/tracks/new"), "POST",
        { tracks: [{ location: "remote", sessionId: source.sessionId, trackName: source.trackName }] });
      const t = data.tracks?.[0];
      if (!t || t.errorCode || typeof t.mid !== "string") throw new Error("Audio subscription failed.");
      ref = { sessionId, mid: t.mid, trackName: source.trackName };
      return { ref, description: audioDescription(data.sessionDescription, "offer") };
    } catch (error) { if (ref) await this.close(ref).catch(() => undefined); throw error; }
  }
  async answer(ref: MediaRef, description: Description) {
    await this.request(this.path(encodeURIComponent(ref.sessionId) + "/renegotiate"), "PUT",
      { sessionDescription: audioDescription(description, "answer") });
  }
  async revokeIce(servers: IceServer[]) {
    const usernames = new Set(servers.map(server => server.username).filter((name): name is string => Boolean(name)));
    if (!this.turnId || !this.turnSecret) return;
    for (const name of usernames) await this.request("turn/keys/" + encodeURIComponent(this.turnId) + "/credentials/" + encodeURIComponent(name) + "/revoke", "POST", undefined, this.turnSecret);
  }
  async close(ref: MediaRef) {
    const data = await this.request(this.path(encodeURIComponent(ref.sessionId) + "/tracks/close"), "PUT",
      { tracks: [{ mid: ref.mid }], force: true });
    const result = Array.isArray(data.tracks) && data.tracks.find((t: any) => t.mid === ref.mid);
    if (!result || (result.errorCode && result.errorCode !== "close_track_error")) throw new Error("Voice track cleanup unconfirmed.");
  }
}
