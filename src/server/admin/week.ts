import type { Sql, TransactionSql } from 'postgres';
import type { Reviewer } from '@/authz';
import { CUT_LINE_PENCE, channelRows, channelTotal, settledRepeatRate, weekSummary } from '../../../scripts/lib/gtm-metrics.mjs';
import { loadGtmData, PAID } from '../../../scripts/lib/gtm-metrics-data.mjs';
import type { DbHandle } from '../db';
import { APP_TOKEN_IDLE_MS } from '../app/link';
import { assertAdmin } from './today';
import { heardFromLabel } from '@/lib/heardFrom';
import { funnelSteps, salesOf, weekPair, type FunnelCounts, type FunnelStep, type Sales, type WeekPair, type WeekWindow, type WhichWeek } from './weekMaths';

/**
 * The "this week" screen's data (the admin app, project-office/briefs/ADMIN-APP-plan.md §4). Admins with two-step
 * login only. COUNTS, SUMS AND RATES ONLY: no names, emails, order refs, pictures or anything about a child leaves
 * this module. The channel, gift-loop, repeat and safety numbers are the Monday report's own maths on its own rows
 * (scripts/lib/gtm-metrics*.mjs), so the screen and `npm run metrics` always agree. Every query runs inside one READ
 * ONLY transaction, as the report's does: the database refuses any write.
 *
 * Where families drop off is counted from what the site already records (pictures, designs, orders): no cookies,
 * no tracking of anyone, and each step is that week's count on its own, not the same families followed through.
 */

/** A drizzle handle over postgres.js, with its raw client (getDb() and a test's drizzle(client) both are). */
export type WeekDb = DbHandle & { $client: Sql };

export interface SpendLine {
  channel: string;
  pence: number;
}

export interface ChannelRow {
  key?: string;
  label: string;
  orders: number;
  first: number;
  /** ex-VAT, as the Monday report. */
  revenuePence: number;
  commissionPence: number;
  relatives: number;
  spendPence: number | null;
  costPence: number | null;
  costPerFirstPence: number | null;
  /** '' | 'over £15' | 'no 1st orders' (the Monday report's words). */
  flag: string;
}

type Summary = ReturnType<typeof weekSummary>;

export interface VisitRow {
  /** 'instagram', 'google', 'printed card', 'direct', a campaign's source … */
  source: string;
  /** 'social', 'search', 'ai', 'link', 'qr', a campaign's medium, or '' */
  medium: string;
  /** a campaign's name (utm_campaign) or a printed card's code, or '' */
  campaign: string;
  visits: number;
  before: number;
}

export interface WeekSide {
  window: WeekWindow;
  sales: Sales;
  summary: Summary;
  funnel: FunnelCounts & { uploadsWeb: number; uploadsDraw: number };
  draw: { phonesLinked: number; drawingsSent: number; drawOrders: number };
  /** Scans of the QR code on the back of a card (src/lib/qrCodes.ts): daily totals, London days. */
  cardScans: number;
}

export interface WeekInsights {
  pair: WeekPair;
  current: WeekSide;
  previous: WeekSide;
  /** Best sellers this week by units (product names from the catalogue), most first, at most 8. */
  products: { label: string; units: number }[];
  channels: { rows: ChannelRow[]; total: ChannelRow; withSpend: boolean; cutLinePence: number };
  funnel: FunnelStep[];
  repeat: { settled: { cohort: number; repeated: number; rate: number | null }; returningOrders: number; returningOrdersBefore: number };
  waitingNow: { count: number; oldestAt: Date | null };
  /** Visits arriving from outside the site, by source (src/lib/landing.ts) — every visitor, daily totals. */
  visits: { rows: VisitRow[]; total: number; totalBefore: number };
  /** Buyers' answers to "how did you hear about us?" on this week's paid orders (src/lib/heardFrom.ts). */
  heardFrom: { rows: { key: string; label: string; orders: number; before: number }[]; answered: number; orders: number };
  /** Phones linked to a family right now (not unlinked, used in the last 90 days). */
  phonesLinkedNow: number;
  /** Anything at all happened in the week on screen. */
  hasData: boolean;
  /** When this was worked out. */
  now: Date;
}

const DRAW_SOURCES = ['app-screen', 'app-paper'];

/** Times go to the database as text: drizzle swaps the shared client's date serialisers for pass-through ones. */
const iso = (w: WeekWindow) => ({ start: w.start.toISOString(), end: w.end.toISOString() });

