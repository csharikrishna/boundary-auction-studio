import { createHash, createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";

const ephemeralSecret = randomBytes(32).toString("hex");
function secret(): string {
  return process.env.PARTICIPANT_SESSION_SECRET || process.env.IMPORT_ADMIN_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ephemeralSecret;
}
function signature(prefix: string, roomId: string, nonce: string): string {
  return createHmac("sha256", secret())
    .update(`${prefix}:${roomId.trim().toUpperCase()}:${nonce}`)
    .digest("hex")
    .slice(0, 32);
}

export function issueParticipantCredential(roomId: string): string {
  const nonce = randomBytes(16).toString("hex");
  return `p1.${nonce}.${signature("p1", roomId, nonce)}`;
}

export function verifyParticipantCredential(roomId: string, raw: unknown): string {
  if (typeof raw !== "string" || !/^p1\.[a-f0-9]{32}\.[a-f0-9]{32}$/.test(raw)) return "";
  const [, nonce, sig] = raw.split(".");
  // Preserve p1 signature format backwards compatibility (room:nonce) while scoping p1 tokens cleanly.
  const expected = createHmac("sha256", secret()).update(`${roomId.trim().toUpperCase()}:${nonce}`).digest("hex").slice(0, 32);
  if (timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"))) return raw;
  const prefixed = signature("p1", roomId, nonce);
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(prefixed, "hex")) ? raw : "";
}

export function getParticipantTokenId(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  return "tok_" + createHash("sha256").update(raw.trim()).digest("hex").slice(0, 24);
}

export function issueRoomAccessToken(roomId: string): string {
  const nonce = randomBytes(16).toString("hex");
  return `r1.${nonce}.${signature("access", roomId, nonce)}`;
}

export function verifyRoomAccessToken(roomId: string, raw: unknown): boolean {
  if (typeof raw !== "string" || !/^r1\.[a-f0-9]{32}\.[a-f0-9]{32}$/.test(raw)) return false;
  const [, nonce, sig] = raw.split(".");
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(signature("access", roomId, nonce), "hex"));
}

export function hashRoomPasscode(roomId: string, passcode: string): string {
  const salt = randomBytes(16).toString("hex");
  const normalized = `${roomId.trim().toUpperCase()}:${passcode.trim()}`;
  const derived = scryptSync(normalized, salt, 32).toString("hex");
  return `scrypt1.${salt}.${derived}`;
}

export function verifyRoomPasscode(roomId: string, passcode: string, storedHash?: string | null): boolean {
  if (!storedHash || typeof passcode !== "string" || !/^scrypt1\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(storedHash)) {
    return false;
  }
  const [, salt, expectedHex] = storedHash.split(".");
  const normalized = `${roomId.trim().toUpperCase()}:${passcode.trim()}`;
  const derived = scryptSync(normalized, salt, 32);
  return timingSafeEqual(derived, Buffer.from(expectedHex, "hex"));
}

/** Bound libuv admission globally; avoid blocking the auction event loop or growing an unbounded queue. */
let activePasscodeWork = 0;
const MAX_PASSCODE_WORK = 4;
function derivePasscodeAsync(normalized: string, salt: string): Promise<Buffer> {
  if (activePasscodeWork >= MAX_PASSCODE_WORK) return Promise.reject(new Error("Passcode service busy; retry shortly."));
  activePasscodeWork++;
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(normalized, salt, 32, (error, key) => error ? reject(error) : resolve(key));
  }).finally(() => { activePasscodeWork--; });
}

export async function hashRoomPasscodeAsync(roomId: string, passcode: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await derivePasscodeAsync(`${roomId.trim().toUpperCase()}:${passcode.trim()}`, salt);
  return `scrypt1.${salt}.${derived.toString("hex")}`;
}
export async function verifyRoomPasscodeAsync(roomId: string, passcode: string, storedHash?: string | null): Promise<boolean> {
  if (!storedHash || typeof passcode !== "string" || !/^scrypt1\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(storedHash)) return false;
  const [, salt, expected] = storedHash.split(".");
  const derived = await derivePasscodeAsync(`${roomId.trim().toUpperCase()}:${passcode.trim()}`, salt);
  return timingSafeEqual(derived, Buffer.from(expected, "hex"));
}
