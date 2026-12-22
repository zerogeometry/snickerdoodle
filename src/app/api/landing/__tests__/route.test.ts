import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ limitOk: true, recorded: [] as unknown[], fail: false }));
vi.mock('@/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/server/rateLimit', () => ({
  LIMITS: { landingPerIp: { bucket: 'landing:ip', limit: 20, windowSec: 3600 } },
  clientIp: async () => '203.0.113.9',
  rateLimit: async () => ({ ok: h.limitOk }),
}));
vi.mock('@/server/landingVisits', () => ({
  recordLanding: async (_db: unknown, s: unknown) => {
    if (h.fail) throw new Error('db down');
    h.recorded.push(s);
  },
}));

import { POST } from '../route';

const post = (body: unknown) => POST(new Request('https://snickerdoodle.co.uk/api/landing', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));

describe('POST /api/landing', () => {
  beforeEach(() => {
    h.limitOk = true;
    h.recorded = [];
    h.fail = false;
  });

  it('counts a visit by its source, tidied', async () => {
    expect((await post({ source: 'Instagram', medium: 'Social', campaign: '' })).status).toBe(204);
    expect(h.recorded).toEqual([{ source: 'instagram', medium: 'social', campaign: '' }]);
  });

  it('keeps only the three parts — anything else sent is dropped', async () => {
    await post({ source: 'google', medium: 'search', campaign: '', path: '/g/secret', email: 'a@b.com' });
    expect(h.recorded).toEqual([{ source: 'google', medium: 'search', campaign: '' }]);
  });

  it('counts nothing unusable, and never errors at the page', async () => {
    for (const b of [{}, { source: '' }, 'not json', [1, 2]]) expect((await post(b)).status).toBe(204);
    expect(h.recorded).toEqual([]);
  });

  it('one device can’t run a count up; a database hiccup is just not counted', async () => {
    h.limitOk = false;
    expect((await post({ source: 'google' })).status).toBe(204);
    expect(h.recorded).toEqual([]);
    h.limitOk = true;
    h.fail = true;
    expect((await post({ source: 'google' })).status).toBe(204);
  });
});
