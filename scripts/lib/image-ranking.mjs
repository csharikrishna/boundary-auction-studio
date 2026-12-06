const STOP_WORDS = new Set(["the", "jr", "sr", "ii", "iii"]);
const CRICKET_TERMS = [
  "cricket", "cricketer", "cricketers", "ipl", "indian premier league",
  "bcci", "icc", "t20", "odi", "test match", "ashes", "world cup",
  "batting", "batsman", "batter", "bowling", "bowler", "wicketkeeper", "wicket",
  "stadium", "ranji trophy", "bbl", "big bash", "psl", "cpl", "sa20", "the hundred",
  "royal challengers", "chennai super kings", "mumbai indians",
  "kolkata knight riders", "sunrisers hyderabad", "rajasthan royals",
  "punjab kings", "delhi capitals", "lucknow super giants", "gujarat titans",
];
const POSITIVE_TERMS = [...CRICKET_TERMS, "portrait", "player", "all-rounder", "india", "australia", "england", "south africa", "new zealand", "west indies", "afghanistan", "sri lanka"];
const NEGATIVE_TERMS = ["signature", "autograph", "logo", "badge", "jersey", "shirt", "poster", "meme", "fantasy", "trading card", "scorecard", "statue", "wax figure", "disambiguation"];
const NON_CRICKET_TERMS = [
  "admiral", "navy", "general", "senator", "congressman", "governor", "mayor",
  "bishop", "pastor", "reverend", "rabbi", "professor", "chemist", "physicist",
  "botanist", "entomologist", "painter", "sculptor", "musician", "pianist",
  "guitarist", "composer", "tenor", "soprano", "opera", "orchestra", "il divo",
  "spotify", "kunstler", "kunstlerbild", "footballer", "soccer", "basketball",
  "nba", "nfl", "nhl", "mlb", "baseball", "ice hockey", "rugby", "golfer",
  "swimmer", "boxer", "wrestler", "cyclist", "tram", "locomotive", "train",
  "railway", "contact sheet", "letter from", "habs", "pigeon", "breeder and sportsman",
  "cat", "cats", "kitten", "kittens", "felis catus", "puppy", "dog", "dogs",
];
const ANIMAL_OR_OBJECT_RE = /\b(cat|cats|kitten|kittens|felis catus|puppy|dog|dogs)\b/;
const PRE_MODERN_YEAR_RE = /\b(18\d\d|19[0-7]\d)\b/;

export function normalizeText(value = "") {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function isReusableLicense(license = "") {
  const value = normalizeText(license);
  if (!value) return false;
  // Avoid NC (non-commercial) and ND (no-derivatives) variants by default.
  if (/\bnc\b|\bnd\b|non commercial|noncommercial|no derivatives|all rights reserved/.test(value)) return false;
  return /\bcc0\b|\bcc by\b|creative commons attribution|public domain|gfdl|free art license|open government licence|open government license/.test(value);
}

const CRICKET_TERM_RES = CRICKET_TERMS.map((term) => new RegExp(`\\b${term}\\b`));

function hasWordToken(text, token) {
  if (new RegExp(`\\b${token}\\b`).test(text)) return true;
  if (token.length === 2 && new RegExp(`\\b${token[0]}\\s+${token[1]}\\b`).test(text)) return true;
  if ((token === "mohammad" || token === "mohammed") && /\bmohamm[ae]d\b/.test(text)) return true;
  return false;
}

function hasFullName(text, fullName, tokens) {
  if (fullName && new RegExp(`\\b${fullName}\\b`).test(text)) return true;
  if (tokens.length >= 2) {
    const pattern = tokens
      .map((t) => {
        if (t === "mohammad" || t === "mohammed") return "mohamm[ae]d";
        if (t.length === 2) return `(?:${t}|${t[0]}\\s+${t[1]})`;
        return t;
      })
      .join("\\s+");
    if (new RegExp(`\\b${pattern}\\b`).test(text)) return true;
  }
  return false;
}

function isMismatchedCroppedSubject(rawTitle = "", tokens = []) {
  const matches = [...String(rawTitle).matchAll(/\(([^)]+)\)/g)];
  for (const match of matches) {
    const inside = normalizeText(match[1]);
    if (!inside.includes("cropped")) continue;
    const subjectWords = inside
      .replace(/\bcropped\b/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 1 && !/^\d+$/.test(w));
    if (subjectWords.length > 0 && !subjectWords.some((word) => tokens.some((t) => hasWordToken(word, t)))) {
      return true;
    }
  }
  return false;
}

