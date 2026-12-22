import type { Metadata } from 'next';
import Link from 'next/link';
import { CookieSettingsButton } from '@/ui/components/CookieSettingsButton';
import { Prose } from '@/ui/components/Prose';

export const metadata: Metadata = {
  title: 'cookies',
  description: 'How Snickerdoodle uses cookies — non-essential ones are off by default.',
};

export default function CookiesPage() {
  return (
    <div className="px-6 py-12 md:py-16">
      <div className="mx-auto max-w-2xl">
        <h1 className="pop-in font-display text-[40px] leading-[1.02] text-cocoa md:text-6xl">Cookies</h1>
      </div>

      <Prose className="mt-8">
        <p>
          We use a small number of cookies to keep Snickerdoodle secure and working, and — only with your agreement — to
          understand how it&apos;s used so we can make it better. <strong>Non-essential cookies are off by default.</strong>
        </p>

        <h2>Essential cookies (always on)</h2>
        <p>
          These keep you signed in, keep your basket working, and protect the site from abuse. The site can&apos;t work
          without them, so they don&apos;t need your consent. Once you&apos;ve signed in, that phone or computer
          stays signed in for a year from your last visit, so you don&apos;t need a new email each time. Sign out from
          your account whenever you like, on a shared tablet especially.
        </p>

        <h2>Counting visits (only with your agreement)</h2>
        <p>
          If you tap <strong>accept all</strong>, we count your visit so we can see which pages help and where people
          get stuck: which pages you looked at, the site that sent you here, your screen size, your language and
          roughly where in the world you are (worked out from your connection, which isn&apos;t kept). It runs on our
          own server in London, so no other company sees it, and it doesn&apos;t put anything on your phone or
          computer. Private links and account numbers are taken out of page addresses before anything is counted, and
          it never sees your drawings, your name or your child&apos;s. We never use it to profile children or for
          advertising.
        </p>
        <p>
          Tap <strong>essential only</strong> (or don&apos;t choose at all) and none of that is counted. If your
          browser asks sites not to track you, we don&apos;t count you either.
        </p>
        <p>
          One thing we count for everyone, because it says nothing about you: when you arrive from somewhere else, we
          add one to that day&apos;s total for where you came from (&ldquo;instagram&rdquo;, &ldquo;a search&rdquo;,
          &ldquo;a printed card&rdquo;, or a campaign link&apos;s name). Just the source — not the page, not the
          address you came from, not your connection — and nothing is put on your phone or computer.
        </p>

        <h2>Managing your choices</h2>
        <p>
          The first time you visit, we ask: <strong>accept all</strong> or <strong>essential only</strong>. The two
          buttons are the same size and look the same, because the choice is genuinely yours. Until you pick, only
          essential cookies are used.
        </p>
        <p>
          Changed your mind? Tap <strong>cookie settings</strong> at the foot of our pages (or{' '}
          <CookieSettingsButton className="font-semibold text-cinnamon underline">change your choice here</CookieSettingsButton>)
          and the same choice comes back. You can also clear cookies in your browser at any time. For the full picture
          of how we use data, see our <Link href="/trust/privacy">Privacy Notice</Link>.
        </p>
      </Prose>
    </div>
  );
}