/** The week's own counts the Monday report doesn't have: drop-off steps and Draw. */
async function sideCounts(tx: TransactionSql, win: WeekWindow) {
  const w = iso(win);
  const [u] = await tx<{ web: number; draw: number }[]>`
    select count(*) filter (where source = 'web')::int as web, count(*) filter (where source in ${tx(DRAW_SOURCES)})::int as draw
    from assets where created_at >= ${w.start} and created_at < ${w.end} and not is_brand_safe_fixture`;
  const [d] = await tx<{ n: number }[]>`select count(*)::int as n from saved_designs where created_at >= ${w.start} and created_at < ${w.end}`;
  // (an admin's sample orders at cost are never counted anywhere on this screen)
  const [c] = await tx<{ n: number }[]>`select count(*)::int as n from orders where created_at >= ${w.start} and created_at < ${w.end} and not is_sample`;
  const [p] = await tx<{ n: number }[]>`select count(*)::int as n from app_tokens where created_at >= ${w.start} and created_at < ${w.end}`;
  // Orders with a drawing that came from Draw: the lasting trace of "make it real" (the app's one-off checkout
  // passes are cleared a day after they expire, so they can't be counted a week later).
  const [o] = await tx<{ n: number }[]>`
    select count(distinct o.id)::int as n from orders o
    join order_items i on i.order_id = o.id
    join order_item_artwork art on art.order_item_id = i.id
    join assets a on a.id = art.asset_id
    where o.status in ${tx(PAID)} and not o.is_sample and coalesce(o.paid_at, o.created_at) >= ${w.start} and coalesce(o.paid_at, o.created_at) < ${w.end}
      and a.source in ${tx(DRAW_SOURCES)}`;
  // the card's QR code: counted per London day, so a day is in the window when its midnight is
  const [q] = await tx<{ n: number }[]>`
    select coalesce(sum(scans), 0)::int as n from qr_scans
    where code = 'card' and (day::timestamp at time zone 'Europe/London') >= ${w.start} and (day::timestamp at time zone 'Europe/London') < ${w.end}`;
  return { uploadsWeb: u?.web ?? 0, uploadsDraw: u?.draw ?? 0, designs: d?.n ?? 0, checkouts: c?.n ?? 0, phonesLinked: p?.n ?? 0, drawOrders: o?.n ?? 0, cardScans: q?.n ?? 0 };
}

/** Visits from outside by source, this week against the one before; the busiest 15. */
async function visitsBySource(tx: TransactionSql, cur: WeekWindow, prev: WeekWindow): Promise<WeekInsights['visits']> {
  const [c, p] = [iso(cur), iso(prev)];
  // a London day is in a window when its midnight is
  const dayIn = (w: { start: string; end: string }) =>
    tx`(day::timestamp at time zone 'Europe/London') >= ${w.start} and (day::timestamp at time zone 'Europe/London') < ${w.end}`;
  const rows = await tx<{ source: string; medium: string; campaign: string; visits: number; before: number }[]>`
    select source, medium, campaign,
      coalesce(sum(visits) filter (where ${dayIn(c)}), 0)::int as visits,
      coalesce(sum(visits) filter (where ${dayIn(p)}), 0)::int as before
    from landing_visits
    where (day::timestamp at time zone 'Europe/London') >= ${p.start} and (day::timestamp at time zone 'Europe/London') < ${c.end}
    group by source, medium, campaign`;
  const all = rows.map((r) => ({ ...r, visits: Number(r.visits), before: Number(r.before) }));
  const sorted = all.filter((r) => r.visits > 0 || r.before > 0).sort((a, b) => b.visits - a.visits || b.before - a.before || a.source.localeCompare(b.source));
  return {
    rows: sorted.slice(0, 15),
    total: all.reduce((n, r) => n + r.visits, 0),
    totalBefore: all.reduce((n, r) => n + r.before, 0),
  };
}

/** The buyers' own "how did you hear about us?" answers on paid orders, this week against the one before. */
async function heardFromAnswers(tx: TransactionSql, cur: WeekWindow, prev: WeekWindow): Promise<WeekInsights['heardFrom']> {
  const [c, p] = [iso(cur), iso(prev)];
  const paidIn = (w: { start: string; end: string }) =>
    tx`o.status in ${tx(PAID)} and not o.is_sample and coalesce(o.paid_at, o.created_at) >= ${w.start} and coalesce(o.paid_at, o.created_at) < ${w.end}`;
  const rows = await tx<{ key: string; orders: number; before: number }[]>`
    select o.heard_from as key,
      count(*) filter (where ${paidIn(c)})::int as orders,
      count(*) filter (where ${paidIn(p)})::int as before
    from orders o where o.heard_from is not null group by o.heard_from`;
  const [n] = await tx<{ n: number }[]>`select count(*)::int as n from orders o where ${paidIn(c)}`;
  const out = rows
    .map((r) => ({ key: r.key, label: heardFromLabel(r.key), orders: Number(r.orders), before: Number(r.before) }))
    .filter((r) => r.orders > 0 || r.before > 0)
    .sort((a, b) => b.orders - a.orders || b.before - a.before || a.label.localeCompare(b.label));
  return { rows: out, answered: out.reduce((t, r) => t + r.orders, 0), orders: n?.n ?? 0 };
}

