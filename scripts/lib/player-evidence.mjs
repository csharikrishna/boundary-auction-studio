import { createHash } from "node:crypto";

export function sha256Text(content) {
  return createHash("sha256").update(content).digest("hex");
}

function normalizeName(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/** Parses Cricsheet people.csv rows into a conservative registry index. */
export function parseCricsheetPeopleCsv(csvText) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { byId: new Map(), byExactName: new Map(), rowCount: 0 };

  const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const idIdx = headers.indexOf("identifier");
  const nameIdx = headers.indexOf("name");
  const uniqueIdx = headers.indexOf("unique_name");
  if (idIdx < 0 || nameIdx < 0) {
    throw new Error("Cricsheet people CSV missing required identifier/name columns.");
  }

  const byId = new Map();
  const byExactName = new Map();

  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const identifier = (cols[idIdx] || "").trim();
    const name = (cols[nameIdx] || "").trim();
    const uniqueName = uniqueIdx >= 0 ? (cols[uniqueIdx] || "").trim() : name;
    if (!identifier || !name) continue;
    const entry = { identifier, name, uniqueName: uniqueName || name };
    byId.set(identifier, entry);

    for (const key of new Set([normalizeName(name), normalizeName(uniqueName)])) {
      if (!key) continue;
      const list = byExactName.get(key) || [];
      list.push(entry);
      byExactName.set(key, list);
    }
  }
  return { byId, byExactName, rowCount: lines.length - 1 };
}

/** Strictly resolves catalog players by reviewed alias first, then unique unambiguous exact registry match. */
export function matchPlayersToRegistry(players, registry, reviewedAliases = {}) {
  const matched = new Map();
  const ambiguous = [];
  const unmatched = [];

  for (const player of players) {
    const explicitId = reviewedAliases[player.id];
    if (explicitId) {
      const reg = registry.byId.get(explicitId);
      if (reg) {
        matched.set(player.id, { registryId: reg.identifier, method: "reviewed_alias", registryName: reg.name });
        continue;
      }
      unmatched.push({ playerId: player.id, name: player.name, reason: "alias_id_not_in_registry" });
      continue;
    }
    const candidates = registry.byExactName.get(normalizeName(player.name)) || [];
    if (candidates.length === 1) {
      matched.set(player.id, {
        registryId: candidates[0].identifier,
        method: "exact_unique_name",
        registryName: candidates[0].name,
      });
    } else if (candidates.length > 1) {
      ambiguous.push({
        playerId: player.id,
        name: player.name,
        candidateIds: candidates.map((c) => c.identifier),
      });
    } else {
      unmatched.push({ playerId: player.id, name: player.name, reason: "no_exact_registry_match" });
    }
  }
  return { matched, ambiguous, unmatched };
}

function phaseBucket(overNum) {
  if (overNum < 6) return "powerplay";
  if (overNum < 15) return "middle";
  return "death";
}

function createEmptyStats() {
  return {
    matchesSet: new Set(),
    seasonsSet: new Set(),
    batting: {
      runs: 0,
      legalBalls: 0,
      fours: 0,
      sixes: 0,
      dismissals: 0,
      phases: { powerplay: { runs: 0, balls: 0 }, middle: { runs: 0, balls: 0 }, death: { runs: 0, balls: 0 } },
    },
    bowling: {
      legalBalls: 0,
      runsConceded: 0,
      wickets: 0,
      phases: { powerplay: { runs: 0, balls: 0, wickets: 0 }, middle: { runs: 0, balls: 0, wickets: 0 }, death: { runs: 0, balls: 0, wickets: 0 } },
    },
    fielding: { catches: 0, stumpings: 0, runOuts: 0 },
  };
}

const BOWLER_CREDITED_DISMISSALS = new Set([
  "bowled",
  "caught",
  "caught and bowled",
  "lbw",
  "stumped",
  "hit wicket",
]);

/**
 * Aggregates Cricsheet JSON match data respecting season cutoffs (anti-future-leakage).
 */
