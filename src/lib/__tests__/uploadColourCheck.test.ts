import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { browserKeepsColour, COLOUR_PROBE_SRGB, probeColourOk } from '@/lib/store';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The probe picture lives inside store.ts as a data URL; read it from the source so the test checks
// the very bytes a browser gets.
const src = readFileSync(path.join(__dirname, '..', 'store.ts'), 'utf8');
const probe = Buffer.from(/data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(src.slice(src.indexOf('const COLOUR_PROBE')))![1]!, 'base64');

describe('the upload’s colour self-check (founder, 7 Dec 2026)', () => {
  it('the probe is a Display P3 picture whose true colour is the known red', async () => {
    const meta = await sharp(probe).metadata();
    expect(meta.icc?.length).toBeGreaterThan(0);
    expect([...(await sharp(probe).raw().toBuffer()).subarray(0, 3)]).toEqual([...COLOUR_PROBE_SRGB]); // converted properly
  });

  it('a browser that ignores the label (reads the raw P3 numbers) fails the check — so the probe can tell', async () => {
    const raw = [...(await sharp(probe).keepIccProfile().raw().toBuffer()).subarray(0, 3)];
    expect(raw).not.toEqual([...COLOUR_PROBE_SRGB]);
    expect(probeColourOk(raw)).toBe(false);
  });

  it('the right red passes, with a little rounding wobble; anything off fails', () => {
    expect(probeColourOk([200, 60, 40])).toBe(true);
    expect(probeColourOk([203, 57, 44])).toBe(true);
    expect(probeColourOk([210, 60, 40])).toBe(false); // a display-profile shift
    expect(probeColourOk([])).toBe(false);
  });

  it('outside a browser there is nothing to trust: the answer is no', async () => {
    expect(await browserKeepsColour()).toBe(false);
  });
});
