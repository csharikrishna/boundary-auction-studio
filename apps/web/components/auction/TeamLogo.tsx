import type { Franchise } from "../../lib/types";
import { getTeamMeta } from "../../lib/teams";

interface TeamLogoProps {
  code: string;
  team?: Franchise | null;
  size?: "xs" | "sm" | "md" | "lg";
  rounded?: "circle" | "square";
}

const SIZE_PX: Record<NonNullable<TeamLogoProps["size"]>, number> = {
  xs: 22,
  sm: 28,
  md: 36,
  lg: 42,
};

export function TeamLogo({ code, team, size = "md", rounded = "square" }: TeamLogoProps) {
  const meta = getTeamMeta(code, team);
  const px = SIZE_PX[size];
  const fontSize = Math.max(9, Math.round(px * 0.36));

  return (
    <span
      className="team-badge-sq"
      style={{
        width: px,
        height: px,
        flex: `0 0 ${px}px`,
        borderRadius: rounded === "circle" ? "50%" : Math.round(px * 0.28),
        background: meta.color,
        fontSize,
      }}
      aria-hidden="true"
    >
      {code.slice(0, size === "lg" ? 3 : 2)}
    </span>
  );
}
