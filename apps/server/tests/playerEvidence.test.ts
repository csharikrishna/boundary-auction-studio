import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AuctionEngine } from "../src/auction/engine.js";
import { createPlayerEvidenceProvider, getDefaultEvidenceDiagnostics, getDefaultEvidenceProvider, resolveRoomEvidenceProvider } from "../src/auction/ai/playerEvidence.js";
import { observeIpl, decideIpl } from "../src/auction/ai/ipl-adapter.js";
import { completeAuctionState } from "../src/auction/lotLifecycle.js";
import { rankFranchises, selectBestPlayingXI } from "../src/auction/ranking.js";
import { projectArchive } from "../src/exports/projection.js";
import { issueParticipantCredential } from "../src/infra/participantSession.js";
import type { AuctionSnapshot, Purchase } from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const snapshot = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../data/auction-snapshot.json"), "utf8"),
) as AuctionSnapshot;

test("playerEvidence is score-free unknown when no evidence report is supplied", () => {
  const provider = createPlayerEvidenceProvider(null);
  assert.equal(provider.evaluate("pat-cummins").status, "unknown");
  assert.equal(provider.evaluate("non-existent").status, "unknown");
});

test("createPlayerEvidenceProvider maps verified evidence cleanly and keeps unverified players unknown", () => {
  const provider = createPlayerEvidenceProvider({
    provenance: {
      catalogSha256: "abcdef1234567890",
      evidenceLicense: "Cricsheet Open Data (CC BY 4.0)",
      cutoffMaxSeason: 2026,
    },
    records: {
      "pat-cummins": {
        playerId: "pat-cummins",
        status: "verified_raw_evidence",
        sampleEvents: 480,
        uncertainty: 0.33,
        valuation: { score: 0.82, confidence: 0.67, role: "bowl" },
      },
      "unknown-player": {
        playerId: "unknown-player",
        status: "unknown",
      },
    },
  });

  assert.match(provider.sourceVersion, /^evidence-v2-[a-f0-9]{64}$/);
  const verified = provider.evaluate("pat-cummins");
  assert.equal(verified.status, "verified");
  if (verified.status === "verified") {
    assert.equal(verified.score, 0.82);
    assert.equal(verified.uncertainty, 0.33);
    assert.equal(verified.sampleSize, 480);
    assert.equal(verified.provenance, "Cricsheet Open Data (CC BY 4.0)");
  }
  assert.equal(provider.evaluate("unknown-player").status, "unknown");
});

test("ranking and observeIpl integrate verified evidence without using auction price as quality", () => {
  const provider = createPlayerEvidenceProvider({
    provenance: { catalogSha256: "deadbeef1234", evidenceLicense: "Cricsheet Open Data (CC BY 4.0)" },
    records: {
      p1: { playerId: "p1", status: "verified_raw_evidence", sampleEvents: 600, uncertainty: 0.1, valuation: { score: 0.9, confidence: 0.9, role: "bat" } },
      p2: { playerId: "p2", status: "verified_raw_evidence", sampleEvents: 600, uncertainty: 0.1, valuation: { score: 0.2, confidence: 0.9, role: "bat" } },
    },
  });

  // p2 cost 10x more in auction, but p1 has much higher verified cricket evidence
  const mkPurchase = (id: string, priceLakh: number, role = "Batsman"): Purchase => ({
    playerId: id,
    playerName: id,
    role,
    nationality: "IND",
    isOverseas: false,
    isCapped: false,
    auctionSet: "Set 1",
    teamCode: "CSK",
    teamName: "Chennai Super Kings",
    managerLabel: "Host",
    priceLakh,
    lotNumber: 1,
    timestamp: new Date().toISOString(),
  });

  const squad = [
    mkPurchase("p1", 30),
    mkPurchase("p2", 1500),
    ...Array.from({ length: 10 }, (_, i) => mkPurchase(`fill-${i}`, 50, i < 2 ? "Wicketkeeper" : i < 5 ? "Bowler" : "All-Rounder")),
  ];
  const xi = selectBestPlayingXI(squad, 4, provider);
  assert.equal(xi.some((p) => p.playerId === "p1"), true);

  const engine = new AuctionEngine(snapshot);
  engine.createRoom("EVID1", {
    bidTimerSeconds: 20,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    aiBotsEnabled: true,
    aiDifficulty: "elite",
  });
  const pHost = issueParticipantCredential("EVID1");
  engine.joinRoom("EVID1", { participantId: pHost, managerName: "Host", teamCode: "CSK" });
  engine.start("EVID1", pHost);
  const state = engine.getState("EVID1");
  const obs = observeIpl(state, engine.exportRoomSnapshot("EVID1", { omitDefaultQueue: false })!.queue!, [], 1234, Date.now(), { evidenceProvider: provider });
  assert.ok(obs && obs.evidenceProvider === provider);
  const dec = decideIpl(state, engine.exportRoomSnapshot("EVID1", { omitDefaultQueue: false })!.queue!, [], 1234, Date.now(), { evidenceProvider: provider });
  assert.ok(dec.kind === "bid" || dec.kind === "wait" || dec.kind === "withdraw");

  const ranked = rankFranchises(state.teams, 12000, provider);
  assert.equal(ranked.length, state.teams.length);

  // Exercise the production completion function, not merely the optional ranking parameter.
  const completion = structuredClone(state);
  completion.teams[0].squad = squad;
  const final = completeAuctionState(completion, provider);
  const result = final.find(entry => entry.teamCode === completion.teams[0].code)!;
  assert.equal(result.mvpSigning?.playerId, "p1");
  assert.deepEqual(completion.leaderboard, final);
  assert.equal(completion.status, "complete");

  // Completed archives preserve completion-time rankings even if evidence updates later.
  const updatedProvider = createPlayerEvidenceProvider({
    provenance: { catalogSha256: "newsha999999", evidenceLicense: "Cricsheet Open Data (CC BY 4.0)" },
    records: {
      p1: { playerId: "p1", status: "verified_raw_evidence", sampleEvents: 600, uncertainty: 0.1, valuation: { score: 0.05, confidence: 0.9, role: "bat" } },
      p2: { playerId: "p2", status: "verified_raw_evidence", sampleEvents: 600, uncertainty: 0.1, valuation: { score: 0.95, confidence: 0.9, role: "bat" } },
    },
  });
  const preserved = completeAuctionState(completion, updatedProvider);
  assert.deepEqual(preserved, final);
  const archive = projectArchive(completion, new Date().toISOString(), null);
  assert.equal(archive.rankings[0].code, final[0].teamCode);
  assert.equal(archive.rankings[0].score, final[0].totalScore);
});

