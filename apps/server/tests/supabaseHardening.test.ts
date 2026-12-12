import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import { DataRepository } from "../src/data/repository.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";

const migrationsDir = fileURLToPath(new URL("../../../supabase/migrations", import.meta.url));
const readMigration = (name: string) => readFileSync(join(migrationsDir, name), "utf8");

test("Supabase store retries transient 5xx/429, fails fast on 4xx, and tracks health timestamps", async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    attempts++;
    if (attempts === 1) return new Response("unavailable", { status: 503 });
    if (attempts === 2) return new Response("rate limited", { status: 429 });
    return new Response(JSON.stringify(true), { status: 200 });
  });

  const store = createSupabaseStore("https://test.invalid", "service-key");
  assert.equal(await store.reserveRoomCode?.("ROOM01"), true);
  assert.equal(attempts, 3);
  assert.ok(store.health().lastSuccessAt);
  assert.equal(store.health().lastErrorAt, null);

  attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    attempts++;
    return new Response("bad request", { status: 400 });
  });

  await assert.rejects(() => store.reserveRoomCode!("ROOM01"), /Supabase HTTP 400/);
  assert.equal(attempts, 1, "4xx client errors must not be retried");
  assert.ok(store.health().lastErrorAt);
});

test("Supabase store rejects snapshot conflicts, cancels ping body, enforces event batch cap, and clears baseline on disband", async (t) => {
  const oldCompact = process.env.ENABLE_COMPACT_BID_CHECKPOINTS;
  process.env.ENABLE_COMPACT_BID_CHECKPOINTS = "true";
  t.after(() => {
    if (oldCompact === undefined) delete process.env.ENABLE_COMPACT_BID_CHECKPOINTS;
    else process.env.ENABLE_COMPACT_BID_CHECKPOINTS = oldCompact;
  });

  const calls: Array<{ path: string; body: unknown }> = [];
  let pingCancelled = false;
  let snapshotOutcome: unknown = "stored";

  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    if (path.endsWith("/auction_rooms")) {
      const res = new Response(JSON.stringify([{ room_id: "PING1" }]), { status: 200 });
      const origCancel = res.body!.cancel.bind(res.body);
      res.body!.cancel = async () => {
        pingCancelled = true;
        return origCancel();
      };
      return res;
    }
    if (path.endsWith("/rpc/save_auction_snapshot_checked")) {
      return new Response(JSON.stringify(snapshotOutcome), { status: 200 });
    }
    if (path.endsWith("/rpc/commit_trade_snapshot") || path.endsWith("/rpc/commit_room_revocation")) {
      return new Response(JSON.stringify("invalid"), { status: 200 });
    }
    return new Response(JSON.stringify(true), { status: 200 });
  });

  const store = createSupabaseStore("https://test.invalid", "service-key");
  assert.equal(await store.ping(), true);
  assert.equal(pingCancelled, true);

  await assert.rejects(
    () =>
      store.appendRoomEvents!(
        Array.from({ length: 65 }, (_, i) => ({
          roomId: "BATCH1",
          version: i + 1,
          eventType: "BID",
          payload: {},
        })),
      ),
    /exceeds limit/,
  );

  await assert.rejects(() => store.commitTradeSnapshot!("ROOM1", 1, {}), /Unrecognized trade storage outcome/);
  await assert.rejects(
    () =>
      store.commitRevocationSnapshot!("ROOM1", 1, {}, {
        tokenId: "tok_0123456789abcdef01234567",
        roomId: "ROOM1",
        reason: "kicked",
        expiresAt: new Date().toISOString(),
      }),
    /Unrecognized revocation storage outcome/,
  );

  const engine = new AuctionEngine(await new DataRepository().load());
  engine.createRoom("DISBAND1", {
    auctionMode: "quick",
    startingPurseLakh: 12000,
    bidTimerSeconds: 30,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
  });
  engine.start("DISBAND1", SYSTEM_ACTOR);
  await store.saveRoomSnapshot("DISBAND1", engine.exportRoomSnapshot("DISBAND1")!, "active");

  await store.disbandRoom!(" disband1 ");
  assert.deepEqual(calls.at(-1), { path: "/rest/v1/rpc/disband_auction_room", body: { p_room_id: "DISBAND1" } });

  engine.bid("DISBAND1", "CSK", SYSTEM_ACTOR);
  await store.saveRoomSnapshot("DISBAND1", engine.exportRoomSnapshot("DISBAND1")!, "active");
  assert.ok(
    calls.at(-1)!.path.endsWith("/rpc/save_auction_snapshot_checked"),
    "disbandRoom must clear compact checkpoint baseline",
  );

  snapshotOutcome = "conflict";
  await assert.rejects(
    () => store.saveRoomSnapshot("DISBAND1", engine.exportRoomSnapshot("DISBAND1")!, "active"),
    /Durable snapshot confirmation conflict/,
  );

  let requestedUrl = "";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requestedUrl = url;
    return new Response(JSON.stringify([]), { status: 200 });
  });
  await store.loadRoomEvents("ROOM1", Number.NaN, Number.NaN);
  assert.match(requestedUrl, /version=gt\.0&/);
  assert.match(requestedUrl, /&limit=200$/);
});

