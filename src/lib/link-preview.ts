// Link previews for a shared unit: /?unit=ucn2304 pasted into Discord should
// unfurl as that unit, not as the generic Units page.
//
// The board is one prerendered page that opens the unit in the browser, and
// link-preview crawlers run no JavaScript — so they get a page of their own.
// A Vercel route (vite.config.ts) sends `/` with a `unit` param and a crawler's
// user agent to the server instead of the static file, and the `/` route's
// server handler answers with embedHtml(). Everyone else gets the app as
// before. The picture in the embed is /api/og/unit/<id>, drawn by
// src/server/unit-card.tsx.
//
// The bot list itself is in preview-bots.ts, which vite.config.ts imports.

import type { Unit } from './types';
import { BALANCE_PATCH_NAME, type Balance } from './balance-patch';
import { fmt, isCommander, resourceName, shortName, tierTag } from './format';
import { FACTION_COLOURS } from './faction-colours';

export { PREVIEW_BOTS, PREVIEW_BOT_UA_PATTERN, isPreviewBot } from './preview-bots';

/** Size of the card image; the 1.91:1 that Discord, X and Slack all show whole. */
export const CARD_SIZE = [1200, 630] as const;

/** The unit's name as the site shows it, minus the odd template placeholder. */
export function unitName(u: Unit): string {
  return u.name && !/placeholder/i.test(u.name) ? u.name : shortName(u);
}

/** "T2 Chosen Naval", or "Chosen Commander". */
export function unitClass(u: Unit): string {
  if (isCommander(u)) return `${u.faction} Commander`;
  return [tierTag(u), u.faction, u.domain].filter(Boolean).join(' ');
}

/** The headline figures, in the order the card and the description give them. */
export function unitStats(u: Unit): { label: string; value: string }[] {
  const stats = [
    { label: resourceName('alloys'), value: fmt(u.cost.alloys, 0) },
    { label: 'energy', value: fmt(u.cost.energy, 0) },
    { label: 'HP', value: fmt(u.health, 0) },
  ];
  if (u.dps) stats.push({ label: 'DPS', value: fmt(u.dps, 1) });
  if (u.maxRange) stats.push({ label: 'range', value: fmt(u.maxRange, 1) });
  if (u.movement?.speed) stats.push({ label: 'speed', value: fmt(u.movement.speed, 1) });
  return stats;
}

export interface UnitPreview {
  title: string;
  description: string;
  /** The faction's colour, which Discord runs down the embed's edge. */
  colour: string;
}

export function unitPreview(u: Unit, balance?: Balance): UnitPreview {
  const name = unitName(u);
  const title = `${name} · ${unitClass(u)}${balance ? ` (${BALANCE_PATCH_NAME})` : ''}`;
  const parts = [
    u.role,
    ...unitStats(u).map((s) => `${s.value} ${s.label}`),
    u.status === 'in-game' ? null : 'not in game yet',
  ];
  return {
    title,
    description: parts.filter(Boolean).join(' · '),
    colour: FACTION_COLOURS[u.faction] ?? FACTION_COLOURS.Unknown,
  };
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface EmbedPage {
  /** The page being shared, absolute. */
  url: string;
  title: string;
  description: string;
  colour: string;
  /** The card image, absolute. */
  image: string;
  imageAlt: string;
}

/**
 * The page a crawler reads: Open Graph and Twitter tags, plus a heading and a
 * link so it still says something to anything that isn't reading the tags.
 */
export function embedHtml(p: EmbedPage): string {
  const e = {
    url: escapeHtml(p.url),
    title: escapeHtml(p.title),
    description: escapeHtml(p.description),
    colour: escapeHtml(p.colour),
    image: escapeHtml(p.image),
    imageAlt: escapeHtml(p.imageAlt),
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${e.title} — SanctuaryDB</title>
<meta name="description" content="${e.description}">
<link rel="canonical" href="${e.url}">
<meta name="theme-color" content="${e.colour}">
<meta property="og:site_name" content="SanctuaryDB">
<meta property="og:type" content="website">
<meta property="og:url" content="${e.url}">
<meta property="og:title" content="${e.title}">
<meta property="og:description" content="${e.description}">
<meta property="og:image" content="${e.image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${CARD_SIZE[0]}">
<meta property="og:image:height" content="${CARD_SIZE[1]}">
<meta property="og:image:alt" content="${e.imageAlt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${e.title}">
<meta name="twitter:description" content="${e.description}">
<meta name="twitter:image" content="${e.image}">
</head>
<body>
<h1><a href="${e.url}">${e.title}</a></h1>
<p>${e.description}</p>
</body>
</html>
`;
}