test("playerEvidence hardens against malformed/stale artifacts, invalid numbers, and exposes non-sensitive diagnostics", () => {
  const malformed = createPlayerEvidenceProvider([] as unknown as null);
  assert.equal(malformed.diagnostics.status, "malformed_artifact");
  assert.equal(malformed.evaluate("virat-kohli").status, "unknown");

  const stale = createPlayerEvidenceProvider(
    {
      provenance: { catalogSha256: "old-sha", evidenceLicense: "Cricsheet Open Data (CC BY 4.0)" },
      records: {
        "virat-kohli": { playerId: "virat-kohli", status: "verified_raw_evidence", sampleEvents: 500, uncertainty: 0.1, valuation: { score: 0.9, confidence: 0.9, role: "bat" } },
      },
    },
    { expectedCatalogSha256: "current-sha" },
  );
  assert.equal(stale.diagnostics.status, "stale_catalog");
  assert.equal(stale.diagnostics.catalogSha256Match, false);
  assert.equal(stale.evaluate("virat-kohli").status, "unknown");

  const badRecords = createPlayerEvidenceProvider({
    provenance: { catalogSha256: "good-sha123456", evidenceLicense: "Cricsheet Open Data (CC BY 4.0)" },
    records: {
      nanScore: { playerId: "nanScore", status: "verified_raw_evidence", sampleEvents: 100, uncertainty: 0.2, valuation: { score: Number.NaN, confidence: 0.8, role: "bat" } },
      zeroSample: { playerId: "zeroSample", status: "verified_raw_evidence", sampleEvents: 0, uncertainty: 0.2, valuation: { score: 0.8, confidence: 0.8, role: "bat" } },
      outOfRange: { playerId: "outOfRange", status: "verified_raw_evidence", sampleEvents: 100, uncertainty: 1.5, valuation: { score: 0.8, confidence: 0.8, role: "bat" } },
      mismatchId: { playerId: "other", status: "verified_raw_evidence", sampleEvents: 100, uncertainty: 0.2, valuation: { score: 0.8, confidence: 0.8, role: "bat" } },
    },
  });
  assert.equal(badRecords.diagnostics.status, "active");
  assert.equal(badRecords.diagnostics.invalidRecordsSkipped, 4);
  assert.equal(badRecords.diagnostics.verifiedRecords, 0);
  assert.equal(badRecords.evaluate("nanScore").status, "unknown");
  assert.equal(badRecords.evaluate("zeroSample").status, "unknown");
  assert.equal(badRecords.evaluate("outOfRange").status, "unknown");
  assert.equal(badRecords.evaluate("mismatchId").status, "unknown");
  assert.equal(badRecords.evaluate("toString").status, "unknown");

  const defaultProvider = getDefaultEvidenceProvider();
  const diag = getDefaultEvidenceDiagnostics();
  assert.equal(diag.status, "active");
  assert.equal(diag.catalogSha256Match, true);
  assert.match(diag.artifactSha256 ?? "", /^[a-f0-9]{64}$/);
  assert.equal(diag.invalidRecordsSkipped, 0);
  assert.ok(diag.verifiedRecords > 0);
  assert.equal(defaultProvider.evaluate("unknown-nonexistent-player").status, "unknown");
});

