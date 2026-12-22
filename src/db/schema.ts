import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Phase-0 trust-spine schema (proposal/01-data-schema.md). The tables the central
 * authz module, private storage, retention/deletion jobs, audit, consent and DSAR
 * tooling depend on. Catalogue / creation / gifting / orders / occasions are added
 * in their own phase increments.
 *
 * Enum value lists are duplicated from src/domain/types.ts on purpose (drizzle's
 * pgEnum wants a literal tuple); db/__tests__/schema.test.ts asserts they stay in
 * sync, so any drift fails CI.
 */

// ── Enums ────────────────────────────────────────────────────────────────────
export const visibilityTier = pgEnum('visibility_tier', ['ONLY_ME', 'HOME', 'FAMILY', 'EXTENDED']);
// NB: the Postgres type is named `family_circle`, not `circle` — `circle` is a
// built-in geometric type, so a custom enum of that name collides at parameter
// binding (every insert of a circle value fails). The TS export stays `circle`.
export const circle = pgEnum('family_circle', ['HOME', 'FAMILY', 'EXTENDED']);
export const accessLevel = pgEnum('access_level', ['VIEW', 'VIEW_BUY', 'CONTRIBUTE']);
export const relationship = pgEnum('relationship', [
  'CHILD',
  'PARENT',
  'GRANDPARENT',
  'AUNT_UNCLE',
  'CLOSE_FRIEND',
  'OTHER',
  'ADULT_CHILD',
]);
export const membershipStatus = pgEnum('membership_status', ['ACTIVE', 'REMOVED', 'LEFT']);
/** What an occasion is (the family calendar — founder, 27 Oct). */
export const occasionKind = pgEnum('occasion_kind', ['BIRTHDAY', 'ANNIVERSARY', 'MILESTONE', 'OTHER']);
/** A date that follows a LUNAR calendar — kept on the same lunar day each year (src/lib/occasions). */
/** Whose day it is (D27): mine / ours, or someone else's — someone else's is never shared beyond home. */
export const occasionWhose = pgEnum('occasion_whose', ['OURS', 'SOMEONE_ELSE']);
export const lunarCalendar = pgEnum('lunar_calendar', ['CHINESE', 'KOREAN']);
export const assetKind = pgEnum('asset_kind', ['DRAWING', 'PHOTO']);
// Content-safety state (decision D8). PENDING until the automated gate runs;
// CLEAR may be ordered/printed; FLAGGED waits in the review queue (never
// auto-rejected); BLOCKED = a CSAM hash match — preserved, never viewed/printed.
export const moderationStatus = pgEnum('moderation_status', ['PENDING', 'CLEAR', 'FLAGGED', 'BLOCKED']);
export const objectClass = pgEnum('object_class', ['ORIGINAL', 'DERIVATIVE', 'CREATION_LAYER']);
export const inviteStatus = pgEnum('invite_status', ['PENDING', 'VERIFIED', 'EXPIRED', 'REVOKED']);
export const consentChannel = pgEnum('consent_channel', ['EMAIL', 'SMS']);
export const consentPurpose = pgEnum('consent_purpose', ['MARKETING', 'REMINDERS']);
export const consentStatus = pgEnum('consent_status', ['GRANTED', 'WITHDRAWN']);
export const consentBasis = pgEnum('consent_basis', ['CONSENT', 'SOFT_OPT_IN']);
export const actorType = pgEnum('actor_type', ['MEMBER', 'GUEST', 'ANON', 'ADMIN', 'SYSTEM']);
export const rightsReqType = pgEnum('rights_req_type', [
  'ACCESS',
  'RECTIFICATION',
  'ERASURE',
  'RESTRICTION',
  'OBJECTION',
  'PORTABILITY',
  'COMPLAINT',
]);
export const rightsReqStatus = pgEnum('rights_req_status', [
  'RECEIVED',
  'CLOCK_PAUSED',
  'IN_PROGRESS',
  'COMPLETED',
  'DECLINED',
]);
export const subProcessorRole = pgEnum('sub_processor_role', [
  'HOSTING',
  'DB',
  'STORAGE',
  'AI_GENERATIVE',
  'POD',
  'PAYMENTS',
  'EMAIL_SMS',
  'ANALYTICS',
]);
export const auditEvent = pgEnum('audit_event', [
  'INVITE_SENT',
  'INVITE_ACCEPTED',
  'INVITE_REVOKED',
  'MEMBERSHIP_CREATED',
  'MEMBERSHIP_ACCESS_CHANGED',
  'MEMBERSHIP_CIRCLE_CHANGED',
  'MEMBER_REMOVED',
  'MEMBER_LEFT',
  'ASSET_VISIBILITY_CHANGED',
  'ASSET_DELETED',
  'CONTENT_FLAGGED',
  'CONTENT_BLOCKED',
  'ACCOUNT_CLOSED',
  'GIFT_LINK_CREATED',
  'GIFT_LINK_REVOKED',
  'GIFT_LINK_EXPIRED',
  'CONSENT_CHANGED',
  'PROVIDER_DELETION_REQUESTED',
  'PROVIDER_DELETION_CONFIRMED',
  'PURGE_EXECUTED',
  'RIGHTS_REQUEST_RECEIVED',
  'RIGHTS_REQUEST_COMPLETED',
  'CHILD_ADDED',
  'FAMILY_RENAMED',
  'CHILD_UPDATED',
  'CHILD_DELETED',
  'FAMILY_HANDED_OVER',
  'KEEP_CHOICE_MADE',
  'PROFILE_UPDATED',
  'EMAIL_CHANGED',
  'ADMIN_MFA_ENROLLED',
  'CONTENT_REVIEW_VIEWED',
  'CONTENT_REVIEWED',
  // Snickerdoodle Draw (the companion app): a grown-up linked / unlinked a phone.
  'APP_LINKED',
  'APP_UNLINKED',
  // …and deleted a child's backed-up drawing days (the sync choices — DRAW-APP-sync-choices.md).
  'APP_PROGRESS_DELETED',
  // a family-calendar date added / changed / removed (today: from Snickerdoodle Draw's shared list)
  'OCCASION_CHANGED',
  // the admin app opened a customer's personal details (an order's address, a message's email) — who, when, which
  'ADMIN_PERSONAL_DATA_VIEWED',
  // "sign in with Face ID": a passkey added / removed (by the person, or with a removal or a closed account)
  'PASSKEY_ADDED',
  'PASSKEY_REMOVED',
  // an admin (two-step login done) placed a sample order at cost (src/server/samples.ts)
  'SAMPLE_ORDER_PLACED',
]);

/** Snickerdoodle Draw's keepsakes sync choice (DRAW-APP-sync-choices.md): nothing automatic, the proud pile, or every drawing. */
export const appSyncKeepsakes = pgEnum('app_sync_keepsakes', ['none', 'proud', 'all']);

/** Where a keepsake came from: the website, or Snickerdoodle Draw (drawn on the screen / snapped from paper). */
export const assetSource = pgEnum('asset_source', ['web', 'app-screen', 'app-paper']);

const createdAt = timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

// ── account — an adult account holder. Children are NEVER accounts. ───────────
export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Emails are lowercased by the service before insert, so this plain unique
    // index is effectively case-insensitive (Grandma@x and grandma@x collide).
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    displayName: text('display_name'),
    isAdmin: boolean('is_admin').notNull().default(false),
    mfaSecret: text('mfa_secret'),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('account_email_unique').on(t.email)],
);

// ── family — the workspace. ───────────────────────────────────────────────────
export const families = pgTable('families', {
  id: uuid('id').defaultRandom().primaryKey(),
  displayName: text('display_name').notNull(),
  ownerAccountId: uuid('owner_account_id')
    .notNull()
    .references(() => accounts.id),
  /** "The days we celebrate": the festival groups this family marks (src/lib/occasions/catalogue.ts).
   * Private to the family; a calendar preference only — never used for marketing or segmentation
   * (it can reveal religion / ethnicity: special-category data, DPIA). Old ids ("christmas", "easter")
   * are mapped to today's groups on read — cleanCelebrate() in src/lib/occasions/catalogue.ts. */
  celebrate: jsonb('celebrate').$type<string[]>().notNull().default(sql`'["everyday","christmas"]'::jsonb`),
  createdAt,
});

