/** A local resume hint is navigation only; never proof of authorization. */
export const RESUME_ROOM_KEY = "boundary-resume-room-v1";
const ROOM = /^[A-Z0-9-]{4,16}$/;
type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function parseStoredParticipant(raw: string | null, now = Date.now()): string {
  if (typeof raw !== "string" || !raw) return "";
  if (/^p1\.[a-f0-9]{32}\.[a-f0-9]{32}$/.test(raw)) return raw;
  const match = /^p2\.(\d{9,12})\.[a-f0-9]{32}\.[a-f0-9]{32}$/.exec(raw);
  return match && Number(match[1]) > Math.floor(now / 1000) ? raw : "";
}
export function isBrowserOffline(): boolean {
  return typeof window !== "undefined" && window.navigator?.onLine === false;
}
export function getResumeRoom(storage: StoragePort, now = Date.now()): string {
  try {
    const id = storage.getItem(RESUME_ROOM_KEY) || "";
    return ROOM.test(id) && (parseStoredParticipant(storage.getItem("boundary-pid-" + id), now) || readPendingCredential(storage, id, now)) ? id : "";
  } catch { return ""; }
}
export function rememberResumeRoom(storage: StoragePort, roomId: string): void {
  if (!ROOM.test(roomId)) return;
  try {
    if (parseStoredParticipant(storage.getItem("boundary-pid-" + roomId))) storage.setItem(RESUME_ROOM_KEY, roomId);
  } catch {}
}
export function forgetResumeRoom(storage: StoragePort, roomId: string): void {
  try { if (storage.getItem(RESUME_ROOM_KEY) === roomId) storage.removeItem(RESUME_ROOM_KEY); } catch {}
}
export function shouldResyncAfterWake(hiddenAt: number | null, now: number, restored = false): boolean {
  return restored || (hiddenAt !== null && now - hiddenAt >= 5000);
}
export function roomRecoveryDelay(attempt: number): number {
  return Math.min(30000, 1000 * 2 ** Math.min(5, Math.max(0, attempt)));
}

/** A prepared credential is a bearer secret, stored locally like an active credential.
 * One pending candidate per room is reused after a failure; only server membership
 * confirmation may promote it. Web Locks serialize enrollment across supporting tabs.
 */
export type PendingCredential = { credential: string; previous: string };
export function readPendingCredential(storage: StoragePort, id: string, now = Date.now()): PendingCredential | null {
  if (!ROOM.test(id)) return null;
  try {
    const value = JSON.parse(storage.getItem("boundary-pending-pid-" + id) || "null");
    if (!value || typeof value.previous !== "string" || !parseStoredParticipant(value.credential, now).startsWith("p2.")) return null;
    return { credential: value.credential, previous: value.previous };
  } catch { return null; }
}
export function stagePendingCredential(storage: StoragePort, id: string, candidate: string, previous: string): PendingCredential {
  if (!ROOM.test(id) || !parseStoredParticipant(candidate).startsWith("p2.")) throw new Error("Invalid prepared session.");
  const existing = readPendingCredential(storage, id);
  if (existing && existing.previous === previous) return existing;
  if (existing) throw new Error("Previous seat recovery is unresolved. Reopen the room before joining again.");
  const value = { credential: candidate, previous };
  storage.setItem("boundary-pending-pid-" + id, JSON.stringify(value));
  if (readPendingCredential(storage, id)?.credential !== candidate) throw new Error("Cannot safely save the prepared session.");
  storage.setItem(RESUME_ROOM_KEY, id);
  return value;
}
export function clearPendingCredential(storage: StoragePort, id: string, candidate?: string): void {
  const pending = readPendingCredential(storage, id);
  if (!candidate || pending?.credential === candidate) storage.removeItem("boundary-pending-pid-" + id);
}
export function confirmPendingCredential(storage: StoragePort, id: string, candidate: string, confirmed: boolean): boolean {
  if (!confirmed) return false;
  const pending = readPendingCredential(storage, id);
  if (pending?.credential !== candidate) return false;
  const current = storage.getItem("boundary-pid-" + id) || "";
  if (current && current !== pending.previous && current !== candidate) return false;
  storage.setItem("boundary-pid-" + id, candidate);
  clearPendingCredential(storage, id, candidate);
  return true;
}
const localEnrollment = new Map<string, Promise<unknown>>();
export async function withSeatEnrollment<T>(id: string, run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request("boundary-seat-" + id, run);
  }
  const previous = localEnrollment.get(id) ?? Promise.resolve();
  const work = previous.catch(() => {}).then(run);
  localEnrollment.set(id, work);
  try { return await work; } finally { if (localEnrollment.get(id) === work) localEnrollment.delete(id); }
}
