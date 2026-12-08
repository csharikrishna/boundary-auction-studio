export type TeamMeta = {
  code: string;
  shortName: string;
  fullName: string;
  color: string;
  accent: string;
  cheer: string;
  logoUrl?: string;
};

export const IPL_TEAMS: TeamMeta[] = [
  { code: "CSK", shortName: "Chennai", fullName: "Chennai Super Kings", color: "#eab308", accent: "#fef08a", cheer: "#WhistlePodu", logoUrl: "/teams/csk.webp" },
  { code: "MI", shortName: "Mumbai", fullName: "Mumbai Indians", color: "#2563eb", accent: "#93c5fd", cheer: "#OneFamily", logoUrl: "/teams/mi.webp" },
  { code: "RCB", shortName: "Bengaluru", fullName: "Royal Challengers Bengaluru", color: "#dc2626", accent: "#fca5a5", cheer: "#PlayBold", logoUrl: "/teams/rcb.webp" },
  { code: "KKR", shortName: "Kolkata", fullName: "Kolkata Knight Riders", color: "#7c3aed", accent: "#c4b5fd", cheer: "#KorboLorboJeetbo", logoUrl: "/teams/kkr.webp" },
  { code: "SRH", shortName: "Hyderabad", fullName: "Sunrisers Hyderabad", color: "#ea580c", accent: "#fdba74", cheer: "#OrangeArmy", logoUrl: "/teams/srh.webp" },
  { code: "RR", shortName: "Rajasthan", fullName: "Rajasthan Royals", color: "#db2777", accent: "#f9a8d4", cheer: "#HallaBol", logoUrl: "/teams/rr.webp" },
  { code: "DC", shortName: "Delhi", fullName: "Delhi Capitals", color: "#0284c7", accent: "#7dd3fc", cheer: "#RoarMacha", logoUrl: "/teams/dc.webp" },
  { code: "PBKS", shortName: "Punjab", fullName: "Punjab Kings", color: "#e11d48", accent: "#fda4af", cheer: "#SaddaPunjab", logoUrl: "/teams/pbks.webp" },
  { code: "GT", shortName: "Gujarat", fullName: "Gujarat Titans", color: "#0d9488", accent: "#5eead4", cheer: "#AavaDe", logoUrl: "/teams/gt.webp" },
  { code: "LSG", shortName: "Lucknow", fullName: "Lucknow Super Giants", color: "#0891b2", accent: "#67e8f9", cheer: "#GazabAndaz", logoUrl: "/teams/lsg.webp" },
];

export const EXPANSION_TEAM_PRESETS: TeamMeta[] = [
  { code: "KTK", shortName: "Kochi", fullName: "Kochi Tuskers", color: "#16a34a", accent: "#86efac", cheer: "#KochiRoar" },
  { code: "GL", shortName: "Rajkot", fullName: "Gujarat Lions", color: "#f97316", accent: "#fdba74", cheer: "#RoarLions" },
  { code: "RPS", shortName: "Pune", fullName: "Rising Pune Supergiant", color: "#9333ea", accent: "#d8b4fe", cheer: "#RisingPune" },
  { code: "DEC", shortName: "Deccan", fullName: "Deccan Chargers", color: "#475569", accent: "#cbd5e1", cheer: "#GoChargers" },
  { code: "PWI", shortName: "Warriors", fullName: "Pune Warriors", color: "#0f766e", accent: "#5eead4", cheer: "#Warriors" },
];

const TEAM_BY_CODE = new Map([...IPL_TEAMS, ...EXPANSION_TEAM_PRESETS].map((team) => [team.code, team]));

export function getTeamMeta(
  code?: string | null,
  custom?: { name?: string; color?: string } | null,
): TeamMeta {
  const upper = (code || "").toUpperCase();
  const known = TEAM_BY_CODE.get(upper);
  if (known) {
    return custom?.color || custom?.name
      ? {
          ...known,
          fullName: custom.name || known.fullName,
          color: custom.color || known.color,
        }
      : known;
  }
  if (!upper) {
    return { code: "IPL", shortName: "Franchise", fullName: "IPL Franchise", color: "#64748b", accent: "#cbd5e1", cheer: "" };
  }
  return {
    code: upper,
    shortName: custom?.name ? custom.name.split(" ")[0] : upper,
    fullName: custom?.name || upper,
    color: custom?.color || "#16a34a",
    accent: "#bbf7d0",
    cheer: `#${upper}`,
  };
}

export function formatMoney(lakh: number): string {
  if (lakh >= 100) return `₹${(lakh / 100).toFixed(2)} Cr`;
  return `₹${Math.round(lakh)} L`;
}

export function formatCompactMoney(lakh: number): string {
  if (lakh >= 100) {
    const cr = lakh / 100;
    const text = Number.isInteger(cr) ? String(cr) : Number(cr.toFixed(2)).toString();
    return `₹${text}Cr`;
  }
  return `₹${Math.round(lakh)}L`;
}

/** Display current franchise manager consistently; historical events retain recorded identity. */
export function teamManagerLabel(code:string,team?:{ownerName?:string|null;isAiControlled?:boolean}|null):string{return `${code}${team?.ownerName?` (${team.ownerName})`:team?.isAiControlled?" (AI)":""}`;}