test("Supabase migrations enforce RLS, deny_client_access, SECURITY INVOKER, search_path, and trigger locks", () => {
  const m002 = readMigration("002_production_integrity.sql");
  const m003 = readMigration("003_scaling_security_events.sql");
  const m004 = readMigration("004_auction_archive.sql");
  const m006 = readMigration("006_snapshot_integrity_reconciliation.sql");
  const m007 = readMigration("007_compact_bid_checkpoints.sql");
  const m008 = readMigration("008_rls_policies_and_security_hardening.sql");
  const m009 = readMigration("009_open_rooms_and_tombstones.sql");
  const m010 = readMigration("010_snapshot_tombstone_lock.sql");
  const m011 = readMigration("011_atomic_room_revocation.sql");
  const all = [m002, m003, m004, m006, m007, m008, m009, m010, m011].join("\n");

  const tables = [
    "auction_rooms",
    "auction_purchases",
    "player_image_overrides",
    "auction_player_overrides",
    "auction_room_events",
    "revoked_participant_sessions",
    "auction_room_codes",
  ];
  for (const table of tables) {
    assert.match(all, new RegExp(`alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security`, "i"));
    assert.match(
      m008,
      new RegExp(`create\\s+policy\\s+deny_client_access\\s+on\\s+public\\.${table}\\s+for\\s+all\\s+to\\s+anon,\\s*authenticated\\s+using\\s*\\(false\\)\\s+with\\s+check\\s*\\(false\\)`, "i"),
    );
  }
  assert.match(m008, /revoke\s+all\s+on\s+function\s+public\.rls_auto_enable\(\)\s+from\s+public,\s*anon,\s*authenticated/i);

  const latestRpcs: Array<[string, string]> = [
    ["commit_trade_snapshot", m006],
    ["commit_room_revocation", m011],
    ["save_auction_snapshot_checked", m007],
    ["save_auction_bid_checkpoint", m007],
    ["disband_auction_room", m009],
    ["reserve_auction_room_code", m004],
    ["compact_auction_storage", m006],
    ["cleanup_auction_archives", m004],
    ["is_auction_room_expired", m004],
  ];
  for (const [fn, sql] of latestRpcs) {
    assert.match(sql, new RegExp(`function\\s+public\\.${fn}\\b[\\s\\S]*?security\\s+invoker[\\s\\S]*?set\\s+search_path\\s*=\\s*public,\\s*pg_temp`, "i"), fn);
    assert.match(sql, new RegExp(`revoke\\s+all\\s+on\\s+function\\s+public\\.${fn}\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`, "i"), fn);
    assert.match(sql, new RegExp(`grant\\s+execute\\s+on\\s+function\\s+public\\.${fn}\\([^)]*\\)\\s+to\\s+service_role`, "i"), fn);
  }

  for (const trg of [
    "trg_guard_auction_archive",
    "trg_auction_room_events_immutable",
    "trg_guard_expired_event",
    "trg_auction_rooms_cascade_events",
  ]) {
    assert.match(all, new RegExp(`create\\s+trigger\\s+${trg}\\b`, "i"));
  }
  assert.match(m010, /select\s+expired_at\s+into\s+tombstone\s+from\s+public\.auction_room_codes\s+where\s+room_id=new\.room_id\s+for\s+share/i);
});


test("Supabase refuses redirects without forwarding service-role headers", async t => {
  let calls=0;
  t.mock.method(globalThis,"fetch",async (_url,init)=>{
    calls++;
    assert.equal(init?.redirect,"manual");
    return new Response(null,{status:307,headers:{Location:"https://other.invalid/"}});
  });
  const store=createSupabaseStore("https://test.invalid","service-key");
  await assert.rejects(()=>store.reserveRoomCode!("ROOM01"),/Supabase HTTP 307/);
  assert.equal(calls,1);
});
