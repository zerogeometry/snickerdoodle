/**
 * "how did you hear about us?" — one tap on the thank-you page, kept on the order (orders.heard_from). It's the
 * buyer's own answer, so it links real orders to where people found us without tracking anyone. Optional;
 * one answer per order. The admin app shows the week's answers (src/server/admin/week.ts).
 */
export const HEARD_FROM = [
  { key: 'instagram', label: 'instagram' },
  { key: 'facebook', label: 'facebook' },
  { key: 'tiktok', label: 'tiktok' },
  { key: 'search', label: 'a google search' },
  { key: 'friend', label: 'a friend or family' },
  { key: 'school', label: 'school or nursery' },
  { key: 'card', label: 'a snickerdoodle card' },
  { key: 'fair', label: 'a fair or market' },
  { key: 'draw-app', label: 'the snickerdoodle draw app' },
  { key: 'other', label: 'somewhere else' },
] as const;

export type HeardFrom = (typeof HEARD_FROM)[number]['key'];

export const isHeardFrom = (v: unknown): v is HeardFrom => typeof v === 'string' && HEARD_FROM.some((h) => h.key === v);

export const heardFromLabel = (k: string): string => HEARD_FROM.find((h) => h.key === k)?.label ?? k;
