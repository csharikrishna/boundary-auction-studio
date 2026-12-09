import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { verifyRoutes } from "../verify-routes.mjs";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const basePaths = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const cache = new Map();

function readBase(path) {
  if (!cache.has(path)) cache.set(path, readFileSync(resolve(root, path), "utf8"));
  return cache.get(path);
}

function runWithOverrides(overrides, extraPaths = []) {
  const paths = [...basePaths, ...extraPaths];
  return verifyRoutes({
    root,
    paths,
    read: path => (Object.hasOwn(overrides, path) ? overrides[path] : readBase(path)),
  });
}

test("baseline repository route contracts pass", () => {
  const result = runWithOverrides({});
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.deepEqual(result.errors, []);
});

test("catches broken HTTP contracts (missing backend handler and unconsumed backend route)", () => {
  const api = readBase("apps/web/lib/api.ts");
  const missingBackend = runWithOverrides({
    "apps/web/lib/api.ts": api + '\nexport const broken = () => request("/api/nonexistent-endpoint");\n',
  });
  assert.equal(missingBackend.ok, false);
  assert.ok(missingBackend.errors.some(e => e.includes("Client HTTP route has no registered handler: GET /api/nonexistent-endpoint")));

  const health = readBase("apps/server/src/http/healthRoutes.ts");
  const unconsumedBackend = runWithOverrides({
    "apps/server/src/http/healthRoutes.ts": health.replace(
      'app.get("/health/live"',
      'app.get("/api/unconsumed-diagnostic", (_req, res) => res.json({ ok: true }));\n  app.get("/health/live"',
    ),
  });
  assert.equal(unconsumedBackend.ok, false);
  assert.ok(unconsumedBackend.errors.some(e => e.includes("Backend route has no client or documented external consumer: GET /api/unconsumed-diagnostic")));
});

test("catches broken game socket contracts (unknown client event and uncalled server command)", () => {
  const lobby = readBase("apps/web/components/RoomLobby.tsx");
  const unknownClient = runWithOverrides({
    "apps/web/components/RoomLobby.tsx": lobby + '\nconst _deadSocketEvent = "auction:phantom_event";\n',
  });
  assert.equal(unknownClient.ok, false);
  assert.ok(unknownClient.errors.some(e => e.includes("Client socket event has no registered server contract: auction:phantom_event")));

  const gateway = readBase("apps/server/src/ws/socketGateway.ts");
  const uncalledServer = runWithOverrides({
    "apps/server/src/ws/socketGateway.ts": gateway.replace(
      'socket.on("room:join"',
      'socket.on("room:phantom_command", () => {});\n    socket.on("room:join"',
    ),
  });
  assert.equal(uncalledServer.ok, false);
  assert.ok(uncalledServer.errors.some(e => e.includes("Server socket command has no frontend caller: room:phantom_command")));
});

test("catches broken voice RPC and broadcast contracts", () => {
  const voiceClient = readBase("apps/web/lib/voice/client.ts");
  const unknownRpc = runWithOverrides({
    "apps/web/lib/voice/client.ts": voiceClient.replace(
      'await this.rpc("init")',
      'await this.rpc("ghost-action");\n        const res = await this.rpc("init")',
    ),
  });
  assert.equal(unknownRpc.ok, false);
  assert.ok(unknownRpc.errors.some(e => e.includes("Client voice RPC action has no server handler: ghost-action")));

  const unknownBroadcastListener = runWithOverrides({
    "apps/web/lib/voice/client.ts": voiceClient.replace(
      'socket.on("voice:invite"',
      'socket.on("voice:phantom", () => {});\n    socket.on("voice:invite"',
    ),
  });
  assert.equal(unknownBroadcastListener.ok, false);
  assert.ok(unknownBroadcastListener.errors.some(e => e.includes("Client voice listener has no server emitter: voice:phantom")));

  const voiceGateway = readBase("apps/server/src/voice/gateway.ts");
  const uncalledRpc = runWithOverrides({
    "apps/server/src/voice/gateway.ts": voiceGateway.replace(
      'case "init":',
      'case "ghost-server-action": break;\n          case "init":',
    ),
  });
  assert.equal(uncalledRpc.ok, false);
  assert.ok(uncalledRpc.errors.some(e => e.includes("Server voice RPC handler has no frontend caller: ghost-server-action")));

  const unlistenedBroadcast = runWithOverrides({
    "apps/server/src/voice/gateway.ts": voiceGateway.replace(
      'socket.emit("voice:channel", m.channel);',
      'socket.emit("voice:channel", m.channel); socket.emit("voice:ghost-broadcast", {});',
    ),
  });
  assert.equal(unlistenedBroadcast.ok, false);
  assert.ok(unlistenedBroadcast.errors.some(e => e.includes("Server voice broadcast has no frontend listener: voice:ghost-broadcast")));
});

