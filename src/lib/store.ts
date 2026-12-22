import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { createJSONStorage, persist, type StorageValue } from 'zustand/middleware';
import type { ProductKey } from '@/ui/components/ProductArt';
import { DELIVERY_PENCE, formatPence } from '@/pricing';
import { isCardPackKey } from '@/lib/card-packs';
import { isCalendarKey } from '@/lib/calendar';
import { isMultiPhotoFrameKey } from '@/lib/multi-photo-frame';
import { isBundleKey, type BundleSpec } from '@/lib/christmas-bundle';
import { basketLineId } from '@/lib/basket-line';
import { toSessionUpload, UPLOAD_SESSION_KEY, uploadSessionStorage, type UploadSessionState } from '@/lib/uploadSession';
import { trackEvent } from '@/lib/analytics';

/**
 * Lightweight client-side stores so the docs/03 flows are walkable end-to-end
 * before the backend lands. In-memory (survives client navigation; resets on a
 * full reload) — clearly a demo, not persistence. Swapped for server data +
 * the central authz module once auth/storage/DB are wired.
 */

export type VisibilityTier = 'ONLY_ME' | 'HOME' | 'FAMILY' | 'EXTENDED';

// ── money helpers (re-exported from the server-trusted pricing module) ───────
export { DELIVERY_PENCE };
export const gbp = formatPence;

// ── the uploaded drawing (from Start Creating / camera) ──────────────────────
// `assetId` is set once the upload is ingested server-side (an ephemeral draft).
// Consent is NOT a client flag: the ACT of uploading is the acceptance (lawful basis
// = CONTRACT, Art 6(1)(b)), recorded SERVER-SIDE at ingest (termsAcceptedAt +
// termsVersion). The conspicuous upload-step notice is the transparency. See DECISIONS.md.
// `opaqueBg` = the image has NO transparent pixels (detected client-side after upload) —
// used to nudge "remove background" only when it would actually do something.
// `aspect` = the drawing's width/height (detected client-side after upload) — lets the catalogue
// tiles auto-orient (a wide drawing → a landscape frame/jigsaw thumbnail) BEFORE the shopper opens
// the customize page, mirroring the customize-page auto-orient. Absent until measured.
// `kept` = it's in the family's keepsake box ("+ keepsake" done).
// `scratch` = a blank canvas made for "design from scratch" (no drawing to edit — the Studio hides
// its image tools, and the range shows the design rather than the empty canvas).
// `cutout.oneTap` = it came from the one-tap "remove background" (so "put the background back" can undo it
// without throwing away Studio work) — remembered with the drawing, so it survives leaving the page.
// `trim` = the photo showed the sheet on a table and it was trimmed to the sheet at upload (founder, 26 Oct):
// `dataUrl` is then the trimmed drawing, and the cut-out starts as the trimmed copy (`cutout.trim`) so every
// product is made from it. "undo" brings the whole photo back.
// `key` = this drawing's identity (stays put when the trim swaps the picture in).
// `bg` = the colour of the paper round the drawing (#rrggbb), measured in the browser (detectBackground) — the
// edge-to-edge products' default base colour, and the tees' nearest colour (founder, 5 Nov). null = nothing to
// match (white paper, a cut-out, a busy edge); absent = not measured yet.
export type Upload = { dataUrl: string; name: string; key?: string; assetId?: string; opaqueBg?: boolean; aspect?: number; bg?: string | null; cutout?: Cutout; trim?: { url: string; sourceObjectId: string }; scratch?: boolean; kept?: boolean;
  /** picked from the keepsake box to make real again — its first edit makes a NEW keepsake (src/lib/keepsakeFork.ts) */
  fromKeepsake?: boolean;
  /** a copy made for an edit (this visit's) — the keepsake it came from */
  copyOf?: string } | null;
/** `px` = a Studio design's REAL pixel size (it may be stored enlarged for crisp stickers / words) —
 * what the print-quality badge judges, like the server's gate (src/server/print/sourceDims.ts). */
export type Cutout = { url: string; sourceObjectId: string; oneTap?: boolean; trim?: boolean; px?: { width: number; height: number } };
/** What to SHOW for the drawing: an edit's picture, or the drawing itself (a trim IS the drawing — and its
 * own copy never expires, unlike the edit's short-lived link). */
