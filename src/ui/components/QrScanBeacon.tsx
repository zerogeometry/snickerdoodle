'use client';

import { useEffect } from 'react';
import { qrCodeIn, withoutQrCode } from '@/lib/qrCodes';

/**
 * Counts a scan of one of our printed QR codes (src/lib/qrCodes.ts) — the page was opened as `/?card` — then takes
 * the word back off the address, so a refresh, a bookmark or a shared link doesn't count again. Sends only the code
 * word; sets no cookie. Runs in the browser, so link previews and crawlers that don't run the page aren't counted.
 */
export function QrScanBeacon() {
  useEffect(() => {
    const code = qrCodeIn(window.location.search);
    if (!code) return;
    const body = JSON.stringify({ code });
    try {
      const sent = navigator.sendBeacon?.('/api/qr-scan', new Blob([body], { type: 'application/json' }));
      if (!sent) void fetch('/api/qr-scan', { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => {});
    } catch {
      /* never in the way of the page */
    }
    window.history.replaceState(window.history.state, '', withoutQrCode(window.location.href, code));
  }, []);
  return null;
}
