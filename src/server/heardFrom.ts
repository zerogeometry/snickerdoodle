import { and, eq, isNull } from 'drizzle-orm';
import { orders } from '@/db/schema';
import { isHeardFrom } from '@/lib/heardFrom';
import type { DbHandle } from './db';

/** How long after paying a guest's answer is still taken (their thank-you page). */
export const GUEST_ANSWER_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The buyer's answer to "how did you hear about us?", kept on their order — once. A signed-in buyer answers only for
 * their own order; a guest order (no account) only within a day of paying. An order that isn't paid, already has an
 * answer, or isn't theirs is left alone (ok: false), and nothing says which.
 */
export async function setHeardFrom(
  db: DbHandle,
  accountId: string | null,
  orderRef: string,
  answer: unknown,
  now = new Date(),
): Promise<{ ok: boolean }> {
  if (!isHeardFrom(answer) || !/^SNK-\d{6}$/.test(orderRef)) return { ok: false };
  const [o] = await db
    .select({ id: orders.id, accountId: orders.accountId, paidAt: orders.paidAt, heardFrom: orders.heardFrom })
    .from(orders)
    .where(eq(orders.ref, orderRef))
    .limit(1);
  if (!o || !o.paidAt || o.heardFrom) return { ok: false };
  if (o.accountId) {
    if (o.accountId !== accountId) return { ok: false };
  } else if (now.getTime() - o.paidAt.getTime() > GUEST_ANSWER_WINDOW_MS) {
    return { ok: false };
  }
  const set = await db
    .update(orders)
    .set({ heardFrom: answer })
    .where(and(eq(orders.id, o.id), isNull(orders.heardFrom)))
    .returning({ id: orders.id });
  return { ok: set.length === 1 };
}
