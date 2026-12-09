import type { AuctionSoundKind } from "./sound";

/** Confirmed game events only; no vibration for ordinary rival bids or reconnects. */
export function hapticPattern(cue: AuctionSoundKind): number | number[] | null {
  if (cue === "myBid") return 12;
  if (cue === "sold") return [20, 30, 25];
  if (cue === "trade" || cue === "swapCompleted") return [18, 25, 18];
  return null;
}
export function playInteractionHaptic(cue: AuctionSoundKind): void {
  const pattern = hapticPattern(cue);
  if (!pattern || typeof navigator === "undefined" || typeof window === "undefined") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  try { navigator.vibrate?.(pattern); } catch { /* unsupported devices remain silent */ }
}