export const shownSrc = (u: Upload): string | null => (u ? (u.cutout && !u.cutout.trim ? u.cutout.url : u.dataUrl) : null);
/** After an upload is stored: its asset — and, when it was trimmed, the trimmed drawing swapped in. */
export function applyIngested(assetId: string, trimmed?: { sourceObjectId: string; url: string; dataUrl: string; aspect: number }): void {
  trackEvent('upload');
  useUpload.setState((s) => {
    if (!s.upload) return {};
    if (!trimmed) return { upload: { ...s.upload, assetId } };
    const trim = { url: trimmed.url, sourceObjectId: trimmed.sourceObjectId };
    return {
      upload: {
        ...s.upload,
        assetId,
        key: s.upload.key ?? s.upload.dataUrl.slice(-64),
        dataUrl: trimmed.dataUrl,
        aspect: trimmed.aspect,
        bg: undefined, // the trimmed picture's own edge is measured afresh (the table is gone)
        trim,
        cutout: s.upload.cutout ?? { ...trim, trim: true },
      },
    };
  });
}
// Kept for THIS TAB only (sessionStorage — src/lib/uploadSession.ts), so a refresh doesn't lose it.
// Hydrated after mount (skipHydration + <UploadSession/> in the root layout): the server and the
// first client render both see "no drawing yet", so there's never a hydration mismatch. Screens that
// must not act before then read useUploadHydrated().
let uploadTabRead = false;
type UploadStore = {
  upload: Upload;
  setUpload: (u: Upload) => void;
  setAssetId: (id: string) => void;
  setOpaqueBg: (opaque: boolean) => void;
  setAspect: (aspect: number) => void;
  /** The DESIGN products render from (bg-removed / studio-edited); null = the original. */
  setCutout: (c: Cutout | null) => void;
  resetUpload: () => void; // "Create Another" — new drawing, keep the basket
};
export const useUpload = create<UploadStore>()(
  persist(
    (set) => ({
      upload: null,
      setUpload: (upload) => set({ upload }),
      setAssetId: (assetId) => set((s) => (s.upload ? { upload: { ...s.upload, assetId } } : {})),
      setOpaqueBg: (opaqueBg) => set((s) => (s.upload ? { upload: { ...s.upload, opaqueBg } } : {})),
      setAspect: (aspect) => set((s) => (s.upload ? { upload: { ...s.upload, aspect } } : {})),
      setCutout: (cutout) => set((s) => (s.upload ? { upload: { ...s.upload, cutout: cutout ?? (s.upload.trim ? { ...s.upload.trim, trim: true } : undefined) } } : {})),
      resetUpload: () => set({ upload: null }),
    }),
    {
      name: UPLOAD_SESSION_KEY,
      storage: (() => {
        const tab = uploadSessionStorage(() => (typeof window === 'undefined' ? undefined : window.sessionStorage));
        // Nothing is written until the tab's copy has been read (<UploadSession/> then writes the
        // merged state back) — so an early "no drawing" can never wipe the one a refresh restores.
        return { ...tab, setItem: (name: string, value: StorageValue<UploadSessionState>) => (uploadTabRead ? tab.setItem(name, value) : undefined) };
      })(),
      onRehydrateStorage: () => () => {
        uploadTabRead = true;
      },
      partialize: (s) => ({ upload: toSessionUpload(s.upload) }),
      // a drawing put on screen before the tab's copy was read wins over the stored one
      merge: (persisted, current) => ({ ...current, upload: current.upload ?? ((persisted as UploadSessionState | undefined)?.upload ?? null) }),
      skipHydration: true,
    },
  ),
);

// Measure each drawing's background colour once it's in (and again when the trim swaps the picture in) — in the
// browser, instantly, so the range can ask for its previews on it straight away.
if (typeof window !== 'undefined') {
  let measuring: string | null = null;
  const measure = () => {
    const u = useUpload.getState().upload;
    if (!u || u.bg !== undefined || measuring === u.dataUrl) return;
    if (u.scratch) { useUpload.setState({ upload: { ...u, bg: null } }); return; }
    const src = u.dataUrl;
    measuring = src;
    void detectBackground(src).then((bg) => {
      measuring = null;
      const now = useUpload.getState().upload;
      if (now && now.dataUrl === src && now.bg === undefined) useUpload.setState({ upload: { ...now, bg } });
    });
  };
  useUpload.subscribe(measure);
  measure();
}