// ── invite — pending, parent-initiated only. ─────────────────────────────────
export const invites = pgTable('invites', {
  id: uuid('id').defaultRandom().primaryKey(),
  familyId: uuid('family_id')
    .notNull()
    .references(() => families.id),
  createdByAccountId: uuid('created_by_account_id')
    .notNull()
    .references(() => accounts.id),
  email: text('email').notNull(),
  relationship: relationship('relationship').notNull(),
  circle: circle('circle').notNull(),
  accessLevel: accessLevel('access_level').notNull(),
  /** The parent's "share the family calendar" choice for this invitee (starts unticked in the UI, founder 10 Nov 2026). */
  shareOccasions: boolean('share_occasions').notNull().default(false),
  /** The name the parent gave them in the invite sheet (screened; a grown-up's display name). On
   * joining it becomes their account name unless they've already chosen one of their own. */
  inviteeName: text('invitee_name'),
  /** Set when this invite asks an EXISTING member to move into the home circle (D27): nothing changes until they say yes. */
  membershipId: uuid('membership_id'),
  token: text('token').notNull().unique(),
  status: inviteStatus('status').notNull().default('PENDING'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  createdAt,
});

// ── membership — an account's link to a family (relationship/circle/access). ──
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    relationship: relationship('relationship').notNull(),
    circle: circle('circle').notNull(),
    accessLevel: accessLevel('access_level').notNull(),
    /** Sees the family calendar (children's first names' birthdays → "coming up" + reminders).
     * Copied from the invite the parent sent; the parent can change it any time. Default off
     * for safety — only an explicit invite choice turns it on. */
    seesOccasions: boolean('sees_occasions').notNull().default(false),
    status: membershipStatus('status').notNull().default('ACTIVE'),
    isOwner: boolean('is_owner').notNull().default(false),
    // NOT NULL for invited members — a membership exists only for the owner or
    // from a parent-created invite (the CHECK below). No self-join path.
    inviteId: uuid('invite_id').references(() => invites.id),
    joinedAt: timestamp('joined_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    // When the one-time join saving was spent on an order (the saving was retired on 17 Nov 2026, D30; kept for history).
    joinSavingConsumedAt: timestamp('join_saving_consumed_at', { withTimezone: true }),
    /** The joiner's own "yes" on the join card (D27): which wording (src/lib/joinConsent.ts) and when. Null for the
     * leader (it's their family) and for members who joined before the card existed. Updated on moving into home. */
    joinConsentVersion: text('join_consent_version'),
    joinConsentedAt: timestamp('join_consented_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [
    check('membership_owner_or_invite', sql`${t.isOwner} OR ${t.inviteId} IS NOT NULL`),
    // One ACTIVE membership per account per family.
    uniqueIndex('membership_active_unique')
      .on(t.familyId, t.accountId)
      .where(sql`${t.status} = 'ACTIVE'`),
    index('membership_family_status_idx').on(t.familyId, t.status),
  ],
);

// ── child — a keepsake SUBJECT, not an account. ──────────────────────────────
export const children = pgTable('children', {
  id: uuid('id').defaultRandom().primaryKey(),
  familyId: uuid('family_id')
    .notNull()
    .references(() => families.id),
  firstName: text('first_name').notNull(), // no surname collected (minimisation)
  birthday: date('birthday'),
  /** The birthday is kept on the LUNAR calendar (the same lunar day as the day they were born). */
  birthdayLunar: lunarCalendar('birthday_lunar'),
  avatarAssetId: uuid('avatar_asset_id').references((): AnyPgColumn => assets.id),
  controllerAccountId: uuid('controller_account_id')
    .notNull()
    .references(() => accounts.id),
  createdAt,
});

// ── asset — an uploaded drawing/photo and its kept form (the keepsake). ───────
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Tenancy key — the first authz gate. NULL only for a pre-account ephemeral
    // draft (a guest's upload, no family yet), which is gated by ephemeralClaimId.
    familyId: uuid('family_id').references(() => families.id),
    kind: assetKind('kind').notNull(),
    uploaderAccountId: uuid('uploader_account_id').references(() => accounts.id),
    childSubjectId: uuid('child_subject_id').references(() => children.id),
    // Resolved on insert: child's controller if child_subject set, else uploader.
    // NULL only for an ephemeral draft (adopted into a family on keep/sign-in).
    controllerAccountId: uuid('controller_account_id').references(() => accounts.id),
    // Single-use claim for a pre-account ephemeral upload (the signed cookie the
    // guest holds). Authz grants access to THIS asset alone when the claim matches.
    ephemeralClaimId: uuid('ephemeral_claim_id').unique(),
    // Lawful-basis record for a guest upload: the terms accepted at the upload
    // moment (the processing info lives in the terms). Travels with the asset.
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
    termsVersion: text('terms_version'),
    /** A brand-safe TEST image (not a child's) — the only thing the POD egress gate lets reach
     * the provider sandbox. Set ONLY by ingest outside production (DEV_UPLOADS_ARE_BRAND_SAFE_FIXTURES). */
    isBrandSafeFixture: boolean('is_brand_safe_fixture').notNull().default(false),
    // Privacy-by-default at the DB level: no insert path can default wider.
    visibility: visibilityTier('visibility').notNull().default('FAMILY'),
    /** D27: on a little one's keepsake someone else added, the child's parent may only NARROW it — this is their ceiling.
     * Who sees it is the narrower of `visibility` (the adder's choice) and this. Null = no limit. */
    parentLimit: visibilityTier('parent_limit'),
    // Content-safety gate (D8). An asset cannot reach a print order unless CLEAR.
    moderationStatus: moderationStatus('moderation_status').notNull().default('PENDING'),
    moderatedAt: timestamp('moderated_at', { withTimezone: true }),
    moderationDetail: jsonb('moderation_detail'),
    // The single source of truth for retention (the purge job JOINs the DB).
    keptInHome: boolean('kept_in_home').notNull().default(false),
    /** The parent said "no thanks" to keeping a purchased drawing (so we don't ask again): it is
     * held only while its order needs it — making, delivery, and the 30-day reprint window after
     * dispatch — then erased by the normal purge. */
    keepDeclinedAt: timestamp('keep_declined_at', { withTimezone: true }),
    /** The Studio's non-destructive recipe for this drawing: { rotate, flipH, flipV, crop }. The
     * pixels it produces live in the 'design' derivative; the original is never changed. */
    studioDoc: jsonb('studio_doc'),
    fulfilledAt: timestamp('fulfilled_at', { withTimezone: true }),
    purgeAfter: timestamp('purge_after', { withTimezone: true }),
    /** Where it came from (web, or Snickerdoodle Draw). The app's key may only delete what the app sent. */
    source: assetSource('source').notNull().default('web'),
    /** The day the child made it, when known (Draw sends it). A date only, never a time. */
    madeOn: date('made_on'),
    /** Snickerdoodle Draw's own id for the drawing (`clientRef`), so a phone retrying after a crash
     * gets the same keepsake back instead of a duplicate. Unique per family. Never shown. */
    appClientRef: text('app_client_ref'),
    createdAt,
  },
  (t) => [
    index('asset_family_child_visibility_idx').on(t.familyId, t.childSubjectId, t.visibility),
    uniqueIndex('asset_family_app_client_ref_unique').on(t.familyId, t.appClientRef).where(sql`${t.appClientRef} IS NOT NULL`),
    // Invariant: a real asset has a family + controller; an ephemeral draft has a claim.
    check(
      'asset_owned_or_ephemeral',
      sql`(${t.ephemeralClaimId} IS NOT NULL) OR (${t.familyId} IS NOT NULL AND ${t.controllerAccountId} IS NOT NULL)`,
    ),
  ],
);

