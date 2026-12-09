import { z } from "zod";
import { isAllowedWebhookDestination } from "../auction/rules.js";

export const roomCreateSchema = z.object({
  roomId: z.string().min(4).max(16).regex(/^[a-zA-Z0-9-]+$/).optional(),
  creator: z.object({ managerName: z.string().trim().min(2).max(24), teamCode: z.string().trim().min(2).max(5).toUpperCase() }).optional(),
  bidTimerSeconds: z.number().int().min(5).max(60).default(10),
  startingPurseLakh: z.number().int().min(1000).max(50000).default(12000),
  bidIncrementLakh: z.number().int().min(5).max(500).default(20),
  maxSquadSize: z.number().int().min(11).max(30).default(25),
  maxOverseasPlayers: z.number().int().min(1).max(10).default(8),
  auctionMode: z.enum(["mega", "mini", "quick"]).default("mega"),
  bidIncrementMode: z.enum(["fixed", "ipl"]).default("ipl"),
  autoAdvanceSeconds: z.number().int().min(0).max(15).default(3),
  aiBotsEnabled: z.boolean().default(false),
  aiDifficulty: z.enum(["beginner", "pro", "elite"]).optional(),
  isPrivate: z.boolean().default(false),
  isOpenMatchmaking: z.boolean().optional(),
  openRoom: z.boolean().optional(),
  isTestRoom: z.boolean().default(false),
  roomPasscode: z.string().trim().min(4).max(32).optional().or(z.literal("")),
  webhookUrl: z
    .string()
    .url()
    .max(300)
    .refine((val) => isAllowedWebhookDestination(val), "Use a supported Discord or Slack HTTPS webhook URL.")
    .optional()
    .or(z.literal("")),
  extraTeams: z
    .array(
      z.object({
        code: z.string().min(2).max(5),
        name: z.string().min(2).max(32),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      }),
    )
    .max(5)
    .optional(),
});