/** Units sold per product in the window. A christmas bundle counts once per bundle bought (not per piece in it). */
async function bestSellers(tx: TransactionSql, win: WeekWindow, limit = 8) {
  const w = iso(win);
  return tx<{ label: string; units: number }[]>`
    with paid as (
      select o.id from orders o
      where o.status in ${tx(PAID)} and not o.is_sample and coalesce(o.paid_at, o.created_at) >= ${w.start} and coalesce(o.paid_at, o.created_at) < ${w.end}
    ), lines as (
      select coalesce(p.label, vp.label, i.product_key) as label, i.qty as units
      from order_items i join paid on paid.id = i.order_id
      left join products p on p.key = i.product_key
      left join product_variants v on v.id = i.variant_id
      left join products vp on vp.id = v.product_id
      where i.bundle_key is null
      union all
      select coalesce(bp.label, bvp.label, b.bundle_key) as label, 1 as units
      from (select distinct i.order_id, i.bundle_key from order_items i join paid on paid.id = i.order_id where i.bundle_key is not null) b
      left join products bp on bp.key = b.bundle_key
      left join product_variants bv on bv.sku = b.bundle_key
      left join products bvp on bvp.id = bv.product_id
    )
    select label, sum(units)::int as units from lines group by label order by units desc, label limit ${limit}`;
}

/**
 * The week on screen (this week so far, or last week) against the week before, plus the optional spend lines the
 * founder typed for cost per first order. Throws AuthzError for anyone but an admin with two-step login.
 */
export async function weekInsights(db: WeekDb, reviewer: Reviewer, opts: { which: WhichWeek; spend?: SpendLine[] | null; now?: Date }): Promise<WeekInsights> {
  assertAdmin(reviewer);
  const now = opts.now ?? new Date();
  const pair = weekPair(now, opts.which);
  const spend = opts.spend && opts.spend.length ? opts.spend : null;

  return db.$client.begin('read only', async (tx) => {
    const data = await loadGtmData(tx, pair.asOf);
    const [cur, prev] = [await sideCounts(tx, pair.current), await sideCounts(tx, pair.previous)];
    const products = await bestSellers(tx, pair.current);
    const visits = await visitsBySource(tx, pair.current, pair.previous);
    const heardFrom = await heardFromAnswers(tx, pair.current, pair.previous);
    const idleSince = new Date(pair.asOf.getTime() - APP_TOKEN_IDLE_MS);
    const [linked] = await tx<{ n: number }[]>`
      select count(*)::int as n from app_tokens where revoked_at is null and last_used_at >= ${idleSince.toISOString()} and created_at < ${pair.asOf.toISOString()}`;

    const side = (w: WeekWindow, c: typeof cur): WeekSide => {
      const summary = weekSummary(data, w, pair.asOf);
      const sales = salesOf(data.orders, w);
      return {
        window: w,
        sales,
        summary,
        funnel: { uploads: c.uploadsWeb + c.uploadsDraw, uploadsWeb: c.uploadsWeb, uploadsDraw: c.uploadsDraw, designs: c.designs, checkouts: c.checkouts, paid: sales.orders },
        draw: { phonesLinked: c.phonesLinked, drawingsSent: c.uploadsDraw, drawOrders: c.drawOrders },
        cardScans: c.cardScans,
      };
    };
    const current = side(pair.current, cur);
    const previous = side(pair.previous, prev);
    const rows = channelRows(data, pair.current, spend) as ChannelRow[];
    const total = channelTotal(rows, !!spend) as ChannelRow;

    const s = current.summary;
    const hasData =
      current.sales.orders + current.funnel.uploads + current.funnel.designs + current.funnel.checkouts + s.giftLinksMade + s.familyJoins + s.flagged + s.giftLinkReports + current.draw.phonesLinked + current.cardScans + visits.total > 0;

    return {
      pair,
      current,
      previous,
      products: products.map((p) => ({ label: p.label, units: Number(p.units) })),
      channels: { rows, total, withSpend: !!spend, cutLinePence: CUT_LINE_PENCE },
      funnel: funnelSteps(current.funnel),
      repeat: {
        settled: settledRepeatRate(data.orders, pair.asOf),
        returningOrders: current.summary.orders - current.summary.firstOrders,
        returningOrdersBefore: previous.summary.orders - previous.summary.firstOrders,
      },
      waitingNow: data.waitingNow,
      phonesLinkedNow: linked?.n ?? 0,
      visits,
      heardFrom,
      hasData,
      now,
    };
  }) as Promise<WeekInsights>;
}
