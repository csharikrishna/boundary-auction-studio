/** A local resume hint is navigation only; never proof of authorization. */
export const RESUME_ROOM_KEY = "boundary-resume-room-v1";
const ROOM = /^[A-Z0-9-]{4,16}$/;
type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function parseStoredParticipant(raw: string | null, now = Date.now()): string {
  if (!raw) return "";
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
    return ROOM.test(id) && parseStoredParticipant(storage.getItem("boundary-pid-" + id), now) ? id : "";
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
