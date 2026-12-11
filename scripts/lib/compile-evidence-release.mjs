import { createHash } from "node:crypto";

const hash = text => createHash("sha256").update(text.replace(/\r\n/g,"\n")).digest("hex");
const roles = new Map([["bat","bat"],["batter","bat"],["batsman","bat"],["bowl","bowl"],["bowler","bowl"],
  ["ar","ar"],["all-rounder","ar"],["all rounder","ar"],["wk","wk"],["wicketkeeper","wk"],["wicket-keeper","wk"]]);
const normRole = s => roles.get(String(s).trim().toLowerCase());
const validId = s => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(s);
const gates = ["identityReviewed","sourceRightsCleared","statisticalReviewPassed","fairnessPassed","integrationPassed"];
const modes = new Set(["current","career","prime"]);
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;

function skillEvidence(x) {
  if (x == null) return null;
  if (!Number.isFinite(x.raw_score) || x.raw_score < 0 || x.raw_score > 100 || !unit(x.confidence) ||
      !Number.isFinite(x.weighted_events) || x.weighted_events < 0 ||
      !Number.isSafeInteger(x.matches) || x.matches < 1 ||
      !Number.isFinite(x.adjusted_score) ||
      Math.abs(x.adjusted_score - (50 + x.confidence * (x.raw_score - 50))) > 1e-7)
    throw new Error("Malformed skill evidence");
  const sampleEvents=Math.floor(x.weighted_events);
  if (!Number.isSafeInteger(sampleEvents)) throw new Error("Malformed evidence count");
  return sampleEvents > 0 ? {score:x.raw_score/100,confidence:x.confidence,sampleEvents} : null;
}

/** Offline release boundary for the existing provider ABI. The manifest must be
 * supplied by a reviewer/operator after actual sign-off. Boolean assertions
 * alone do not prove rights, independence or quality. Never auto-promote.
 * No implicit current-to-historical aliasing or rating fallback.
 */
export function compileApprovedEvidence({ researchRaw,catalogRaw,manifest }) {
  if (!manifest || manifest.status !== "approved_for_release" ||
      !gates.every(k => manifest.gates?.[k] === true) ||
      typeof manifest.reviewer !== "string" || !manifest.reviewer.trim() ||
      !modes.has(manifest.mode) || !Array.isArray(manifest.approvedPlayers))
    throw new Error("Missing explicit release approval");
  const researchHash=hash(researchRaw),catalogHash=hash(catalogRaw);
  if (researchHash !== manifest.researchSha256 || catalogHash !== manifest.catalogSha256)
    throw new Error("Release input digest mismatch");
  const research=JSON.parse(researchRaw),catalog=JSON.parse(catalogRaw);
  if (research.version !== "contextual-career-research-v1" ||
      research.status !== "research_only_not_for_production" ||
      !Array.isArray(research.current_players) || !Array.isArray(research.master_candidates) ||
      !Array.isArray(catalog.players) || !/^\d{4}-\d{2}-\d{2}$/.test(research.as_of ?? ""))
    throw new Error("Unsupported release input");
  const unique = (rows,key) => {
    const map=new Map();
    for(const r of rows){
      const id=r[key];
      if(!validId(id)||map.has(id))throw new Error("Invalid/duplicate identity");
      map.set(id,r);
    }
    return map;
  };
  const current=unique(research.current_players,"player_id");
  const historical=unique(research.master_candidates,"registry_id");
  const catalogIds=unique(catalog.players,"id");
  const approvals=unique(manifest.approvedPlayers,"playerId");
  const usedRegistry=new Set();
  const output=Object.create(null);
  for (const [id,a] of approvals) {
    if (!catalogIds.has(id) || !validId(a.registryId) || usedRegistry.has(a.registryId))
      throw new Error("Invalid/duplicate approved mapping");
    usedRegistry.add(a.registryId);
  }
  for (const [id,p] of [...catalogIds].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
    const a=approvals.get(id),role=normRole(p.role);
    if(!role)throw new Error("Unrecognized catalogue role");
    const unknown=()=>{output[id]={playerId:id,status:"unknown"};};
    if(!a){unknown();continue;}
    if(a.role!==role || !["current","historical"].includes(a.pool))throw new Error("Role or pool approval mismatch");
    const r=a.pool==="current"?current.get(id):historical.get(a.registryId);
    if(!r||r.registry_id!==a.registryId || (a.pool==="current"&&r.role!==role))
      throw new Error("Approved identity does not match research");
    // A current review-required row has no skill estimates; it cannot be promoted
    // without regenerating research with an independently reviewed identity.
    if(a.pool==="current"&&r.provisional_eligible!==true){unknown();continue;}
    const bat=()=>skillEvidence(r.batting?.[manifest.mode]);
    const bowl=()=>skillEvidence(r.bowling?.[manifest.mode]);
    const selected=role==="ar"?[bat(),bowl()]:role==="bowl"?[bowl()]:[bat()];
    if(selected.some(x=>!x)){unknown();continue;}
    const confidence=selected.reduce((s,x)=>s+x.confidence,0)/selected.length;
    const confSum=confidence*selected.length;
    // Exact mixture of adjusted skill scores, shrink once at the consumer.
    const score=confSum?selected.reduce((s,x)=>s+x.confidence*x.score,0)/confSum:0.5;
    const sampleEvents=selected.reduce((s,x)=>s+x.sampleEvents,0);
    if(!unit(score)||!unit(confidence)||!Number.isSafeInteger(sampleEvents))throw new Error("Invalid combined evidence");
    output[id]={playerId:id,status:"verified_raw_evidence",sampleEvents,uncertainty:1-confidence,
      valuation:{score,confidence,role}};
  }
  return {
    provenance:{catalogSha256:catalogHash,cutoffMaxSeason:Number(research.as_of.slice(0,4)),
      evidenceLicense:"Cricsheet ODC-By 1.0; contextual-career-research-v1; "+manifest.mode+"; "+researchHash,
      researchSha256:researchHash,approvalReviewer:manifest.reviewer,mode:manifest.mode},
    records:output,
  };
}