// ── storage_object — the bytes. Originals are write-once; derivatives disposable.
export const storageObjects = pgTable(
  'storage_objects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    objectClass: objectClass('object_class').notNull(),
    bucket: text('bucket').notNull(),
    key: text('key').notNull(),
    contentType: text('content_type'),
    byteSize: bigint('byte_size', { mode: 'number' }),
    sha256: text('sha256'),
    kmsKeyAlias: text('kms_key_alias'),
    writeOnce: boolean('write_once').notNull().default(false),
    exifStripped: boolean('exif_stripped').notNull().default(false),
    createdAt,
  },
  (t) => [
    // Exactly one preserved ORIGINAL per asset.
    uniqueIndex('storage_one_original_per_asset')
      .on(t.assetId)
      .where(sql`${t.objectClass} = 'ORIGINAL'`),
    // Object keys are deterministic + write-once (originalKey/derivativeKey namespace
    // by asset), so a key is unique by construction. Enforcing it makes the write-once
    // upserts in render.ts + compositor.ts genuinely idempotent under concurrent races
    // (onConflictDoNothing({ target: key })) instead of racing to duplicate rows.
    uniqueIndex('storage_object_key_unique').on(t.key),
    index('storage_asset_idx').on(t.assetId),
  ],
);

// ── consent_record — PECR consent log (append a new row per change). ─────────
export const consentRecords = pgTable(
  'consent_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    channel: consentChannel('channel').notNull(),
    purpose: consentPurpose('purpose').notNull(),
    status: consentStatus('status').notNull(),
    basis: consentBasis('basis').notNull(),
    source: text('source'),
    evidence: jsonb('evidence'),
    createdAt,
  },
  (t) => [index('consent_lookup_idx').on(t.accountId, t.channel, t.purpose, t.createdAt)],
);

// ── audit_record — append-only evidence of the control-based trust model. ────
// Append-only is enforced by a trigger added in the migration (see db/migrations).
export const auditRecords = pgTable(
  'audit_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyId: uuid('family_id'),
    actorAccountId: uuid('actor_account_id'),
    actorType: actorType('actor_type').notNull(),
    event: auditEvent('event').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata'),
    createdAt,
  },
  (t) => [
    index('audit_family_time_idx').on(t.familyId, t.createdAt),
    index('audit_event_time_idx').on(t.event, t.createdAt),
  ],
);

// ── rights_request — DUAA DSAR + s.164A complaints. ──────────────────────────
export const rightsRequests = pgTable('rights_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  subjectAccountId: uuid('subject_account_id').references(() => accounts.id),
  subjectEmail: text('subject_email'),
  /** How the requester signed it, and what they told us (a complaint's own words). Personal data:
   * kept only as long as the request + the accountability schedule need. */
  requesterName: text('requester_name'),
  details: text('details'),
  type: rightsReqType('type').notNull(),
  status: rightsReqStatus('status').notNull().default('RECEIVED'),
  receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
  clockPausedAt: timestamp('clock_paused_at', { withTimezone: true }),
  dueAt: timestamp('due_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  outcome: text('outcome'),
  exportObjectId: uuid('export_object_id').references(() => storageObjects.id),
  complaintAckAt: timestamp('complaint_ack_at', { withTimezone: true }),
  createdAt,
});

// ── support_request — the help form (founder, 23 Oct): a topic, an email, a message (and an order
// reference for order questions). Saved FIRST, so nothing is lost if an email can't go; the team is
// told at support@ and the customer gets an acknowledgement. Personal data: purged by the retention
// job SUPPORT_RETENTION_DAYS after it arrived (src/server/support.ts). ────────────────────────
export const supportRequestStatus = pgEnum('support_request_status', ['OPEN', 'ANSWERED', 'CLOSED']);
export const supportRequests = pgTable(
  'support_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ref: text('ref').notNull().unique(),
    topic: text('topic').notNull(),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    name: text('name'),
    orderRef: text('order_ref'),
    message: text('message').notNull(),
    status: supportRequestStatus('status').notNull().default('OPEN'),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    ackSentAt: timestamp('ack_sent_at', { withTimezone: true }),
    teamNotifiedAt: timestamp('team_notified_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [index('support_requests_received_idx').on(t.receivedAt), index('support_requests_email_idx').on(t.email)],
);

// ── sub_processor — accountability register (mirrors the DPA pack). ──────────
export const subProcessors = pgTable('sub_processors', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  role: subProcessorRole('role').notNull(),
  region: text('region'),
  dpaSignedAt: timestamp('dpa_signed_at', { withTimezone: true }),
  transferMechanism: text('transfer_mechanism'),
  noTrainingAttested: boolean('no_training_attested').notNull().default(false),
  notes: text('notes'),
  createdAt,
});

