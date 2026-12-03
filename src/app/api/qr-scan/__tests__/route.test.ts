import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ limitOk: true, recorded: [] as string[], fail: false }));
vi.mock('@/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/server/rateLimit', () => ({
  LIMITS: { qrScanPerIp: { bucket: 'qr-scan:ip', limit: 5, windowSec: 3600 } },
  clientIp: async () => '203.0.113.9',
  rateLimit: async () => ({ ok: h.limitOk }),
}));
vi.mock('@/server/qrScans', async () => ({
  ...(await vi.importActual<typeof import('@/lib/qrCodes')>('@/lib/qrCodes')),
  recordQrScan: async (_db: unknown, code: string) => {
    if (h.fail) throw new Error('db down');
    h.recorded.push(code);
  },
}));

import { POST } from '../route';

const post = (body: unknown) => POST(new Request('https://snickerdoodle.co.uk/api/qr-scan', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));

describe('POST /api/qr-scan', () => {
  beforeEach(() => {
    h.limitOk = true;
    h.recorded = [];
    h.fail = false;
  });

  it('counts a scan of the card’s code', async () => {
    const res = await post({ code: 'card' });
    expect(res.status).toBe(204);
    expect(h.recorded).toEqual(['card']);
  });

  it('counts nothing it doesn’t know, and never errors at the page', async () => {
    for (const b of [{ code: 'nope' }, { code: 1 }, {}, 'not json']) expect((await post(b)).status).toBe(204);
    expect(h.recorded).toEqual([]);
  });

  it('one device can’t run the count up', async () => {
    h.limitOk = false;
    expect((await post({ code: 'card' })).status).toBe(204);
    expect(h.recorded).toEqual([]);
  });

  it('a database hiccup is simply not counted', async () => {
    h.fail = true;
    expect((await post({ code: 'card' })).status).toBe(204);
  });
});
