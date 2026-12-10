import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  aggregateCricsheetMatches,
  buildEvidenceReport,
  parseCricsheetPeopleCsv,
  sha256Text,
} from "./lib/player-evidence.mjs";

function argVal(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

const snapshotPath = path.resolve(argVal("--snapshot") || "data/auction-snapshot.json");
const peoplePath = argVal("--people-csv");
const namesPath = argVal("--names-csv");
const aliasesPath = argVal("--aliases-json");
const cricsheetDir = argVal("--cricsheet-dir");
const outPath = argVal("--out");
const maxSeasonRaw = argVal("--max-season");
const maxSeason = maxSeasonRaw ? Number(maxSeasonRaw) : null;

const snapshotRaw = readFileSync(snapshotPath, "utf8");
const snapshot = JSON.parse(snapshotRaw);
const peopleRaw = peoplePath ? readFileSync(path.resolve(peoplePath), "utf8") : "";
if (namesPath && !peoplePath) throw new Error("--names-csv requires --people-csv");
if (maxSeasonRaw && (!Number.isInteger(maxSeason) || maxSeason < 1900)) throw new Error("Invalid --max-season");
const namesRaw = namesPath ? readFileSync(path.resolve(namesPath), "utf8") : "";
const registry = peoplePath ? parseCricsheetPeopleCsv(peopleRaw, namesRaw) : null;
const aliasesRaw = aliasesPath ? readFileSync(path.resolve(aliasesPath), "utf8") : "";
const aliases = aliasesPath ? JSON.parse(aliasesRaw) : {};

let matchAggregation = null;
if (cricsheetDir) {
  const dir = path.resolve(cricsheetDir);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  const matches = files.map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
  matchAggregation = aggregateCricsheetMatches(matches, { maxSeason: maxSeason ?? Infinity, iplOnly: true });
}

const report = buildEvidenceReport({
  snapshot,
  snapshotRaw,
  registry,
  aliases,
  matchAggregation,
  maxSeason,
});
if (peoplePath) report.provenance.peopleCsvSha256 = sha256Text(peopleRaw);
if (namesPath) report.provenance.namesCsvSha256 = sha256Text(namesRaw);
if (aliasesPath) report.provenance.aliasesSha256 = sha256Text(aliasesRaw);

if (outPath) {
  writeFileSync(path.resolve(outPath), JSON.stringify(report, null, 2), "utf8");
}

console.log(JSON.stringify({
  provenance: report.provenance,
  coverage: report.coverage,
  ambiguousCount: report.ambiguous.length,
}, null, 2));
