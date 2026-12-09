// A player's climb this season: their ladder position (division step plus
// LP/100) after each game, as one inline SVG line with the tier boundaries
// drawn behind it. Same hand-rolled approach as RatingGraph.

import { DIVISIONS, LADDER_STEPS, TIERS } from '../lib/ranked/tiers';
import { TIER_COLOURS } from './RankBadge';

const W = 560;
const H = 160;
const PAD = 8;

export function LpGraph({ points }: { points: { position: number; label: string; lp: number }[] }) {
  if (points.length < 2) return null;
  const ys = points.map((p) => p.position);
  const min = Math.max(0, Math.floor(Math.min(...ys)) - 1);
  const max = Math.max(Math.ceil(Math.max(...ys)) + 1, min + 3);
  const x = (i: number) => PAD + (i * (W - 2 * PAD)) / (points.length - 1);
  const y = (v: number) => H - PAD - ((v - min) * (H - 2 * PAD)) / (max - min);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.position).toFixed(1)}`).join(' ');
  const last = points[points.length - 1];

  // Tier boundaries inside the visible range.
  const bounds = TIERS.map((t, i) => ({
    id: t.id,
    name: t.name,
    at: Math.min(i * DIVISIONS, LADDER_STEPS),
  })).filter((b) => b.at > min && b.at < max);

  return (
    <svg
      className="rating-graph"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Rank this season, now ${last.label} ${last.lp} LP`}
    >
      {bounds.map((b) => (
        <g key={b.id}>
          <line
            x1={PAD}
            y1={y(b.at)}
            x2={W - PAD}
            y2={y(b.at)}
            stroke={TIER_COLOURS[b.id]}
            strokeOpacity={0.35}
            strokeDasharray="4 4"
          />
          <text x={PAD + 2} y={y(b.at) - 4} className="rg-label" fill={TIER_COLOURS[b.id]} textAnchor="start">
            {b.name}
          </text>
        </g>
      ))}
      <polyline points={line} className="rg-line" />
      <circle cx={x(points.length - 1)} cy={y(last.position)} r={3} className="rg-dot" />
      <text x={W - PAD} y={y(last.position) - 6} textAnchor="end" className="rg-label">
        {last.label} · {last.lp} LP
      </text>
    </svg>
  );
}