// ── order — a placed order (server-priced; the client never sets totals). ────
export const orderStatus = pgEnum('order_status', ['PENDING', 'PAID', 'FULFILLING', 'SHIPPED', 'CANCELLED']);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ref: text('ref').notNull().unique(),
    accountId: uuid('account_id').references(() => accounts.id), // null for a guest
    familyId: uuid('family_id').references(() => families.id),
    status: orderStatus('status').notNull().default('PENDING'),
    subtotalPence: integer('subtotal_pence').notNull(),
    deliveryPence: integer('delivery_pence').notNull(),
    joinSavingPence: integer('join_saving_pence').notNull().default(0),
    familySetSavingPence: integer('family_set_saving_pence').notNull().default(0),
    /** Same-parcel saving (src/pricing/parcels.ts, D24). */
    parcelSavingPence: integer('parcel_saving_pence').notNull().default(0),
    /** Multi-buy saving: buy more of the same product, save more (src/pricing/multibuy.ts). */
    multiBuySavingPence: integer('multi_buy_saving_pence').notNull().default(0),
    totalPence: integer('total_pence').notNull(),
    currency: text('currency').notNull().default('GBP'),
    isGift: boolean('is_gift').notNull().default(false),
    /** Bought THROUGH this gift link (ticks the item off the list). The link itself is the FK
     * target so a revoked link keeps its history; deleting the link just unlinks. */
    giftLinkId: uuid('gift_link_id').references((): AnyPgColumn => giftLinks.id, { onDelete: 'set null' }),
    /** Who it's from, as the buyer chose to sign it (shown ONLY to the family's parent, on
     * the list sticker + the "it's been bought" note). Screened text, first-name-ish, ≤40. */
    giftFromName: text('gift_from_name'),
    /** A gift order's little note, as the buyer typed it at checkout (screened for abuse, ≤200).
     * Erased with the account like the address (accountClosure). */
    giftNote: text('gift_note'),
    /** A SAMPLE ORDER: an admin's own, priced at cost (src/pricing/sample.ts, src/server/samples.ts). Never a sale:
     * left out of revenue, best sellers, commission and the Monday numbers; fulfilled exactly like any order. */
    isSample: boolean('is_sample').notNull().default(false),
    /** The printed gift-note insert (plan C9, src/fulfillment/giftNoteInsert.ts): what happened to it
     * at submission — sent / partly (a lab couldn't) / skipped, and why. Null when the switch was off
     * or there was no note. Holds no note text. */
    giftNoteInsert: jsonb('gift_note_insert').$type<{
      slot: 'postcard' | 'packing_slip_bw';
      status: 'sent' | 'partly' | 'skipped';
      why?: string;
      labs?: { lab: string; prints: boolean }[];
      at: string;
    } | null>(),
    /** A promo / partner code used on this order (server-resolved), what it took off the
     * goods, and what the partner (influencer / PTA / referrer) earns once it's PAID. */
    promoCodeId: uuid('promo_code_id').references((): AnyPgColumn => promoCodes.id, { onDelete: 'set null' }),
    promoSavingPence: integer('promo_saving_pence').notNull().default(0),
    partnerCommissionPence: integer('partner_commission_pence').notNull().default(0),
    /** The buyer's own answer to "how did you hear about us?" on the thank-you page (src/lib/heardFrom.ts) — one of
     * HEARD_FROM's keys, set once, optional. Nothing else about how they found us is kept on an order. */
    heardFrom: text('heard_from'),
    /** Who paid (signed-in account's email, else the email Stripe collected) — referral checks. */
    buyerEmail: text('buyer_email'),
    /** Account credit (referral rewards) spent on this order; debited in the ledger once PAID. */
    creditAppliedPence: integer('credit_applied_pence').notNull().default(0),
    stripeSessionId: text('stripe_session_id'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    // ── POD submission (Prodigi) ──
    // The provider's order id — set EXACTLY once on successful submission; doubles as
    // the idempotency latch (an order with a prodigiOrderId is never re-submitted).
    prodigiOrderId: text('prodigi_order_id'),
    // A phone case whose Standard post ISN'T tracked goes to Prodigi as its OWN Express order, so the rest of the
    // basket doesn't pay Express (founder, 26 Nov 2026). That second Prodigi order's id; null = one Prodigi order.
    // Set before the main order is sent, so a retry re-sends it with the same idempotency key (never a second case).
    prodigiSplitOrderId: text('prodigi_split_order_id'),
    // Captured from Stripe Checkout's shipping_address_collection at payment time.
    // Null on the dev fallback path (submission substitutes a sandbox address).
    shippingAddress: jsonb('shipping_address').$type<{
      name: string;
      line1: string;
      line2?: string | null;
      townOrCity: string;
      postcode: string;
      countryCode: string;
    } | null>(),
    // What we actually asked the POD for ('Standard' | 'Express') — resolved at
    // submission from the order's lines, persisted for support/repricing forensics.
    shippingMethod: text('shipping_method'),
    // Latest shipment info from the status sync: carrier + tracking number/url.
    tracking: jsonb('tracking').$type<{ carrier?: string | null; number?: string | null; url?: string | null; parcels?: Array<{ carrier?: string | null; number?: string | null; url?: string | null }> } | null>(),
    // ── money back (the admin app, 16 Nov 2026): what Stripe tells us after payment ──
    // The Stripe payment behind the order (from the paid session), so a refund or chargeback finds its order.
    stripePaymentIntent: text('stripe_payment_intent'),
    // Refunded so far (pence, Stripe's running total) and when it last changed. A FULL refund of an order not yet
    // at Prodigi cancels it, so it never prints (src/payments/webhook.ts).
    refundedPence: integer('refunded_pence').notNull().default(0),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    // A chargeback: Stripe's dispute id, its status and reason, the amount, and the deadline to answer by.
    dispute: jsonb('dispute').$type<{ id: string; status: string; reason: string | null; amountPence: number; dueBy: string | null; openedAt: string; closedAt?: string | null } | null>(),
    // The last submission failure (order stays PAID + claimable for retry).
    submitError: text('submit_error'),
    // When the PAID→FULFILLING claim was taken — keys the stale-claim recovery sweep
    // (a crash mid-submit must never strand a paid order invisibly).
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    // Bounded submission retry with backoff: attempts so far + the earliest next try.
    submitAttempts: integer('submit_attempts').notNull().default(0),
    nextSubmitAttemptAt: timestamp('next_submit_attempt_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [index('order_account_idx').on(t.accountId, t.createdAt)],
);

export const orderItems = pgTable('order_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  // The order the lines were placed in (each line is inserted in basket order): receipts and "your
  // orders" list them by it, so the lines never shuffle between reads.
  seq: bigint('seq', { mode: 'number' }).generatedByDefaultAsIdentity().notNull(),
  orderId: uuid('order_id')
    .notNull()
    .references(() => orders.id, { onDelete: 'cascade' }),
  productKey: text('product_key').notNull(),
  // The catalogue variant (nullable during migration; the printed line carries an
  // order_item_artwork row with the server-authoritative spec).
  variantId: uuid('variant_id').references(() => productVariants.id),
  // WHAT WAS SOLD, frozen at order time: { sku, attributes, provider, providerSku,
  // providerConfig }. Variant rows can be re-seeded/repurposed after the order (a price
  // change, a supplier SKU swap, a default move) — fulfilment must consume THIS snapshot,
  // never a live lookup, so the customer receives exactly what they paid for. `provider`
  // distinguishes POD lines from MANUAL ones (a MANUAL row still carries an internal sku).
  spec: jsonb('spec').$type<{
    sku: string;
    attributes: Record<string, string>;
    provider?: string | null;
    providerSku: string | null;
    providerConfig: unknown;
  } | null>(),
  /** A piece of a CHRISTMAS BUNDLE: the bundle line's key (its size's sku, e.g. christmasBundle-for4),
   * so a receipt / the orders page shows ONE bundle line, not its packs. null = sold on its own. */
  bundleKey: text('bundle_key'),
  qty: integer('qty').notNull(),
  unitPricePence: integer('unit_price_pence').notNull(),
  linePence: integer('line_pence').notNull(),
});

// ── webhook_events — idempotency ledger for payment webhooks. ─────────────────
export const webhookEvents = pgTable('webhook_events', {
  id: text('id').primaryKey(), // the provider's event id
  type: text('type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
});

// ── ml_operations — ledger for the per-account budget cap on the self-hosted
// image ops (background removal / upscale). Keeps the (already small, CPU-only)
// bill bounded and abuse out.
export const mlOp = pgEnum('ml_op', ['BG_REMOVE', 'UPSCALE']);
export const mlOperations = pgTable(
  'ml_operations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // NULL for a pre-account guest magic edit — budgeted per-creation (assetId) instead.
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    op: mlOp('op').notNull(),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    createdAt,
  },
  (t) => [index('ml_op_account_time_idx').on(t.accountId, t.createdAt)],
);

// ── POD catalogue (proposal/04) — products → variants (PRICE lives here) → print
// templates, with a PROVIDER-AGNOSTIC sku mapping (a second POD is a new row, not
// a schema change). Seeded from src/pricing; pricing reads the variant price from
// here, falling back to the static catalogue while unseeded. Print geometry is
// SERVER-AUTHORITATIVE; the values are placeholders until the Prodigi sync lands.
export const productCategory = pgEnum('product_category', [
  'PRINT',
  'MUG',
  'APPAREL',
  'CUSHION',
  'BLANKET',
  'BOOK',
  'PUZZLE',
  'BAG',
  'CARD',
  'FESTIVE',
  'ADDON',
  'TECH', // phone cases (2026-10-21)
]);
export const orientation = pgEnum('orientation', ['PORTRAIT', 'LANDSCAPE', 'SQUARE']);
export const fitMode = pgEnum('fit_mode', ['CONTAIN', 'COVER']);
export const providerSlug = pgEnum('provider_slug', ['PRODIGI', 'MANUAL']);
// Material of a product's print surface — selects the mockup blend recipe (a
// DARK_FABRIC underbase stops the art crushing to black, etc.). See compositor.ts.
export const materialClass = pgEnum('material_class', ['PAPER', 'LIGHT_FABRIC', 'DARK_FABRIC', 'CERAMIC', 'GLOSS']);
// Brand-safe (NON-child) template asset kinds for the mockup compositor.
export const templateAssetKind = pgEnum('template_asset_kind', ['BLANK', 'MASK', 'LIGHTING', 'TEXTURE', 'DISPLACEMENT']);
// Per-item fulfilment state (per the locked decision: per-item, item A ships while B retries).
export const fulfillmentState = pgEnum('fulfillment_state', [
  'PENDING',
  'RENDERING',
  'RENDER_FAILED',
  'READY',
  'SUBMITTED',
  'IN_PRODUCTION',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'BLOCKED_GATE',
  'ERROR',
]);

export const products = pgTable('products', {
  id: uuid('id').defaultRandom().primaryKey(),
  key: text('key').notNull().unique(), // matches today's productKey, e.g. 'framedPrint'
  category: productCategory('category').notNull(),
  label: text('label').notNull(),
  blurb: text('blurb'), // short tagline on the tile
  // The expandable product description + specs (material/dimensions/finish). These
  // are POPULATED BY THE PRODIGI CATALOGUE SYNC (P3); seeded with brand-voice
  // placeholders for now. The blurb headline stays in our voice; specs come from
  // Prodigi.
  description: text('description'),
  specs: jsonb('specs'),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  // Curated "Most Popular" rank (1 = first). NULL ⇒ the product lives only in the
  // Full Catalogue, not the front-of-shop popular grid. Founder-curated for now;
  // ready to be driven by real order counts later.
  popularRank: integer('popular_rank'),
  // STOREFRONT curation (founder decision 2026-07-07): only products whose whole
  // experience is "bang on" are on show — launch = the framed print alone. Display
  // curation only: `active` remains the sellable/priceable axis, so hidden products
  // stay fully workable in the backend and graduate by flipping this flag +
  // reseeding — no code change.
  visibleInShop: boolean('visible_in_shop').notNull().default(false),
  createdAt,
});

