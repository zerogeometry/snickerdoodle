'use client';

import { arrivalWindow, formatWindow } from '@/lib/delivery';
import { useNow } from '../useNow';

/**
 * "standard delivery · arrives wed 16 – mon 21 dec" for ONE line (a product key or variant sku) — the
 * same quiet line on the customize page and beside each basket item at checkout (founder, 8 Dec 2026):
 * there if you look, never loud. Nothing on the first paint (the date is the visitor's today).
 */
export function DeliveryEstimate({ lineKey, className = '' }: { lineKey: string; className?: string }) {
  const now = useNow();
  if (!now) return null;
  const w = arrivalWindow(lineKey, now);
  return (
    <div className={`break-words text-ink-faint ${className}`}>
      {w.method === 'Express' ? 'express' : 'standard'} delivery · <span className="whitespace-nowrap">arrives {formatWindow(w.from, w.to)}</span>
    </div>
  );
}