export function aggregateCricsheetMatches(matches, opts = {}) {
  const maxSeason = opts.maxSeason !== undefined ? Number(opts.maxSeason) : Infinity;
  const statsByRegistryId = new Map();
  const seasonsProcessed = new Set();
  let includedMatches = 0;
  let skippedFutureMatches = 0;

  const ensure = (regId) => {
    let entry = statsByRegistryId.get(regId);
    if (!entry) {
      entry = createEmptyStats();
      statsByRegistryId.set(regId, entry);
    }
    return entry;
  };

  for (let mIdx = 0; mIdx < matches.length; mIdx += 1) {
    const match = matches[mIdx];
    const seasonYear = Number(String(match?.info?.season || "").slice(0, 4)) || Number((match?.info?.dates?.[0] || "").slice(0, 4)) || 0;
    if (seasonYear > maxSeason) {
      skippedFutureMatches += 1;
      continue;
    }
    includedMatches += 1;
    if (seasonYear > 0) seasonsProcessed.add(seasonYear);

    const people = match?.info?.registry?.people || {};
    const matchKey = `${seasonYear}:${mIdx}`;
    const regOf = (playerName) => people[playerName] || null;

    for (const inning of match?.innings || []) {
      for (const overObj of inning?.overs || []) {
        const phase = phaseBucket(Number(overObj?.over ?? 0));
        for (const del of overObj?.deliveries || []) {
          const extras = del.extras || {};
          const wides = Number(extras.wides || 0);
          const noballs = Number(extras.noballs || 0);
          const byes = Number(extras.byes || 0);
          const legbyes = Number(extras.legbyes || 0);
          const batterRuns = Number(del?.runs?.batter || 0);
          const totalRuns = Number(del?.runs?.total || 0);

          const batterLegalBall = wides === 0 ? 1 : 0;
          const bowlerLegalBall = wides === 0 && noballs === 0 ? 1 : 0;
          const bowlerConceded = Math.max(0, totalRuns - byes - legbyes);

          const batId = regOf(del.batter);
          if (batId) {
            const st = ensure(batId);
            st.matchesSet.add(matchKey);
            if (seasonYear > 0) st.seasonsSet.add(seasonYear);
            st.batting.runs += batterRuns;
            st.batting.legalBalls += batterLegalBall;
            if (batterRuns === 4 && !del?.runs?.non_boundary) st.batting.fours += 1;
            if (batterRuns === 6 && !del?.runs?.non_boundary) st.batting.sixes += 1;
            st.batting.phases[phase].runs += batterRuns;
            st.batting.phases[phase].balls += batterLegalBall;
          }

          const bowlId = regOf(del.bowler);
          if (bowlId) {
            const st = ensure(bowlId);
            st.matchesSet.add(matchKey);
            if (seasonYear > 0) st.seasonsSet.add(seasonYear);
            st.bowling.legalBalls += bowlerLegalBall;
            st.bowling.runsConceded += bowlerConceded;
            st.bowling.phases[phase].runs += bowlerConceded;
            st.bowling.phases[phase].balls += bowlerLegalBall;
          }

          for (const w of del?.wickets || []) {
            const kind = String(w?.kind || "").toLowerCase();
            const outId = regOf(w?.player_out);
            if (outId) {
              ensure(outId).batting.dismissals += 1;
            }
            if (bowlId && BOWLER_CREDITED_DISMISSALS.has(kind)) {
              ensure(bowlId).bowling.wickets += 1;
              ensure(bowlId).bowling.phases[phase].wickets += 1;
            }
            for (const f of w?.fielders || []) {
              const fId = regOf(f?.name);
              if (!fId) continue;
              const fst = ensure(fId);
              if (kind === "caught" || kind === "caught and bowled") fst.fielding.catches += 1;
              else if (kind === "stumped") fst.fielding.stumpings += 1;
              else if (kind === "run out") fst.fielding.runOuts += 1;
            }
          }
        }
      }
    }
  }

  return {
    includedMatches,
    skippedFutureMatches,
    seasonsProcessed: [...seasonsProcessed].sort((a, b) => a - b),
    statsByRegistryId,
  };
}

