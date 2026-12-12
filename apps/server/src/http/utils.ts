import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { ServerEnv } from "../infra/env.js";

export function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) code += chars[randomInt(chars.length)];
  return code;
}

export function asyncRoute(fn: (req: Request, res: Response) => Promise<unknown> | unknown) {
  return (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unexpected server error.";
}

export function isAuthorizedAdmin(req: Request, res: Response, env: ServerEnv): boolean {
  const provided = req.header("x-admin-key") || "";
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "");
  if (env.importAdminKey || env.nodeEnv !== "development" || process.env.ALLOW_LOCAL_ADMIN_BYPASS !== "true" || !local || req.headers["x-forwarded-for"]) {
    if (!env.importAdminKey || !provided) {
      res.status(401).json({ error: "A valid x-admin-key is required." });
      return false;
    }
    const a = createHash("sha256").update(provided).digest();
    const b = createHash("sha256").update(env.importAdminKey).digest();
    if (!timingSafeEqual(a, b)) {
      res.status(401).json({ error: "A valid x-admin-key is required." });
      return false;
    }
  }
  return true;
}

export function requireAdmin(env: ServerEnv) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isAuthorizedAdmin(req, res, env)) next();
  };
}

/** Reject overload before buffering uploads; release on completion or disconnect. */
export function limitConcurrentUploads(max = 2) {
  let active = 0;
  return (_req: Request, res: Response, next: NextFunction) => {
    if (active >= max) { res.status(429).json({ error: "Upload capacity reached. Try again shortly." }); return; }
    active++;
    let released = false;
    const release = () => { if (!released) { released = true; active--; } };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
}

export const uploadCapacity = limitConcurrentUploads();



/** Express JSON parser errors can carry the entire submitted body, including credentials. */
export function safeBodyParserError(error: unknown): { status: number; message: string } | null {
  if (!error || typeof error !== "object") return null;
  const type = (error as { type?: unknown }).type;
  if (type === "entity.parse.failed") return { status: 400, message: "Malformed JSON request." };
  if (type === "entity.too.large") return { status: 413, message: "Request body too large." };
  if (type === "request.aborted" || type === "request.size.invalid") return { status: 400, message: "Invalid request body." };
  return null;
}
