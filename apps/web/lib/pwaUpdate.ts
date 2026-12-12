/** Version discovery is independent of service-worker bytes. */
const VERSION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const RELEASE_CHECK_MS = 5 * 60 * 1000;
export const RELEASE_MIN_GAP_MS = 60 * 1000;
export const RELOAD_COOLDOWN_MS = 5 * 60 * 1000;
export function recentAutoReload(raw: string | null, now: number): boolean {
  if (raw == null) return false;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 && (now < value || now - value < RELOAD_COOLDOWN_MS);
}
export function newRelease(current: string, payload: unknown): string {
  if (!VERSION.test(current) || !payload || typeof payload !== "object") return "";
  const version = (payload as {version?:unknown}).version;
  return typeof version === "string" && VERSION.test(version) && version !== current ? version : "";
}
export function canAutoUpdate(path: string, visible: boolean, online: boolean, interacted: boolean, alreadyAttempted: boolean): boolean {
  // Only pristine homepage; never interrupt a room, form, archive or admin workflow.
  return path === "/" && visible && online && !interacted && !alreadyAttempted;
}
