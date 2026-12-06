import test from "node:test";
import assert from "node:assert/strict";
import { isReusableLicense, normalizeText, prioritizeCandidates, rankCandidates, scoreCandidate } from "../lib/image-ranking.mjs";

test("normalizes accents, punctuation and whitespace", () => {
  assert.equal(normalizeText("  Rishabh   Pant! "), "rishabh pant");
  assert.equal(normalizeText("Jos Buttler"), "jos buttler");
});

test("recognizes common reusable image licenses", () => {
  assert.equal(isReusableLicense("CC BY-SA 4.0"), true);
  assert.equal(isReusableLicense("CC0 1.0"), true);
  assert.equal(isReusableLicense("Public domain"), true);
  assert.equal(isReusableLicense("CC BY-NC 4.0"), false);
  assert.equal(isReusableLicense("CC BY-ND 4.0"), false);
  assert.equal(isReusableLicense("All rights reserved"), false);
  assert.equal(isReusableLicense(""), false);
});

test("relevance scoring prioritizes exact player-name matches", () => {
  const exact = scoreCandidate("Virat Kohli", { title: "Virat Kohli portrait.jpg", description: "Indian cricketer portrait", width: 960, height: 1017 });
  const unrelated = scoreCandidate("Virat Kohli", { title: "Cricket team logo.png", description: "India team logo", width: 800, height: 800 });
  assert.ok(exact > unrelated);
});

test("ranking rejects irrelevant results and returns at most five", () => {
  const results = [
    { title: "Pat Cummins portrait.jpg", previewUrl: "https://img.test/pat1.jpg", description: "Australian cricketer", width: 800, height: 900 },
    { title: "Pat Cummins bowling.jpg", previewUrl: "https://img.test/pat2.jpg", description: "Pat Cummins cricketer", width: 900, height: 700 },
    { title: "Unrelated team logo.png", previewUrl: "https://img.test/logo.png", description: "cricket logo", width: 600, height: 600 },
  ];
  const ranked = rankCandidates("Pat Cummins", results, 5);
  assert.equal(ranked.length, 2);
  assert.ok(ranked[0].relevanceScore >= ranked[1].relevanceScore);
});

test("prioritizes rights-cleared candidates while retaining review candidates", () => {
  const candidates = [
    { title: "Virat Kohli portrait - unknown", verifiedLicense: false, relevanceScore: 120 },
    { title: "Virat Kohli CC BY-SA", verifiedLicense: true, relevanceScore: 88 },
    { title: "Virat Kohli CC0", verifiedLicense: true, relevanceScore: 70 },
  ];
  const selected = prioritizeCandidates(candidates, 3);
  assert.deepEqual(selected.map((item) => item.title), [
    "Virat Kohli CC BY-SA", "Virat Kohli CC0", "Virat Kohli portrait - unknown",
  ]);
  assert.equal(prioritizeCandidates(candidates, 1)[0].verifiedLicense, true);
});

test("rejects homonyms and non-cricket files lacking cricket context", () => {
  const results = [
    {
      title: "Portrait of U.S. Navy Vice Admiral Paul David Miller (uncovered).jpg",
      previewUrl: "https://img.test/admiral.jpg",
      description: "U.S. Navy Vice Admiral Paul David Miller",
      categories: "United States Navy admirals",
      verifiedLicense: true,
      width: 900,
      height: 1100,
    },
    {
      title: "David Miller (6875002573).jpg",
      previewUrl: "https://img.test/tenor.jpg",
      description: "Il Divo tenor David Miller at Sydney Opera House",
      categories: "David Miller (tenor)",
      verifiedLicense: true,
      width: 900,
      height: 1100,
    },
    {
      title: "David Miller 2025 interview.png",
      previewUrl: "https://img.test/cricketer.png",
      description: "South African cricketer David Miller",
      categories: "South African cricketers|David Miller (cricketer)",
      verifiedLicense: true,
      width: 720,
      height: 850,
    },
  ];
  const ranked = rankCandidates("David Miller", results, 5);
  assert.deepEqual(ranked.map((item) => item.title), ["David Miller 2025 interview.png"]);
});

test("rejects scattered first/last name tokens and zero-cricket-context exact titles", () => {
  const results = [
    {
      title: "Steve Smith and Tim Paine fielding 2nd Test Aus vs Ind 2020.jpg",
      previewUrl: "https://img.test/paine.jpg",
      description: "Tim Paine and David Warner during Test match cricket",
      categories: "Australian cricketers",
      verifiedLicense: true,
      width: 900,
      height: 1100,
    },
    {
      title: "Tim David Trillsam Werkstatt.jpg",
      previewUrl: "https://img.test/werkstatt.jpg",
      description: "Workshop sculpture by Tim David",
      categories: "Self-published work",
      verifiedLicense: true,
      width: 900,
      height: 1100,
    },
  ];
  const ranked = rankCandidates("Tim David", results, 5);
  assert.equal(ranked.length, 0);
});

test("matches cricket acronyms on word boundaries only", () => {
  const results = [
    {
      title: "Prime Minister Narendra Modi meeting.jpg",
      previewUrl: "https://img.test/modi.jpg",
      description: "Photo by Jitender Pal during diplomatic visit",
      categories: "Narendra Modi",
      verifiedLicense: true,
      width: 900,
      height: 700,
    },
    {
      title: "Ranji Ki Baori Stepwell.jpg",
      previewUrl: "https://img.test/baori.jpg",
      description: "Photo by Anirudh Singh at stepwell",
      categories: "Stepwells in Rajasthan",
      verifiedLicense: true,
      width: 900,
      height: 700,
    },
  ];
  assert.equal(rankCandidates("Jitender Pal", [results[0]], 5).length, 0);
  assert.equal(rankCandidates("Anirudh Singh", [results[1]], 5).length, 0);
});

test("rejects mismatched cropped subjects and animal pets named after players", () => {
  const results = [
    {
      title: "Australia captain Tim Paine and Nathan Lyon as Jofra Archer walks to wicket (Lyon cropped).jpg",
      previewUrl: "https://img.test/lyon.jpg",
      description: "Jofra Archer walks to the wicket during Ashes cricket",
      categories: "Nathan Lyon|2019 Ashes",
      verifiedLicense: true,
      width: 720,
      height: 900,
    },
    {
      title: "Jofra.jpg",
      previewUrl: "https://img.test/cat.jpg",
      description: "My kitten Jofra named after cricketer Jofra Archer",
      categories: "Black cats|Kittens",
      verifiedLicense: true,
      width: 720,
      height: 900,
    },
    {
      title: "Jofra Archer (3).jpg",
      previewUrl: "https://img.test/archer.jpg",
      description: "English cricketer Jofra Archer",
      categories: "Jofra Archer|English cricketers",
      curatedPortrait: true,
      verifiedLicense: true,
      width: 720,
      height: 900,
    },
  ];
  const ranked = rankCandidates("Jofra Archer", results, 5);
  assert.deepEqual(ranked.map((item) => item.title), ["Jofra Archer (3).jpg"]);
});
