'use client';

import type { CardMessage } from '@/lib/store';
import { CARD_FONT_DEFAULT, cardFontCss, pickerFonts } from '@/lib/card-fonts';
import { isChristmasSeason, seasonClock } from '@/lib/season';
import { fitCardFontSize } from '@/lib/cardTextFit';

/**
 * A greetings card's INSIDE, shared by the single card (customize page) and the card PACK builder
 * (founder, 3 Dec 2026: "the same way as they can when ordering a single card"): leave it blank, or
 * add a printed message — greeting / message / signature on the right page, a note on the left, in
 * a chosen font and size. In a pack the ONE message prints inside every card. The text is screened
 * (abuse) and normalised server-side at order time and again at print; nothing here is trusted.
 */

/** A new, empty message (the "add a message" chip). */
export const newCardMessage = (): CardMessage => ({ greeting: '', message: '', signature: '', note: '', font: CARD_FONT_DEFAULT, fontScale: 1 });

/** The message to attach to a basket line, trimmed — or undefined when every field is empty (= blank inside). */
export function filledCardMessage(m: CardMessage | null | undefined): CardMessage | undefined {
  if (!m) return undefined;
  const t = { greeting: (m.greeting ?? '').trim(), message: (m.message ?? '').trim(), signature: (m.signature ?? '').trim(), note: (m.note ?? '').trim() };
  if (!t.greeting && !t.message && !t.signature && !t.note) return undefined;
  return { ...t, font: m.font, fontScale: m.fontScale ?? 1 };
}

const FIELDS = [
  ['Greeting', 'greeting', 'Happy Birthday!', 80, 2],
  ['Message', 'message', 'Hope your special day is full of cake and fun…', 600, 4],
  ['Signature', 'signature', 'love, Mabel x', 80, 2],
  ['Note (facing page)', 'note', 'write something wonderful', 200, 2],
] as const;

