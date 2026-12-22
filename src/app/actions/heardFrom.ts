'use server';

import { getDb } from '@/db/client';
import { setHeardFrom } from '@/server/heardFrom';
import { clientIp, LIMITS, rateLimit } from '@/server/rateLimit';
import { getCurrentAccount } from '@/server/session';

/** "how did you hear about us?" on the thank-you page — the buyer's one-tap answer, kept on their order. */
export async function setHeardFromAction(orderRef: string, answer: string): Promise<{ ok: boolean }> {
  try {
    const db = getDb();
    if (!(await rateLimit(db, { ...LIMITS.heardFromPerIp, caller: await clientIp() })).ok) return { ok: false };
    const account = await getCurrentAccount();
    return await setHeardFrom(db, account?.id ?? null, String(orderRef), answer);
  } catch {
    return { ok: false };
  }
}
