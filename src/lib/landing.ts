/**
 * Where visits come from, for EVERY visitor, with nothing kept about anyone: a page opened from outside the site
 * (a link, a search, a post, a printed card, a typed address) adds one to that day's total for its source
 * (src/server/landingVisits.ts). The browser works the source out and sends only that — never the page, the
 * address it came from, or anything that identifies the person — and nothing is stored on their device, so it
 * needs no cookie choice. Visitors who said "accept all" are also counted in more detail by Umami
 * (src/lib/analytics.ts).
 */

import { qrCodeIn } from '@/lib/qrCodes';

export interface LandingSource {
  /** e.g. 'instagram', 'google', 'printed card', 'direct', or a campaign's utm_source */
  source: string;
  /** e.g. 'social', 'search', 'ai' (a chat assistant), 'link', 'qr', or a campaign's utm_medium; '' when none */
  medium: string;
  /** a campaign's utm_campaign, or the printed card's code; '' when none */
  campaign: string;
}

/** Lowercase, plain characters only, short — whatever the browser sends, the server tidies the same way. */
export function tidyPart(v: unknown, max = 40): string {
  if (typeof v !== 'string') return '';
  return v
    .toLowerCase()
    .replace(/[^a-z0-9 ._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

const KNOWN: Array<[RegExp, string, string]> = [
  [/(^|\.)google\./, 'google', 'search'],
  [/(^|\.)bing\.com$/, 'bing', 'search'],
  [/(^|\.)duckduckgo\.com$/, 'duckduckgo', 'search'],
  [/(^|\.)ecosia\.org$/, 'ecosia', 'search'],
  [/(^|\.)yahoo\./, 'yahoo', 'search'],
  [/(^|\.)instagram\.com$/, 'instagram', 'social'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'facebook', 'social'],
  [/(^|\.)tiktok\.com$/, 'tiktok', 'social'],
  [/(^|\.)(pinterest\.[a-z.]+|pin\.it)$/, 'pinterest', 'social'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube', 'social'],
  [/(^|\.)(x\.com|twitter\.com|t\.co)$/, 'x', 'social'],
  [/(^|\.)threads\.(net|com)$/, 'threads', 'social'],
  [/(^|\.)reddit\.com$/, 'reddit', 'social'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'linkedin', 'social'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'whatsapp', 'social'],
  [/(^|\.)mumsnet\.com$/, 'mumsnet', 'social'],
  [/(^|\.)(chatgpt\.com|openai\.com)$/, 'chatgpt', 'ai'],
  [/(^|\.)perplexity\.ai$/, 'perplexity', 'ai'],
  [/(^|\.)claude\.ai$/, 'claude', 'ai'],
  [/(^|\.)gemini\.google\.com$/, 'gemini', 'ai'],
  [/(^|\.)copilot\.microsoft\.com$/, 'copilot', 'ai'],
];

/** Countries' second-level names (co.uk, com.au …) keep three labels; everything else two. */
const SECOND_LEVEL = /\.(co|org|ac|gov|com|net|me|ltd|plc|sch|nhs)\.[a-z]{2}$/;

/** The site a link came from, as a short name: 'instagram', or a bare domain like 'mumblog.co.uk'. */
export function siteOf(host: string): { source: string; medium: string } {
  const h = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  for (const [re, source, medium] of KNOWN) if (re.test(h)) return { source, medium };
  const labels = h.split('.');
  const keep = SECOND_LEVEL.test(h) ? 3 : 2;
  return { source: tidyPart(labels.slice(-keep).join('.')), medium: 'link' };
}

/**
 * Where this page load came from, or null when it isn't a visit arriving from outside (moving between our own
 * pages, a reload, back/forward). `navType` is the browser's own word for how the page was opened.
 */
export function landingSource(input: { search: string; referrer: string; siteHost: string; navType: string | undefined }): LandingSource | null {
  if (input.navType && input.navType !== 'navigate') return null;
  const params = new URLSearchParams(input.search);
  const utm = tidyPart(params.get('utm_source'));
  if (utm) return { source: utm, medium: tidyPart(params.get('utm_medium')), campaign: tidyPart(params.get('utm_campaign')) };
  const code = qrCodeIn(input.search);
  if (code) return { source: 'printed card', medium: 'qr', campaign: tidyPart(code) };
  if (!input.referrer) return { source: 'direct', medium: '', campaign: '' };
  let ref: URL;
  try {
    ref = new URL(input.referrer);
  } catch {
    return { source: 'direct', medium: '', campaign: '' };
  }
  if (ref.protocol !== 'https:' && ref.protocol !== 'http:') return { source: 'direct', medium: '', campaign: '' };
  const own = input.siteHost.toLowerCase().replace(/^www\./, '');
  const host = ref.hostname.toLowerCase().replace(/^www\./, '');
  if (host === own || host.endsWith(`.${own}`)) return null; // one of our own pages
  if (/(^|\.)stripe\.com$/.test(host)) return null; // back from paying — not a new visit
  const site = siteOf(host);
  if (!site.source) return { source: 'direct', medium: '', campaign: '' };
  return { source: site.source, medium: site.medium, campaign: '' };
}

/** The same source, tidied on the server (the browser's word is never trusted as-is). Null = not counted. */
export function tidyLanding(body: unknown): LandingSource | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const source = tidyPart(b.source);
  if (!source) return null;
  return { source, medium: tidyPart(b.medium), campaign: tidyPart(b.campaign, 60) };
}
