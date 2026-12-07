import type { Express, Request, Response } from "express";
import type { AuctionEngine } from "../auction/engine.js";
import type { DataRepository } from "../data/repository.js";
import type { ServerEnv } from "../infra/env.js";
import type { PlayerIntelligenceService } from "../research/playerIntelligence.js";

export function registerExperimentalRoutes(
  app: Express,
  deps: {
    env: ServerEnv;
    engine: AuctionEngine;
    repository: DataRepository;
    intelligence: PlayerIntelligenceService;
  },
): void {
  const guardEnabled = (_req: Request, res: Response): boolean => {
    if (!deps.env.enableExperimentalPlayerIntelligence) {
      res.status(404).json({ error: "Experimental player intelligence is disabled." });
      return false;
    }
    return true;
  };

  app.get("/api/experimental/player-intelligence/summary", (req, res) => {
    if (!guardEnabled(req, res)) return;
    const summary = deps.intelligence.getSummary();
    if (!summary) {
      res.status(503).json({ error: "Experimental ratings dataset not loaded." });
      return;
    }
    res.json(summary);
  });

  app.get("/api/experimental/player-intelligence/player/:id", (req, res) => {
    if (!guardEnabled(req, res)) return;
    const id = String(req.params.id || "").trim();
    const profile = deps.intelligence.getPlayerProfile(id);
    const catalogPlayer = deps.repository.get().players.find((p) => p.id === id) || null;
    if (!profile && !catalogPlayer) {
      res.status(404).json({ error: "Player not found." });
      return;
    }
    res.json({
      experimental: true,
      profile,
      priceRecommendation: catalogPlayer ? deps.intelligence.recommendAuctionPrice(catalogPlayer) : null,
    });
  });

  app.get("/api/experimental/player-intelligence/compare", (req, res) => {
    if (!guardEnabled(req, res)) return;
    const a = String(req.query.a || "").trim();
    const b = String(req.query.b || "").trim();
    const comparison = deps.intelligence.comparePlayers(a, b);
    if (!comparison) {
      res.status(404).json({ error: "One or both players could not be found in experimental ratings." });
      return;
    }
    res.json({ experimental: true, ...comparison });
  });

  app.get("/api/experimental/rooms/:roomId/insights", (req, res) => {
    if (!guardEnabled(req, res)) return;
    try {
      const state = deps.engine.getState(String(req.params.roomId || ""));
      const currentPlayer = state.currentAuction?.player || null;
      const teamInsights = state.teams.map((team) => ({
        teamCode: team.code,
        teamName: team.name,
        ...deps.intelligence.evaluateSquad(team.squad, team.maxOverseasPlayers),
      }));
      res.json({
        experimental: true,
        roomId: state.roomId,
        currentLotGuidance: currentPlayer
          ? {
              playerId: currentPlayer.id,
              name: currentPlayer.name,
              profile: deps.intelligence.getPlayerProfile(currentPlayer.id),
              recommendation: deps.intelligence.recommendAuctionPrice(
                currentPlayer,
                state.currentAuction?.currentBidLakh,
              ),
            }
          : null,
        teams: teamInsights,
      });
    } catch {
      res.status(404).json({ error: "Room not found." });
    }
  });
}
