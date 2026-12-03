/**
 * Printed QR codes we count (3 Dec 2026). Each one is a plain word on the end of our own address —
 * `card` = the code on the back of a greetings card → snickerdoodle.co.uk/?card. A scan adds one to that
 * code's total for the London day (src/server/qrScans.ts): no cookie, no IP, nothing about the person, so it
 * needs no consent. Add a word here (and print it as `/?word`) to count another code.
 */
export const QR_CODES = ['card'] as const;
export type QrCode = (typeof QR_CODES)[number];

export const isQrCode = (v: unknown): v is QrCode => typeof v === 'string' && (QR_CODES as readonly string[]).includes(v);

/** Which of our codes a landing address carries (`?card`, `?card=`, `?card=1` …), or null. */
export function qrCodeIn(search: string): QrCode | null {
  const params = new URLSearchParams(search);
  return QR_CODES.find((c) => params.has(c)) ?? null;
}

/** The same address without the code word, for tidying the address bar once the scan is counted. */
export function withoutQrCode(href: string, code: QrCode): string {
  const u = new URL(href);
  u.searchParams.delete(code);
  return u.pathname + (u.searchParams.size ? `?${u.searchParams}` : '') + u.hash;
}