/** Builds the complete evidence and coverage/missingness artifact for a player catalog. */
export function buildEvidenceReport({ snapshot, snapshotRaw, registry, aliases = {}, matchAggregation = null, maxSeason = null }) {
  const players = snapshot.players || [];
  const resolved = registry
    ? matchPlayersToRegistry(players, registry, aliases)
    : { matched: new Map(), ambiguous: [], unmatched: players.map((p) => ({ playerId: p.id, name: p.name, reason: "no_external_registry_supplied" })) };

  const records = {};
  let verifiedCount = 0;

  for (const player of players) {
    const m = resolved.matched.get(player.id);
    const agg = m && matchAggregation ? matchAggregation.statsByRegistryId.get(m.registryId) : null;
    if (!m || !agg) {
      records[player.id] = {
        playerId: player.id,
        name: player.name,
        role: player.role,
        country: player.country,
        status: "unknown",
        registryId: m?.registryId ?? null,
      };
      continue;
    }

    verifiedCount += 1;
    const sampleEvents = agg.batting.legalBalls + agg.bowling.legalBalls;
    const uncertainty = Number((1 / Math.sqrt(1 + sampleEvents / 60)).toFixed(4));
    records[player.id] = {
      playerId: player.id,
      name: player.name,
      role: player.role,
      country: player.country,
      status: "verified_raw_evidence",
      registryId: m.registryId,
      matchMethod: m.method,
      matches: agg.matchesSet.size,
      seasons: [...agg.seasonsSet].sort((a, b) => a - b),
      sampleEvents,
      uncertainty,
      batting: {
        runs: agg.batting.runs,
        legalBalls: agg.batting.legalBalls,
        dismissals: agg.batting.dismissals,
        fours: agg.batting.fours,
        sixes: agg.batting.sixes,
        strikeRate: agg.batting.legalBalls > 0 ? Number(((agg.batting.runs * 100) / agg.batting.legalBalls).toFixed(2)) : null,
        average: agg.batting.dismissals > 0 ? Number((agg.batting.runs / agg.batting.dismissals).toFixed(2)) : null,
        phases: agg.batting.phases,
      },
      bowling: {
        legalBalls: agg.bowling.legalBalls,
        runsConceded: agg.bowling.runsConceded,
        wickets: agg.bowling.wickets,
        economy: agg.bowling.legalBalls > 0 ? Number(((agg.bowling.runsConceded * 6) / agg.bowling.legalBalls).toFixed(2)) : null,
        strikeRate: agg.bowling.wickets > 0 ? Number((agg.bowling.legalBalls / agg.bowling.wickets).toFixed(2)) : null,
        phases: agg.bowling.phases,
      },
      fielding: agg.fielding,
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    provenance: {
      catalogSource: snapshot.source || "data/auction-snapshot.json",
      catalogSha256: sha256Text(snapshotRaw),
      evidenceLicense: registry ? "Cricsheet Open Data (CC BY 4.0)" : "Score-free structural catalog only",
      cutoffMaxSeason: maxSeason,
      seasonsCovered: matchAggregation?.seasonsProcessed ?? [],
      includedMatches: matchAggregation?.includedMatches ?? 0,
      skippedFutureMatches: matchAggregation?.skippedFutureMatches ?? 0,
    },
    coverage: {
      totalCatalogPlayers: players.length,
      registryMatchedCount: resolved.matched.size,
      verifiedEvidenceCount: verifiedCount,
      ambiguousMatches: resolved.ambiguous.length,
      unmatchedOrUnknownCount: players.length - verifiedCount,
      coverageRatio: players.length ? Number((verifiedCount / players.length).toFixed(4)) : 0,
    },
    ambiguous: resolved.ambiguous,
    unmatchedSample: resolved.unmatched.slice(0, 25),
    records,
  };
}
