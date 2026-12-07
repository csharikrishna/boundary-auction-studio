import { readFile, writeFile, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { AuctionSnapshot, Player } from "../types.js";

const defaultSeedPath = fileURLToPath(new URL("../../../../data/auction-snapshot.json", import.meta.url));
const defaultProfilesPath = fileURLToPath(new URL("../../../../data/player-profiles.json", import.meta.url));

type ProfileEntry = {
  battingStyle?: string | null;
  bowlingStyle?: string | null;
  bowlingCategory?: string | null;
  specialization?: string;
  lastLoScore?: number;
  lastAuctionPriceLakh?: number | null;
  lastAuctionTeamCode?: string | null;
  lastAuctionBidCount?: number;
};

export type PlayerUpsertInput = {
  name: string;
  role: string;
  country: string;
  basePrice: number;
  set: string;
  isCapped: boolean;
  isOverseas: boolean;
  battingStyle?: string | null;
  bowlingStyle?: string | null;
  bowlingCategory?: string | null;
  specialization?: string;
  lastLoScore?: number;
};

function slugifyPlayerId(name: string, existingIds: Set<string>): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "player";
  if (!existingIds.has(base)) return base;
  let counter = 2;
  while (existingIds.has(`${base}-${counter}`)) counter += 1;
  return `${base}-${counter}`;
}

export class DataRepository {
  private snapshot: AuctionSnapshot | null = null;
  private persistChain: Promise<void> = Promise.resolve();
  private mutationChain: Promise<unknown> = Promise.resolve();
  private readonly seedPath: string;
  private readonly profilesPath: string;

  constructor(paths?: { seedPath?: string; profilesPath?: string }) {
    this.seedPath = paths?.seedPath || defaultSeedPath;
    this.profilesPath = paths?.profilesPath || defaultProfilesPath;
  }

  async load(): Promise<AuctionSnapshot> {
    const raw = await readFile(this.seedPath, "utf8");
    const loaded = JSON.parse(raw) as AuctionSnapshot;
    try {
      const profilesRaw = await readFile(this.profilesPath, "utf8");
      const parsed = JSON.parse(profilesRaw) as { profiles?: Record<string, ProfileEntry> };
      const profiles = parsed.profiles || {};
      loaded.players = loaded.players.map((player) => {
        const profile = profiles[player.id];
        return profile ? { ...player, ...profile } : player;
      });
    } catch { /* player-profiles.json is optional */ }
    this.snapshot = loaded;
    return this.snapshot;
  }

  get(): AuctionSnapshot {
    if (!this.snapshot) throw new Error("Auction data has not been loaded yet.");
    return this.snapshot;
  }

  replace(snapshot: AuctionSnapshot): void {
    this.snapshot = snapshot;
  }

  /** Creates or updates a canonical auction player and optionally persists changes to JSON seed files. */
  async upsertPlayer(
    input: PlayerUpsertInput,
    opts?: { playerId?: string; persist?: boolean; beforeCommit?: (player: Player) => Promise<void> },
  ): Promise<{ player: Player; isNew: boolean }> {
    const task = this.mutationChain.then(() => this.applyPlayerMutation(input, opts));
    this.mutationChain = task.catch(() => {});
    return task;
  }

  private async applyPlayerMutation(input: PlayerUpsertInput, opts?: { playerId?: string; persist?: boolean; beforeCommit?: (player: Player) => Promise<void> }): Promise<{player: Player; isNew: boolean}> {
    const snapshot = this.get();
    const cleanName = input.name.trim().replace(/\s+/g, " ");
    if (cleanName.length < 2 || cleanName.length > 60) {
      throw new Error("Player name must be between 2 and 60 characters.");
    }

    const existingIndex = opts?.playerId
      ? snapshot.players.findIndex((item) => item.id === opts.playerId)
      : -1;

    if (opts?.playerId && existingIndex === -1) {
      throw new Error("Player not found.");
    }

    let updatedPlayer: Player;
    let isNew = false;

    if (existingIndex >= 0) {
      const prev = snapshot.players[existingIndex];
      updatedPlayer = {
        ...prev,
        name: cleanName,
        role: input.role.trim() || prev.role,
        country: input.country.trim().toUpperCase() || prev.country,
        basePrice: input.basePrice,
        set: input.set.trim() || prev.set,
        isCapped: input.isCapped,
        isOverseas: input.isOverseas,
        battingStyle: input.battingStyle !== undefined ? input.battingStyle : prev.battingStyle,
        bowlingStyle: input.bowlingStyle !== undefined ? input.bowlingStyle : prev.bowlingStyle,
        bowlingCategory: input.bowlingCategory !== undefined ? input.bowlingCategory : prev.bowlingCategory,
        specialization: input.specialization !== undefined ? input.specialization : prev.specialization,
        lastLoScore: input.lastLoScore !== undefined ? input.lastLoScore : prev.lastLoScore,
      };

    } else {
      isNew = true;
      const existingIds = new Set(snapshot.players.map((item) => item.id));
      const maxAuctionIndex = snapshot.players.reduce((max, item) => Math.max(max, item.auctionIndex || 0), 0);
      updatedPlayer = {
        auctionIndex: maxAuctionIndex + 1,
        id: slugifyPlayerId(cleanName, existingIds),
        name: cleanName,
        role: input.role.trim() || "All-Rounder",
        country: input.country.trim().toUpperCase() || "IND",
        basePrice: input.basePrice,
        set: input.set.trim() || "Uncapped / Custom Set",
        isCapped: input.isCapped,
        isOverseas: input.isOverseas,
        battingStyle: input.battingStyle ?? null,
        bowlingStyle: input.bowlingStyle ?? null,
        bowlingCategory: input.bowlingCategory ?? null,
        specialization: input.specialization || `${input.role.trim() || "All-Rounder"}`,
        lastLoScore: input.lastLoScore ?? 78,
        auctionStatus: "pending",
      };

    }

    await opts?.beforeCommit?.(updatedPlayer);
    if (existingIndex >= 0) snapshot.players[existingIndex] = updatedPlayer;
    else snapshot.players.push(updatedPlayer);
    if (opts?.persist !== false) {
      await this.persistPlayerMutation(snapshot, updatedPlayer);
    }
    return { player: updatedPlayer, isNew };
  }

  private persistPlayerMutation(snapshot: AuctionSnapshot, player: Player): Promise<void> {
    const task = this.persistChain.then(async () => {
      await writeFile(this.seedPath + ".tmp", JSON.stringify(snapshot, null, 2), "utf8");
      await rename(this.seedPath + ".tmp", this.seedPath);
      try {
        const profilesRaw = await readFile(this.profilesPath, "utf8");
        const parsed = JSON.parse(profilesRaw) as { profiles?: Record<string, ProfileEntry>; [key: string]: unknown };
        if (parsed && typeof parsed === "object") {
          if (!parsed.profiles) parsed.profiles = {};
          parsed.profiles[player.id] = {
            ...(parsed.profiles[player.id] || {}),
            battingStyle: player.battingStyle ?? null,
            bowlingStyle: player.bowlingStyle ?? null,
            bowlingCategory: player.bowlingCategory ?? null,
            specialization: player.specialization,
            lastLoScore: player.lastLoScore,
          };
          await writeFile(this.profilesPath, JSON.stringify(parsed, null, 2), "utf8");
        }
      } catch {
        // Optional profiles file missing or read-only in custom setups.
      }
    });
    this.persistChain = task.catch(() => {});
    return task;
  }
}
