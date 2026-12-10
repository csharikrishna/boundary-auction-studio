import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  aggregateCricsheetMatches,
  buildEvidenceReport,
  computeRoleValuation,
  evaluateTemporalHoldout,
  matchPlayersToRegistry,
  parseCricsheetPeopleCsv,
} from "../lib/player-evidence.mjs";

test("people CSV parsing and strict identity resolution keep ambiguous/unmatched players unknown", () => {
  const csv = [
    "identifier,name,unique_name",
    "reg-kohli,Virat Kohli,V Kohli",
    "reg-smith-1,John Smith,J Smith",
    "reg-smith-2,John Smith,John Smith",
    "reg-alias-1,Jasprit Bumrah,JJ Bumrah",
  ].join("\n");

  const registry = parseCricsheetPeopleCsv(csv);
  assert.equal(registry.rowCount, 4);

  const resolved = matchPlayersToRegistry(
    [
      { id: "virat-kohli", name: "Virat Kohli" },
      { id: "john-smith", name: "John Smith" },
      { id: "custom-bumrah", name: "J. Bumrah" },
      { id: "unknown-rookie", name: "New Domestic Rookie" },
    ],
    registry,
    { "custom-bumrah": "reg-alias-1" },
  );

  assert.equal(resolved.matched.get("virat-kohli")?.registryId, "reg-kohli");
  assert.equal(resolved.matched.get("custom-bumrah")?.method, "reviewed_alias");
  assert.equal(resolved.ambiguous.length, 1);
  assert.equal(resolved.ambiguous[0].playerId, "john-smith");
  assert.equal(resolved.unmatched.length, 1);
  assert.equal(resolved.unmatched[0].playerId, "unknown-rookie");
});

