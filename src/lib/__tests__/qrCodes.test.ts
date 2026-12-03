import { describe, expect, it } from 'vitest';
import { isQrCode, qrCodeIn, withoutQrCode } from '@/lib/qrCodes';

describe('printed QR codes — the word on the end of the address', () => {
  it('spots the card’s code however a phone writes it', () => {
    expect(qrCodeIn('?card')).toBe('card');
    expect(qrCodeIn('?card=')).toBe('card');
    expect(qrCodeIn('?utm_x=1&card')).toBe('card');
    expect(qrCodeIn('')).toBeNull();
    expect(qrCodeIn('?cards')).toBeNull();
    expect(qrCodeIn('?from=card')).toBeNull();
  });

  it('only our own words count', () => {
    expect(isQrCode('card')).toBe(true);
    expect(isQrCode('CARD')).toBe(false);
    expect(isQrCode('anything')).toBe(false);
    expect(isQrCode(undefined)).toBe(false);
  });

  it('takes the word back off the address and keeps the rest', () => {
    expect(withoutQrCode('https://snickerdoodle.co.uk/?card', 'card')).toBe('/');
    expect(withoutQrCode('https://snickerdoodle.co.uk/christmas?card&x=1#top', 'card')).toBe('/christmas?x=1#top');
  });
});
