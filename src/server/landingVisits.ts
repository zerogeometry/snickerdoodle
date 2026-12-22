import { sql } from 'drizzle-orm';
import { landingVisits } from '@/db/schema';
import type { LandingSource } from '@/lib/landing';
import type { DbHandle } from './db';
import { londonDay } from './admin/today';

/** One more visit from `s` today (London). A plain total: nothing about the person. */
export async function recordLanding(db: DbHandle, s: LandingSource, now = new Date()): Promise<void> {
  await db
    .insert(landingVisits)
    .values({ day: londonDay(now), source: s.source, medium: s.medium, campaign: s.campaign, visits: 1 })
    .onConflictDoUpdate({
      target: [landingVisits.day, landingVisits.source, landingVisits.medium, landingVisits.campaign],
      set: { visits: sql`${landingVisits.visits} + 1` },
    });
}