export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull().unique(), // internal sku, e.g. 'framedPrint-a4-black'
    label: text('label').notNull(),
    // Size / colour / finish axes (Prodigi-shaped, e.g. { size: 'A4', colour: 'oak' }).
    attributes: jsonb('attributes').$type<Record<string, string>>(),
    pricePence: integer('price_pence').notNull(), // PRICE lives here — pricing reads this
    /** What one unit costs US, landed: supplier product cost + the baked-in delivery, ex-VAT
     * (from the Prodigi sheets via scripts/discount-headroom.mjs --write-costs). Drives the
     * promo margin guard. null ⇒ unknown ⇒ that line is never discounted. Never sent to clients. */
    unitCostPence: integer('unit_cost_pence'),
    /** Its standard post, ex-VAT, from the same Prodigi sheets: the FIRST unit (already inside
     * unitCostPence) and each EXTRA unit in the same parcel ("plus one"). They drive the multi-buy
     * tiers (src/pricing/multibuy.ts). null ⇒ unknown ⇒ no multi-buy for it. Never sent to clients. */
    postFirstPence: integer('post_first_pence'),
    postExtraPence: integer('post_extra_pence'),
    currency: text('currency').notNull().default('GBP'),
    isDefault: boolean('is_default').notNull().default(false), // the variant a quick-add uses
    sortOrder: integer('sort_order').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt,
  },
  (t) => [index('variant_product_idx').on(t.productId)],
);

