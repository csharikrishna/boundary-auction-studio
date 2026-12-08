import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { VoiceClient, type VoiceState } from "../../web/lib/voice/client.js";

function installBrowserGlobals(opts: {
  getUserMedia: () => Promise<MediaStream>;
  createOffer?: () => Promise<RTCSessionDescriptionInit>;
  connectionState?: RTCPeerConnectionState;
}) {
  const prev = {
    window: (globalThis as any).window,
    navigator: (globalThis as any).navigator,
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCRtpSender: (globalThis as any).RTCRtpSender,
    localStorage: (globalThis as any).localStorage,
  };

  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  (globalThis as any).window = { isSecureContext: true };
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => undefined };
  Object.defineProperty(globalThis, "navigator", {
    value: { mediaDevices: { getUserMedia: opts.getUserMedia } },
    configurable: true,
    writable: true,
  });
  (globalThis as any).RTCRtpSender = { getCapabilities: () => ({ codecs: [] }) };

  class MockPeerConnection extends EventEmitter {
    iceGatheringState: RTCIceGatheringState = "complete";
    connectionState: RTCPeerConnectionState = opts.connectionState ?? "connected";
    localDescription: RTCSessionDescription | null = null;
    addEventListener(type: string, fn: any) { this.on(type, fn); }
    removeEventListener(type: string, fn: any) { this.off(type, fn); }
    addTransceiver() { return { mid: "0" }; }
    async createOffer() {
      if (opts.createOffer) return opts.createOffer();
      return { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" };
    }
    async setLocalDescription(desc: RTCSessionDescriptionInit) {
      this.localDescription = desc as RTCSessionDescription;
    }
    async setRemoteDescription() {}
    close() { this.connectionState = "closed"; }
  }
  (globalThis as any).RTCPeerConnection = MockPeerConnection;

  return () => {
    (globalThis as any).window = prev.window;
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else delete (globalThis as any).navigator;
    (globalThis as any).RTCPeerConnection = prev.RTCPeerConnection;
    (globalThis as any).RTCRtpSender = prev.RTCRtpSender;
    (globalThis as any).localStorage = prev.localStorage;
  };
}

function makeMockStream() {
  let stopped = false;
  const track = {
    enabled: true,
    onended: null as any,
    stop() { stopped = true; },
  };
  return {
    getAudioTracks: () => [track],
    getTracks: () => [track],
    isStopped: () => stopped,
  } as unknown as MediaStream & { isStopped: () => boolean };
}

function attachConnectedSocket(
  client: VoiceClient,
  rpcHandler: (action: string, fields: Record<string, unknown>) => Promise<any>,
) {
  const socket = new EventEmitter() as EventEmitter & {
    connected: boolean;
    timeout: (ms: number) => { emitWithAck: (ev: string, payload: any) => Promise<any> };
    disconnect: () => void;
    io: EventEmitter;
  };
  socket.connected = true;
  socket.io = new EventEmitter();
  socket.disconnect = () => { socket.connected = false; };
  socket.timeout = () => ({
    emitWithAck: async (_ev: string, payload: { action: string; [k: string]: unknown }) => {
      const { action, ...fields } = payload;
      return rpcHandler(action, fields);
    },
  });
  (client as any).socket = socket;
  // Wire voice:muted listener identically to join()
  socket.on("voice:muted", () => {
    (client as any).hostMuted = true;
    (client as any).stopMic();
    (client as any).update({ error: "Your microphone was muted by the host." });
  });
  (client as any).update({ status: "connected", self: "self-1" });
  return socket;
}

test("toggleMic does not send unpublish when getUserMedia fails", async (t) => {
  const restore = installBrowserGlobals({
    getUserMedia: async () => {
      const err = new Error("Permission denied");
      err.name = "NotAllowedError";
      throw err;
    },
  });
  t.after(restore);

  const states: VoiceState[] = [];
  const rpcs: string[] = [];
  const client = new VoiceClient("ROOM1", "cred-1", (s) => states.push(s));
  attachConnectedSocket(client, async (action) => {
    rpcs.push(action);
    return { ok: true };
  });

  await client.toggleMic();
  assert.deepEqual(rpcs, []);
  const latest = states.at(-1)!;
  assert.equal(latest.mic, false);
  assert.equal(latest.busy, false);
  assert.match(latest.error, /Microphone permission denied/);
});