test("Cricsheet ball-by-ball aggregation respects season cutoffs and cricket legality rules", () => {
  const matches = [
    {
      info: {
        season: "2024",
        dates: ["2024-04-01"],
        registry: { people: { "V Kohli": "reg-vk", "J Bumrah": "reg-jb", "MS Dhoni": "reg-msd" } },
      },
      innings: [
        {
          overs: [
            {
              over: 0,
              deliveries: [
                { batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 4, extras: 0, total: 4 } },
                { batter: "V Kohli", bowler: "J Bumrah", extras: { wides: 1 }, runs: { batter: 0, extras: 1, total: 1 } },
                { batter: "V Kohli", bowler: "J Bumrah", extras: { noballs: 1 }, runs: { batter: 1, extras: 1, total: 2 } },
                { batter: "V Kohli", bowler: "J Bumrah", extras: { byes: 4 }, runs: { batter: 0, extras: 4, total: 4 } },
                {
                  batter: "V Kohli",
                  bowler: "J Bumrah",
                  runs: { batter: 0, extras: 0, total: 0 },
                  wickets: [{ kind: "caught", player_out: "V Kohli", fielders: [{ name: "MS Dhoni" }] }],
                },
                {
                  batter: "V Kohli",
                  bowler: "J Bumrah",
                  runs: { batter: 0, extras: 0, total: 0 },
                  wickets: [{ kind: "run out", player_out: "V Kohli", fielders: [{ name: "MS Dhoni" }] }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      // Future season 2025 must be excluded when maxSeason = 2024
      info: {
        season: "2025",
        dates: ["2025-04-05"],
        registry: { people: { "V Kohli": "reg-vk", "J Bumrah": "reg-jb" } },
      },
      innings: [
        {
          overs: [
            {
              over: 18,
              deliveries: [{ batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 6, extras: 0, total: 6 } }],
            },
          ],
        },
      ],
    },
  ];

  const agg = aggregateCricsheetMatches(matches, { maxSeason: 2024 });
  assert.equal(agg.includedMatches, 1);
  assert.equal(agg.skippedFutureMatches, 1);
  assert.deepEqual(agg.seasonsProcessed, [2024]);

  const vk = agg.statsByRegistryId.get("reg-vk");
  assert.equal(vk.batting.runs, 5); // 4 + 1 (off no-ball), excludes wides/byes
  assert.equal(vk.batting.legalBalls, 5); // excludes the wide only; includes no-ball & bye ball
  assert.equal(vk.batting.fours, 1);
  assert.equal(vk.batting.dismissals, 2);

  const jb = agg.statsByRegistryId.get("reg-jb");
  assert.equal(jb.bowling.legalBalls, 4); // excludes wide + no-ball
  assert.equal(jb.bowling.runsConceded, 7); // 4 + 1 wide + 2 no-ball step+run; excludes 4 byes
  assert.equal(jb.bowling.wickets, 1); // caught counts; run out does NOT credit bowler

  const msd = agg.statsByRegistryId.get("reg-msd");
  assert.equal(msd.fielding.catches, 1);
  assert.equal(msd.fielding.runOuts, 1);
});

test("provisional catalog produces exact 466-player unknown report when external stats are omitted", () => {
  const snapshotRaw = readFileSync(new URL("../../data/auction-snapshot.json", import.meta.url), "utf8");
  const snapshot = JSON.parse(snapshotRaw);
  const report = buildEvidenceReport({ snapshot, snapshotRaw, registry: null });
  assert.equal(report.coverage.totalCatalogPlayers, 466);
  assert.equal(report.coverage.verifiedEvidenceCount, 0);
  assert.equal(report.coverage.unmatchedOrUnknownCount, 466);
  assert.equal(report.records["virat-kohli"].status, "unknown");
});

test("role-aware valuation shrinks small samples toward 0.5 prior and validates temporal holdouts", () => {
  const veteranBat = computeRoleValuation({
    status: "verified_raw_evidence",
    role: "Batsman",
    matches: 50,
    uncertainty: 0.1,
    batting: { runs: 1800, strikeRate: 148, average: 40 },
    bowling: {},
    fielding: {},
  });
  const debutBat = computeRoleValuation({
    status: "verified_raw_evidence",
    role: "Batsman",
    matches: 1,
    uncertainty: 0.85,
    batting: { runs: 5, strikeRate: 70, average: 5 },
    bowling: {},
    fielding: {},
  });
  assert.ok(veteranBat && debutBat);
  assert.ok(veteranBat.score > 0.7);
  // Low-sample debutant shrinks toward 0.5 instead of collapsing to 0
  assert.ok(debutBat.score >= 0.4);

  const registry = parseCricsheetPeopleCsv("identifier,name,unique_name\nreg-vk,V Kohli,Virat Kohli\nreg-jb,J Bumrah,Jasprit Bumrah\n");
  const players = [
    { id: "virat-kohli", name: "Virat Kohli", role: "Batsman" },
    { id: "jasprit-bumrah", name: "Jasprit Bumrah", role: "Bowler" },
  ];
  const matches = [
    {
      info: { season: "2024", dates: ["2024-04-01"], registry: { people: { "V Kohli": "reg-vk", "J Bumrah": "reg-jb" } } },
      innings: [{ overs: [{ over: 0, deliveries: [{ batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 4, extras: 0, total: 4 } }] }] }],
    },
    {
      info: { season: "2025", dates: ["2025-04-01"], registry: { people: { "V Kohli": "reg-vk", "J Bumrah": "reg-jb" } } },
      innings: [{ overs: [{ over: 0, deliveries: [{ batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 6, extras: 0, total: 6 } }] }] }],
    },
  ];
  const holdout = evaluateTemporalHoldout({ matches, registry, players, trainMaxSeason: 2024, testSeason: 2025 });
  assert.equal(holdout.trainIncludedMatches, 1);
  assert.equal(holdout.testMatches, 1);
  assert.equal(holdout.comparedPlayers, 2);
  assert.ok(holdout.meanAbsoluteError !== null && holdout.meanAbsoluteError >= 0);
});

test("aggregation excludes non-IPL matches, duplicates, super overs, penalty runs, and retired hurt dismissals", () => {
  const iplMatch = {
    info: {
      event: { name: "Indian Premier League", match_number: 1 },
      match_type: "T20",
      season: "2009/10",
      dates: ["2010-03-12"],
      teams: ["Chennai Super Kings", "Mumbai Indians"],
      registry: { people: { "V Kohli": "reg-vk", "J Bumrah": "reg-jb" } },
    },
    innings: [
      {
        overs: [
          {
            over: 0,
            deliveries: [
              { batter: "V Kohli", bowler: "J Bumrah", extras: { penalty: 5 }, runs: { batter: 0, extras: 5, total: 5 } },
              {
                batter: "V Kohli",
                bowler: "J Bumrah",
                runs: { batter: 0, extras: 0, total: 0 },
                wickets: [{ kind: "retired hurt", player_out: "V Kohli" }],
              },
              {
                batter: "V Kohli",
                bowler: "J Bumrah",
                runs: { batter: 0, extras: 0, total: 0 },
                wickets: [{ kind: "caught and bowled", player_out: "V Kohli" }],
              },
            ],
          },
        ],
      },
      {
        super_over: true,
        overs: [
          {
            over: 0,
            deliveries: [{ batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 6, extras: 0, total: 6 } }],
          },
        ],
      },
    ],
  };

  const nonIplMatch = {
    info: {
      event: { name: "Big Bash League", match_number: 1 },
      match_type: "T20",
      season: "2010",
      dates: ["2010-01-10"],
      registry: { people: { "V Kohli": "reg-vk", "J Bumrah": "reg-jb" } },
    },
    innings: [{ overs: [{ over: 0, deliveries: [{ batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 6, extras: 0, total: 6 } }] }] }],
  };

  const undatedMatch = {
    info: { event: { name: "Indian Premier League" }, match_type: "T20", registry: { people: { "V Kohli": "reg-vk" } } },
    innings: [{ overs: [{ over: 0, deliveries: [{ batter: "V Kohli", bowler: "J Bumrah", runs: { batter: 6, extras: 0, total: 6 } }] }] }],
  };

  // maxSeason = 2009 must exclude 2009/10 (played in 2010) and undated matches
  const cutoffAgg = aggregateCricsheetMatches([iplMatch, undatedMatch], { maxSeason: 2009, iplOnly: true });
  assert.equal(cutoffAgg.includedMatches, 0);
  assert.equal(cutoffAgg.skippedFutureMatches, 2);

  // With maxSeason = 2010, duplicate iplMatch is deduplicated and nonIplMatch is skipped
  const agg = aggregateCricsheetMatches([iplMatch, structuredClone(iplMatch), nonIplMatch], { maxSeason: 2010, iplOnly: true });
  assert.equal(agg.includedMatches, 1);
  assert.equal(agg.skippedNonIplMatches, 1);
  assert.equal(agg.skippedDuplicateMatches, 1);
  assert.deepEqual(agg.seasonsProcessed, [2010]);

  const vk = agg.statsByRegistryId.get("reg-vk");
  assert.equal(vk.batting.runs, 0); // super over 6 excluded
  assert.equal(vk.batting.legalBalls, 3);
  assert.equal(vk.batting.dismissals, 1); // retired hurt NOT counted; caught and bowled counted

  const jb = agg.statsByRegistryId.get("reg-jb");
  assert.equal(jb.bowling.runsConceded, 0); // 5 penalty runs & super over excluded
  assert.equal(jb.bowling.wickets, 1);
  assert.equal(jb.fielding.catches, 1); // caught and bowled with empty fielders credits bowler
});

test("official name variants preserve ambiguity and prevent duplicate registry assignments",()=>{
  const registry=parseCricsheetPeopleCsv("identifier,name,unique_name\nr1,A Player,A Player\nr2,B Player,B Player","identifier,name\nr1,Full Name\nr1,Full Name\nr2,Shared Name\nr1,Shared Name\nr3,Missing Registry\n");
  const resolved=matchPlayersToRegistry([{id:"one",name:"Full Name"},{id:"two",name:"Shared Name"},{id:"three",name:"Missing Registry"}],registry);
  assert.equal(resolved.matched.get("one")?.registryId,"r1");
  assert.equal(resolved.ambiguous.length,1);
  assert.equal(resolved.unmatched.length,1);
  const duplicate=matchPlayersToRegistry([{id:"one",name:"Full Name"},{id:"two",name:"A Player"}],registry);
  assert.equal(duplicate.matched.size,0);
  assert.equal(duplicate.ambiguous.length,2);
  assert.throws(()=>evaluateTemporalHoldout({trainMaxSeason:2025,testSeason:2025}),/must follow/);
});
