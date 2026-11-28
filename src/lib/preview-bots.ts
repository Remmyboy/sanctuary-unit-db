// The crawlers that unfurl links, for link previews (see link-preview.ts).
// No imports, so vite.config.ts can load it as is.

/**
 * User agents of the crawlers that unfurl links, as each one spells itself.
 * Vercel matches these case-sensitively, so the spelling matters there.
 */
export const PREVIEW_BOTS = [
  'Discordbot',
  'Twitterbot',
  'facebookexternalhit',
  'Slackbot',
  'TelegramBot',
  'WhatsApp',
  'LinkedInBot',
  'redditbot',
  'Mastodon',
  'Cardyb', // Bluesky
  'SkypeUriPreview',
  'Embedly',
  'Iframely',
  'vkShare',
] as const;

/** The same list as a regex for a Vercel route's `has` header condition. */
export const PREVIEW_BOT_UA_PATTERN = `.*(${PREVIEW_BOTS.join('|')}).*`;

const BOT_RE = new RegExp(PREVIEW_BOTS.join('|'), 'i');
export const isPreviewBot = (userAgent: string | null | undefined): boolean =>
  !!userAgent && BOT_RE.test(userAgent);
