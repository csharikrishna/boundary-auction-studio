import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import ExcelJS from "exceljs";
import type { ServerEnv } from "../infra/env.js";

export function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) code += chars[Math.floor(Math.random() * chars.length)];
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
  if (env.nodeEnv === "production") {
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

export function readCell(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value && value.result !== undefined) return String(value.result);
    if ("richText" in value && Array.isArray(value.richText)) return value.richText.map((part) => part.text).join("");
  }
  return String(value);
}
