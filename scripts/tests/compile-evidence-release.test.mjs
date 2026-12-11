import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { compileApprovedEvidence } from "../lib/compile-evidence-release.mjs";

const hash=s=>createHash("sha256").update(s).digest("hex");
const skill=(score,confidence,events=200)=>({raw_score:score,confidence,adjusted_score:50+confidence*(score-50),
  weighted_events:events,matches:20});
const make=()=>{
  const research={version:"contextual-career-research-v1",status:"research_only_not_for_production",as_of:"2026-12-11",
    current_players:[{player_id:"p",registry_id:"r1",role:"ar",provisional_eligible:true,
      batting:{current:skill(90,.5)},bowling:{current:skill(70,.8)}},
      {player_id:"q",registry_id:"r2",role:"bat",provisional_eligible:false,batting:null,bowling:null}],
    master_candidates:[{registry_id:"r3",batting:{current:skill(80,.9)}}]};
  const catalog={players:[{id:"p",role:"All-Rounder"},{id:"q",role:"Batsman"},{id:"z",role:"Batter"}]};
  const researchRaw=JSON.stringify(research),catalogRaw=JSON.stringify(catalog);
  const manifest={status:"approved_for_release",mode:"current",reviewer:"synthetic test reviewer",
    researchSha256:hash(researchRaw),catalogSha256:hash(catalogRaw),
    gates:{identityReviewed:true,sourceRightsCleared:true,statisticalReviewPassed:true,fairnessPassed:true,integrationPassed:true},
    approvedPlayers:[{playerId:"p",registryId:"r1",role:"ar",pool:"current"}]};
  return {researchRaw,catalogRaw,manifest,research,catalog};
};
test("research is blocked unless explicit reviewed release manifest matches hashes",()=>{
  const f=make();
  assert.throws(()=>compileApprovedEvidence({...f,manifest:null}),/approval/);
  assert.throws(()=>compileApprovedEvidence({...f,manifest:{...f.manifest,gates:{}}}),/approval/);
  assert.throws(()=>compileApprovedEvidence({...f,researchRaw:f.researchRaw+" "}),/digest/);
});
test("all-rounder combination reproduces once-shrunk score and preserves unknowns",()=>{
  const f=make(),r=compileApprovedEvidence(f),p=r.records.p;
  assert.equal(p.status,"verified_raw_evidence");
  assert.equal(p.sampleEvents,400);
  assert.ok(Math.abs(100*(.5+(1-p.uncertainty)*(p.valuation.score-.5))-68)<1e-9);
  assert.equal(r.records.q.status,"unknown");assert.equal(r.records.z.status,"unknown");
  assert.equal(r.provenance.catalogSha256,hash(f.catalogRaw));
});
test("explicitly reviewed historical mappings may compile, unreviewed current data may not",()=>{
  const f=make();
  f.manifest.approvedPlayers.push({playerId:"q",registryId:"r2",role:"bat",pool:"current"},
    {playerId:"z",registryId:"r3",role:"bat",pool:"historical"});
  const r=compileApprovedEvidence(f);
  assert.equal(r.records.q.status,"unknown");
  assert.equal(r.records.z.status,"verified_raw_evidence");
  assert.equal(r.records.z.valuation.score,.8);
});
test("duplicate registry ownership, role mismatch and tampered adjusted scores fail closed",()=>{
  const f=make();
  f.manifest.approvedPlayers.push({playerId:"z",registryId:"r1",role:"bat",pool:"historical"});
  assert.throws(()=>compileApprovedEvidence(f),/duplicate/);
  f.manifest.approvedPlayers.pop();f.manifest.approvedPlayers[0].role="bat";
  assert.throws(()=>compileApprovedEvidence(f),/Role/);
  f.manifest.approvedPlayers[0].role="ar";
  f.research.current_players[0].batting.current.adjusted_score=99;
  f.researchRaw=JSON.stringify(f.research);f.manifest.researchSha256=hash(f.researchRaw);
  assert.throws(()=>compileApprovedEvidence(f),/Malformed skill/);
});
test("missing skill in an all-rounder stays unknown rather than using a hardcoded score",()=>{
  const f=make();f.research.current_players[0].bowling.current=null;
  f.researchRaw=JSON.stringify(f.research);f.manifest.researchSha256=hash(f.researchRaw);
  assert.equal(compileApprovedEvidence(f).records.p.status,"unknown");
});
