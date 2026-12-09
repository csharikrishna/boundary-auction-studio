const ENV_API_URL = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");
const ENV_SOCKET_URL = (process.env.NEXT_PUBLIC_SOCKET_URL || "").replace(/\/$/, "");
const ENV_CDN_URL = (process.env.NEXT_PUBLIC_CDN_URL || "").replace(/\/$/, "");

function resolveLocalUrlWithPort(envUrl: string, fallbackUrl?: string): string {
  if (typeof window !== "undefined") {
    if (!envUrl) {
      return fallbackUrl || `${window.location.protocol}//${window.location.hostname}:4000`;
    }
    try {
      const parsed = new URL(envUrl);
      const isLocalHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
      if (!isLocalHost) return envUrl;
      const port = parsed.port || "4000";
      return `${window.location.protocol}//${window.location.hostname}:${port}`;
    } catch {
      return envUrl;
    }
  }
  return envUrl || fallbackUrl || "http://localhost:4000";
}

export function resolveApiUrl(): string {
  return resolveLocalUrlWithPort(ENV_API_URL);
}

export function resolveSocketUrl(): string {
  return resolveLocalUrlWithPort(ENV_SOCKET_URL, resolveApiUrl());
}

/** Optional Cloudflare Image Cache / CDN base URL (falls back to same-origin/API when unset). */
export function resolveCdnUrl(): string {
  return (process.env.NEXT_PUBLIC_CDN_URL || "").replace(/\/$/, "");
}

export const API_URL = resolveApiUrl();
export const SOCKET_URL = resolveSocketUrl();

/** Stock portrait served from web public / Cloudflare CDN assets when a player has no verified photo. */
export const STOCK_PLAYER_IMAGE_PATH = "/player-images/_stock/no-image-available.webp";

/** Resolves `/player-images/...` via Cloudflare CDN (if set) or the live API static mount across localhost & LAN. */
export function resolvePlayerImageSrc(url?: string | null): string {
  if (!url) return "";
  if (url === STOCK_PLAYER_IMAGE_PATH || url.startsWith("/player-images/_stock/")) {
    return ENV_CDN_URL ? `${ENV_CDN_URL}${url}` : url;
  }
  if (url.startsWith("/player-images/")) {
    return ENV_CDN_URL ? `${ENV_CDN_URL}${url}` : `${resolveApiUrl()}${url}`;
  }
  return url;
}

/** Returns the browser path for the generated "No Image Available" stock portrait. */
export function resolveStockPlayerImageSrc(): string {
  return ENV_CDN_URL ? `${ENV_CDN_URL}${STOCK_PLAYER_IMAGE_PATH}` : STOCK_PLAYER_IMAGE_PATH;
}
