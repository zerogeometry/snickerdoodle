/**
 * Visitor counts — Umami, run on our OWN server in London (infra/aws-london: the `umami` service).
 * No third party sees a visit, nothing is stored on the visitor's device, and it only counts someone
 * who tapped "accept all" on the cookie banner (the promise on /trust/cookies). "essential only" — or
 * no choice yet, or the browser's Do Not Track — means nothing is sent.
 *
 * What one visit sends: the page's address CLEANED here first (tokens, ids and every query value but
 * campaign tags removed; private screens not counted at all), where they came from (another site's
 * address without its query), screen size and language. Umami works out the country/region from the
 * address the request came from and does not keep that address. Never a page title (they can carry a
 * child's first name), never anything about a child.
 *
 * The tracker and the one address it posts to are served from the shop's own address (Caddy routes
 * them to Umami); Umami's own screens are only on stats.snickerdoodle.co.uk.
 */

import { COOKIE_CHOICE_KEY } from '@/lib/cookieChoice';

/** Our one Umami website (made by infra/aws-london/bin/setup-stats.sh with exactly this id). Not secret:
 * it's in every page that counts. */
export const UMAMI_WEBSITE_ID = 'dd4f61ed-b04e-4cc2-86a9-751374f430f1';
/** The tracker script, and the address it posts visits to (`${STATS_PATH}/api/send`) — see the Caddyfile. */
export const STATS_SCRIPT = '/pulse.js';
export const STATS_PATH = '/pulse';

/** Count visits only on the real shop: never the test site, a preview or someone's own computer. */
export function analyticsOn(env: Record<string, string | undefined> = process.env): boolean {
  const origin = (env.APP_URL || '').replace(/\/+$/, '');
  return origin === 'https://snickerdoodle.co.uk' && env.SITE_MODE !== 'test';
}

/** Only a visitor who said "accept all" is counted. Storage blocked → not counted. */
export function countingAllowed(storage: Pick<Storage, 'getItem'> | undefined | null): boolean {
  try {
    return storage?.getItem(COOKIE_CHOICE_KEY) === 'all';
  } catch {
    return false;
  }
}

/** Screens never counted at all: the admin app, developer pages, the test-site gate. */
const NEVER = [/^\/admin(\/|$)/, /^\/dev(\/|$)/, /^\/test-gate(\/|$)/, /^\/api(\/|$)/];

/** Path parts that are someone's private link or an id: counted as the kind of page, never the value. */
const PRIVATE_SEGMENTS: Array<[RegExp, string]> = [
  [/^\/g\/[^/]+/, '/g/[link]'],
  [/^\/join\/[^/]+/, '/join/[invite]'],
  [/^\/reminders\/off\/[^/]+/, '/reminders/off/[link]'],
  [/^\/basket-reminders\/off\/[^/]+/, '/basket-reminders/off/[link]'],
  [/^\/app\/checkout\/[^/]+/, '/app/checkout/[link]'],
];

/** Anything that looks like an id or a token: a uuid, an order ref, or a long run with digits in it. */
const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|SNK-\d+|(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,})$/i;

/** The path as it may be counted, or null for a screen that is never counted. */
export function cleanPath(pathname: string): string | null {
  let p = pathname || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  if (NEVER.some((r) => r.test(p))) return null;
  for (const [re, as] of PRIVATE_SEGMENTS) {
    if (re.test(p)) {
      p = p.replace(re, as);
      break;
    }
  }
  return p
    .split('/')
    .map((seg) => (ID_LIKE.test(seg) ? '[id]' : seg))
    .join('/');
}

/** Campaign tags we keep (they say which post, email or printed QR code brought someone); every other
 * query value is dropped — they can carry sign-in links, order refs and gift tokens. */
const KEEP_PARAMS = /^(utm_(source|medium|campaign|content|term)|card)$/;

function keptQuery(u: URL): string {
  const q = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (KEEP_PARAMS.test(k)) q.append(k, v.slice(0, 100));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** A full page address as it may be counted (origin + clean path + campaign tags), or null. */
export function cleanUrl(href: string, base = 'https://snickerdoodle.co.uk'): string | null {
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  const path = cleanPath(u.pathname);
  if (path === null) return null;
  return `${u.origin}${path}${keptQuery(u)}`;
}

/** Where a visitor came from: our own pages cleaned like any page; another site as its address without
 * the query or fragment (they carry click ids and the like). */
export function cleanReferrer(ref: unknown): string {
  if (typeof ref !== 'string' || !ref) return '';
  if (ref.startsWith('/')) {
    const u = cleanUrl(ref);
    return u ? new URL(u).pathname : '';
  }
  try {
    const u = new URL(ref);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/** Umami's last look at a visit before it's sent: not counted unless allowed; the address cleaned; no
 * page title. Returning null drops it. */
export function beforeSend(
  _type: string,
  payload: Record<string, unknown>,
  storage: Pick<Storage, 'getItem'> | undefined | null,
): Record<string, unknown> | null {
  if (!countingAllowed(storage)) return null;
  const url = typeof payload.url === 'string' ? cleanUrl(payload.url) : null;
  if (!url) return null;
  const { title: _title, ...rest } = payload;
  return { ...rest, url, referrer: cleanReferrer(payload.referrer) };
}

/** The moments that matter, by name — the only events the site sends. */
export type StatsEvent = 'upload' | 'add-to-basket' | 'checkout' | 'order-paid';

type Umami = { track: (name: string, data?: Record<string, string | number>) => unknown };

/** Count one of the moments that matter. Does nothing until the tracker has loaded, or if the visitor
 * isn't counted (the tracker's beforeSend decides). Data is product keys and money only — never a name,
 * an id, or anything about a child. */
export function trackEvent(name: StatsEvent, data?: Record<string, string | number>): void {
  try {
    const umami = (globalThis as { umami?: Umami }).umami;
    umami?.track(name, data);
  } catch {
    // counting must never break the shop
  }
}

/** Count the page the visitor is on now — after they say "accept all" (it was skipped before). */
export function countThisPage(): void {
  try {
    (globalThis as { umami?: { track: () => unknown } }).umami?.track();
  } catch {
    // never break the banner
  }
}
