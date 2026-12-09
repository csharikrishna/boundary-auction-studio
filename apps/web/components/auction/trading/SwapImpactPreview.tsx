import { formatMoney } from "../../../lib/teams";
import type { swapImpact } from "../../../lib/tradePresentation";
import type { RoomState } from "../../../lib/types";

export function SwapImpactPreview({
  impact,
  room,
}: {
  impact: ReturnType<typeof swapImpact>;
  room?: RoomState;
}) {
  return (
    <section className="trade-impact" aria-label="Resulting team impact after swap">
      <h4>Resulting purse, squad &amp; overseas after swap</h4>
      <div className="trade-agreement-grid">
        {impact.sides.map((s) => {
          const team = room?.teams.find((t) => t.code === s.code);
          const maxSquad = team?.maxSquadSize ?? 25;
          const maxOs = team?.maxOverseasPlayers ?? 8;
          return (
            <div key={s.code}>
              <small>
                {s.code} ({s.manager})
              </small>
              <strong>
                Purse: {formatMoney(s.before)} → {formatMoney(s.after)}
              </strong>
              <span>
                Squad size: {s.squadSize} → {s.squadSize} / {maxSquad}
              </span>
              <span>
                Overseas: {s.osBefore} → {s.osAfter} / {maxOs}
              </span>
              {s.xiRemoved && <span>Outgoing player removed from Playing XI</span>}
            </div>
          );
        })}
      </div>
      {impact.error && <p role="alert">{impact.error}</p>}
    </section>
  );
}
