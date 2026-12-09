import assert from "node:assert/strict";
import test from "node:test";
import { ScopedPoolCache, buildPoolScope, poolCredentialScope, selectVisiblePoolData } from "../../web/lib/scopedPoolCache.js";

test("pool cache isolates identity, invalidates stale requests, and bounds LRU entries", () => {
  const cache = new ScopedPoolCache<string>(2);
  const a = cache.begin("roomA:managerA");
  cache.put(a, "page1", 5, "private A");
  assert.equal(cache.get(a, "page1", 5), "private A");
  assert.equal(cache.get(a, "page1", 6), undefined);
  cache.put(a, "page2", 5, "two");
  cache.get(a, "page1", 5);
  cache.put(a, "page3", 5, "three");
  assert.equal(cache.get(a, "page2", 5), undefined);
  const b = cache.begin("roomA:managerB");
  assert.equal(cache.get(b, "page1", 5), undefined);
  cache.put(a, "page1", 5, "late A");
  assert.equal(cache.get(b, "page1", 5), undefined);
  cache.invalidate();
  assert.equal(cache.isCurrent(b), false);
});

test("pool credential scope distinguishes room, seat and access token", () => {
  const local = { getItem: (key: string) => key.endsWith("ONE") ? "p1" : "p2" };
  const session = { getItem: () => "access1" };
  const a = poolCredentialScope("one", local, session);
  assert.notEqual(a, poolCredentialScope("two", local, session));
  assert.notEqual(a, poolCredentialScope("one", local, { getItem: () => "access2" }));
});

test("changing or revoking a room access token with unchanged participant hides stale rendered pool data", () => {
  let accessToken: string | null = "access-1";
  const local = { getItem: (key: string) => key === "boundary-pid-PRIV" ? "pid-same" : null };
  const session = { getItem: (key: string) => key === "boundary-access-PRIV" ? accessToken : null };

  const cache = new ScopedPoolCache<{ items: string[] }>(8);
  const initialCreds = poolCredentialScope("PRIV", local, session);
  const initialScope = buildPoolScope("PRIV", "pid-same", true, initialCreds);
  const token1 = cache.begin(initialScope);
  const rendered = { scope: initialScope, data: { items: ["secret-lot"] } };
  cache.put(token1, "p0", 1, rendered.data);
  assert.deepEqual(selectVisiblePoolData(true, initialScope, rendered), rendered.data);

  // Rotate access token while participantId stays identical
  accessToken = "access-2";
  const rotatedScope = buildPoolScope("PRIV", "pid-same", true, poolCredentialScope("PRIV", local, session));
  assert.equal(selectVisiblePoolData(true, rotatedScope, rendered), null);
  const token2 = cache.begin(rotatedScope);
  assert.equal(cache.get(token2, "p0", 1), undefined);

  // Revoke (remove) access token while participantId stays identical
  accessToken = null;
  const revokedScope = buildPoolScope("PRIV", "pid-same", true, poolCredentialScope("PRIV", local, session));
  assert.equal(selectVisiblePoolData(true, revokedScope, rendered), null);
  assert.equal(cache.get(cache.begin(revokedScope), "p0", 1), undefined);
});
