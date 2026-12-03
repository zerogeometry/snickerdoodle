'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { drawingsToAskAbout, KEEP_ASK_MAX } from '@/server/keepAsk';
import { keepUpload } from '@/server/keepsakes';
import { getCurrentAccount, getUploadClaims } from '@/server/session';

/** Which of the drawings just added to the basket to ask "keep this too?" about (src/server/keepAsk.ts). */
export async function keepAskWhich(assetIds: string[]): Promise<{ signedIn: boolean; ask: string[] }> {
  const account = await getCurrentAccount();
  const ask = await drawingsToAskAbout(getDb(), account?.id ?? null, await getUploadClaims(), assetIds);
  return { signedIn: !!account, ask };
}

/**
 * "keep it ♡": keep these drawings in the keepsake box — the same keep as the create page's heart (a draft is
 * adopted with its upload claim; its saved edits come with it). Signed-in only: a guest's choice waits in their
 * browser and finishes once they sign in (src/lib/keepAsk.ts).
 */
export async function keepTheseDrawings(assetIds: string[]): Promise<{ ok: boolean; needsAuth?: boolean; kept: string[] }> {
  const account = await getCurrentAccount();
  if (!account) return { ok: false, needsAuth: true, kept: [] };
  const db = getDb();
  const claims = await getUploadClaims();
  const ids = await drawingsToAskAbout(db, account.id, claims, assetIds);
  const kept: string[] = [];
  for (const id of ids.slice(0, KEEP_ASK_MAX)) if (await keepUpload(db, account, claims, id)) kept.push(id);
  if (kept.length) revalidatePath('/home');
  return { ok: kept.length === ids.length, kept };
}