test("catches broken static, dynamic <Link>, and programmatic router.push/replace navigation", () => {
  const archivePage = readBase("apps/web/app/archive/page.tsx");
  const badStaticLink = runWithOverrides({
    "apps/web/app/archive/page.tsx": archivePage.replace('href="/"', 'href="/nonexistent-static"'),
  });
  assert.equal(badStaticLink.ok, false);
  assert.ok(badStaticLink.errors.some(e => e.includes("missing page for /nonexistent-static")));

  const badDynamicLink = runWithOverrides({
    "apps/web/app/archive/page.tsx": archivePage.replace('href={"/room/"+id}', 'href={"/nonexistent-dir/"+id}'),
  });
  assert.equal(badDynamicLink.ok, false);
  assert.ok(badDynamicLink.errors.some(e => e.includes("missing page for /nonexistent-dir/*")));

  const openRooms = readBase("apps/web/app/open-rooms/page.tsx");
  const badPush = runWithOverrides({
    "apps/web/app/open-rooms/page.tsx": openRooms.replace('router.push(`/room/${room.roomId}`)', 'router.push(`/broken-room/${room.roomId}`)'),
  });
  assert.equal(badPush.ok, false);
  assert.ok(badPush.errors.some(e => e.includes("missing page for router.push /broken-room/*")));

  const badReplace = runWithOverrides({
    "apps/web/app/open-rooms/page.tsx": openRooms.replace('router.push(`/room/${room.roomId}`)', 'router.replace("/broken-replace")'),
  });
  assert.equal(badReplace.ok, false);
  assert.ok(badReplace.errors.some(e => e.includes("missing page for router.replace /broken-replace")));
});

test("catches CDN allowlist drift and Service Worker image policy mismatch", () => {
  const worker = readBase("scripts/cloudflare-cdn-worker.mjs");
  const extraCdnRule = runWithOverrides({
    "scripts/cloudflare-cdn-worker.mjs": worker.replace(
      "[/^\\/edge-api\\/dashboard$/, 30, 120],",
      "[/^\\/edge-api\\/dashboard$/, 30, 120],\n  [/^\\/edge-api\\/private-leak$/, 30, 120],",
    ),
  });
  assert.equal(extraCdnRule.ok, false);
  assert.ok(extraCdnRule.errors.some(e => e.includes("is not allowed by apps/web/lib/apiTransport.ts isPublicEdgePath")));

  const transport = readBase("apps/web/lib/apiTransport.ts");
  const extraEdgePath = runWithOverrides({
    "apps/web/lib/apiTransport.ts": transport.replace(
      "dashboard|teams",
      "dashboard|teams|unbacked-edge",
    ),
  });
  assert.equal(extraEdgePath.ok, false);
  assert.ok(extraEdgePath.errors.some(e => e.includes("Frontend public edge path /api/unbacked-edge has no matching CDN rule")));

  const sw = readBase("apps/web/public/sw.js");
  const imageDrift = runWithOverrides({
    "apps/web/public/sw.js": sw.replace("webp|png|jpe?g|avif", "webp|png"),
  });
  assert.equal(imageDrift.ok, false);
  assert.ok(imageDrift.errors.some(e => e.includes("Image regex mismatch between scripts/cloudflare-cdn-worker.mjs and apps/web/public/sw.js")));
});
