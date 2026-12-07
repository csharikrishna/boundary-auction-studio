import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ephemeralSecret = randomBytes(32).toString("hex");
function secret(): string {
  return process.env.PARTICIPANT_SESSION_SECRET || process.env.IMPORT_ADMIN_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ephemeralSecret;
}
function signature(roomId: string, nonce: string): string {
  return createHmac("sha256", secret()).update(roomId.trim().toUpperCase() + ":" + nonce).digest("hex").slice(0, 32);
}
export function issueParticipantCredential(roomId: string): string {
  const nonce = randomBytes(16).toString("hex");
  return "p1." + nonce + "." + signature(roomId, nonce);
}
export function verifyParticipantCredential(roomId: string, raw: unknown): string {
  if (typeof raw !== "string" || !/^p1\.[a-f0-9]{32}\.[a-f0-9]{32}$/.test(raw)) return "";
  const [, nonce, sig] = raw.split(".");
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(signature(roomId, nonce), "hex")) ? raw : "";
}