test("evidence versions bind effective statistics and reject coerced numeric values", () => {
  const record = {playerId:"p",status:"verified_raw_evidence",sampleEvents:100,uncertainty:0.2,valuation:{score:0.8,confidence:0.8,role:"bat"}};
  const provenance = {catalogSha256:"same-catalog", evidenceLicense:"fixture"};
  const make = (rec: unknown) => createPlayerEvidenceProvider({provenance,records:{p:rec}} as Parameters<typeof createPlayerEvidenceProvider>[0]);
  const a = make(record);
  assert.equal(a.evaluate("p").status,"verified");
  assert.equal(a.sourceVersion,make(structuredClone(record)).sourceVersion);
  assert.notEqual(a.sourceVersion,make({...record,valuation:{...record.valuation,score:0.7}}).sourceVersion);
  for (const rec of [
    {...record,sampleEvents:"100"}, {...record,sampleEvents:1.5},
    {...record,uncertainty:null}, {...record,uncertainty:false},
    {...record,playerId:undefined}, {...record,valuation:{...record.valuation,score:"0.8"}},
    {...record,valuation:{...record.valuation,score:null}},
  ]) {
    const provider = make(rec);
    assert.equal(provider.evaluate("p").status,"unknown");
    assert.equal(provider.diagnostics.invalidRecordsSkipped,1);
  }
});

test("room pins evidence across snapshot recovery and rejects missing versions before hydration", () => {
  const engine=new AuctionEngine(snapshot);
  const settings={bidTimerSeconds:20,startingPurseLakh:12000,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick" as const,aiBotsEnabled:true};
  const created=engine.createRoom("PINNED",settings);
  assert.equal(created.evidenceVersion,getDefaultEvidenceProvider().sourceVersion);
  const persisted=engine.exportRoomSnapshot("PINNED",{omitDefaultQueue:true})!;
  const recovered=new AuctionEngine(snapshot);
  recovered.hydrateRoomSnapshot(persisted);
  assert.equal(recovered.getState("PINNED").evidenceVersion,created.evidenceVersion);
  const missing=structuredClone(persisted);
  missing.state.roomId="MISSING";
  missing.state.evidenceVersion="evidence-v2-"+"f".repeat(64);
  assert.throws(()=>recovered.hydrateRoomSnapshot(missing),/evidence version unavailable/);
  assert.equal(recovered.hasRoom("MISSING"),false);
  assert.throws(()=>resolveRoomEvidenceProvider("../player-evidence.json"),/Unsupported/);
  assert.equal(resolveRoomEvidenceProvider("score-free-v1").evaluate("pat-cummins").status,"unknown");
  const incompatible=structuredClone(persisted.state);
  incompatible.evidenceVersion=missing.state.evidenceVersion;
  assert.throws(()=>completeAuctionState(incompatible),/evidence version unavailable/);
  assert.equal(incompatible.status,"waiting");
});

test("retained and legacy rooms use the prior release evidence; new rooms use reviewed refresh",()=>{
  const old=resolveRoomEvidenceProvider("evidence-v2-cde5868e79aae7a5da654ca43ff3c8f412c9cd961bdc02144e562c11a2b015d3");
  const current=getDefaultEvidenceProvider();
  assert.equal(resolveRoomEvidenceProvider().sourceVersion,old.sourceVersion);
  assert.notEqual(old.sourceVersion,current.sourceVersion);
  assert.equal(old.diagnostics.verifiedRecords,83);
  assert.equal(current.diagnostics.verifiedRecords,181);
  assert.equal(old.evaluate("pat-cummins").status,"unknown");
  assert.equal(current.evaluate("pat-cummins").status,"verified");
  assert.equal(current.evaluate("virat-kohli").status,"verified");
  assert.equal(current.evaluate("lalit-yadav").status,"unknown");
  let stable=0;
  for(const p of snapshot.players){
    const a=old.evaluate(p.id),b=current.evaluate(p.id);
    if(a.status==="verified"&&b.status==="verified"){
      assert.equal(a.score,b.score);assert.equal(a.uncertainty,b.uncertainty);assert.equal(a.sampleSize,b.sampleSize);stable++;
    }
  }
  assert.equal(stable,82);
});