export const printTemplates = pgTable('print_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  variantId: uuid('variant_id')
    .notNull()
    .references(() => productVariants.id, { onDelete: 'cascade' })
    .unique(),
  orientation: orientation('orientation').notNull(),
  printWidthMm: integer('print_width_mm').notNull(),
  printHeightMm: integer('print_height_mm').notNull(),
  bleedMm: integer('bleed_mm').notNull().default(3),
  safeInsetMm: integer('safe_inset_mm').notNull().default(5),
  requiredDpi: integer('required_dpi').notNull().default(300),
  printWidthPx: integer('print_width_px').notNull(),
  printHeightPx: integer('print_height_px').notNull(),
  aspectMilli: integer('aspect_milli').notNull(), // w/h * 1000
  fitMode: fitMode('fit_mode').notNull().default('CONTAIN'),
  minSourceWidthPx: integer('min_source_width_px').notNull(),
  minSourceHeightPx: integer('min_source_height_px').notNull(),
  // ── Mockup-compositor template (NULL ⇒ no photo preview for this variant; the
  // catalogue shows its calm empty block). The print geometry above stays the single
  // source of truth for what Prodigi prints; the mockup reuses it so the preview
  // can't drift from the print. Template assets are brand-safe + NON-child
  // (template_assets), never the child's design. See src/server/print/compositor.ts.
  templateVersion: integer('template_version').notNull().default(1), // cache-invalidation lever (in the derivative key)
  materialClass: materialClass('material_class').notNull().default('PAPER'),
  blankObjectId: uuid('blank_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
  printQuad: jsonb('print_quad').$type<[number, number][]>(), // 4 normalised corners TL,TR,BR,BL of the print surface on the blank
  // MORE print surfaces on the same photo that print the SAME file — a pair of socks: one print map
  // per sock, so the photo shows both socks printed alike. Display only (Prodigi prints from the
  // print geometry above); null for every single-surface product.
  extraQuads: jsonb('extra_quads').$type<[number, number][][]>(),
  maskObjectId: uuid('mask_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
  lightingObjectId: uuid('lighting_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
  textureObjectId: uuid('texture_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
  displacementObjectId: uuid('displacement_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
  displacementAmpX: integer('displacement_amp_x').notNull().default(0),
  displacementAmpY: integer('displacement_amp_y').notNull().default(0),
  mapResolutionPx: integer('map_resolution_px').notNull().default(1500), // canonical res the maps were authored at
  iccProfile: text('icc_profile').notNull().default('srgb'),
});

// ── template_assets — brand-safe, NON-child mockup template images (blank product
// photos + the maps derived from them). DELIBERATELY has no assetId/childSubjectId,
// so it is structurally outside the children's-data world: never touched by the
// retention purge, never seen by the egress gate. Only the child's DESIGN lives in
// storage_objects; these blanks/maps can come from anywhere (CLAUDE.md asymmetry).
export const templateAssets = pgTable(
  'template_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: templateAssetKind('kind').notNull(),
    bucket: text('bucket').notNull(),
    key: text('key').notNull().unique(), // e.g. templates/{variantId}/v{n}/blank.webp — NO assets/ prefix
    contentType: text('content_type'),
    byteSize: bigint('byte_size', { mode: 'number' }),
    sha256: text('sha256'),
    widthPx: integer('width_px'),
    heightPx: integer('height_px'),
    createdAt,
  },
);

// ── mockup_views — ALTERNATE display mockups for a variant (a second angle / companion
// product), keyed by `view` (e.g. 'tin'). DELIBERATELY separate from print_templates: these
// are DISPLAY-ONLY (never a print file — Prodigi prints the tin lid from the SAME asset), so
// they must never touch the print/fulfilment path. `printQuad` here may be a PERSPECTIVE quad
// (4 non-axis-aligned corners) — the compositor warps the design onto it (perspective.ts).
export const mockupViews = pgTable(
  'mockup_views',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    view: text('view').notNull(), // 'tin', etc. (the PRIMARY product view lives on print_templates)
    templateVersion: integer('template_version').notNull().default(1), // cache-invalidation lever
    materialClass: materialClass('material_class').notNull().default('PAPER'),
    blankObjectId: uuid('blank_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
    printQuad: jsonb('print_quad').$type<[number, number][]>(), // 4 corners TL,TR,BR,BL (perspective-capable)
    maskObjectId: uuid('mask_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
    overlayObjectId: uuid('overlay_object_id').references(() => templateAssets.id, { onDelete: 'set null' }),
    // The print area's OWN pixel size (its aspect): the compositor cover-fits the art to this,
    // then maps it onto printQuad. e.g. the tin lid's 869×674.
    printWidthPx: integer('print_width_px').notNull(),
    printHeightPx: integer('print_height_px').notNull(),
    mapResolutionPx: integer('map_resolution_px').notNull().default(1500),
  },
  (t) => ({ variantView: uniqueIndex('mockup_views_variant_view_uq').on(t.variantId, t.view) }),
);

export const productVariantProviders = pgTable(
  'product_variant_providers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    provider: providerSlug('provider').notNull(),
    providerSku: text('provider_sku').notNull(), // the POD's sku, e.g. Prodigi 'GLOBAL-FAP-A4'
    providerConfig: jsonb('provider_config'),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    uniqueIndex('variant_provider_unique').on(t.variantId, t.provider),
    uniqueIndex('variant_default_provider').on(t.variantId).where(sql`${t.isDefault}`),
  ],
);

// ── order_item_artwork — the SERVER-AUTHORITATIVE print spec for a printed line.
// The frozen template snapshot + clamped normalised transform are the ONLY
// geometry the renderer trusts; the print file is a DERIVATIVE under the existing
// asset → storage_objects cascade (so authz + retention already cover it).
export const orderItemArtwork = pgTable(
  'order_item_artwork',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    // The Prodigi PRINT AREA this row is the picture for, on a line that sends a DIFFERENT file per
    // area — the dated wall calendar's 13 pages ('cover', 'january'…, src/lib/calendar.ts). Null = the
    // one file for the whole line (every other product: it fills each area of the frozen printTo).
    // ONE row per (line, area) — and so still exactly one row for a single-file line.
    printArea: text('print_area'),
    // Nullable + SET NULL: once a source asset is purged (post-fulfilment, past
    // retention), the link drops but the FROZEN spec (templateSnapshot) survives
    // for the historical order line. The in-flight-order guard prevents purging a
    // source that's still needed to render.
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id),
    controllerAccountId: uuid('controller_account_id')
      .notNull()
      .references(() => accounts.id),
    templateSnapshot: jsonb('template_snapshot').notNull(), // {printWidthMm,…,requiredDpi} FROZEN at order time
    transform: jsonb('transform').notNull(), // {scale,offsetX,offsetY,rotationDeg} normalised, server-clamped
    // CUSHION back side, frozen at order time. Only meaningful on a double-sided (DUAL) cushion
    // variant: 'both' = the same image on both faces; a CUSHION_BACK_COLOURS token = image front +
    // that plain-colour back. Null / any non-DUAL variant = single-sided (renderer ignores it).
    // The SKU (not this) is authoritative for single-vs-double + price; this only picks the back.
    back: text('back'),
    // BASE COLOUR of an edge-to-edge product (GROUND_PRODUCT_KEYS, src/lib/patterns.ts), frozen at
    // order time: lowercase #rrggbb the whole print file is filled with, the drawing on top (or
    // repeating). Null / any other product = white. Server-normalised (normalizeGround); rows from
    // before the colour wheel may hold a palette word ('navy'), still read as its colour.
    ground: text('ground'),
    // GREETINGS-CARD inside message, frozen + SCREENED at order time: {greeting,message,signature,note,font,fontScale}
    // or null (blank inside). Abuse-screened before it can be stored/printed (see screenCardMessage).
    message: jsonb('message'),
    // GREETINGS-CARD outer image span, frozen at order time: 'full' = the design across the whole
    // outside (rear+front), else the front panel only. Null / non-card variant = front (renderer default).
    cardSpan: text('card_span'),
    // set null (16 Dec 2026): when the drawing is deleted (retention or a parent's delete) its files go and
    // the made order just forgets which ones it used — it must never keep a child's upload from being deleted.
    sourceObjectId: uuid('source_object_id').references(() => storageObjects.id, { onDelete: 'set null' }),
    printObjectId: uuid('print_object_id').references(() => storageObjects.id, { onDelete: 'set null' }),
    renderedDpi: integer('rendered_dpi'),
    upscaled: boolean('upscaled').notNull().default(false),
    status: fulfillmentState('status').notNull().default('PENDING'),
    // When a fulfilment tick last took this line for rendering (claim + a heartbeat just before its
    // render). A line left RENDERING well past this — the app restarted mid-render (a deploy, an
    // out-of-memory kill, a reboot) — is put back to PENDING by the next tick (src/fulfillment/worker.ts).
    renderClaimedAt: timestamp('render_claimed_at', { withTimezone: true }),
    renderError: text('render_error'),
    providerItemId: text('provider_item_id'),
    createdAt,
  },
  (t) => [
    index('artwork_asset_idx').on(t.assetId),
    index('artwork_status_idx').on(t.status),
    uniqueIndex('artwork_item_area_unique').on(t.orderItemId, sql`coalesce(${t.printArea}, '')`),
  ],
);

// ── gift_link — a shareable, ready-to-buy cart. The item snapshot is FROZEN at
// creation (immutable jsonb); if a source keepsake is later deleted the link is
// served as "gone". Unguessable token, expirable, revocable, never indexed.
export const giftLinkStatus = pgEnum('gift_link_status', ['ACTIVE', 'REVOKED', 'EXPIRED']);

export const giftLinks = pgTable(
  'gift_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id),
    createdByAccountId: uuid('created_by_account_id')
      .notNull()
      .references(() => accounts.id),
    token: text('token').notNull().unique(),
    title: text('title'),
    /** Frozen [{ assetId, productKey, label, unitPricePence }] — never mutated. */
    items: jsonb('items').notNull(),
    inviteId: uuid('invite_id').references(() => invites.id), // optional embedded family invite (bound to the recipient's email)
    /** D27: ONE link per person. Who it was sent to (an address, and their account when they're a member). */
    recipientEmail: text('recipient_email'),
    recipientAccountId: uuid('recipient_account_id').references(() => accounts.id, { onDelete: 'set null' }),
    /** Whose eyes it shows: only keepsakes this circle may see. NULL = a link made before D27 (shared with many) —
     * treated as extended-only, since anyone may hold it. */
    audienceCircle: circle('audience_circle'),
    /** The links made by one send share a batch (the owner's list groups them; "switch them all off"). */
    batchId: uuid('batch_id'),
    status: giftLinkStatus('status').notNull().default('ACTIVE'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [index('gift_link_family_idx').on(t.familyId)],
);

// ── Auth.js (passwordless magic-link) — DATABASE sessions so a session is
// revocable (a removed/closed account's sessions can be invalidated server-side).
// The "user" is our own `accounts` row; the adapter maps between the two. No OAuth
// account table — email magic-link only.
export const sessions = pgTable('sessions', {
  sessionToken: text('session_token').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  expires: timestamp('expires', { withTimezone: true }).notNull(),
  /** When this sign-in happened (A-63: widening what the Draw app sends needs a sign-in in the last 15 minutes). */
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** How: 'email' (the link or the code — Auth.js's own rows take the default) or 'passkey' (src/server/passkeys.ts). */
  signInMethod: text('sign_in_method').notNull().default('email'),
});

// ── passkeys — "sign in with Face ID" (founder, 17 Nov 2026). Optional, next to the email sign-in. Holds the
// PUBLIC half of a key the person's own phone or computer made; the private half and anything biometric (the face,
// the fingerprint) never leave their device and are never sent to us. One row per device the person added.
export const passkeys = pgTable(
  'passkeys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The key's id, as the device reports it (base64url). */
    credentialId: text('credential_id').notNull(),
    /** The public key (base64url COSE). Can check a signature; can't make one. */
    publicKey: text('public_key').notNull(),
    /** The device's signature counter (0 for most synced passkeys) — a cloned key shows up as going backwards. */
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    /** How the browser can reach it ('internal', 'hybrid', …), to offer it again next time. */
    transports: jsonb('transports').$type<string[]>(),
    /** What the account page calls it ("an iphone or ipad · icloud keychain"). Never a device id or model. */
    deviceLabel: text('device_label').notNull(),
    createdAt,
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('passkey_credential_unique').on(t.credentialId), index('passkey_account_idx').on(t.accountId)],
);

// ── passkey_challenges — the one-time random number a passkey signs. Used once (deleted as it's checked), and only
// for 5 minutes. `accountId` is set when adding a passkey (the signed-in person), null when signing in with one.
export const passkeyChallenges = pgTable(
  'passkey_challenges',
  {
    challenge: text('challenge').primaryKey(),
    purpose: text('purpose').notNull(),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    expires: timestamp('expires', { withTimezone: true }).notNull(),
  },
  (t) => [index('passkey_challenge_expires_idx').on(t.expires)],
);

export const verificationTokens = pgTable(
  'verification_tokens',
  {
    identifier: text('identifier').notNull(),
    token: text('token').notNull(),
    expires: timestamp('expires', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ── reminder_sends — one row per occasion reminder actually sent. Drives the
// one-per-occasion rule and the frequency cap (src/server/reminders/planner.ts). Holds ids
// and a date only — never the child's name or anything inferred about them.
export const reminderSends = pgTable(
  'reminder_sends',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    childId: uuid('child_id').references(() => children.id, { onDelete: 'cascade' }),
    /** WHICH occasion: `child:<id>` · `occ:<id>` · `fest:<familyId>:<festival>` (src/lib/occasions). */
    occasionKey: text('occasion_key').notNull(),
    occasionYear: integer('occasion_year').notNull(),
    /** which nudge: 30 = a month before, 14 = two weeks before (founder, 27 Oct) */
    offsetDays: integer('offset_days').notNull().default(14),
    sentAt: timestamp('sent_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('reminder_once_per_occasion_nudge').on(t.accountId, t.occasionKey, t.occasionYear, t.offsetDays), index('reminder_account_idx').on(t.accountId, t.sentAt)],
);

// ── saved_baskets — a signed-in shopper's basket, remembered on their account (founder, 25 Nov 2026):
// it follows them to another tab, another day or another device, and one kind reminder goes out if it's
// left unpaid for a day (src/server/savedBasket.ts). ONE row per account. `items` is the basket lines as
// the shop builds them — product keys, drawing ids and placements, never a picture. Prices in it are for
// show only: checkout re-prices everything on the server.
export const savedBaskets = pgTable(
  'saved_baskets',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    items: jsonb('items').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    /** when the "you left something in your basket" email went (null = not yet, for this basket) */
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
  },
  (t) => [index('saved_basket_due_idx').on(t.remindedAt, t.updatedAt)],
);

// ── occasions — the family calendar's own dates (founder, 27 Oct): birthdays, anniversaries and
// anything else, for someone on Snickerdoodle or not ("granny and grandad's anniversary"). Shown to
// the family's members with the calendar switched on, at the circle it's shared with (FAMILY by
// default; EXTENDED widens it). Name + date only — never a picture. Erased with the family.
export const occasions = pgTable(
  'occasions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    kind: occasionKind('kind').notNull(),
    /** what they are to the family ("grandma") — optional, screened; set from Snickerdoodle Draw's list */
    relation: text('relation'),
    /** the Gregorian date it happened / happens (year optional unless it follows a lunar calendar) */
    month: integer('month').notNull(),
    day: integer('day').notNull(),
    year: integer('year'),
    lunar: lunarCalendar('lunar'),
    /** who it's for, when they're in the family (both optional) */
    childId: uuid('child_id').references(() => children.id, { onDelete: 'cascade' }),
    memberAccountId: uuid('member_account_id').references(() => accounts.id, { onDelete: 'set null' }),
    shareCircle: circle('share_circle').notNull().default('FAMILY'),
    /** Whose day (D27). SOMEONE_ELSE is seen by home only, whatever share_circle says (authz enforces it). */
    whose: occasionWhose('whose').notNull().default('OURS'),
    createdByAccountId: uuid('created_by_account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt,
    /** last change (website or app) — Snickerdoodle Draw's two-way list uses it: the last change wins */
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('occasions_family_idx').on(t.familyId),
    check('occasion_date_ok', sql`${t.month} BETWEEN 1 AND 12 AND ${t.day} BETWEEN 1 AND 31`),
    check('occasion_lunar_needs_year', sql`${t.lunar} IS NULL OR ${t.year} IS NOT NULL`),
  ],
);

// ── promo_codes — discount + partner codes (D15). Priced ONLY server-side (src/pricing/promo.ts):
// the client sends a code string, never an amount. A code may be a customer discount (PERCENT /
// FIXED, optional minimum spend, or one FREE_CARD), a partner code that earns a commission
// (influencer, PTA, referral), or both. The margin guard caps discount + commission per order.
// Who a code is for (first orders, commission once) lives in ONE place: codeTerms (src/pricing/promo.ts).
export const promoKind = pgEnum('promo_kind', ['PERCENT', 'FIXED', 'FREE_CARD']);
export const partnerType = pgEnum('partner_type', ['INFLUENCER', 'PTA', 'REFERRAL', 'CAMPAIGN']);
export const promoCodes = pgTable(
  'promo_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(), // stored UPPER-CASE; matched case-insensitively
    kind: promoKind('kind').notNull(),
    /** PERCENT: basis points off eligible goods (1000 = 10%). FIXED: pence off. 0 = attribution only.
     * FREE_CARD: 0 (one greetings card's own price comes off). */
    value: integer('value').notNull(),
    minSpendPence: integer('min_spend_pence').notNull().default(0),
    /** Partner who earns on PAID orders: basis points of the discounted ex-VAT goods. */
    partnerName: text('partner_name'),
    partnerType: partnerType('partner_type'),
    commissionBps: integer('commission_bps').notNull().default(0),
    /** A creator's own email (stored lower-case): their code never discounts, or earns on, their own
     * orders — signed in with it, or a guest using it. (A referral code's owner is ownerAccountId.) */
    partnerEmail: text('partner_email'),
    /** PTA class codes roll up to one partner (partnerName) — e.g. "Year 2". */
    classLabel: text('class_label'),
    /** A parent's personal REFERRAL code (retired 17 Nov 2026 — refused at checkout): whose it was. */
    ownerAccountId: uuid('owner_account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    /** Only valid on the buyer's first paid order. (Creator codes always are: codeTerms, src/pricing/promo.ts.
     * A free card itself only ever comes off a signed-in first order, whatever the code.) */
    firstOrderOnly: boolean('first_order_only').notNull().default(false),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    /** Max PAID orders that may use it (null = unlimited). */
    maxRedemptions: integer('max_redemptions'),
    active: boolean('active').notNull().default(true),
    createdAt,
  },
  (t) => [uniqueIndex('promo_code_unique').on(t.code)],
);

// ── saved_designs — "+ Keepsake": a drawing ON a product, saved for later (D16). The exact
// variant + placement a buyer will get, so a gift request sells precisely what was designed.
// Belongs to a family + the account that saved it; visibility always derives from the ASSET
// (authz), so a saved design can never show the art to anyone the asset hides it from.
export const savedDesigns = pgTable(
  'saved_designs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    createdByAccountId: uuid('created_by_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }), // delete the drawing → its designs go too
    variantSku: text('variant_sku').notNull(),
    transform: jsonb('transform'),
    sourceObjectId: uuid('source_object_id'),
    back: text('back'),
    ground: text('ground'), // base colour #rrggbb (see order_item_artwork.ground)
    createdAt,
  },
  (t) => [index('saved_design_family_idx').on(t.familyId, t.createdAt)],
);

// ── account_credits — an append-only ledger of credit owed to an account (referral rewards)
// and spent from it. Balance = SUM(delta). One row per (order, reason) so a webhook retry can
// never double-credit or double-spend.
export const creditReason = pgEnum('credit_reason', ['REFERRAL_REWARD', 'SPENT', 'ADJUSTMENT']);
export const accountCredits = pgTable(
  'account_credits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    deltaPence: integer('delta_pence').notNull(),
    reason: creditReason('reason').notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    createdAt,
  },
  (t) => [
    index('credit_account_idx').on(t.accountId),
    uniqueIndex('credit_once_per_order_reason').on(t.orderId, t.reason, t.accountId),
  ],
);

// ── profile_images — a person's profile picture + profile header, and a family's banner.
// They may well show children, so they are treated like any upload: private bucket, metadata
// stripped (re-encoded), screened (CSAM hash + classifier) before anyone else sees them, and
// served only through /api/profile-image after the authz check (canViewProfileImage). One
// current image per (account, kind) / per family banner; replacing erases the old one for real.
export const profileImageKind = pgEnum('profile_image_kind', ['AVATAR', 'ACCOUNT_HEADER', 'FAMILY_BANNER']);
export const profileImages = pgTable(
  'profile_images',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: profileImageKind('kind').notNull(),
    /** Whose it is (AVATAR / ACCOUNT_HEADER), or who uploaded it (FAMILY_BANNER). */
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** FAMILY_BANNER only. */
    familyId: uuid('family_id').references(() => families.id, { onDelete: 'cascade' }),
    key: text('key').notNull().unique(),
    contentType: text('content_type').notNull(),
    width: integer('width'),
    height: integer('height'),
    byteSize: integer('byte_size'),
    moderationStatus: moderationStatus('moderation_status').notNull().default('PENDING'),
    moderatedAt: timestamp('moderated_at', { withTimezone: true }),
    moderationDetail: jsonb('moderation_detail'),
    createdAt,
  },
  (t) => [
    uniqueIndex('profile_image_one_per_account_kind').on(t.accountId, t.kind).where(sql`${t.kind} <> 'FAMILY_BANNER'`),
    uniqueIndex('profile_image_one_banner_per_family').on(t.familyId).where(sql`${t.kind} = 'FAMILY_BANNER'`),
    check('profile_image_banner_has_family', sql`(${t.kind} = 'FAMILY_BANNER') = (${t.familyId} IS NOT NULL)`),
  ],
);

