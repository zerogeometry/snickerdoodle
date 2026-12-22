import { getDb } from '@/db/client';
import { tidyLanding } from '@/lib/landing';
import { recordLanding } from '@/server/landingVisits';
import { clientIp, LIMITS, rateLimit } from '@/server/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * A visit arrived from outside the site (src/lib/landing.ts): the page sends `{ source, medium, campaign }` once.
 * Adds one to the day's total for that source — nothing about the person is kept. Always answers 204 (nothing
 * usable, too many from one device, or a database hiccup is simply not counted), so it never gets in the way.
 */
export async function POST(req: Request): Promise<Response> {
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    const s = tidyLanding(await req.json().catch(() => null));
    if (!s) return done;
    const db = getDb();
    if (!(await rateLimit(db, { ...LIMITS.landingPerIp, caller: await clientIp() })).ok) return done;
    await recordLanding(db, s);
  } catch (e) {
    console.warn('[landing] not counted:', (e as Error).message);
  }
  return done;
}
