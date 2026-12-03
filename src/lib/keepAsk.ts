'use client';

import { create } from 'zustand';
import { keepAskWhich, keepTheseDrawings } from '@/app/actions/keepAsk';
import { toast, useUpload } from '@/lib/store';

/**
 * "Keep this drawing too?" right after add to basket (founder, 3 Dec 2026). A drawing on its own is only a
 * draft that goes after 30 days; kept, it's in the keepsake box WITH its edits, ready to make something else
 * from. Asked once per drawing ("not now" is remembered in this browser), only about drawings this person can
 * keep and hasn't (the server decides: src/server/keepAsk.ts). A guest's "keep it" waits here and finishes the
 * next time a page opens signed in (after checkout's sign-in, say) — nobody is made to sign in to add to basket.
 */

export type KeepAskItem = { assetId: string; preview?: string | null };

const ASKED = 'sd_keep_asked'; // drawings already asked about (kept or "not now")
const LATER = 'sd_keep_after_signin'; // a guest's "keep it": [{ assetId, at }]
const ASKED_MAX = 300;
const LATER_DAYS = 30; // a draft lives 30 days (src/server/retention.ts)

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private window: just ask again next time */
  }
}

export const askedBefore = (): string[] => read<string[]>(ASKED, []);
export function markAsked(ids: string[]) {
  write(ASKED, [...new Set([...askedBefore(), ...ids])].slice(-ASKED_MAX));
}
export function keepLater(ids: string[], now = Date.now()) {
  const list = read<{ assetId: string; at: number }[]>(LATER, []).filter((x) => !ids.includes(x.assetId));
  write(LATER, [...list, ...ids.map((assetId) => ({ assetId, at: now }))]);
}
export function waitingToKeep(now = Date.now()): string[] {
  return read<{ assetId: string; at: number }[]>(LATER, [])
    .filter((x) => typeof x?.assetId === 'string' && now - x.at < LATER_DAYS * 86_400_000)
    .map((x) => x.assetId);
}
function clearLater(ids: string[]) {
  write(LATER, read<{ assetId: string; at: number }[]>(LATER, []).filter((x) => !ids.includes(x.assetId)));
}

type State = { items: KeepAskItem[]; signedIn: boolean; busy: boolean };
export const useKeepAsk = create<State>(() => ({ items: [], signedIn: false, busy: false }));

/** Note the drawing on screen as kept, so its own heart says "kept" too. */
function markUploadKept(ids: string[]) {
  const u = useUpload.getState().upload;
  if (u?.assetId && ids.includes(u.assetId)) useUpload.getState().setUpload({ ...u, kept: true });
}

/** After add to basket: ask about the drawings in it that aren't kept yet. Never throws, never blocks the basket. */
export async function askToKeep(items: KeepAskItem[]): Promise<void> {
  try {
    const seen = new Set([...askedBefore(), ...waitingToKeep()]);
    const fresh = items.filter((i, n) => i.assetId && !seen.has(i.assetId) && items.findIndex((j) => j.assetId === i.assetId) === n);
    if (!fresh.length) return;
    const { signedIn, ask } = await keepAskWhich(fresh.map((i) => i.assetId));
    if (!ask.length) return;
    useKeepAsk.setState({ items: fresh.filter((i) => ask.includes(i.assetId)), signedIn });
  } catch {
    /* the basket is what matters */
  }
}

export function notNow() {
  const { items } = useKeepAsk.getState();
  markAsked(items.map((i) => i.assetId));
  useKeepAsk.setState({ items: [] });
}

export async function keepThem() {
  const { items, busy } = useKeepAsk.getState();
  if (busy || !items.length) return;
  const ids = items.map((i) => i.assetId);
  useKeepAsk.setState({ busy: true });
  try {
    const res = await keepTheseDrawings(ids);
    markAsked(ids);
    if (res.needsAuth) {
      keepLater(ids);
      toast(ids.length > 1 ? 'we’ll keep them once you sign in ♥' : 'we’ll keep it once you sign in ♥');
    } else if (res.kept.length) {
      markUploadKept(res.kept);
      toast('kept in your keepsake box ♥');
    } else {
      toast('couldn’t keep that one — try the ♡ on the drawing');
    }
  } catch {
    toast('couldn’t keep that one — try the ♡ on the drawing');
  } finally {
    useKeepAsk.setState({ items: [], busy: false });
  }
}

/** A guest said "keep it": once a page opens signed in, keep them (quietly, with one toast). */
export async function finishKeepingLater(): Promise<void> {
  const ids = waitingToKeep();
  if (!ids.length) return;
  try {
    const res = await keepTheseDrawings(ids);
    if (res.needsAuth) return; // still a guest: wait
    clearLater(ids); // kept, or no longer theirs to keep (gone, or another browser's)
    if (res.kept.length) {
      markUploadKept(res.kept);
      toast(res.kept.length > 1 ? `${res.kept.length} drawings kept in your keepsake box ♥` : 'kept in your keepsake box ♥');
    }
  } catch {
    /* try again next time */
  }
}