// ── email_change_requests — "change my email": confirmed by a link sent to the NEW address
// (proves they own it). Only a hash of the token is stored; one live request per account.
export const emailChangeRequests = pgTable('email_change_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  newEmail: text('new_email').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt,
});

// ── pending_keeps — "+ keepsake" tapped by a GUEST, finished after they sign in. ─────────────────
// Recorded when the guest submits their email on the sign-in page, AFTER their upload claim is
// verified (so only the uploader can ask). Holds a HASH of the email, never the address. Consumed
// (deleted) when that person signs in — on any device, since the magic link often opens in an
// email app's own browser — and expires after a day either way. The asset cascade means erasing
// the drawing erases the request too.
export const pendingKeeps = pgTable('pending_keeps', {
  id: uuid('id').defaultRandom().primaryKey(),
  assetId: uuid('asset_id')
    .notNull()
    .references(() => assets.id, { onDelete: 'cascade' }),
  claimId: uuid('claim_id').notNull(),
  emailHash: text('email_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt,
});

// ── rate_limits — how many times a caller did something in the current window (src/server/rateLimit.ts).
// One row per (bucket, caller) — the caller is an HMAC of their IP / email / account id, never the
// raw value. Fixed windows, counted by an atomic upsert; rows a day past their window are purged by
// the retention job. Nothing here is about a child.
export const rateLimits = pgTable('rate_limits', {
  key: text('key').primaryKey(), // `${bucket}:${hmac(caller)}`
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  count: integer('count').notNull(),
});

// ── Snickerdoodle Draw (the companion app) ↔ the website ─────────────────────────────────────────
// A grown-up links the app from its gated grown-ups' corner: PKCE in the phone's browser, then a
// narrow key held in the phone's secure store (project-office/briefs/COMPANION-APP-api-plan.md M6).
// Only the family's OWNER can link. Every secret is stored as a SHA-256 hash, never the raw value.

/** A one-time code from "connect snickerdoodle draw?", swapped for a key within two minutes. */
export const appAuthCodes = pgTable('app_auth_codes', {
  id: uuid('id').defaultRandom().primaryKey(),
  codeHash: text('code_hash').notNull().unique(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  /** The family the key will be for. NULL = the grown-up runs no family (the swap answers "not-owner"). */
  familyId: uuid('family_id').references(() => families.id, { onDelete: 'cascade' }),
  /** Which little ones the phone is for (the grown-up's ticks). NULL = all of them, now and later. */
  childIds: jsonb('child_ids').$type<string[]>(),
  /** BASE64URL(SHA-256(verifier)) — S256 only. */
  codeChallenge: text('code_challenge').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  /** The grown-up's sync choices on the connect page, copied onto the key. NULL only when there's no
   * family (the "not-owner" code, which never becomes a key). */
  syncKeepsakes: appSyncKeepsakes('sync_keepsakes'),
  syncChildren: boolean('sync_children').notNull().default(false),
  syncProgress: boolean('sync_progress').notNull().default(false),
  syncBirthdays: boolean('sync_birthdays').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt,
});

/** A linked phone's key. Scoped to one family (and optionally some of its children); revocable. */
export const appTokens = pgTable(
  'app_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    /** NULL = every child in the family (including ones added later). */
    childIds: jsonb('child_ids').$type<string[]>(),
    /** What the account page calls it ("an android phone", "an iphone or ipad"). Never a device id. */
    deviceLabel: text('device_label').notNull(),
    /** What syncs on this link (DRAW-APP-sync-choices.md) — privacy by default: nothing until a
     * grown-up chooses. Changed in the app's grown-ups' corner or on the account page; audited. */
    syncKeepsakes: appSyncKeepsakes('sync_keepsakes').notNull().default('none'),
    syncChildren: boolean('sync_children').notNull().default(false),
    syncProgress: boolean('sync_progress').notNull().default(false),
    /** Family birthdays & special days: the app's list and the website's family calendar are one list. */
    syncBirthdays: boolean('sync_birthdays').notNull().default(false),
    /** When a grown-up last chose. NULL = linked before the choices existed (nothing syncs). */
    syncChosenAt: timestamp('sync_chosen_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [index('app_token_account_family_idx').on(t.accountId, t.familyId)],
);

/**
 * A child's drawing days, backed up from Snickerdoodle Draw so a new phone can pick them up — only
 * while a link's "drawing days" choice is on. One row per child; gone with the child (cascade), or
 * when the parent deletes it on the account page, or after a year with no backup (retention job).
 * Behavioural data about a child: days, rest weeks, best run, lesson ids — nothing else is kept.
 */
export const appArtistProgress = pgTable('app_artist_progress', {
  childId: uuid('child_id')
    .primaryKey()
    .references(() => children.id, { onDelete: 'cascade' }),
  familyId: uuid('family_id')
    .notNull()
    .references(() => families.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<AppProgressData>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt,
});

/** The backup itself (the app's ProgressBackup), as checked and trimmed by src/server/app/sync.ts. */
export interface AppProgressData {
  drawingDays: string[];
  restWeeks: string[];
  bestRun: number;
  lessons: { id: string; doneOn: string }[];
  streaksOn: boolean;
}

/** "Make it real" from the app: a single-use, 15-minute pass that opens the website's maker for ONE
 * keepsake × ONE product. It is not a sign-in: the grown-up still signs in to the website to use it. */
export const appCheckoutGrants = pgTable('app_checkout_grants', {
  id: uuid('id').defaultRandom().primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  appTokenId: uuid('app_token_id').references(() => appTokens.id, { onDelete: 'set null' }),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  familyId: uuid('family_id')
    .notNull()
    .references(() => families.id, { onDelete: 'cascade' }),
  assetId: uuid('asset_id')
    .notNull()
    .references(() => assets.id, { onDelete: 'cascade' }),
  productKey: text('product_key').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt,
});

// ── the admin app (16 Nov 2026, project-office/briefs/ADMIN-APP-plan.md) ─────────────────────────────

/** The latest word on one thing the team watches: the box's watchdog, the weekly Prodigi check, each scheduled
 * job's last run. Counts and names of checks only, never personal data. One row per key, overwritten. */
export const opsStatus = pgTable('ops_status', {
  key: text('key').primaryKey(),
  ok: boolean('ok').notNull(),
  summary: jsonb('summary').$type<{ problems?: string[]; note?: string; [k: string]: unknown }>(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
});

/** What the team has been told about, so an urgent email goes ONCE per problem (and "resolved" once it clears).
 * The key names the problem (dispute:<id>, order-stuck:<order ref>:paid …): references only, never personal data. */
export const opsAlerts = pgTable('ops_alerts', {
  key: text('key').primaryKey(),
  kind: text('kind').notNull(),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  emailedAt: timestamp('emailed_at', { withTimezone: true }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  /** A person dealt with it ("done" on the Today screen): it stays off the list until the problem changes. */
  handledAt: timestamp('handled_at', { withTimezone: true }),
});

/** Visits arriving from outside the site, per London day and source (src/lib/landing.ts): a plain daily total —
 * no cookie, no IP, no page, nothing about the person. For every visitor, whatever their cookie choice. */
export const landingVisits = pgTable(
  'landing_visits',
  {
    day: date('day').notNull(),
    source: text('source').notNull(),
    medium: text('medium').notNull().default(''),
    campaign: text('campaign').notNull().default(''),
    visits: integer('visits').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.source, t.medium, t.campaign] })],
);

/** How many times a printed QR code was scanned, per London day (3 Dec 2026: the code on the back of a card →
 * snickerdoodle.co.uk/?card). A plain daily total per code — no cookie, no IP, nothing about the person. */
export const qrScans = pgTable(
  'qr_scans',
  {
    day: date('day').notNull(),
    code: text('code').notNull(),
    scans: integer('scans').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.code] })],
);
