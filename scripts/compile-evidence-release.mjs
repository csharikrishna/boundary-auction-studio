import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileApprovedEvidence } from "./lib/compile-evidence-release.mjs";

const args=process.argv.slice(2);
if(args.length!==4)throw new Error("Usage: node scripts/compile-evidence-release.mjs RESEARCH_JSON CATALOG_JSON APPROVAL_JSON OUTPUT_JSON");
const [researchPath,catalogPath,manifestPath,outputPath]=args.map(x=>resolve(x));
// Never overwrite a release or a source file. Activation is a separate reviewed action.
const report=compileApprovedEvidence({researchRaw:readFileSync(researchPath,"utf8"),catalogRaw:readFileSync(catalogPath,"utf8"),
  manifest:JSON.parse(readFileSync(manifestPath,"utf8"))});
writeFileSync(outputPath,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({records:Object.keys(report.records).length,
  approved:Object.values(report.records).filter(r=>r.status==="verified_raw_evidence").length,output:outputPath}));
