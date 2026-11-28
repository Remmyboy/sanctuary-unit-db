// The 1200×630 card a shared unit link unfurls with in Discord and friends:
// the unit's render, its name and class, and its headline numbers, in the
// site's dark livery with the faction's colour. Drawn to SVG by satori, which
// lays out a subset of CSS (every element with more than one child needs
// display: flex), then to PNG by resvg.
//
// Served by src/routes/api.og.unit.$id.ts; see src/lib/link-preview.ts for
// the page that points at it.

import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import chakra500 from '@fontsource/chakra-petch/files/chakra-petch-latin-500-normal.woff?inline';
import chakra700 from '@fontsource/chakra-petch/files/chakra-petch-latin-700-normal.woff?inline';
import type { Unit } from '../lib/types';
import type { ArtKind } from './unit-data';
import { BALANCE_PATCH_NAME, type Balance } from '../lib/balance-patch';
import { CARD_SIZE, unitClass, unitName, unitStats } from '../lib/link-preview';
import { FACTION_COLOURS } from '../lib/faction-colours';

const BG = '#070a0f';
const TEXT = '#e8eef5';
const MUTED = '#8b95a5';
const ACCENT = '#3fd0ff';

// `?inline` gives a data URL; satori wants the bytes.
const fontBytes = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
const FONTS = [
  { name: 'Chakra Petch', data: fontBytes(chakra500), weight: 500 as const, style: 'normal' as const },
  { name: 'Chakra Petch', data: fontBytes(chakra700), weight: 700 as const, style: 'normal' as const },
];

export interface CardArt {
  /** A data URL. */
  src: string;
  /** The developers' 384px render, the game's 64px thumbnail, or the 112px strategic icon. */
  kind: ArtKind;
}

// How big each kind of picture is drawn: the render nearly fills its side,
// the small ones are only scaled up so far before they go soft.
const ART_PX: Record<ArtKind, number> = { render: 500, preview: 256, icon: 200 };

export interface CardInput {
  unit: Unit;
  balance?: Balance;
  art: CardArt | null;
  /** The faction emblem (white on transparent) as a data URL, if there is one. */
  emblem: string | null;
  /** e.g. "sanctuarydb.net". */
  host: string;
}

export async function renderUnitCard(input: CardInput): Promise<ArrayBuffer> {
  const svg = await satori(<Card {...input} />, { width: CARD_SIZE[0], height: CARD_SIZE[1], fonts: FONTS });
  const png = new Resvg(svg, { fitTo: { mode: 'original' } }).render().asPng();
  return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
}