/** Has this tab's kept drawing been read yet? Always false on the server and the first client render. */
export function useUploadHydrated(): boolean {
  return useSyncExternalStore(
    (cb) => useUpload.persist.onFinishHydration(cb),
    () => useUpload.persist.hasHydrated(),
    () => false,
  );
}

/**
 * The image's width/height (aspect ratio) — for auto-orienting catalogue tiles. Decodes only
 * to read natural dimensions. Resolves undefined on any decode failure (tiles fall back to the
 * product default orientation — never a wrong guess).
 */
export function detectAspect(dataUrl: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : undefined);
    img.onerror = () => resolve(undefined);
    img.src = dataUrl;
  });
}

/**
 * The colour of the PAPER round a drawing (#rrggbb) — the edge-to-edge products' default base colour, so the
 * printable area behind the drawing matches its background (founder, 5 Nov). A ring round the edge of a ≤160 px
 * copy: the median colour of its opaque pixels, if most of the ring is close to it. null when there's nothing to
 * match: a cut-out (a see-through edge), white paper (white is already the default), or a busy edge (the drawing
 * runs off the page). Cheap enough to run on every upload; resolves null on any decode failure.
 */
export function detectBackground(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 160 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(backgroundOf(ctx.getImageData(0, 0, w, h).data, w, h));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/** The pure half of {@link detectBackground}: RGBA pixels → the paper colour, or null. */
export function backgroundOf(data: Uint8ClampedArray | Uint8Array, w: number, h: number): string | null {
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.04));
  const px: Array<[number, number, number]> = [];
  let total = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x >= ring && x < w - ring && y >= ring && y < h - ring) continue;
      total++;
      const i = (y * w + x) * 4;
      if (data[i + 3]! >= 250) px.push([data[i]!, data[i + 1]!, data[i + 2]!]);
    }
  if (px.length < total * 0.6) return null; // a see-through edge: a cut-out
  const med = [0, 1, 2].map((c) => { const v = px.map((p) => p[c]!).sort((a, b) => a - b); return v[v.length >> 1]!; }) as [number, number, number];
  const close = px.filter((p) => Math.abs(p[0] - med[0]) + Math.abs(p[1] - med[1]) + Math.abs(p[2] - med[2]) <= 54).length;
  if (close < px.length * 0.55) return null; // a busy edge — no single background to match
  if (med.every((v) => v >= 246)) return null; // white paper: white is the default already
  return `#${med.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Does the image contain any transparency? Downsampled alpha scan (≤128px) so it's
 * effectively free. Non-PNG formats can't carry alpha → opaque without decoding.
 * Resolves true/false; on any decode failure resolves false (no nudge — never nag wrongly).
 */
export function detectOpaqueBg(dataUrl: string, name: string): Promise<boolean> {
  if (!/\.png$/i.test(name) && !dataUrl.startsWith('data:image/png')) return Promise.resolve(true);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 128 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(false);
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return resolve(false); // transparency found
        resolve(true);
      } catch {
        resolve(false);
      }
    };
    img.onerror = () => resolve(false);
    img.src = dataUrl;
  });
}

// The ingest server action has a 20MB body cap (next.config). A modern phone photo or
// an AI-generated render can exceed it → a 413 that leaves the upload with no assetId,
// so every mockup silently falls back to the placeholder. Normalise BEFORE ingest:
// cap the longest edge (still ample for print — the DPI gate + tiered upscale cover the
// largest products), and re-encode heavy OPAQUE images as JPEG (a 20MB photo-PNG becomes
// ~1MB); transparency stays PNG so cut-outs and the bg-remove flow are untouched.
const MAX_UPLOAD_EDGE = 4500; // px — 15in at 300dpi; the biggest frame upscales gracefully
const REENCODE_BYTES = 8_000_000; // re-encode anything heavier than this

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/** An iPhone photo (HEIC)? By its name, its type, or the file's own "ftyp" brand — Windows often hands
 * a .heic over with no type at all, and a renamed one keeps its brand. */
export function looksLikeHeicUpload(dataUrl: string, name: string): boolean {
  if (/\.hei[cf]$/i.test(name) || /^data:image\/hei[cf]/i.test(dataUrl)) return true;
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0 || !/;base64$/i.test(dataUrl.slice(0, comma))) return false;
    const head = atob(dataUrl.slice(comma + 1, comma + 1 + 24)); // the first 18 bytes
    return head.slice(4, 8) === 'ftyp' && HEIC_BRANDS.has(head.slice(8, 12));
  } catch {
    return false;
  }
}

/** A HEIC the browser can't open (Chrome/Edge/Firefox on a computer), turned into a JPEG on our own
 * server (src/app/actions/heic.ts — nothing stored). Null when that didn't work. */
async function heicToJpeg(dataUrl: string, name: string): Promise<string | null> {
  try {
    const blob = await fetch(dataUrl).then((r) => r.blob());
    const fd = new FormData();
    fd.append('image', blob, name || 'photo.heic');
    const { convertHeic } = await import('@/app/actions/heic');
    const res = await convertHeic(fd);
    return res.ok ? res.dataUrl : null;
  } catch {
    return null;
  }
}

/**
 * COLOUR SELF-CHECK (founder, 7 Dec 2026: colours must survive the upload on every device). Shrinking a
 * big photo redraws it in the browser, and a browser that mishandles colour profiles (Firefox on some
 * screens; older browsers) would quietly change the colours. So the browser first redraws this tiny
 * Display-P3 picture of a known red (sRGB 200,60,40; its raw P3 numbers are 185,71,50) and we look:
 * the right red back = it converts colour properly. Anything else = we don't trust its redraw, and the
 * photo goes up untouched for our server to convert (tested for every format — src/storage). Started
 * once, as soon as the page loads; a 425-byte picture, decoded in a millisecond — nothing waits on it.
 */
const COLOUR_PROBE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAABP2lDQ1BpY2MAABiVfZC/SwJxGMY/l5V1WBA5Fhyh0FAQOdRSgRcFQRFqoDadp2agctz3wuZqqiVqibamGiJoaGjSsTEIHCv8AxoKaujHxVcHLahneT88PC/vywPKY94siHYNCkXHjsyHtXgiqXlrePDTTS+DhimsxehcDEAYJWE6dp4feq2iyHk3mjOK6a3amb23O/MWnL4+eApUL/hfajojTOADCJiW7YCiAUMlx5I8C/jNnJEGJQ6M2PFEEpQd6a81+EhyqsHnku1YRAelAmhrLZxq4UJ+Q96Vkt/7MsWVKNAFDCBYJoT+R6azntHRGQPZ1+8eRDY03tjyhaHj3nVfguA9hM99130/cd2vJfAcQ8Xf3N9+gKmypKa3UIbLCVCvmt7wJPSpcLNpGbZRtzxAW3Ydnk+hJwH9t6CufgN5X15BavQKkAAAAAlwSFlzAAAD6AAAA+gBtXtSawAAABBJREFUCNdj2OluBEQMEAoAI6IEyQMsL1gAAAAASUVORK5CYII=';
export const COLOUR_PROBE_SRGB = [200, 60, 40] as const;
/** Is a redrawn probe pixel the right red? (within a few steps: JPEG and rounding wobble) */
export const probeColourOk = (rgb: ArrayLike<number>): boolean => COLOUR_PROBE_SRGB.every((v, i) => Math.abs((rgb[i] ?? -99) - v) <= 6);

let colourCheck: Promise<boolean> | undefined;
/** Does this browser keep colours right when it redraws a picture? Asked once per page load; any doubt = no. */
export function browserKeepsColour(): Promise<boolean> {
  colourCheck ??= new Promise<boolean>((resolve) => {
    if (typeof document === 'undefined') return resolve(false);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 2;
        canvas.height = 2;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(false);
        ctx.drawImage(img, 0, 0);
        resolve(probeColourOk(ctx.getImageData(0, 0, 1, 1).data));
      } catch {
        resolve(false);
      }
    };
    img.onerror = () => resolve(false);
    img.src = COLOUR_PROBE;
  });
  return colourCheck;
}
if (typeof window !== 'undefined') void browserKeepsColour(); // answer ready before anyone picks a photo

/** The biggest photo we'll send up as it is when the browser can't be trusted to shrink it (the
 * upload limit is 25MB direct / 20MB inline — this leaves room). Bigger than this still gets shrunk. */
const SEND_AS_IS_BYTES = 15_000_000;

/** Best-effort client-side normalise. On any failure returns the input unchanged —
 * a normalise problem must never block an upload. An iPhone photo (HEIC) always comes out a JPEG:
 * re-drawn here when the browser can open it (Safari), else converted on our server first. */
export function normalizeUpload(dataUrl: string, name: string): Promise<{ dataUrl: string; name: string }> {
  const approxBytes = dataUrl.length * 0.75; // base64 → bytes
  const looksPng = /\.png$/i.test(name) || dataUrl.startsWith('data:image/png');
  const heic = looksLikeHeicUpload(dataUrl, name);
  const base = name.replace(/\.[^.]+$/, '') || 'drawing';
  return new Promise((resolve) => {
    const done = (d: string, n: string) => resolve({ dataUrl: d, name: n });
    const img = new Image();
    img.onerror = () => {
      if (!heic) return done(dataUrl, name);
      void heicToJpeg(dataUrl, name).then((jpeg) => (jpeg ? normalizeUpload(jpeg, `${base}.jpg`).then(resolve) : done(dataUrl, name)));
    };
    img.onload = async () => {
      try {
        const longest = Math.max(img.width, img.height);
        if (!heic && longest <= MAX_UPLOAD_EDGE && approxBytes <= REENCODE_BYTES) return done(dataUrl, name); // small original — leave it
        // a browser that would change the colours doesn't redraw it: up it goes as it is, if it fits
        if (approxBytes <= SEND_AS_IS_BYTES && !(await browserKeepsColour())) return done(dataUrl, name);
        const scale = Math.min(1, MAX_UPLOAD_EDGE / longest);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return done(dataUrl, name);
        ctx.drawImage(img, 0, 0, w, h);
        // Detect transparency on a small scan (only PNGs can carry it).
        let alpha = false;
        if (looksPng) {
          const s = Math.min(1, 220 / Math.max(w, h));
          const sw = Math.max(1, Math.round(w * s));
          const sh = Math.max(1, Math.round(h * s));
          const tmp = document.createElement('canvas');
          tmp.width = sw;
          tmp.height = sh;
          const tctx = tmp.getContext('2d');
          if (tctx) {
            tctx.drawImage(img, 0, 0, sw, sh);
            const { data } = tctx.getImageData(0, 0, sw, sh);
            for (let i = 3; i < data.length; i += 4)
              if (data[i]! < 250) {
                alpha = true;
                break;
              }
          }
        }
        if (alpha) done(canvas.toDataURL('image/png'), `${base}.png`);
        else done(canvas.toDataURL('image/jpeg', 0.92), `${base}.jpg`);
      } catch {
        done(dataUrl, name);
      }
    };
    img.src = dataUrl;
  });
}

// ── basket ───────────────────────────────────────────────────────────────────
export type PlacementTransform = { scale: number; offsetX: number; offsetY: number; rotationDeg: number };
/** The greetings-card INSIDE message (optional — present only when the shopper chose "add a
 * message"). Four fields → the card's four inside text quads: `greeting`/`message`/`signature` on
 * the right page, `note` (a big centred line) on the left. One `font` (a card-fonts token) + one
 * `fontScale` (a size multiplier, ~0.85–1.3) for all four. Every field is abuse-screened
 * server-side before it can print. */
export type CardMessage = { greeting: string; message: string; signature: string; note: string; font: string; fontScale?: number };
export type BasketItem = {
  id: string;
  name: string;
  product: ProductKey;
  pricePence: number;
  qty: number;
  sub?: string; // the size/colour line shown under the name
  /** The chosen variant. `sku` is the SERVER PRICING KEY — when set the server
   * prices this exact variant; otherwise it falls back to the product's default. */
  variantId?: string;
  sku?: string;
  /** Set for a personalised line placed in the studio: the keepsake + its placement
   * (+ an optional bg-removed cutout to render from). The server re-clamps + freezes
   * this at order time. */
  artwork?: { assetId: string; transform: PlacementTransform; sourceObjectId?: string };
  /** CUSHION back side (double-sided-capable squares only): 'white' = plain white back =
   * SINGLE-sided (the default); 'both' = the same image on both sides; a colour token from
   * CUSHION_BACK_COLOURS = image front + that plain back. Both non-white choices select the
   * DUAL variant (a different SKU + price). Absent / heart+round = single-sided. Display, the
   * variant resolver, AND the DUAL fulfilment renderer all read this. */
  back?: string;
  /** BASE COLOUR (#rrggbb) of an edge-to-edge product — the whole printed face, the drawing on top.
   * Absent = white. Part of the line id (red + navy socks = two lines). The server re-checks it.
   * A card PACK carries ONE for all its cards (each card's outside front). */
  ground?: string;
  /** GREETINGS-CARD inside message (card only) — absent = blank inside (write it by hand). */
  message?: CardMessage;
  /** GREETINGS-CARD outside image span (card only): 'front' = the drawing on the front panel only
   * (default); 'full' = it spans the whole outside across the fold. */
  cardImageSpan?: 'full' | 'front';
  /** A CARD PACK line only: its N cards (which drawing + placement each), in pack order. The line
   * is always qty 1 — the server prices it as ONE pack and checks the exact card count. */
  cards?: PackCardLine[];
  /** A CALENDAR line only: its 13 pages in order (the cover, then January…December — gaps already
   * filled by repeating). `artwork` mirrors the cover, for the thumbnails. The server re-fills and
   * re-checks every page at order time; qty = copies of the same calendar. */
  pages?: PackCardLine[];
  /** A MULTI PHOTO FRAME line only: one drawing per square, row by row from the top-left (9 or 16 —
   * gaps already filled with the main drawing). `artwork` mirrors the first square, for the
   * thumbnails. The server re-fills and re-checks every square at order time; qty = copies. */
  slots?: PackCardLine[];
  /** DISPLAY ONLY (pack lines): the single-card variant the pack's fronts preview on, so the basket
   * can show the real first card. Never sent to the server. */
  previewVariantId?: string;
  /** The CHRISTMAS BUNDLE line only: its placemat drawing, its coaster drawing (null = the placemats')
   * and one per ornament; its SIZE is its sku. Always qty 1; the server prices the size and re-checks
   * every drawing (src/lib/christmas-bundle.ts). */
  bundle?: BundleSpec;
};
/** One card of a pack in the basket: which drawing, how it sits on the front (+ an optional cutout). */
export type PackCardLine = { assetId: string; transform: PlacementTransform; sourceObjectId?: string };
/** Is this basket line a card pack? (Its quantity is how many PACKS — each the same cards; founder, 26 Nov 2026.) */
export const isPackLine = (i: Pick<BasketItem, 'product'>) => isCardPackKey(i.product);
/** Is this basket line a calendar? (Its pages are edited in the calendar builder.) */
export const isCalendarLine = (i: Pick<BasketItem, 'product'>) => isCalendarKey(i.product);
/** Is this basket line a multi photo frame? (Its squares are edited in the frame builder.) */
export const isFrameGridLine = (i: Pick<BasketItem, 'product'>) => isMultiPhotoFrameKey(i.product);
/** Is this basket line the Christmas family bundle? (Always ONE bundle; edited in its builder.) */
export const isBundleLine = (i: Pick<BasketItem, 'product'>) => isBundleKey(i.product);
/** A line whose contents are built (a card pack, the bundle): re-adding the same line replaces its contents, never adds one. */
export const isOneOffLine = (i: Pick<BasketItem, 'product'>) => isPackLine(i) || isBundleLine(i);
/** A line that is always exactly ONE: the bundle (a card pack can be bought several times over — founder, 26 Nov 2026). */
export const isSingleLine = (i: Pick<BasketItem, 'product'>) => isBundleLine(i);
type BasketState = {
  items: BasketItem[];
  add: (item: Omit<BasketItem, 'qty'>) => void;
  setQty: (id: string, qty: number) => void;
  /** Edit a line in place (the basket-item → Customize → "update basket" round-trip).
   * Keeps the line's position + quantity. If the edit changed the variant its natural
   * line id changes too (`newId`); re-key it, and if another line already holds that id
   * (same product+variant) fold the two together so we never get duplicate variant lines. */
  update: (id: string, patch: Partial<Omit<BasketItem, 'id' | 'qty'>>, newId?: string) => void;
  remove: (id: string) => void;
  clear: () => void;
  seed: (items: Omit<BasketItem, 'qty'>[]) => void;
};
export const useBasket = create<BasketState>()(
  persist(
    (set) => ({
      items: [],
      add: (item) => {
        trackEvent('add-to-basket', { product: item.product });
        set((s) => {
          const existing = s.items.find((x) => x.id === item.id);
          // A card pack / the bundle: re-adding the same line replaces its contents (a pack keeps how many packs), never adds one.
          if (existing && isOneOffLine(item)) return { items: s.items.map((x) => (x.id === item.id ? { ...item, qty: isSingleLine(item) ? 1 : x.qty } : x)) };
          if (existing) return { items: s.items.map((x) => (x.id === item.id ? { ...x, qty: x.qty + 1 } : x)) };
          return { items: [...s.items, { ...item, qty: 1 }] };
        });
      },
      setQty: (id, qty) =>
        set((s) => ({
          items:
            qty <= 0
              ? s.items.filter((x) => x.id !== id)
              : s.items.map((x) => (x.id === id ? { ...x, qty: isSingleLine(x) ? 1 : qty } : x)), // the bundle stays at 1; packs count up
        })),
      update: (id, patch, newId) =>
        set((s) => {
          const cur = s.items.find((x) => x.id === id);
          if (!cur) return {};
          const targetId = newId ?? id;
          // Variant changed AND a line for that variant already exists → merge the two
          // (sum quantities), dropping the edited line so there's one line per variant.
          if (targetId !== id && s.items.some((x) => x.id === targetId)) {
            return {
              items: s.items
                .filter((x) => x.id !== id)
                .map((x) => (x.id === targetId ? { ...x, ...patch, id: targetId, qty: x.qty + cur.qty } : x)),
            };
          }
          // Otherwise patch in place (re-keying to targetId if the variant changed) —
          // position + quantity preserved.
          return { items: s.items.map((x) => (x.id === id ? { ...x, ...patch, id: targetId } : x)) };
        }),
      remove: (id) => set((s) => ({ items: s.items.filter((x) => x.id !== id) })),
      clear: () => set({ items: [] }),
      seed: (items) => set({ items: items.map((i) => ({ ...i, qty: 1 })) }),
    }),
    // Survive a reload — incl. the full reload the magic-link login triggers — so
    // the basket isn't emptied mid-flow. Per-tab (sessionStorage); only the items.
    {
      name: 'sd_basket',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({ items: s.items }),
      // v1: a line is per drawing too (src/lib/basket-line.ts) — re-key a basket saved before that.
      // v2 (29 Oct): the christmas eve bundle is retired and the family bundle became three sizes —
      // a line of either made before then is dropped (it can't be priced or made any more).
      version: 2,
      migrate: (persisted) => ({ items: dropRetiredLines(rekeyLines((persisted as { items?: BasketItem[] } | null)?.items ?? [])) }),
    },
  ),
);
/** Drop basket lines for things no longer made: the christmas eve bundle, and a family bundle saved
 * before the sizes (no placemat drawing). */
export function dropRetiredLines(items: BasketItem[]): BasketItem[] {
  return items.filter((i) => !i.product.startsWith('christmasEveBundle') && !(isBundleLine(i) && !(i.bundle && typeof i.bundle === 'object' && 'placemat' in i.bundle)));
}
/** Re-key catalogue lines (`cat-…`) to their per-design id, folding any that turn out identical. */
export function rekeyLines(items: BasketItem[]): BasketItem[] {
  const out: BasketItem[] = [];
  for (const i of items) {
    const id = i.sku && i.id.startsWith('cat-') && !isPackLine(i) ? basketLineId(i.sku, i) : i.id;
    const same = out.find((x) => x.id === id);
    if (same) same.qty += i.qty;
    else out.push({ ...i, id });
  }
  return out;
}
export const basketCount = (items: BasketItem[]) => items.reduce((n, i) => n + i.qty, 0);
export const basketSubtotal = (items: BasketItem[]) => items.reduce((n, i) => n + i.pricePence * i.qty, 0);

/**
 * The basket as the order action receives it: product keys (the variant sku when chosen) + qty, and
 * WHICH drawings — never a price. A personalised line folds its per-print details (cushion back,
 * card inside message, span) into `artwork`; a card PACK sends how many packs (its qty) + its `cards`
 * (+ its one base colour and its one inside message) instead, a CALENDAR its 13 `pages`, and a MULTI PHOTO FRAME its `slots` (one per square).
 */
export function orderItemsFor(items: BasketItem[]) {
  return items.map((i) => {
    const productKey = i.sku ?? i.product;
    // qty = how many packs (founder, 26 Nov 2026): the checkout quotes them all, so the order must ask for them all
    if (isPackLine(i)) return { productKey, qty: i.qty, ...(i.ground ? { ground: i.ground } : {}), ...(i.message ? { message: i.message } : {}), cards: (i.cards ?? []).map((c) => ({ assetId: c.assetId, transform: c.transform, ...(c.sourceObjectId ? { sourceObjectId: c.sourceObjectId } : {}) })) };
    if (isBundleLine(i)) return { productKey, qty: 1, bundle: i.bundle ?? null };
    if (isCalendarLine(i) && i.pages?.length) return { productKey, qty: i.qty, pages: i.pages.map((p) => ({ assetId: p.assetId, transform: p.transform, ...(p.sourceObjectId ? { sourceObjectId: p.sourceObjectId } : {}) })) };
    if (isFrameGridLine(i) && i.slots?.length) return { productKey, qty: i.qty, slots: i.slots.map((p) => ({ assetId: p.assetId, transform: p.transform, ...(p.sourceObjectId ? { sourceObjectId: p.sourceObjectId } : {}) })) };
    return { productKey, qty: i.qty, ...(i.artwork ? { artwork: { ...i.artwork, back: i.back, ground: i.ground, message: i.message, cardImageSpan: i.cardImageSpan } } : {}) };
  });
}

// ── studio placements (Save & Return carries a placement back to Customize) ──
// Keyed by `${assetId}-${productKey}`.
export const usePlacements = create<{
  placements: Record<string, PlacementTransform>;
  setPlacement: (key: string, tf: PlacementTransform) => void;
}>((set) => ({
  placements: {},
  setPlacement: (key, tf) => set((s) => ({ placements: { ...s.placements, [key]: tf } })),
}));

// ── customize selection (size / colour / orientation), keyed by productKey ──
// Persists the shopper's chosen variant across the Customize ↔ editor round-trip
// (so pressing "edit placement" then "save & return" no longer resets it to the
// default), and lets the editor's orientation toggle write back so Customize
// reflects it on return. In-memory: a demo selection, not durable state.
export type Selection = { size?: string; colour?: string; orientation?: string; grade?: string; finish?: string; back?: string; ground?: string; message?: CardMessage; cardImageSpan?: 'full' | 'front' };
export const useSelection = create<{
  selections: Record<string, Selection>;
  setSelection: (productKey: string, patch: Selection) => void;
}>((set) => ({
  selections: {},
  setSelection: (productKey, patch) =>
    set((s) => ({ selections: { ...s.selections, [productKey]: { ...s.selections[productKey], ...patch } } })),
}));

// ── kept creations (the Keepsake Home) ───────────────────────────────────────
export type Kept = {
  id: string;
  name: string;
  image?: string;
  product?: ProductKey;
  meta?: string;
  visibility: VisibilityTier;
};
export const useKept = create<{ items: Kept[]; add: (k: Kept) => void; setVisibility: (id: string, v: VisibilityTier) => void }>(
  (set) => ({
    items: [],
    add: (k) => set((s) => ({ items: [k, ...s.items] })),
    setVisibility: (id, v) => set((s) => ({ items: s.items.map((x) => (x.id === id ? { ...x, visibility: v } : x)) })),
  }),
);

// ── orders (placed at the demo checkout confirmation) ────────────────────────
export type Order = { id: string; ref: string; items: BasketItem[]; totalPence: number };
export const useOrders = create<{ orders: Order[]; add: (o: Order) => void }>((set) => ({
  orders: [],
  add: (o) => set((s) => ({ orders: [o, ...s.orders] })),
}));

// The child a creation is "for" — captured in "Who's this for?", carried across
// the magic-link round-trip via sessionStorage so checkout / share can show + use
// it. Child FIRST NAME ONLY (never a surname) per the children's-data rules.
export const SUBJECT_KEY = 'sd_subject';
/** The ref of the order sent to Stripe from this tab: its confirmation page empties the basket (and
 * only then — going back from Stripe finds the basket as it was). */
export const CHECKOUT_REF_KEY = 'sd_checkout_ref';

// ── family members (added via the Add-family-member modal) ───────────────────
export type Member = { id: string; initial: string; name: string; sub?: string; color: string; textColor?: string };
export const useFamily = create<{ members: Member[]; add: (m: Member) => void }>((set) => ({
  members: [],
  add: (m) => set((s) => ({ members: [...s.members, m] })),
}));

// ── toasts ───────────────────────────────────────────────────────────────────
let toastId = 0;
export type Toast = { id: number; message: string };
export const useToasts = create<{ toasts: Toast[]; push: (message: string) => void; dismiss: (id: number) => void }>(
  (set) => ({
    toasts: [],
    push: (message) => {
      const id = ++toastId;
      set((s) => ({ toasts: [...s.toasts, { id, message }] }));
      setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 2600);
    },
    dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  }),
);
export const toast = (message: string) => useToasts.getState().push(message);