test("toggleMic does not send unpublish when createOffer fails before publish", async (t) => {
  const stream = makeMockStream();
  const restore = installBrowserGlobals({
    getUserMedia: async () => stream,
    createOffer: async () => { throw new Error("Offer failed"); },
  });
  t.after(restore);

  const states: VoiceState[] = [];
  const rpcs: string[] = [];
  const client = new VoiceClient("ROOM1", "cred-1", (s) => states.push(s));
  attachConnectedSocket(client, async (action) => {
    rpcs.push(action);
    return { ok: true };
  });

  await client.toggleMic();
  assert.deepEqual(rpcs, []);
  assert.equal(stream.isStopped(), true);
  assert.equal(states.at(-1)!.error, "Offer failed");
  assert.equal(states.at(-1)!.busy, false);
});

test("toggleMic preserves host-muted error if voice:muted arrives mid-flight during publish", async (t) => {
  const stream = makeMockStream();
  const restore = installBrowserGlobals({
    getUserMedia: async () => stream,
  });
  t.after(restore);

  const states: VoiceState[] = [];
  const rpcs: string[] = [];
  const client = new VoiceClient("ROOM1", "cred-1", (s) => states.push(s));
  const socket = attachConnectedSocket(client, async (action) => {
    rpcs.push(action);
    if (action === "publish") {
      // Simulate host muting the user while publish RPC is in flight
      socket.emit("voice:muted");
      return {
        ok: true,
        publicationId: "pub-1",
        description: { type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" },
      };
    }
    return { ok: true };
  });

  await client.toggleMic();
  assert.deepEqual(rpcs, ["publish"]);
  const latest = states.at(-1)!;
  assert.equal(latest.mic, false);
  assert.equal(latest.busy, false);
  assert.equal(latest.error, "Your microphone was muted by the host.");
});

test("toggleMic sends unpublish cleanup if publish succeeded but publish-ready failed", async (t) => {
  const stream = makeMockStream();
  const restore = installBrowserGlobals({
    getUserMedia: async () => stream,
  });
  t.after(restore);

  const states: VoiceState[] = [];
  const rpcs: string[] = [];
  const client = new VoiceClient("ROOM1", "cred-1", (s) => states.push(s));
  attachConnectedSocket(client, async (action) => {
    rpcs.push(action);
    if (action === "publish") {
      return {
        ok: true,
        publicationId: "pub-1",
        description: { type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" },
      };
    }
    if (action === "publish-ready") {
      return { ok: false, error: "Publish ready failed" };
    }
    return { ok: true };
  });

  await client.toggleMic();
  // Wait a tick for the fire-and-forget unpublish in catch
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(rpcs, ["publish", "publish-ready", "unpublish"]);
  const latest = states.at(-1)!;
  assert.equal(latest.mic, false);
  assert.equal(latest.busy, false);
  assert.equal(latest.error, "Publish ready failed");
});

test("toggleMic preserves host-muted error if voice:muted arrives during getUserMedia", async (t) => {
  const stream = makeMockStream();
  let resolveGUM!: (s: MediaStream) => void;
  const restore = installBrowserGlobals({
    getUserMedia: () => new Promise<MediaStream>((resolve) => { resolveGUM = resolve; }),
  });
  t.after(restore);

  const states: VoiceState[] = [];
  const rpcs: string[] = [];
  const client = new VoiceClient("ROOM1", "cred-1", (s) => states.push(s));
  const socket = attachConnectedSocket(client, async (action) => {
    rpcs.push(action);
    return { ok: true };
  });

  const pending = client.toggleMic();
  await new Promise((r) => setTimeout(r, 10));
  socket.emit("voice:muted");
  resolveGUM(stream);
  await pending;

  assert.deepEqual(rpcs, []);
  assert.equal(stream.isStopped(), true);
  const latest = states.at(-1)!;
  assert.equal(latest.mic, false);
  assert.equal(latest.busy, false);
  assert.equal(latest.error, "Your microphone was muted by the host.");
});

test("toggleMic does not surface error or duplicate unpublish if setDeafen(true) arrives mid-flight", async (t) => {
  const stream = makeMockStream();
  const restore = installBrowserGlobals({
    getUserMedia: async () => stream,
  });
  t.after(restore);

  const states: VoiceState[] = [];
  const rpcs: string[] = [];
  const client = new VoiceClient("ROOM1", "cred-1", (s) => states.push(s));
  let deafenPromise: Promise<void> | null = null;
  attachConnectedSocket(client, async (action) => {
    rpcs.push(action);
    if (action === "publish") {
      deafenPromise = client.setDeafen(true);
      return {
        ok: true,
        publicationId: "pub-1",
        description: { type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" },
      };
    }
    return { ok: true };
  });

  await client.toggleMic();
  await deafenPromise;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(rpcs, ["publish", "unpublish"]);
  const latest = states.at(-1)!;
  assert.equal(latest.mic, false);
  assert.equal(latest.deafened, true);
  assert.equal(latest.busy, false);
  assert.equal(latest.error, "");
});
