import { describe, expect, it } from 'vitest';
import { analyticsOn, beforeSend, cleanPath, cleanReferrer, cleanUrl, countingAllowed } from '@/lib/analytics';
import { COOKIE_CHOICE_KEY } from '@/lib/cookieChoice';

const store = (v: string | null) => ({ getItem: (k: string) => (k === COOKIE_CHOICE_KEY ? v : null) });

describe('visitor counts: only on the real shop', () => {
  it('counts on snickerdoodle.co.uk, never the test site or a local copy', () => {
    expect(analyticsOn({ APP_URL: 'https://snickerdoodle.co.uk' })).toBe(true);
    expect(analyticsOn({ APP_URL: 'https://snickerdoodle.co.uk/' })).toBe(true);
    expect(analyticsOn({ APP_URL: 'https://snickerdoodle.co.uk', SITE_MODE: 'test' })).toBe(false);
    expect(analyticsOn({ APP_URL: 'http://localhost:3000' })).toBe(false);
    expect(analyticsOn({})).toBe(false);
  });
});

describe('visitor counts: only with a yes ("accept all")', () => {
  it('counts after "accept all" only', () => {
    expect(countingAllowed(store('all'))).toBe(true);
    expect(countingAllowed(store('essential'))).toBe(false);
    expect(countingAllowed(store(null))).toBe(false); // no choice yet
    expect(countingAllowed(null)).toBe(false); // storage blocked
    expect(countingAllowed({ getItem: () => { throw new Error('blocked'); } })).toBe(false);
  });

  it('beforeSend drops every visit and event without a yes', () => {
    const visit = { website: 'w', url: 'https://snickerdoodle.co.uk/', referrer: '' };
    expect(beforeSend('event', visit, store(null))).toBeNull();
    expect(beforeSend('event', visit, store('essential'))).toBeNull();
    expect(beforeSend('event', visit, store('all'))).toMatchObject({ url: 'https://snickerdoodle.co.uk/' });
  });
});

describe('visitor counts: private links, ids and tokens never leave the browser', () => {
  it.each([
    ['/g/Zx81kq0Pz-AbCdEfGh12', '/g/[link]'],
    ['/join/abc123def456ghi789', '/join/[invite]'],
    ['/reminders/off/tok3n', '/reminders/off/[link]'],
    ['/basket-reminders/off/tok3n', '/basket-reminders/off/[link]'],
    ['/app/checkout/pass-123', '/app/checkout/[link]'],
    ['/studio/2b1c3d4e-0000-4000-8000-123456789abc', '/studio/[id]'],
    ['/studio/position', '/studio/position'],
    ['/orders/SNK-123456', '/orders/[id]'],
    ['/family/2b1c3d4e-0000-4000-8000-123456789abc/edit', '/family/[id]/edit'],
    ['/customize/kidsTee', '/customize/kidsTee'],
    ['/products/framed-prints', '/products/framed-prints'],
    ['/', '/'],
  ])('%s → %s', (path, want) => {
    expect(cleanPath(path)).toBe(want);
  });

  it('never counts the admin app, developer pages or the test gate', () => {
    for (const p of ['/admin', '/admin/orders/SNK-1', '/dev/x', '/test-gate', '/api/health']) expect(cleanPath(p), p).toBeNull();
  });

  it('keeps campaign tags and the printed-card code, drops every other query value', () => {
    expect(cleanUrl('https://snickerdoodle.co.uk/?utm_source=insta&utm_campaign=xmas&token=SECRET')).toBe(
      'https://snickerdoodle.co.uk/?utm_source=insta&utm_campaign=xmas',
    );
    expect(cleanUrl('https://snickerdoodle.co.uk/?card')).toBe('https://snickerdoodle.co.uk/?card=');
    expect(cleanUrl('https://snickerdoodle.co.uk/checkout/confirmation?ref=SNK-123456')).toBe('https://snickerdoodle.co.uk/checkout/confirmation');
    expect(cleanUrl('https://snickerdoodle.co.uk/login?callbackUrl=%2Fhome&email=a%40b.com')).toBe('https://snickerdoodle.co.uk/login');
    expect(cleanUrl('https://snickerdoodle.co.uk/g/tok3nTok3nTok3n99#x')).toBe('https://snickerdoodle.co.uk/g/[link]');
  });

  it('another site that sent the visitor: its address without the query; our own pages cleaned', () => {
    expect(cleanReferrer('https://www.facebook.com/some/post?fbclid=XYZ')).toBe('https://www.facebook.com/some/post');
    expect(cleanReferrer('/g/tok3nTok3nTok3n99')).toBe('/g/[link]');
    expect(cleanReferrer('/admin/orders')).toBe('');
    expect(cleanReferrer('javascript:alert(1)')).toBe('');
    expect(cleanReferrer(undefined)).toBe('');
  });

  it('beforeSend cleans the address and referrer and never sends the page title', () => {
    const out = beforeSend(
      'event',
      { website: 'w', url: 'https://snickerdoodle.co.uk/g/tok3nTok3nTok3n99?x=1', referrer: 'https://l.instagram.com/?u=abc', title: "Mia's keepsakes", screen: '390x844' },
      store('all'),
    )!;
    expect(out).toEqual({ website: 'w', url: 'https://snickerdoodle.co.uk/g/[link]', referrer: 'https://l.instagram.com/', screen: '390x844' });
    expect(out).not.toHaveProperty('title');
    expect(beforeSend('event', { website: 'w', url: 'https://snickerdoodle.co.uk/admin' }, store('all'))).toBeNull();
  });
});

describe('visitor counts: the box and the site agree', () => {
  it('the setup script makes the website with the id the tracker uses', async () => {
    const { readFileSync } = await import('node:fs');
    const { UMAMI_WEBSITE_ID, STATS_SCRIPT, STATS_PATH } = await import('@/lib/analytics');
    const script = readFileSync('infra/aws-london/bin/setup-stats.sh', 'utf8');
    expect(script).toContain(`WEBSITE_ID=${UMAMI_WEBSITE_ID}`);
    const caddy = readFileSync('infra/aws-london/Caddyfile', 'utf8');
    expect(caddy).toContain(`handle ${STATS_SCRIPT} {`);
    expect(caddy).toContain(`handle ${STATS_PATH}/api/send {`);
    // the jobs routes are still refused from outside, ahead of everything else
    expect(caddy.indexOf('handle @internal')).toBeLessThan(caddy.indexOf(`handle ${STATS_SCRIPT}`));
  });
});
