import { resolveApiUrl, resolveCdnUrl } from "./apiUrls";
import { isBrowserOffline } from "./roomRecovery";

export class ApiError extends Error {
  status: number;
  requiresPasscode?: boolean;
  revoked?: boolean;
  code?: string;
  disbanded?: boolean;
  constructor(
    message: string,
    status: number,
    extra?: { requiresPasscode?: boolean; revoked?: boolean; code?: string; disbanded?: boolean },
  ) {
    super(message);
    this.status = status;
    this.requiresPasscode = extra?.requiresPasscode;
    this.revoked = extra?.revoked;
    this.code = extra?.code;
    this.disbanded = extra?.disbanded;
  }
}

/** Disposable deadline, including browsers without AbortSignal.any or timeout. */
export function requestDeadline(ms: number, parent?: AbortSignal | null) {
  const controller = new AbortController();
  if (parent?.aborted) {
    controller.abort(parent.reason);
    return { signal: controller.signal, dispose() {} };
  }
  const abort = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), ms);
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", abort);
    },
  };
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

// Private, tab-local conditional response cache. Never share credentials or data at the CDN.
const poolValidators = new Map<string, { etag: string; body: string; bytes: number }>();
const inFlightGets = new Map<string, Promise<unknown>>();
let poolValidatorBytes = 0;
const poolValidatorBudget = 2 * 1024 * 1024;
function removePoolValidator(key: string) {
  const previous = poolValidators.get(key);
  if (previous) poolValidatorBytes -= previous.bytes;
  poolValidators.delete(key);
}
function savePoolValidator(key: string, etag: string, body: string) {
  removePoolValidator(key);
  const bytes = 2 * (key.length + etag.length + body.length) + 128;
  if (bytes > poolValidatorBudget) return;
  while (poolValidators.size >= 48 || poolValidatorBytes + bytes > poolValidatorBudget) {
    const oldest = poolValidators.keys().next().value;
    if (oldest === undefined) break;
    removePoolValidator(oldest);
  }
  poolValidators.set(key, { etag, body, bytes });
  poolValidatorBytes += bytes;
}

