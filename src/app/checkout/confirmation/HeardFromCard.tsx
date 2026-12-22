'use client';

import { useState, useTransition } from 'react';
import { Chip } from '@/ui/primitives/Chip';
import { HEARD_FROM } from '@/lib/heardFrom';
import { setHeardFromAction } from '@/app/actions/heardFrom';

/**
 * "how did you find us?" — one optional tap after paying, kept on the order (src/lib/heardFrom.ts). Small and
 * skippable: no answer is fine, and nothing else is asked.
 */
export function HeardFromCard({ orderRef }: { orderRef: string }) {
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const choose = (key: string) =>
    startTransition(async () => {
      setPicked(key);
      // already answered, or not this buyer's order: thanks either way — there's nothing for them to fix
      await setHeardFromAction(orderRef, key);
      setDone(true);
    });

  if (done) {
    return (
      <p role="status" className="pop-in mt-6 text-sm text-ink-soft">
        thank you — that really helps us find more families like yours.
      </p>
    );
  }

  return (
    <section aria-labelledby="heard-from" className="mt-8 w-full max-w-md text-center">
      <h2 id="heard-from" className="font-display text-lg text-cocoa">
        one quick thing — how did you find us?
      </h2>
      <p className="mt-1 text-xs text-ink-faint">optional, and just the one tap.</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {HEARD_FROM.map((h) => (
          <Chip key={h.key} active={picked === h.key} disabled={pending} onClick={() => choose(h.key)}>
            {h.label}
          </Chip>
        ))}
      </div>
    </section>
  );
}
