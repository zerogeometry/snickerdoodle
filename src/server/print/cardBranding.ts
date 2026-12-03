import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The printed BACK of a card (FRONT-ONLY cards — single cards printed on one side AND every card-pack card; a card
 * drawn across front and back carries none): the founder's full back-panel artwork (3 Dec 2026, "rear cards
 * trans.png") — the Snickerdoodle logo, "keep the magic" and snickerdoodle.co.uk along the bottom, on a transparent
 * panel so it sits on the white back. Drawn to the whole outer-rear panel (cardPrint.ts); the on-screen "opened
 * out" card shows this same file. It is 1051×1500 px, so it prints ≈1.45× up on the 1530×2160 panel.
 *
 * Read from the app folder on disk (the image ships src/ — infra/aws-london/Dockerfile), NOT through
 * `createRequire(import.meta.url).resolve('./assets/…')`: the Next.js server bundle rewrites that
 * resolve into a static-image module id, so readFileSync got a NUMBER (a bogus file descriptor) and
 * threw — breaking every card print render and the mockup seeder in production. The marker below keeps
 * the bundler from tracing/rewriting the path.
 */
export const CARD_BACK_FILE = path.join(/* turbopackIgnore: true */ process.cwd(), 'src', 'server', 'print', 'assets', 'card-back.png');
let cache: Buffer | null = null;

export function renderCardBack(): Buffer {
  cache ??= readFileSync(CARD_BACK_FILE);
  return cache;
}
