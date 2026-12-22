import { describe, expect, it } from 'vitest';
import { landingSource, siteOf, tidyLanding, tidyPart } from '@/lib/landing';

const land = (o: { search?: string; referrer?: string; navType?: string }) =>
  landingSource({ search: o.search ?? '', referrer: o.referrer ?? '', siteHost: 'snickerdoodle.co.uk', navType: o.navType ?? 'navigate' });

describe('where a visit came from — worked out in the browser, only the source sent', () => {
  it('a campaign link says so itself', () => {
    expect(land({ search: '?utm_source=Instagram&utm_medium=Story&utm_campaign=Xmas%2026', referrer: 'https://l.instagram.com/' })).toEqual({ source: 'instagram', medium: 'story', campaign: 'xmas 26' });
  });

  it('a printed card’s QR code', () => {
    expect(land({ search: '?card' })).toEqual({ source: 'printed card', medium: 'qr', campaign: 'card' });
  });

  it.each([
    ['https://www.google.co.uk/', 'google', 'search'],
    ['https://l.instagram.com/?u=x', 'instagram', 'social'],
    ['https://m.facebook.com/', 'facebook', 'social'],
    ['https://chatgpt.com/', 'chatgpt', 'ai'],
    ['https://www.mumsnet.com/talk/x', 'mumsnet', 'social'],
    ['https://blog.someparent.co.uk/post?id=1', 'someparent.co.uk', 'link'],
    ['https://news.example.com/a', 'example.com', 'link'],
  ])('a link from %s → %s', (referrer, source, medium) => {
    expect(land({ referrer })).toEqual({ source, medium, campaign: '' });
  });

  it('typed in, a bookmark, or an app that hides where it came from → direct', () => {
    expect(land({})).toEqual({ source: 'direct', medium: '', campaign: '' });
  });

  it('not a visit from outside: our own pages, coming back from paying, a reload, back/forward', () => {
    expect(land({ referrer: 'https://snickerdoodle.co.uk/start-creating' })).toBeNull();
    expect(land({ referrer: 'https://www.snickerdoodle.co.uk/' })).toBeNull();
    expect(land({ referrer: 'https://stats.snickerdoodle.co.uk/' })).toBeNull();
    expect(land({ referrer: 'https://checkout.stripe.com/c/pay/cs_live_x' })).toBeNull();
    expect(land({ referrer: 'https://www.google.com/', navType: 'reload' })).toBeNull();
    expect(land({ search: '?utm_source=x', navType: 'back_forward' })).toBeNull();
  });

  it('never carries the page, the full address it came from, or anything personal', () => {
    const s = land({ search: '?utm_source=newsletter&email=a@b.com&token=SECRET', referrer: 'https://mail.example.com/inbox/12345?user=jo' })!;
    expect(JSON.stringify(s)).not.toMatch(/SECRET|a@b|12345|jo|inbox/);
  });
});

describe('the server tidies whatever arrives', () => {
  it('lowercase, plain characters, short', () => {
    expect(tidyPart('  Insta<script>Gram!!  ')).toBe('insta script gram');
    expect(tidyPart('x'.repeat(100))).toHaveLength(40);
    expect(tidyPart(42)).toBe('');
  });

  it('nothing usable is not counted', () => {
    expect(tidyLanding(null)).toBeNull();
    expect(tidyLanding({ source: '' })).toBeNull();
    expect(tidyLanding({ source: '!!!' })).toBeNull();
    expect(tidyLanding({ source: 'Google', medium: 'Search', campaign: 7 })).toEqual({ source: 'google', medium: 'search', campaign: '' });
  });

  it('a site’s short name', () => {
    expect(siteOf('www.bbc.co.uk')).toEqual({ source: 'bbc.co.uk', medium: 'link' });
    expect(siteOf('t.co')).toEqual({ source: 'x', medium: 'social' });
  });
});
