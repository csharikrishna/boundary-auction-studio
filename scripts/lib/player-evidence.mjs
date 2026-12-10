import { createHash } from "node:crypto";

export function sha256Text(content) {
  return createHash("sha256").update(String(content).replace(/\r\n/g, "\n")).digest("hex");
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
export function parseCricsheetPeopleCsv(csvText, namesCsvText = "") {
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
  // Official alternate names are not unique. Merge all candidate identifiers
  // rather than letting an alternate spelling override a conflicting name.
  if (namesCsvText.trim()) {
    const variants = namesCsvText.split(/\r?\n/).filter(l => l.trim());
    const fields = parseCsvLine(variants[0]).map(h => h.trim().toLowerCase());
    const idColumn = fields.indexOf("identifier"), nameColumn = fields.indexOf("name");
    if (idColumn < 0 || nameColumn < 0) throw new Error("Cricsheet names CSV missing identifier/name columns.");
    for (const line of variants.slice(1)) {
      const cols = parseCsvLine(line);
      const entry = byId.get((cols[idColumn] || "").trim());
      const key = normalizeName(cols[nameColumn]);
      if (!entry || !key) continue;
      const candidates = byExactName.get(key) || [];
      if (!candidates.some(c => c.identifier === entry.identifier)) candidates.push(entry);
      byExactName.set(key, candidates);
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
  // A stable identity may not supply independent evidence for two catalogue
  // entries. Do not silently pick the first or duplicate statistics.
  const owners = new Map();
  for (const [playerId, record] of matched) {
    const ids = owners.get(record.registryId) || [];
    ids.push(playerId);
    owners.set(record.registryId, ids);
  }
  for (const [registryId, ids] of owners) {
    if (ids.length < 2) continue;
    for (const playerId of ids) {
      matched.delete(playerId);
      ambiguous.push({playerId,name:players.find(p=>p.id===playerId)?.name,candidateIds:[registryId],reason:"registry_id_shared_by_catalogue_entries"});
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

const NON_DISMISSAL_WICKET_KINDS = new Set([
  "retired hurt",
  "retired not out",
]);

function extractSeasonYear(match) {
  const dateYear = Number(String(match?.info?.dates?.[0] || "").slice(0, 4));
  if (Number.isInteger(dateYear) && dateYear >= 1900) return dateYear;
  const seasonYear = Number(String(match?.info?.season || "").slice(0, 4));
  return Number.isInteger(seasonYear) && seasonYear >= 1900 ? seasonYear : 0;
}

function isIplMatch(match, iplOnly) {
  const matchType = match?.info?.match_type;
  if (matchType !== undefined && String(matchType).trim().toLowerCase() !== "t20") {
    return false;
  }
  const eventName = match?.info?.event?.name;
  if (eventName !== undefined) {
    return String(eventName).trim().toLowerCase() === "indian premier league";
  }
  return !iplOnly;
}

function buildMatchDedupKey(match) {
  const teams = Array.isArray(match?.info?.teams)
    ? [...match.info.teams].map((t) => String(t).trim()).sort()
    : null;
  const matchNumber = match?.info?.event?.match_number ?? match?.info?.match_type_number ?? null;
  return sha256Text(
    JSON.stringify({
      dates: match?.info?.dates ?? null,
      teams,
      matchNumber,
      innings: match?.innings ?? null,
    }),
  );
}

/**
 * Aggregates Cricsheet JSON match data respecting IPL filtering, deduplication, and season cutoffs (anti-future-leakage).
 */
export function aggregateCricsheetMatches(matches, opts = {}) {
  const maxSeason = opts.maxSeason !== undefined ? Number(opts.maxSeason) : Infinity;
  const iplOnly = Boolean(opts.iplOnly);
  const statsByRegistryId = new Map();
  const seasonsProcessed = new Set();
  const seenMatches = new Set();
  let includedMatches = 0;
  let skippedFutureMatches = 0;
  let skippedNonIplMatches = 0;
  let skippedDuplicateMatches = 0;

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
    if (!isIplMatch(match, iplOnly)) {
      skippedNonIplMatches += 1;
      continue;
    }
    const seasonYear = extractSeasonYear(match);
    if (seasonYear > maxSeason || (Number.isFinite(maxSeason) && seasonYear <= 0)) {
      skippedFutureMatches += 1;
      continue;
    }
    const dedupKey = buildMatchDedupKey(match);
    if (seenMatches.has(dedupKey)) {
      skippedDuplicateMatches += 1;
      continue;
    }
    seenMatches.add(dedupKey);

    includedMatches += 1;
    if (seasonYear > 0) seasonsProcessed.add(seasonYear);

    const people = match?.info?.registry?.people || {};
    const matchKey = `${seasonYear}:${dedupKey.slice(0, 16)}`;
    const regOf = (playerName) => people[playerName] || null;

    for (const inning of match?.innings || []) {
      if (inning?.super_over === true) continue;
      for (const overObj of inning?.overs || []) {
        const phase = phaseBucket(Number(overObj?.over ?? 0));
        for (const del of overObj?.deliveries || []) {
          const extras = del.extras || {};
          const wides = Number(extras.wides || 0);
          const noballs = Number(extras.noballs || 0);
          const byes = Number(extras.byes || 0);
          const legbyes = Number(extras.legbyes || 0);
          const penalty = Number(extras.penalty || 0);
          const batterRuns = Number(del?.runs?.batter || 0);
          const totalRuns = Number(del?.runs?.total || 0);

          const batterLegalBall = wides === 0 ? 1 : 0;
          const bowlerLegalBall = wides === 0 && noballs === 0 ? 1 : 0;
          const bowlerConceded = Math.max(0, totalRuns - byes - legbyes - penalty);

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
            if (outId && !NON_DISMISSAL_WICKET_KINDS.has(kind)) {
              const ost = ensure(outId);
              ost.matchesSet.add(matchKey);
              if (seasonYear > 0) ost.seasonsSet.add(seasonYear);
              ost.batting.dismissals += 1;
            }
            if (bowlId && BOWLER_CREDITED_DISMISSALS.has(kind)) {
              const bst = ensure(bowlId);
              bst.bowling.wickets += 1;
              bst.bowling.phases[phase].wickets += 1;
            }
            const fielders = Array.isArray(w?.fielders) ? w.fielders : [];
            if (kind === "caught and bowled" && fielders.length === 0 && bowlId) {
              const bst = ensure(bowlId);
              bst.matchesSet.add(matchKey);
              if (seasonYear > 0) bst.seasonsSet.add(seasonYear);
              bst.fielding.catches += 1;
            }
            for (const f of fielders) {
              const fId = regOf(f?.name);
              if (!fId) continue;
              const fst = ensure(fId);
              fst.matchesSet.add(matchKey);
              if (seasonYear > 0) fst.seasonsSet.add(seasonYear);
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
    skippedNonIplMatches,
    skippedDuplicateMatches,
    seasonsProcessed: [...seasonsProcessed].sort((a, b) => a - b),
    statsByRegistryId,
  };
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function normalizeRoleKey(role = "") {
  const value = String(role).toLowerCase();
  if (value.includes("wicket") || value.includes("keeper") || value === "wk") return "wk";
  if (value.includes("all") || value === "ar") return "ar";
  if (value.includes("bowl")) return "bowl";
  return "bat";
}

/** Role-aware statistical valuation in [0, 1] with sample-size shrinkage toward a neutral 0.5 prior. */
export function computeRoleValuation(record) {
  if (!record || record.status !== "verified_raw_evidence") return null;
  const role = normalizeRoleKey(record.role);
  const bat = record.batting || {};
  const bowl = record.bowling || {};
  const field = record.fielding || {};
  const matches = Math.max(1, Number(record.matches || 1));

  const batSr = Number(bat.strikeRate ?? 120);
  const batAvg = Number(bat.average ?? 22);
  const runsPerMatch = Number(bat.runs ?? 0) / matches;
  const batScore = clamp01(0.42 * clamp01((batAvg - 10) / 35) + 0.38 * clamp01((batSr - 95) / 70) + 0.2 * clamp01(runsPerMatch / 40));

  const econ = Number(bowl.economy ?? 8.5);
  const wktsPerMatch = Number(bowl.wickets ?? 0) / matches;
  const bowlSr = Number(bowl.strikeRate ?? 24);
  const bowlScore = clamp01(0.42 * clamp01((10.5 - econ) / 4.5) + 0.35 * clamp01(wktsPerMatch / 1.8) + 0.23 * clamp01((30 - bowlSr) / 18));

  const dismissalsPerMatch = ((field.catches ?? 0) + (field.stumpings ?? 0) * 1.5 + (field.runOuts ?? 0)) / matches;
  const keepScore = clamp01(dismissalsPerMatch / 1.4);

  let rawRoleScore = batScore;
  if (role === "bowl") rawRoleScore = bowlScore;
  else if (role === "ar") rawRoleScore = 0.52 * batScore + 0.48 * bowlScore;
  else if (role === "wk") rawRoleScore = 0.78 * batScore + 0.22 * keepScore;

  const uncertainty = Number(record.uncertainty ?? 1);
  const confidence = clamp01(1 - uncertainty);
  // Shrink small-sample players toward 0.5 so debutants/low-sample players are never unfairly penalized.
  const shrunkScore = Number((0.5 + confidence * (rawRoleScore - 0.5)).toFixed(4));
  return {
    score: shrunkScore,
    confidence: Number(confidence.toFixed(4)),
    role,
  };
}

/** Validates temporal holdout without future-data leakage (trains <= trainMaxSeason, evaluates on testSeason). */
export function evaluateTemporalHoldout({ matches, registry, players, aliases = {}, trainMaxSeason, testSeason }) {
  if (!Number.isInteger(trainMaxSeason) || !Number.isInteger(testSeason) || testSeason <= trainMaxSeason) throw new Error("Holdout season must follow training cutoff");
  const trainAgg = aggregateCricsheetMatches(matches, { maxSeason: trainMaxSeason });
  const testMatches = matches.filter((m) => extractSeasonYear(m) === testSeason);
  const testAgg = aggregateCricsheetMatches(testMatches, { maxSeason: testSeason });
  const resolved = matchPlayersToRegistry(players, registry, aliases);

  let compared = 0;
  let absErrorSum = 0;
  for (const player of players) {
    const m = resolved.matched.get(player.id);
    if (!m) continue;
    const tr = trainAgg.statsByRegistryId.get(m.registryId);
    const te = testAgg.statsByRegistryId.get(m.registryId);
    if (!tr || !te) continue;
    const trainVal = computeRoleValuation({
      status: "verified_raw_evidence",
      role: player.role,
      matches: tr.matchesSet.size,
      uncertainty: 1 / Math.sqrt(1 + (tr.batting.legalBalls + tr.bowling.legalBalls) / 60),
      batting: { runs: tr.batting.runs, strikeRate: tr.batting.legalBalls > 0 ? (tr.batting.runs * 100) / tr.batting.legalBalls : null, average: tr.batting.dismissals > 0 ? tr.batting.runs / tr.batting.dismissals : null },
      bowling: { wickets: tr.bowling.wickets, economy: tr.bowling.legalBalls > 0 ? (tr.bowling.runsConceded * 6) / tr.bowling.legalBalls : null, strikeRate: tr.bowling.wickets > 0 ? tr.bowling.legalBalls / tr.bowling.wickets : null },
      fielding: tr.fielding,
    });
    const testVal = computeRoleValuation({
      status: "verified_raw_evidence",
      role: player.role,
      matches: te.matchesSet.size,
      uncertainty: 1 / Math.sqrt(1 + (te.batting.legalBalls + te.bowling.legalBalls) / 60),
      batting: { runs: te.batting.runs, strikeRate: te.batting.legalBalls > 0 ? (te.batting.runs * 100) / te.batting.legalBalls : null, average: te.batting.dismissals > 0 ? te.batting.runs / te.batting.dismissals : null },
      bowling: { wickets: te.bowling.wickets, economy: te.bowling.legalBalls > 0 ? (te.bowling.runsConceded * 6) / te.bowling.legalBalls : null, strikeRate: te.bowling.wickets > 0 ? te.bowling.legalBalls / te.bowling.wickets : null },
      fielding: te.fielding,
    });
    if (trainVal && testVal) {
      compared += 1;
      absErrorSum += Math.abs(trainVal.score - testVal.score);
    }
  }
  return {
    trainMaxSeason,
    testSeason,
    trainIncludedMatches: trainAgg.includedMatches,
    testMatches: testAgg.includedMatches,
    comparedPlayers: compared,
    meanAbsoluteError: compared > 0 ? Number((absErrorSum / compared).toFixed(4)) : null,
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
    if (!m || !agg || agg.batting.legalBalls + agg.bowling.legalBalls < 1) {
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
    records[player.id].valuation = computeRoleValuation(records[player.id]);
  }

  return {
    generatedAt: new Date().toISOString(),
    provenance: {
      catalogSource: snapshot.source || "data/auction-snapshot.json",
      catalogSha256: sha256Text(snapshotRaw),
      evidenceLicense: registry ? "Cricsheet Open Data (ODC-By 1.0)" : "Score-free structural catalog only",
      cutoffMaxSeason: maxSeason,
      seasonsCovered: matchAggregation?.seasonsProcessed ?? [],
      includedMatches: matchAggregation?.includedMatches ?? 0,
      skippedFutureMatches: matchAggregation?.skippedFutureMatches ?? 0,
      skippedNonIplMatches: matchAggregation?.skippedNonIplMatches ?? 0,
      skippedDuplicateMatches: matchAggregation?.skippedDuplicateMatches ?? 0,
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
