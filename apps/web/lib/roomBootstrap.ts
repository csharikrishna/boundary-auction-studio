import type { RoomState } from "./types";

// One short-lived, in-memory handoff between the create response and room route.
// Never persist the snapshot or credentials in browser storage.
let handoff: { state: RoomState; expiresAt: number } | undefined;
export function rememberCreatedRoom(state: RoomState, now = Date.now()): void {
  const safe = { ...state };
  delete safe.participantCredential;
  delete safe.roomAccessToken;
  handoff = { state: safe, expiresAt: now + 30_000 };
}
export function takeCreatedRoom(roomId: string, now = Date.now()): RoomState | undefined {
  const value = handoff;
  if (!value) return;
  if (now >= value.expiresAt) { handoff = undefined; return; }
  if (value.state.roomId !== roomId.trim().toUpperCase()) return;
  handoff = undefined;
  return value.state;
}
