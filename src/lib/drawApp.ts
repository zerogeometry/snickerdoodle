/**
 * Snickerdoodle Draw on the website: the store links, the official badge artwork, the /draw film and
 * screenshots, and which pages show the floating "get the app" bubble. One place to change them.
 */

export type DrawStore = 'appStore' | 'googlePlay';

/**
 * TODO(founder): paste each store link here the day its listing goes live, e.g.
 *   appStore:   'https://apps.apple.com/gb/app/snickerdoodle-draw/id0000000000'
 *   googlePlay: 'https://play.google.com/store/apps/details?id=…'
 * Until then the buttons say "coming soon" and link nowhere.
 */
export const DRAW_STORE_LINKS: Record<DrawStore, string | null> = {
  appStore: 'https://apps.apple.com/gb/app/snickerdoodle-draw/id6832036954', // live since 7 Dec 2026 (Apple ID 6832036954; founder, 19 Dec)
  googlePlay: 'https://play.google.com/store/apps/details?id=com.launchmode.snickerdoodle.draw', // live (founder, 26 Nov 2026)
};

/**
 * Apple and Google require their OWN badge artwork, unaltered ("Download on the App Store", "Get it on
 * Google Play"). Drop the official SVGs from Apple's and Google's badge pages into public/badges/ and set
 * the paths here (each new public file also goes in PUBLIC_FILES, src/lib/siteMode.ts). Until then the
 * buttons are our own plain stand-ins, which is fine while the links say "coming soon".
 */
export const DRAW_STORE_BADGES: Record<DrawStore, string | null> = {
  appStore: null, // e.g. '/badges/app-store-en-gb.svg'
  // Google's official badge, unaltered, with its own clear space (play.google.com/intl/en_gb/badges, 26 Nov 2026)
  googlePlay: '/badges/google-play-en-gb.png',
};

/** Each store's own wording (their badge guidelines use exactly these lines). */
export const STORE_LABEL: Record<DrawStore, { small: string; name: string; full: string; devices: string }> = {
  appStore: { small: 'Download on the', name: 'App Store', full: 'Download on the App Store', devices: 'iPhone and iPad' },
  googlePlay: { small: 'Get it on', name: 'Google Play', full: 'Get it on Google Play', devices: 'Android' },
};

const STORE_HOSTS: Record<DrawStore, string> = { appStore: 'apps.apple.com', googlePlay: 'play.google.com' };

/** The store link if one is set AND it really is that store (https, its own host); otherwise null, and the
 * button shows "coming soon". Guards against a typo sending parents somewhere else. */
export function storeHref(store: DrawStore, links: Record<DrawStore, string | null> = DRAW_STORE_LINKS): string | null {
  const raw = links[store];
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === STORE_HOSTS[store] ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The film on /draw (founder, 13 Nov 2026): 26 seconds, 1280×720 (re-encoded from the 1080p master to ~2.8 MB),
 * self-hosted, nothing loads until a parent presses play. The poster is the film's own end card.
 */
export const DRAW_VIDEO: { src: string | null; poster: string; width: number; height: number; title: string } = {
  src: '/draw/snickerdoodle-draw.mp4',
  poster: '/draw/video-poster.webp',
  width: 1280,
  height: 720,
  title: 'a little film about Snickerdoodle Draw',
};

/** "A peek inside" (founder, 13 Nov 2026: these, in this order; the last four added the same evening): a sample child, "Ellie", no real child's
 * data. Phone and tablet shots side by side, so each carries its own size; the row lines them up by height. */
export const DRAW_SCREENSHOTS: { src: string; alt: string; caption: string; width: number; height: number }[] = [
  {
    src: '/draw/screens/phone-today.webp',
    alt: "The app's Today screen on a phone: good evening, Ellie, this week's drawing days, and today's new drawing, a happy face.",
    caption: 'today’s drawing',
    width: 600,
    height: 1303,
  },
  {
    src: '/draw/screens/tablet-lesson.webp',
    alt: 'A lesson on a tablet: step 3 of 4, "draw a big, puffy cloud of icing on top", a cupcake with crayons and colours alongside.',
    caption: 'step by step',
    width: 1200,
    height: 900,
  },
  {
    src: '/draw/screens/phone-levelled-up.webp',
    alt: 'You levelled up! Five little drawings taped inside a gold frame, above the smiling Snickerdoodle face.',
    caption: 'levelling up',
    width: 600,
    height: 1303,
  },
  {
    src: '/draw/screens/tablet-learn.webp',
    alt: "Learn to draw on a tablet: the Doodle Garden's path of little drawings, from a happy sun and party balloons to a spotty ladybird, with the other worlds listed alongside.",
    caption: '366 lessons',
    width: 1200,
    height: 900,
  },
  {
    src: '/draw/screens/phone-drawings.webp',
    alt: "Ellie's drawings on a phone: a pizza slice, snowy mountains, a prickly hedgehog and an ice cream, taped up like polaroids and kept safe on the device.",
    caption: 'all their drawings',
    width: 600,
    height: 1303,
  },
  {
    src: '/draw/screens/tablet-rewards.webp',
    alt: 'Rewards on a tablet: 10 drawing days, 3 weeks in a row, a sticker, the artist ranks from Doodler to Master Artist, and a stamp for each world.',
    caption: 'drawing days add up',
    width: 1200,
    height: 900,
  },
  {
    src: '/draw/screens/phone-draw.webp',
    alt: 'Free drawing on a phone: a crayon sun, two balloons and wavy sea, with colours, undo and a done button.',
    caption: 'draw anything',
    width: 600,
    height: 1303,
  },
];

/**
 * Pages that show the "get the app" bubble: the browsing pages and the Keepsake Home. Never the /draw page
 * itself, checkout, the studio, making a keepsake, sign-in, account or trust pages, where it would only get
 * in the way (brand voice: no pushy upsell).
 */
const BUBBLE_PAGES: ReadonlySet<string> = new Set([
  '/',
  '/how-it-works',
  '/gifts',
  '/our-story',
  '/faq',
  '/help',
  '/christmas/delivery-dates',
  '/home',
  '/family',
]);

export function showsDrawBubble(pathname: string | null): boolean {
  if (!pathname) return false;
  const p = pathname.replace(/\/+$/, '') || '/';
  return BUBBLE_PAGES.has(p);
}

/** localStorage key: the viewer closed the bubble (a per-browser convenience; nothing is sent anywhere). */
export const DRAW_BUBBLE_HIDDEN_KEY = 'snickerdoodle.draw-bubble-hidden';
