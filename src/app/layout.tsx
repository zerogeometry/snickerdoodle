import type { Metadata, Viewport } from 'next';
import { siteOrigin } from '@/lib/seo';
import type { ReactNode } from 'react';
import { connection } from 'next/server';
// Self-hosted brand fonts, bundled via @fontsource (no build-time or runtime fetch
// to Google — GDPR-clean and works offline). Scrapbook direction (D12): "Bricolage
// Grotesque Variable" (display + UI) and Gaegu (the one handwritten moment, latin only).
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/gaegu/latin-700.css';
// The greetings-card message fonts — casual/friendly, offered in the "add a message" picker.
// Self-hosted via @fontsource too (no CDN). See src/lib/card-fonts.ts for the shared registry.
import '@fontsource-variable/caveat';
import '@fontsource/patrick-hand';
import '@fontsource/gochi-hand';
import '@fontsource/shadows-into-light';
import '@fontsource-variable/baloo-2';
// …and the Christmas greeting fonts (offered in season; always printable). Latin only.
import '@fontsource/emilys-candy/latin-400.css';
import '@fontsource/berkshire-swash/latin-400.css';
import '@fontsource/henny-penny/latin-400.css';
import './globals.css';
import { seasonPreviewDate } from '@/lib/season';
import { brandFiles, brandSeason, drawBrandFiles } from '@/lib/brand';
import { DrawAppBubble } from '@/ui/components/DrawAppBubble';
import { Toaster } from '@/ui/components/Toaster';
import { CookieBanner } from '@/ui/components/CookieBanner';
import { QrScanBeacon } from '@/ui/components/QrScanBeacon';
import { LandingBeacon } from '@/ui/components/LandingBeacon';
import { KeepAskHost } from '@/ui/components/KeepAskHost';
import { TestSiteBanner } from '@/ui/components/TestSiteBanner';
import { UploadSession } from '@/ui/components/UploadSession';
import { BasketSync } from '@/ui/components/BasketSync';
import { ScreeningNotice } from '@/ui/components/ScreeningNotice';
import { FreshBuild } from '@/ui/components/FreshBuild';
import { MotionTaps } from '@/ui/components/MotionTaps';
import { ScrollToTop } from '@/ui/components/ScrollToTop';
import { Analytics } from '@/ui/components/Analytics';
import { analyticsOn } from '@/lib/analytics';

/** Metadata per request, so the favicons and share card wear the Santa hat in the Christmas season. */
export function generateMetadata(): Metadata {
  const b = brandFiles(brandSeason());
  return {
    // the canonical public origin — canonical links, sitemaps and share cards resolve against it
    metadataBase: new URL(siteOrigin()),
    title: { default: 'snickerdoodle — keep the magic', template: '%s · snickerdoodle' },
    description:
      "Turn your child's own drawings into a whole collection of keepsakes and gifts in a few taps, kept safe in your family's private keepsake box.",
    // the share card for any page without its own picture: the lockup on paper (never a child's drawing)
    openGraph: { siteName: 'Snickerdoodle', locale: 'en_GB', type: 'website', images: [{ url: b.og, width: 1200, height: 630, alt: 'snickerdoodle' }] },
    manifest: '/manifest.webmanifest',
    appleWebApp: { capable: true, title: 'snickerdoodle', statusBarStyle: 'default' },
    // the brand-assets icons (16/32/48 .ico for old browsers, then the sharper PNGs)
    icons: {
      icon: [
        { url: b.ico, sizes: '16x16 32x32 48x48' },
        { url: b.favicon32, sizes: '32x32', type: 'image/png' },
        { url: b.favicon192, sizes: '192x192', type: 'image/png' },
      ],
      apple: b.apple,
    },
  };
}

export const viewport: Viewport = {
  themeColor: '#F8F5E9',
  // App-like on phones: draw under the notch/home indicator (safe-area padding in the shell).
  viewportFit: 'cover',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Render every page per request: the proxy's script nonce (src/lib/csp.ts) is new each
  // time and Next stamps it on its scripts at render. A page prerendered at build time would
  // carry no nonce, and the CSP would (rightly) refuse to run it.
  await connection();
  return (
    <html lang="en" data-season-preview={seasonPreviewDate() ?? undefined}>
      <body className="kraft min-h-dvh font-sans">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-pill focus:bg-cta focus:px-4 focus:py-2 focus:text-cta-text"
        >
          Skip to content
        </a>
        <ScrollToTop />
        <UploadSession />
        {/* a signed-in shopper's basket is remembered on their account: another tab, another day, another device */}
        <BasketSync />
        {/* a tab left open across an update moves onto the new build when the parent comes back to it */}
        <FreshBuild build={process.env.APP_BUILD ?? ''} />
        <TestSiteBanner />
        {/* visitor counts: our own Umami, only for visitors who said "accept all" (src/lib/analytics.ts) */}
        {analyticsOn() ? <Analytics /> : null}
        {children}
        <Toaster />
        {/* where visits come from, as daily totals — every visitor, nothing about them kept (src/lib/landing.ts) */}
        {analyticsOn() ? <LandingBeacon /> : null}
        <QrScanBeacon />
        <KeepAskHost />
        <MotionTaps />
        {/* a picture the background safety check held: tell them, wherever they have got to */}
        <ScreeningNotice />
        {/* "get the app" (Snickerdoodle Draw): mounted once, shown only on the browsing pages + Keepsake Home */}
        <DrawAppBubble iconSrc={drawBrandFiles(brandSeason()).icon} />
        <CookieBanner />
      </body>
    </html>
  );
}