/** The inside options: two chips (leave it blank / add a message), then the message fields, font and size. */
export function CardInsideOptions({
  message,
  onChange,
  onShowInside,
  blankHint = 'left blank for you to write in by hand',
  className = '',
}: {
  message: CardMessage | null;
  onChange: (m: CardMessage | null) => void;
  /** the shopper is working on the inside — a page can show its inside preview */
  onShowInside?: () => void;
  /** the line under "leave it blank" */
  blankHint?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <p className="text-[11px] font-extrabold uppercase tracking-wide text-ink-soft">The inside</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => onChange(null)} aria-pressed={message === null} className={`${OPT} ${message === null ? OPT_ON : OPT_OFF}`}>
          leave it blank
        </button>
        <button
          type="button"
          onClick={() => { onChange(message ?? newCardMessage()); onShowInside?.(); }}
          aria-pressed={message !== null}
          className={`${OPT} ${message !== null ? OPT_ON : OPT_OFF}`}
        >
          add a message
        </button>
      </div>
      {message === null ? (
        <p className="mt-1.5 text-[11px] text-ink-faint">{blankHint}</p>
      ) : (
        <div className="mt-3 space-y-2.5">
          {FIELDS.map(([label, key, placeholder, max, rows]) => (
            <label key={key} className="block">
              <span className="text-[11px] font-extrabold uppercase tracking-wide text-ink-soft">{label}</span>
              <textarea
                value={message[key]}
                onChange={(e) => onChange({ ...message, [key]: e.target.value.slice(0, max) })}
                onFocus={onShowInside}
                placeholder={placeholder}
                rows={rows}
                maxLength={max}
                className="mt-1 w-full resize-none rounded-[14px] border-2 border-cocoa/20 bg-paper px-3 py-2 text-sm text-cocoa placeholder:text-ink-faint focus:border-cocoa"
                style={{ fontFamily: cardFontCss(message.font) }}
              />
            </label>
          ))}
          <div className="flex flex-wrap items-start gap-x-5 gap-y-2.5">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wide text-ink-soft">Font</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {/* the Christmas greeting fonts join in season */}
                {pickerFonts(isChristmasSeason(seasonClock(new Date()))).map((f) => (
                  <button
                    key={f.token}
                    type="button"
                    onClick={() => onChange({ ...message, font: f.token })}
                    aria-pressed={message.font === f.token}
                    className={`${OPT} !text-base !font-normal leading-none ${message.font === f.token ? OPT_ON : OPT_OFF}`}
                    style={{ fontFamily: f.css }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wide text-ink-soft">Size</p>
              <div className="mt-1.5 flex gap-1.5">
                {([['S', 0.8], ['M', 1], ['L', 1.25]] as const).map(([lbl, scale]) => (
                  <button
                    key={lbl}
                    type="button"
                    onClick={() => onChange({ ...message, fontScale: scale })}
                    aria-pressed={(message.fontScale ?? 1) === scale}
                    className={`${OPT} w-11 justify-center !px-0 ${(message.fontScale ?? 1) === scale ? OPT_ON : OPT_OFF}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p className="text-[11px] text-ink-faint">screened before print · greeting, message &amp; signature on the right page; the note on the left</p>
        </div>
      )}
    </div>
  );
}

/**
 * A live preview of the card's INSIDE — the message laid out on the inside-right page in the
 * chosen font (greeting on top, message in the middle, signature at the foot). A styled text
 * preview for now; the photoreal inside mockup follows once the founder's card assets land and
 * the print renderer auto-fits each field to its real inside zone. Empty ⇒ a gentle placeholder.
 */
/**
 * The card INSIDE, as an open 2-page spread (10:7 landscape). Left = the facing page: the `note`
 * centred both ways. Right = greeting (top, left-justified), message (centred), signature (bottom).
 * Positions mirror the four print quads; `fontScale` (S/M/L) multiplies every line together.
 * Display only — the flat 4-panel print file renders the same text server-side (#133).
 */
export function CardInsidePreview({ message, compact = false }: { message: CardMessage | null; compact?: boolean }) {
  const greeting = message?.greeting?.trim() ?? '';
  const msg = message?.message?.trim() ?? '';
  const signature = message?.signature?.trim() ?? '';
  const note = message?.note?.trim() ?? '';
  const empty = !greeting && !msg && !signature && !note;
  const scale = message?.fontScale ?? 1;
  // ONE base size for every field, then shrink-to-fit — the SAME model the print renderer uses
  // (cardText.ts), so the S/M/L control is consistent across every panel and a long verse fits
  // instead of clipping, and what the shopper sees is what prints. Sizes are cqw (% of the spread's
  // width): each page is 50cqw wide, the 10:7 spread 70cqw tall, with p-[5cqw] padding ⇒ a padded
  // page box of 40×60 cqw. base = BODY(0.085)×50 cqw × S/M/L; keep BODY in sync with cardText.ts.
  const base = 0.085 * 50 * scale;
  const leftCqw = fitCardFontSize([note], 40, 60, base, { lineHeight: 1.3 });
  const rightCqw = fitCardFontSize([greeting, msg, signature], 40, 60, base, { lineHeight: 1.3, gapLines: 1 });
  const cqw = (v: number) => ({ fontSize: `${v}cqw`, lineHeight: 1.3 });
  return (
    <div className={`flex w-full items-center justify-center ${compact ? 'h-full' : ''}`}>
      {/* Width-driven so a landscape spread never overflows a narrow column; height comes from the
          10:7 aspect. Capped on desktop; fills (and vertically centres in) the square thumbnail. A
          container context lets the inside text scale with the spread (cqw). */}
      <div
        className={`relative flex aspect-[10/7] w-full max-h-full overflow-hidden rounded-lg border border-line bg-white text-cocoa [container-type:inline-size] ${compact ? '' : 'mx-auto max-w-[460px] shadow-[0_2px_10px_color-mix(in_srgb,var(--color-cocoa)_8%,transparent)]'}`}
        style={{ fontFamily: cardFontCss(message?.font) }}
      >
        {/* centre fold */}
        <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line" />
        {empty ? (
          <div className="m-auto px-4 text-center text-[3.4cqw] text-ink-faint" style={{ fontFamily: 'var(--font-sans)' }}>
            your message will appear here
          </div>
        ) : (
          <>
            {/* facing (left) page: the note, centred both ways — one fitted size. `min-w-0` +
                overflow-wrap:anywhere so a long UNBROKEN string (no spaces) wraps inside the page
                instead of sprawling across the spread (flexbox min-width:auto otherwise grows the
                item to the unbreakable word). */}
            <div className="flex w-1/2 min-w-0 items-center justify-center p-[5cqw]">
              {note ? (
                <p className="w-full min-w-0 whitespace-pre-wrap text-center [overflow-wrap:anywhere]" style={cqw(leftCqw)}>{note}</p>
              ) : null}
            </div>
            {/* inside-right page: greeting top-left · message centred · signature bottom-left — the
                three share ONE fitted size (rightCqw) so the page reads evenly. */}
            <div className="flex w-1/2 min-w-0 flex-col p-[5cqw]">
              {greeting ? (
                <p className="w-full min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]" style={cqw(rightCqw)}>{greeting}</p>
              ) : null}
              <div className="flex min-w-0 flex-1 items-center justify-center py-[2cqw]">
                {msg ? (
                  <p className="w-full min-w-0 whitespace-pre-wrap text-center [overflow-wrap:anywhere]" style={cqw(rightCqw)}>{msg}</p>
                ) : null}
              </div>
              {signature ? (
                <p className="w-full min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]" style={cqw(rightCqw)}>{signature}</p>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Scrapbook option chips (D12): ≥44px stickers — ink outline; the chosen one fills with ink (as the customize page's).
const OPT = 'press inline-flex min-h-11 items-center rounded-pill border-2 px-3.5 text-xs font-bold';
const OPT_ON = 'border-cocoa bg-cocoa text-paper shadow-[0_2px_0_var(--color-cocoa)]';
const OPT_OFF = 'border-cocoa/25 bg-paper text-ink-soft hover:border-cocoa';
