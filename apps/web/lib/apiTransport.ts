import { resolveApiUrl, resolveCdnUrl } from "./apiUrls";

const ENV_CDN_URL = resolveCdnUrl();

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  if (method === "GET" && typeof window !== "undefined" && !init?.signal) {
    const roomMatch = path.match(/^\/api\/rooms\/([^/?#]+)/i);
    const pid = roomMatch ? window.localStorage.getItem(`boundary-pid-${decodeURIComponent(roomMatch[1]).toUpperCase()}`) || "" : "";
    const access = roomMatch ? window.sessionStorage.getItem(`boundary-access-${decodeURIComponent(roomMatch[1]).toUpperCase()}`) || "" : "";
    const dedupKey = `${resolveApiUrl()}|${path}|${pid}|${access}`;
    const active = inFlightGets.get(dedupKey);
    if (active) return active as Promise<T>;
    const promise = executeRequest<T>(path, init).finally(() => {
      if (inFlightGets.get(dedupKey) === promise) inFlightGets.delete(dedupKey);
    });
    inFlightGets.set(dedupKey, promise);
    return promise;
  }
  return executeRequest<T>(path, init);
}

async function executeRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 3 : 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const roomMatch = path.match(/^\/api\/rooms\/([^/?#]+)/i);
      const pidHeaders: Record<string, string> = {};
      if (roomMatch && typeof window !== "undefined") {
        const roomKey = decodeURIComponent(roomMatch[1]).toUpperCase();
        const pid = window.localStorage.getItem(`boundary-pid-${roomKey}`);
        if (pid) pidHeaders["x-participant-id"] = pid;
        const access = window.sessionStorage.getItem(`boundary-access-${roomKey}`);
        if (access) pidHeaders["x-room-access"] = access;
      }
      const headers = new Headers({ "Content-Type": "application/json", ...pidHeaders });
      new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
      const isRoomRead = /^\/api\/rooms\/[^/?#]+$/i.test(path);
      const poolKey = method === "GET" && typeof window !== "undefined" && (isRoomRead || /^\/api\/rooms\/[^/?#]+\/pool(?:\?|$)/i.test(path))
        ? JSON.stringify([resolveApiUrl(), path, headers.get("x-participant-id"), headers.get("x-room-access")]) : "";
      const cached = poolKey ? poolValidators.get(poolKey) : undefined;
      if (cached) headers.set("If-None-Match", cached.etag);
      const response = await fetch(`${resolveApiUrl()}${path}`, {
        ...init,
        headers,
        cache: "no-store",
        signal: init?.signal ?? AbortSignal.timeout(10000),
      });
      if (response.status === 304 && cached) {
        const parsed = JSON.parse(cached.body);
        const serverNow = Number(response.headers.get("X-Room-Server-Now"));
        if (isRoomRead && Number.isFinite(serverNow) && serverNow > 0) parsed.serverNow = serverNow;
        return parsed as T;
      }
      if (!response.ok) {
        if (poolKey && (response.status === 401 || response.status === 403 || response.status === 404)) removePoolValidator(poolKey);
        if (method === "GET" && (response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxAttempts) {
          await sleep(450 * attempt);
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
      return response.json() as Promise<T>;
    } catch (error) {
      lastError = error;
      const isNetworkRetry = method === "GET" && attempt < maxAttempts && error instanceof TypeError;
      if (!isNetworkRetry) throw error;
      await sleep(450 * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Network request failed.");
}

export async function edgeRequest<T>(path: string): Promise<T> {
  if (ENV_CDN_URL && path.startsWith("/api/")) {
    try {
      const edgePath = path.replace(/^\/api/, "/edge-api");
      const response = await fetch(`${ENV_CDN_URL}${edgePath}`, {
        headers: { Accept: "application/json" },
      });
      if (response.ok) return (await response.json()) as T;
    } catch {
      /* Fall back to origin API when edge cache is unreachable. */
    }
  }
  return request<T>(path);
}
