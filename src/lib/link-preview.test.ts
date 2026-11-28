import { describe, expect, it } from 'vitest';
import units from '../../public/data/units.json';
import type { Unit } from './types';
import { PREVIEW_BOT_UA_PATTERN, embedHtml, isPreviewBot, unitPreview } from './link-preview';

const unit = (id: string) => (units.units as unknown as Unit[]).find((u) => u.id === id)!;

describe('isPreviewBot', () => {
  it('knows Discord and friends, not browsers', () => {
    expect(isPreviewBot('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)')).toBe(true);
    expect(isPreviewBot('facebookexternalhit/1.1')).toBe(true);
    expect(isPreviewBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36')).toBe(false);
    expect(isPreviewBot(null)).toBe(false);
  });

  it('gives Vercel a pattern that matches the same crawlers', () => {
    const re = new RegExp(`^${PREVIEW_BOT_UA_PATTERN}$`);
    expect(re.test('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)')).toBe(true);
    expect(re.test('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0')).toBe(false);
  });
});

describe('unitPreview', () => {
  it('names the unit, its class and its numbers', () => {
    const p = unitPreview(unit('ucn2304'));
    // The template's name is a placeholder, so the display name stands in.
    expect(p.title).toBe('Submarine · T2 Chosen Naval');
    // The figures move with the game; the shape shouldn't.
    expect(p.description).toMatch(/^Direct Fire · [\d,]+ alloy · [\d,]+ energy · [\d,]+ HP · [\d,.]+ DPS · /);
    expect(p.colour).toBe('#ff5a52');
  });

  it('says when the numbers are the balance patch’s', () => {
    expect(unitPreview(unit('ucn2304'), 'remmy').title).toMatch(/Balance Patch\)$/);
  });
});

describe('embedHtml', () => {
  it('escapes what it puts in attributes', () => {
    const html = embedHtml({
      url: 'https://x.test/?unit=a&b=1',
      title: 'A "quoted" <name>',
      description: 'd',
      colour: '#fff',
      image: 'https://x.test/i.png',
      imageAlt: 'alt',
    });
    expect(html).toContain('content="A &quot;quoted&quot; &lt;name&gt;"');
    expect(html).toContain('href="https://x.test/?unit=a&amp;b=1"');
    expect(html).toContain('<meta property="og:image" content="https://x.test/i.png">');
  });
});
