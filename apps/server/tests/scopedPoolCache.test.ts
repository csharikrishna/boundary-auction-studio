import assert from "node:assert/strict";
import test from "node:test";
import { ScopedPoolCache, poolCredentialScope } from "../../web/lib/scopedPoolCache.js";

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
