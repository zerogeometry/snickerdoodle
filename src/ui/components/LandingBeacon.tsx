'use client';

import { useEffect } from 'react';
import { landingSource } from '@/lib/landing';

/**
 * Counts a visit arriving from outside the site by its source only (src/lib/landing.ts) — for every visitor, as
 * nothing is stored on their device and nothing about them is sent. Runs before the QR beacon tidies `?card` off
 * the address. Never on our own admin or developer screens.
 */
export function LandingBeacon() {
  useEffect(() => {
    try {
      if (/^\/(admin|dev|api)(\/|$)/.test(window.location.pathname)) return;
      const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
      const s = landingSource({ search: window.location.search, referrer: document.referrer, siteHost: window.location.hostname, navType: nav?.type });
      if (!s) return;
      const body = JSON.stringify(s);
      const sent = navigator.sendBeacon?.('/api/landing', new Blob([body], { type: 'application/json' }));
      if (!sent) void fetch('/api/landing', { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => {});
    } catch {
      /* never in the way of the page */
    }
  }, []);
  return null;
}
