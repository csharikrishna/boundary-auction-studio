import assert from "node:assert/strict";
import test from "node:test";
import { rememberCreatedRoom, takeCreatedRoom } from "../../web/lib/roomBootstrap.js";
import type { RoomState } from "../../web/lib/types.js";
const fixture = {roomId:"ROOM-A", viewerSeatId:"seat-a", participantCredential:"secret",roomAccessToken:"access"} as RoomState;
test("creation handoff is room-bound, single-use and strips credentials", () => {
  rememberCreatedRoom(fixture,100);
  assert.equal(takeCreatedRoom("ROOM-B",101),undefined);
  const snapshot=takeCreatedRoom(" room-a ",102);
  assert.equal(snapshot?.viewerSeatId,"seat-a");
  assert.equal(snapshot?.participantCredential,undefined);
  assert.equal(snapshot?.roomAccessToken,undefined);
  assert.equal(fixture.participantCredential,"secret");
  assert.equal(takeCreatedRoom("ROOM-A",103),undefined);
});
test("creation handoff expires after 30 seconds", () => {
  rememberCreatedRoom(fixture,100);
  assert.equal(takeCreatedRoom("ROOM-A",30100),undefined);
});
