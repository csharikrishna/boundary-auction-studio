import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cricsheetImpactEvents, DEFAULT_IMPACT_POLICY, fitImpactReference, fitCompetitionBridge, rateImpactPlayers } from "./lib/contextual-player-impact.mjs";

const argv=process.argv.slice(2);
const allowed=new Set(["--matches","--identities","--train-through","--as-of","--out","--policy","--half-life-days","--anchor"]);
const args=new Map();
let descriptive=false;
for(let i=0;i<argv.length;i++){
  const k=argv[i];
  if(k==="--descriptive"){if(descriptive)throw new Error("Duplicate option "+k);descriptive=true;continue;}
  if(!allowed.has(k)||args.has(k)||!argv[i+1]||argv[i+1].startsWith("--"))throw new Error("Invalid option "+k);
  args.set(k,argv[++i]);
}
for(const k of ["--matches","--identities","--train-through","--as-of","--out"])
  if(!args.has(k))throw new Error("Required "+k);
const dir=path.resolve(args.get("--matches"));
const identityRaw=readFileSync(args.get("--identities"),"utf8");
const players=JSON.parse(identityRaw);
if(!Array.isArray(players)||!players.length)throw new Error("Expected nonempty reviewed identity array");
const policy=args.has("--policy")?{...DEFAULT_IMPACT_POLICY,...JSON.parse(readFileSync(args.get("--policy"),"utf8"))}:DEFAULT_IMPACT_POLICY;
const files=readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()&&/^\d+\.json$/.test(x.name)).map(x=>x.name).sort();
if(!files.length)throw new Error("No numeric Cricsheet match JSON files");
const identities=new Set();
for(const f of files){
  const id=String(BigInt(f.slice(0,-5)));
  if(identities.has(id))throw new Error("Duplicate canonical match ID "+id);
  identities.add(id);
}
function* scan(pass){
  const digest=createHash("sha256");
  for(const f of files){
    const raw=readFileSync(path.join(dir,f));
    digest.update(f+"\n").update(createHash("sha256").update(raw).digest("hex")+"\n");
    yield* cricsheetImpactEvents(JSON.parse(raw.toString("utf8")),String(BigInt(f.slice(0,-5))));
  }
  pass.digest=digest.digest("hex");
}
const a={},b={},c={};
const reference=fitImpactReference(scan(a),{trainThrough:args.get("--train-through"),policy});
const bridge=fitCompetitionBridge(scan(b),reference,{anchor:args.get("--anchor")??"Indian Premier League"});
const result=rateImpactPlayers(scan(c),players,reference,{
  bridge,
  asOf:args.get("--as-of"),allowInSample:descriptive,
  halfLifeDays:args.has("--half-life-days")?Number(args.get("--half-life-days")):null,
});
if(a.digest!==b.digest||a.digest!==c.digest)throw new Error("Source changed between passes");
const artifact={
  status:"experimental_not_for_production",
  source:{url:"https://cricsheet.org/downloads/",license:"ODC-By 1.0",licenseUrl:"https://cricsheet.org/licensing/",
    matchFiles:files.length,sourceManifestSha256:a.digest,identitySha256:createHash("sha256").update(identityRaw).digest("hex")},
  reference,bridge,...result,
};
writeFileSync(args.get("--out"),JSON.stringify(artifact,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({status:artifact.status,players:result.records.length,referenceEvents:reference.observations,
  scoredEvents:result.scoredEvents,unmatchedEvents:result.unmatchedEvents,fallbackEvents:result.fallbackEvents,disconnectedEvents:result.disconnectedEvents,
  experimentalRatings:result.records.filter(x=>x.status==="experimental").length,sourceManifestSha256:a.digest},null,2));
