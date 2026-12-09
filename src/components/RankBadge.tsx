// Ranked v2 tier badges, drawn in code: a frame in the tier's colour around
// the icon of the unit the tier is named for (in its faction's colour), with
// the division under it. Titan gets the site's shattered sun instead of a
// unit. Swapping in commissioned art later only means replacing this file.

import { UnitIcon } from './UnitIcon';
import { TIERS, tierIndex, type TierId } from '../lib/ranked/tiers';
import type { UnitIconSpec } from '../lib/types';

export const TIER_COLOURS: Record<TierId, string> = {
  hedgehog: '#8a97aa',
  gimlet: '#c9875a',
  paladin: '#c6d0de',
  leviathan: '#3fd0ff',
  quasar: '#b48cff',
  babel: '#f0c14b',
  titan: '#ff7a45',
};

// The icon spec of each tier's unit (from public/data/units.json), so the
// badge needs no data load.
const TIER_ICONS: Partial<Record<TierId, UnitIconSpec>> = {
  hedgehog: { shape: 'structure1', symbol: 'direct', tech: 't1' },
  gimlet: { shape: 'land1', symbol: 'direct', tech: 't1' },
  paladin: { shape: 'land1', symbol: 'none', tech: 't2' },
  leviathan: { shape: 'naval1', symbol: 'direct', tech: 't3' },
  quasar: { shape: 'experimental1', symbol: 'indirect', tech: 't4' },
  babel: { shape: 'experimental1', symbol: 'indirect', tech: 't4' },
};

const NO_ART = new Set<string>();
const ROMAN = ['', 'I', 'II', 'III'];

// The frame grows heavier up the ladder: more notches, then a double rim.
const FRAME = 'M32 3 L57 15 V41 L32 61 L7 41 V15 Z';

export function RankBadge({
  tier,
  division,
  size = 48,
  unranked = false,
}: {
  tier: TierId | null;
  division: number | null;
  size?: number;
  unranked?: boolean;
}) {
  if (!tier || unranked) {
    return (
      <span className="rank-badge" style={{ width: size, height: size }} aria-label="Unranked">
        <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
          <path
            d={FRAME}
            fill="var(--icon-fill)"
            stroke="var(--text-faint)"
            strokeWidth={3}
            strokeDasharray="4 4"
          />
          <text x={32} y={38} textAnchor="middle" className="rank-badge-q">
            ?
          </text>
        </svg>
      </span>
    );
  }
  const t = TIERS[tierIndex(tier)];
  const colour = TIER_COLOURS[tier];
  const icon = TIER_ICONS[tier];
  const heavy = tierIndex(tier) >= 3;
  return (
    <span
      className="rank-badge"
      style={{ width: size, height: size, ['--rank' as string]: colour }}
      aria-label={division ? `${t.name} ${ROMAN[division]}` : t.name}
      title={division ? `${t.name} ${ROMAN[division]}` : t.name}
    >
      <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
        <path
          d={FRAME}
          fill={`color-mix(in srgb, ${colour} 12%, transparent)`}
          stroke={colour}
          strokeWidth={3}
        />
        {heavy && (
          <g transform="translate(32 32) scale(0.84) translate(-32 -32)">
            <path d={FRAME} fill="none" stroke={colour} strokeWidth={1.5} opacity={0.6} />
          </g>
        )}
        {tier === 'titan' && (
          <g>
            <circle cx={32} cy={29} r={13} fill="none" stroke={colour} strokeWidth={2} opacity={0.5} />
            <path d="M23.5 37.5A12 12 0 0 1 40.5 20.5Z" fill={colour} />
            <path
              d="M40.5 20.5A12 12 0 0 1 23.5 37.5Z"
              fill={colour}
              opacity={0.45}
              transform="translate(2 2)"
            />
          </g>
        )}
        {division !== null && (
          <g>
            {Array.from({ length: 4 - division }, (_, i) => {
              const n = 4 - division;
              const x = 32 + (i - (n - 1) / 2) * 7;
              return <rect key={i} x={x - 2.5} y={50} width={5} height={4} rx={1} fill={colour} />;
            })}
          </g>
        )}
      </svg>
      {icon && t.faction && (
        <span className="rank-badge-unit" style={{ width: size * 0.5, height: size * 0.5 }}>
          <UnitIcon icon={icon} faction={t.faction} manifest={NO_ART} size={Math.round(size * 0.5)} />
        </span>
      )}
    </span>
  );
}
