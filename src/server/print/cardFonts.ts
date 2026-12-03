import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { CardFontToken } from '@/lib/card-fonts';

/**
 * The greetings-card fonts as the PRINT renderer needs them: self-hosted STATIC latin .woff faces,
 * the same @fontsource families the live preview shows (see {@link CardFontToken} / card-fonts.ts).
 *
 * Two deliberate choices:
 *  - WOFF, not WOFF2 — satori accepts WOFF/TTF/OTF but not WOFF2.
 *  - the STATIC @fontsource package, not @fontsource-variable — satori's font parser crashes on a
 *    variable font's `fvar` table. The static face is visually the same at weight 400.
 * The card picker, the on-screen preview and the printed card therefore all resolve one token to
 * one face — they can never disagree (and a font is NEVER silently substituted, unlike Pango/sharp).
 */
const FONT_FILES: Record<CardFontToken, string> = {
  // Gaegu's only face is bold (700) — the one the site shows too; registered as the family's one face
  gaegu: '@fontsource/gaegu/files/gaegu-latin-700-normal.woff',
  caveat: '@fontsource/caveat/files/caveat-latin-400-normal.woff',
  patrick: '@fontsource/patrick-hand/files/patrick-hand-latin-400-normal.woff',
  gochi: '@fontsource/gochi-hand/files/gochi-hand-latin-400-normal.woff',
  shadows: '@fontsource/shadows-into-light/files/shadows-into-light-latin-400-normal.woff',
  baloo: '@fontsource/baloo-2/files/baloo-2-latin-400-normal.woff',
  candy: '@fontsource/emilys-candy/files/emilys-candy-latin-400-normal.woff',
  swash: '@fontsource/berkshire-swash/files/berkshire-swash-latin-400-normal.woff',
  elfin: '@fontsource/henny-penny/files/henny-penny-latin-400-normal.woff',
};

// Find the font file: first from the app's own node_modules (what the Next.js server bundle needs —
// inside it, module-relative resolution of these asset paths fails), then module-relative (vitest,
// scripts). Cache the bytes — a render must never hit the filesystem more than once per font.
const req = createRequire(import.meta.url);
function resolveFontFile(spec: string): string {
  const fromCwd = path.join(process.cwd(), 'node_modules', spec);
  return existsSync(fromCwd) ? fromCwd : req.resolve(spec);
}
const cache = new Map<CardFontToken, Buffer>();

/** The raw WOFF bytes for a card font token, read once and cached. Throws if the face is missing
 * (a build/packaging error we want LOUD, never a silent fallback to the wrong font on a keepsake). */
export function loadCardFontWoff(token: CardFontToken): Buffer {
  const hit = cache.get(token);
  if (hit) return hit;
  const buf = readFileSync(resolveFontFile(FONT_FILES[token]));
  cache.set(token, buf);
  return buf;
}
