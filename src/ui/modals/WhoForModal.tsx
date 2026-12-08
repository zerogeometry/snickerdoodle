'use client';

import { IconHeart, IconLock } from '@tabler/icons-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { keepTargetsAction } from '@/app/actions/keep';
import { Button } from '@/ui/primitives/Button';
import { Icon } from '@/ui/primitives/Icon';
import { Modal } from '@/ui/primitives/Modal';
import { Select } from '@/ui/primitives/Select';
import { SUBJECT_KEY, toast } from '@/lib/store';

/** The "someone new" choice in the family list (never a child's id — those are UUIDs). */
const NEW = 'new';

type Family = { children: { id: string; firstName: string }[]; canAdd: boolean };

/**
 * "Who's this for?" — the shared gate both Checkout and Share a Wish pass through.
 * Names the child the keepsake is FOR (the subject), so it files into their corner
 * of the family keepsake box. Child FIRST NAME ONLY — we never ask a surname.
 * The choice is carried across the (magic-link) round-trip via sessionStorage.
 *
 * Signed in, it offers the family's own little ones in a dropdown (the server's list —
 * keepTargetsAction, the same authz-checked one the keep tab uses) plus "someone new",
 * which only the family's owner gets (only they add a little one — 04-B3). A guest
 * just types a first name.
 */
export function WhoForModal({
  open,
  mode,
  onClose,
}: {
  open: boolean;
  mode: 'checkout' | 'share';
  onClose: () => void;
}) {
  const router = useRouter();
  const [family, setFamily] = useState<Family | null>(null); // null = still asking
  const [choice, setChoice] = useState<string>(NEW);
  const [name, setName] = useState('');

  useEffect(() => {
    if (!open) return;
    let live = true;
    keepTargetsAction()
      .then((r) => (r.ok ? { children: r.children, canAdd: r.canAdd } : { children: [], canAdd: true }))
      .catch(() => ({ children: [], canAdd: true })) // can't reach us — a typed name still works
      .then((f) => {
        if (!live) return;
        setFamily(f);
        setChoice(f.children[0]?.id ?? NEW);
      });
    return () => {
      live = false;
    };
  }, [open]);

  const kids = family?.children ?? [];
  const canAdd = family?.canAdd ?? true;
  const typing = choice === NEW && canAdd;
  const subject = (typing ? name : (kids.find((c) => c.id === choice)?.firstName ?? '')).trim();

  const proceed = () => {
    if (!family) return;
    // a relative in a family with no little ones yet: nothing to file under, and only the owner adds one
    const needsName = kids.length > 0 || canAdd;
    if (needsName && !subject) {
      toast('pop in their first name');
      return;
    }
    if (/\s/.test(subject)) {
      toast('just their first name — no surname');
      return;
    }
    try {
      if (subject) sessionStorage.setItem(SUBJECT_KEY, subject);
      else sessionStorage.removeItem(SUBJECT_KEY);
    } catch {
      // sessionStorage unavailable — proceed without carrying the name
    }
    onClose();
    router.push(mode === 'share' ? '/share-wish' : '/checkout');
  };

  const options = [
    ...kids.map((c) => ({ value: c.id, label: c.firstName })),
    ...(canAdd ? [{ value: NEW, label: '+ someone new' }] : []),
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Who's this for?"
      subtitle={mode === 'share' ? 'we’ll keep it in their corner, then make a link to share' : 'we’ll tuck it into their corner of your keepsake box'}
      footer={
        <Button size="lg" className="w-full" onClick={proceed} disabled={!family}>
          {mode === 'share' ? 'keep it & share a wish' : 'keep it & checkout'}
        </Button>
      }
    >
      {!family ? (
        <div className="h-11 animate-pulse rounded-pill bg-paper-2 motion-reduce:animate-none" aria-label="finding your family" role="status" />
      ) : (
        <>
          {kids.length > 0 ? <Select label="your family" value={choice} options={options} onChange={setChoice} className="mb-3" /> : null}

          {typing ? (
            <>
              <label htmlFor="who-for-name" className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-wide text-ink-faint">
                {kids.length > 0 ? 'their first name' : 'Their first name'}
              </label>
              <div className="flex items-center gap-2 rounded-lg border border-line bg-paper px-3">
                <Icon icon={IconHeart} size={16} className="shrink-0 text-cinnamon" />
                <input
                  id="who-for-name"
                  type="text"
                  value={name}
                  maxLength={24}
                  autoComplete="off"
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Mia"
                  className="w-full bg-transparent py-2.5 text-base text-cocoa placeholder:text-ink-faint focus:outline-none sm:text-sm"
                />
              </div>
            </>
          ) : null}

          {kids.length === 0 && !canAdd ? (
            <p className="text-sm text-ink-soft">it’ll go in the family keepsake box.</p>
          ) : null}

          <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-green-save">
            <Icon icon={IconLock} size={13} className="mt-px shrink-0" />
            First name&apos;s all we need — we never ask a child&apos;s surname. It stays private in your family box.
          </p>
        </>
      )}
    </Modal>
  );
}
