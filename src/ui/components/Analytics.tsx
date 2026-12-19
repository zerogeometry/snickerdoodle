'use client';

import { useEffect } from 'react';
import { STATS_PATH, STATS_SCRIPT, UMAMI_WEBSITE_ID, beforeSend } from '@/lib/analytics';

/**
 * Loads the visitor counter (Umami, on our own server — src/lib/analytics.ts) once per page load. Loading
 * it sends nothing by itself: every visit and event passes beforeSend, which drops it unless the visitor
 * tapped "accept all", and cleans the address first. Rendered by the root layout on the real shop only.
 */
export function Analytics() {
  useEffect(() => {
    if (document.querySelector(`script[src="${STATS_SCRIPT}"]`)) return;
    (window as unknown as { umamiConfig: Record<string, unknown> }).umamiConfig = {
      websiteId: UMAMI_WEBSITE_ID,
      hostUrl: `${window.location.origin}${STATS_PATH}`,
      doNotTrack: true,
      beforeSend: (type: string, payload: Record<string, unknown>) => {
        let storage: Storage | null = null;
        try {
          storage = window.localStorage;
        } catch {
          storage = null;
        }
        return beforeSend(type, payload, storage);
      },
    };
    const s = document.createElement('script');
    s.src = STATS_SCRIPT;
    s.defer = true;
    document.head.appendChild(s);
  }, []);
  return null;
}
