'use client';

import { IconHeart } from '@tabler/icons-react';
import { useEffect } from 'react';
import { finishKeepingLater, keepThem, notNow, useKeepAsk } from '@/lib/keepAsk';
import { Button } from '@/ui/primitives/Button';
import { Icon } from '@/ui/primitives/Icon';
import { Modal } from '@/ui/primitives/Modal';

/**
 * "keep this drawing too?" — asked once, right after add to basket (src/lib/keepAsk.ts). Lives in the root layout
 * so it survives the page change that follows adding (back to the range, on to checkout). A bottom sheet on a
 * phone (the thumb zone), a small card on a computer — the brand Modal. Also finishes a guest's "keep it" once
 * they're signed in.
 */
export function KeepAskHost() {
  const items = useKeepAsk((s) => s.items);
  const signedIn = useKeepAsk((s) => s.signedIn);
  const busy = useKeepAsk((s) => s.busy);

  useEffect(() => {
    void finishKeepingLater();
  }, []);

  const many = items.length > 1;
  const shown = items.slice(0, 6);
  return (
    <Modal
      open={items.length > 0}
      onClose={notNow}
      title={many ? `keep these ${items.length} drawings too?` : 'keep this drawing too?'}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" size="md" onClick={notNow} disabled={busy}>
            not now
          </Button>
          <Button variant="primary" size="md" onClick={() => void keepThem()} disabled={busy} data-testid="keep-ask-yes">
            <Icon icon={IconHeart} size={18} />
            {busy ? 'keeping…' : many ? 'keep them' : 'keep it'}
          </Button>
        </div>
      }
    >
      {shown.some((i) => i.preview) ? (
        <ul className="mb-3 flex flex-wrap justify-center gap-2" aria-label={many ? 'the drawings' : 'the drawing'}>
          {shown.map((i) =>
            i.preview ? (
              <li key={i.assetId} className="rotate-[-2deg] rounded-[6px] border-2 border-cocoa bg-paper p-1 shadow-[0_3px_0_var(--color-cocoa)] even:rotate-[2deg]">
                <img src={i.preview} alt="" className={`${many ? 'h-16 w-16' : 'h-28 w-28'} rounded-[3px] object-contain`} />
              </li>
            ) : null,
          )}
        </ul>
      ) : null}
      <p className="text-[15px] leading-relaxed text-ink-soft">
        {many ? 'they go' : 'it goes'} in your keepsake box <b className="text-cocoa">with your edits</b>, so you can make more with {many ? 'them' : 'it'} whenever you like.
      </p>
      {!signedIn ? <p className="mt-2 text-[13px] text-ink-faint">you’ll sign in at checkout — we’ll keep {many ? 'them' : 'it'} then.</p> : null}
    </Modal>
  );
}