export function scoreCandidate(playerName, candidate) {
  const fullName = normalizeText(playerName);
  const tokens = fullName.split(" ").filter((token) => token.length > 1 && !STOP_WORDS.has(token));
  const rawTitle = candidate.title || candidate.fileName || "";
  const title = normalizeText(rawTitle);
  const description = normalizeText(candidate.description || "");
  const categories = normalizeText(candidate.categories || "");
  const combined = `${title} ${description} ${categories}`.trim();
  let score = 0;

  if (isMismatchedCroppedSubject(rawTitle, tokens)) return -200;
  if (ANIMAL_OR_OBJECT_RE.test(categories) || ANIMAL_OR_OBJECT_RE.test(title)) return -200;

  if (hasFullName(title, fullName, tokens)) score += 85;
  else if (hasFullName(combined, fullName, tokens)) score += 55;
  else if (candidate.curatedPortrait || candidate.curatedCategory) score += 45;
  else if (tokens.length >= 2) score -= 90;
  else if (tokens.length) {
    const matched = tokens.filter((token) => hasWordToken(combined, token)).length;
    score += (matched / tokens.length) * 20;
  }

  let cricketMatches = 0;
  for (const re of CRICKET_TERM_RES) if (re.test(combined)) cricketMatches += 1;
  if (cricketMatches > 0) score += 30 + Math.min(cricketMatches - 1, 4) * 5;
  else if (candidate.curatedPortrait || candidate.curatedCategory) score += 20;
  else score -= 100;

  if (candidate.curatedPortrait) score += 35;
  else if (candidate.curatedCategory) score += 20;

  if (/\b(and|with|vs)\b/.test(title) && !title.includes("cropped")) score -= 22;

  for (const term of POSITIVE_TERMS) if (combined.includes(term)) score += 2;
  for (const term of NEGATIVE_TERMS) if (combined.includes(term)) score -= 28;

  if (cricketMatches === 0 && !candidate.curatedPortrait && NON_CRICKET_TERMS.some((term) => combined.includes(term))) score -= 75;
  if (PRE_MODERN_YEAR_RE.test(`${title} ${categories}`)) score -= 80;

  const width = Number(candidate.width || 0);
  const height = Number(candidate.height || 0);
  if (width >= 350 && height >= 350) score += 10;
  else if (width >= 220 && height >= 220) score += 5;
  else if (width && height && Math.min(width, height) < 180) score -= 20;

  if (width && height) {
    const ratio = width / height;
    if (ratio >= 0.55 && ratio <= 1.25) score += 6;
    else if (ratio > 2.1 || ratio < 0.35) score -= 8;
  }

  return Math.round(score * 100) / 100;
}

export function rankCandidates(playerName, candidates, limit = 5) {
  const seen = new Set();
  return candidates
    .map((candidate) => ({ ...candidate, relevanceScore: scoreCandidate(playerName, candidate) + (candidate.verifiedLicense ? 20 : 0) }))
    .filter((candidate) => candidate.relevanceScore >= 35 && candidate.previewUrl)
    .sort((a, b) => b.relevanceScore - a.relevanceScore || (b.width || 0) - (a.width || 0))
    .filter((candidate) => {
      const key = normalizeText(candidate.title || candidate.previewUrl);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/** Keep the strongest reusable-license matches first, then fill remaining slots
 * with source-review candidates. This lets the live UI use rights-cleared photos
 * whenever they are available without hiding useful review candidates in the manifest.
 */
export function prioritizeCandidates(candidates, limit = 5) {
  const safeLimit = Math.max(0, Math.min(5, Number(limit) || 0));
  return [
    ...candidates.filter((candidate) => candidate.verifiedLicense),
    ...candidates.filter((candidate) => !candidate.verifiedLicense),
  ].slice(0, safeLimit);
}