function Card({ unit, balance, art, emblem, host }: CardInput) {
  const fc = FACTION_COLOURS[unit.faction] ?? FACTION_COLOURS.Unknown;
  const name = unitName(unit);
  const stats = unitStats(unit).slice(0, 6);
  // Up to 104px, shrunk to fit the ~620px column on one line (Chakra Petch's
  // bold capitals run about 0.7em wide); the longest names wrap onto two.
  const nameSize = name.length > 16 ? 64 : Math.min(104, Math.floor(620 / (name.length * 0.7)));

  return (
    <div
      style={{
        display: 'flex',
        width: '100%',
        height: '100%',
        position: 'relative',
        backgroundColor: BG,
        backgroundImage: `radial-gradient(circle at 78% 46%, ${fc}55 0%, ${fc}1a 30%, ${BG}00 62%)`,
        fontFamily: 'Chakra Petch',
        color: TEXT,
      }}
    >
      {/* The faction emblem behind the art: faint, or the picture itself when there's no art. */}
      {emblem && (
        <img
          src={emblem}
          width={470}
          height={470}
          style={{ position: 'absolute', right: 70, top: 80, opacity: art ? 0.07 : 0.2 }}
        />
      )}

      <div
        style={{
          position: 'absolute',
          right: 40,
          top: 40,
          width: 530,
          height: 530,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {art && <img src={art.src} width={ART_PX[art.kind]} height={ART_PX[art.kind]} />}
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          boxSizing: 'border-box',
          width: 680,
          height: '100%',
          padding: '48px 0 48px 64px',
        }}
      >
        <Brand />

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{ width: 34, height: 6, backgroundColor: fc }} />
            <div
              style={{
                fontSize: 28,
                fontWeight: 700,
                letterSpacing: 3,
                color: fc,
                textTransform: 'uppercase',
              }}
            >
              {unitClass(unit)}
            </div>
          </div>
          <div
            style={{
              fontSize: nameSize,
              fontWeight: 700,
              lineHeight: 1,
              marginTop: 14,
              textTransform: 'uppercase',
            }}
          >
            {name}
          </div>
          <div style={{ display: 'flex', gap: 14, marginTop: 16, fontSize: 28, color: MUTED }}>
            {unit.role && <div>{unit.role}</div>}
            {unit.role && unit.status !== 'in-game' && <div>·</div>}
            {unit.status !== 'in-game' && <div style={{ color: '#ffb84d' }}>Not in game yet</div>}
          </div>
        </div>

        {/* Two rows of three; satori mis-sizes a wrapping flex box, so they're explicit. */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {[stats.slice(0, 3), stats.slice(3)]
            .filter((row) => row.length)
            .map((row, i) => (
              <div key={i} style={{ display: 'flex', gap: 12 }}>
                {row.map((s) => (
                  <StatTile key={s.label} label={s.label} value={s.value} colour={fc} />
                ))}
              </div>
            ))}
        </div>
      </div>

      {/* Footer, bottom right: where it's from, and which numbers. */}
      <div
        style={{
          position: 'absolute',
          right: 48,
          bottom: 30,
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          fontSize: 20,
          fontWeight: 500,
          color: MUTED,
        }}
      >
        {balance && (
          <div
            style={{
              display: 'flex',
              padding: '4px 12px',
              border: `2px solid ${ACCENT}`,
              color: ACCENT,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: 1,
            }}
          >
            {BALANCE_PATCH_NAME}
          </div>
        )}
        <div>{host}</div>
      </div>

      {/* The faction's stripe along the bottom edge. */}
      <div
        style={{ position: 'absolute', left: 0, bottom: 0, width: '100%', height: 10, backgroundColor: fc }}
      />
    </div>
  );
}

// The header's brand, with its "Unofficial" sign.
function Brand() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <svg width={44} height={44} viewBox="0 0 64 64">
        <path d="M20 6H44L58 20V44L44 58H20L6 44V20Z" fill="none" stroke={ACCENT} strokeWidth={4.5} />
        <path d="M21.39 39.5A13 13 0 0 1 39.5 21.39Z" fill={ACCENT} />
        <path d="M42.61 24.5A13 13 0 0 1 24.5 42.61Z" fill={ACCENT} opacity={0.5} />
      </svg>
      <div style={{ display: 'flex', position: 'relative', fontSize: 32, fontWeight: 700, letterSpacing: 1 }}>
        <div>SANCTUARY</div>
        <div style={{ color: ACCENT }}>DB</div>
        <div
          style={{
            position: 'absolute',
            right: -30,
            bottom: -20,
            display: 'flex',
            padding: '2px 9px 0',
            borderRadius: 5,
            backgroundColor: '#ff4d5e',
            color: '#fff',
            fontSize: 15,
            letterSpacing: 1.5,
            border: `2px solid ${BG}`,
            transform: 'rotate(-7deg)',
          }}
        >
          UNOFFICIAL
        </div>
      </div>
    </div>
  );
}

function StatTile({ label, value, colour }: { label: string; value: string; colour: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        width: 200,
        padding: '10px 16px 8px',
        backgroundColor: '#0f151ecc',
        border: '1px solid #ffffff1a',
        borderLeft: `4px solid ${colour}`,
      }}
    >
      <div style={{ fontSize: 34, fontWeight: 700, lineHeight: 1.1 }}>{value}</div>
      <div
        style={{ fontSize: 18, fontWeight: 500, color: MUTED, textTransform: 'uppercase', letterSpacing: 2 }}
      >
        {label}
      </div>
    </div>
  );
}