/** Capture identity once, so retries cannot silently change the caller's credentials. */
function captureRequestHeaders(path: string, init?: RequestInit): Headers {
  const headers = new Headers(init?.body ? { "Content-Type": "application/json" } : undefined);
  const roomMatch = path.match(/^\/api\/rooms\/([^/?#]+)/i);
  if (roomMatch && typeof window !== "undefined") {
    const roomId = decodeURIComponent(roomMatch[1]).toUpperCase();
    const participant = window.localStorage.getItem(`boundary-pid-${roomId}`);
    const access = window.sessionStorage.getItem(`boundary-access-${roomId}`);
    if (participant) headers.set("x-participant-id", participant);
    if (access) headers.set("x-room-access", access);
  }
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
  return headers;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (isBrowserOffline()) throw new ApiError("You are offline. Reconnect before continuing.", 0);
  const method = (init?.method || "GET").toUpperCase();
  const origin = resolveApiUrl();
  const headers = captureRequestHeaders(path, init);
  // Only coalesce standard GETs. Custom fetch options and caller-provided
  // validators can alter the response. Include ALL explicit headers (e.g.
  // admin keys), not just room identity. Never log this private key.
  const standardGet = method === "GET" && typeof window !== "undefined" &&
    Object.keys(init ?? {}).every(key => key === "method" || key === "headers") &&
    !headers.has("if-none-match");
  const requestKey = standardGet ? JSON.stringify([origin, path, [...headers.entries()]]) : "";
  const run = () => executeRequest<T>(path, origin, method, headers, requestKey, init);
  if (!requestKey) return run();
  const active = inFlightGets.get(requestKey);
  if (active) return active as Promise<T>;
  const promise = run().finally(() => {
    if (inFlightGets.get(requestKey) === promise) inFlightGets.delete(requestKey);
  });
  inFlightGets.set(requestKey, promise);
  return promise;
}

async function executeRequest<T>(
  path: string, origin: string, method: string, capturedHeaders: Headers, requestKey: string, init?: RequestInit,
): Promise<T> {
  const maxAttempts = method === "GET" ? 3 : 1;
  const isRoomRead = /^\/api\/rooms\/[^/?#]+$/i.test(path);
  const poolKey = requestKey && (isRoomRead || /^\/api\/rooms\/[^/?#]+\/pool(?:\?|$)/i.test(path)) ? requestKey : "";
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (init?.signal?.aborted) throw init.signal.reason;
    const deadline = requestDeadline(10000, init?.signal);
    try {
      const headers = new Headers(capturedHeaders);
      const cached = poolKey ? poolValidators.get(poolKey) : undefined;
      if (cached) headers.set("If-None-Match", cached.etag);
      const response = await fetch(`${origin}${path}`, {
        ...init,
        headers,
        cache: "no-store",
        // Custom credential headers must never follow an origin redirect.
        redirect: "error",
        signal: deadline.signal,
      });
      if (response.status === 304 && cached) {
        const parsed = JSON.parse(cached.body);
        const serverNow = Number(response.headers.get("X-Room-Server-Now"));
        if (isRoomRead && Number.isFinite(serverNow) && serverNow > 0) parsed.serverNow = serverNow;
        return parsed as T;
      }
      if (!response.ok) {
        if (poolKey && (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410)) removePoolValidator(poolKey);
        if (method === "GET" && (response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxAttempts) {
          await sleep(450 * attempt, init?.signal);
          continue;
        }
        const body = await response.json().catch(() => ({}));
        throw new ApiError(body.error || `Request failed (${response.status})`, response.status, {
          requiresPasscode: Boolean(body.requiresPasscode),
          revoked: Boolean(body.revoked),
          code: typeof body.code === "string" ? body.code : undefined,
          disbanded: Boolean(body.disbanded) || response.status === 410,
        });
      }
      if (poolKey) {
        const body = await response.text();
        const parsed = JSON.parse(body) as T;
        const etag = response.headers.get("ETag");
        if (etag) savePoolValidator(poolKey, etag, body); else removePoolValidator(poolKey);
        return parsed;
      }
      return await response.json() as T;
    } catch (error) {
      lastError = error;
      const isNetworkRetry = method === "GET" && attempt < maxAttempts && error instanceof TypeError;
      if (init?.signal?.aborted || !isNetworkRetry) throw error;
      await sleep(450 * attempt, init?.signal);
    } finally {
      deadline.dispose();
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Network request failed.");
}

// Shared browser-only public route policy. Do not proxy arbitrary API paths or
// query-dependent resources through a cache that canonicalizes queries.
const edgeInFlight = new Map<string, Promise<unknown>>();
let edgeCooldownUntil = 0;
const routeCooldowns = new Map<string, number>();
function edgeFamily(path: string): string {
  const normalized = path.toLowerCase();
  return normalized.startsWith("/api/players/") ? "/api/players/*/images" : normalized;
}
export function isPublicEdgePath(path: string): boolean {
  return /^\/api\/(?:dashboard|teams|player-images\/status|players\/[a-z0-9-]{1,100}\/images)$/i.test(path);
}

export async function edgeRequest<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (isBrowserOffline()) throw new ApiError("You are offline. Reconnect before continuing.", 0);
  const cdnUrl = resolveCdnUrl();
  const family = edgeFamily(path);
  if (!cdnUrl || !isPublicEdgePath(path) || Date.now() < edgeCooldownUntil || Date.now() < (routeCooldowns.get(family) ?? 0)) {
    return request<T>(path, signal ? { signal } : undefined);
  }
  const run = async () => {
    if (signal?.aborted) throw signal.reason;
    const deadline = requestDeadline(1800, signal);
    try {
      const response = await fetch(`${cdnUrl}${path.replace(/^\/api/, "/edge-api")}`, {
        headers: { Accept: "application/json" }, credentials: "omit", redirect: "error",
        signal: deadline.signal,
      });
      if (response.ok && /^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") || "")) return await response.json() as T;
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("Retry-After"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(120000, Math.max(30000, retryAfter * 1000))
          : 30000;
        edgeCooldownUntil = Date.now() + waitMs;
      } else if (response.status >= 400 || response.ok) {
        routeCooldowns.set(family, Date.now() + 30000);
      }
      void response.body?.cancel().catch(() => {});
    } catch (error) {
      if (signal?.aborted) throw error;
      edgeCooldownUntil = Date.now() + 30000;
    } finally {
      deadline.dispose();
    }
    return request<T>(path, signal ? { signal } : undefined);
  };
  if (signal || typeof window === "undefined") return run();
  const existing = edgeInFlight.get(path);
  if (existing) return existing as Promise<T>;
  const promise = run().finally(() => edgeInFlight.delete(path));
  edgeInFlight.set(path, promise);
  return promise;
}
