import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { DataRepository } from "../src/data/repository.js";
import type { AuctionSnapshot } from "../src/types.js";

const realSnapshotPath = new URL("../../../data/auction-snapshot.json", import.meta.url);

test("repository creates & updates players cleanly and syncs live AuctionEngine pools", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "boundary-gallery-test-"));
  try {
    const tempSeedPath = path.join(tempDir, "auction-snapshot.json");
    const tempProfilesPath = path.join(tempDir, "player-profiles.json");
    const seedRaw = await readFile(realSnapshotPath, "utf8");
    const parsedSeed = JSON.parse(seedRaw) as AuctionSnapshot;
    await writeFile(tempSeedPath, seedRaw, "utf8");
    await writeFile(tempProfilesPath, JSON.stringify({ profiles: {} }, null, 2), "utf8");

    const repo = new DataRepository({ seedPath: tempSeedPath, profilesPath: tempProfilesPath });
    const loaded = await repo.load();
    const initialCount = loaded.players.length;

    const engine = new AuctionEngine(loaded);
    engine.start("STARTER", SYSTEM_ACTOR);

    const duplicateSlug = await repo.upsertPlayer({
      name: "Priyansh Arya",
      role: "Batsman",
      country: "ind",
      basePrice: 30,
      set: "Uncapped Batters",
      isCapped: false,
      isOverseas: false,
    });
    assert.equal(duplicateSlug.player.id, "priyansh-arya-2");

    const created = await repo.upsertPlayer({
      name: "Aarav Verma",
      role: "Batsman",
      country: "ind",
      basePrice: 30,
      set: "Uncapped Batters",
      isCapped: false,
      isOverseas: false,
      battingStyle: "Left-handed",
      specialization: "LHB · Powerplay Opener",
      lastLoScore: 84,
    });

    assert.equal(created.isNew, true);
    assert.equal(created.player.id, "aarav-verma");
    assert.equal(created.player.country, "IND");
    assert.equal(repo.get().players.length, initialCount + 2);

    engine.syncUpsertedPlayer(created.player, created.isNew);
    const poolAfterCreate = engine.getPool("STARTER", { status: "all", q: "Aarav Verma" });
    assert.equal(poolAfterCreate.total, 1);
    assert.equal(poolAfterCreate.items[0]?.basePrice, 30);

    const updated = await repo.upsertPlayer(
      {
        name: "Aarav Verma",
        role: "Batsman",
        country: "IND",
        basePrice: 75,
        set: "Emerging Stars",
        isCapped: true,
        isOverseas: false,
        battingStyle: "Left-handed",
        specialization: "LHB · Aggressive Opener",
        lastLoScore: 89,
      },
      { playerId: created.player.id },
    );

    assert.equal(updated.isNew, false);
    assert.equal(updated.player.basePrice, 75);
    assert.equal(updated.player.lastLoScore, 89);

    engine.syncUpsertedPlayer(updated.player, false);
    const poolAfterEdit = engine.getPool("STARTER", { status: "all", q: "Aarav Verma" });
    assert.equal(poolAfterEdit.items[0]?.basePrice, 75);
    assert.equal(poolAfterEdit.items[0]?.set, "Emerging Stars");

    // Verify persistence on reload
    const repoReloaded = new DataRepository({ seedPath: tempSeedPath, profilesPath: tempProfilesPath });
    const reloaded = await repoReloaded.load();
    const persisted = reloaded.players.find((item) => item.id === "aarav-verma");
    assert.equal(persisted?.basePrice, 75);
    assert.equal(persisted?.lastLoScore, 89);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
