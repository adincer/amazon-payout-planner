import { dayOf, diffDays, median, type Day } from './dates.ts';
import type { ApiBalance, ApiTransaction, Money, RawData } from './spapi.ts';
import type { Account, Cents, PayoutState } from './types.ts';

const MARKETPLACES: Record<string, string> = {
  ATVPDKIKX0DER: 'US', A2EUQ1WTGCTBG2: 'Canada', A1AM78C64UM0Y8: 'Mexico', A2Q3Y263D00KWC: 'Brazil',
  A1F83G8C2ARO7P: 'UK', A1PA6795UKMFR9: 'Germany', A13V1IB3VIYZZH: 'France', APJ6JRA9NG5V4: 'Italy', A1RKKUPIHCS9HS: 'Spain',
  A1805IZSGTT6HS: 'Netherlands', A2NODRKZP88ZB9: 'Sweden', A1C3SOZRARQ6R3: 'Poland', AMEN7PMS3EDWL: 'Belgium', A28R8C7NBKEWEA: 'Ireland',
  A33AVAJ2PDY3EV: 'Turkey', A2VIGQ35RCS4UG: 'UAE', A17E79C6D8DWNP: 'Saudi Arabia', ARBP9OOSHTCHU: 'Egypt', A21TJRUUN4KGV: 'India', AE08WJ6YKNBMC: 'South Africa',
  A1VC38T7YXB528: 'Japan', A39IBJ37TRP1C6: 'Australia', A19VAU5U5O7RUS: 'Singapore',
};

const cents = (m: Money | null | undefined): Cents => Math.round((m?.currencyAmount ?? 0) * 100);
/** Amazon writes the same account type as "Standard Orders" and "STANDARD_ORDERS". */
const typeKey = (s: string | undefined) => (s ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
const typeName = (key: string) => (key ? key[0] + key.slice(1).toLowerCase().replace(/_/g, ' ') : 'Standard orders');

/** Find one balance type anywhere in Amazon's nested balance tree. */
function find(b: ApiBalance, type: string): Money | undefined {
  if (b.balanceType === type) return b.amount;
  for (const child of b.balances ?? []) {
    const hit = find(child, type);
    if (hit) return hit;
  }
  return undefined;
}

const has = (t: ApiTransaction, name: string) => (t.relatedIdentifiers ?? []).some((r) => r.relatedIdentifierName === name && r.relatedIdentifierValue);

/** Transfers and reserve movements shift money that was already counted, so they are not sales. */
function isTrade(t: ApiTransaction): boolean {
  if (t.transactionType === 'Transfer') return false;
  if (/reserve/i.test(t.description ?? '') || (t.breakdowns ?? []).some((b) => /reserve/i.test(b.breakdownType ?? ''))) return false;
  // The release of a deferred sale repeats the sale. Count only the original.
  return !(t.transactionStatus === 'RELEASED' && has(t, 'DEFERRED_TRANSACTION_ID'));
}

/** Turn Amazon's four answers into one record per account. Only daily totals are kept: no orders, no buyers. */
export function normalize(connection: string, raw: RawData, timeZone: string): Account[] {
  const accounts = new Map<string, Account>();
  const day = (s: string): Day => dayOf(s, timeZone);

  const get = (marketplaceId = '', type: string | undefined, currency: string): Account => {
    const key = typeKey(type);
    const id = [connection, marketplaceId, key, currency].join(':');
    let a = accounts.get(id);
    if (!a) {
      a = {
        id, marketplace: MARKETPLACES[marketplaceId] ?? (marketplaceId || 'Unknown store'), accountType: typeName(key), currency,
        available: null, deferred: 0, reserve: 0, expected: null, payouts: [], releases: [], dailyNet: [], holdDays: 0,
      };
      accounts.set(id, a);
    }
    return a;
  };

  // Without a type filter Amazon may list TOTAL as a tree, or each type as its own row. Accept both, count each once.
  const filled = new Set<string>();
  for (const b of raw.balances) {
    const currency = b.amount?.currencyCode;
    if (!currency) continue;
    const a = get(b.partnerMetadata?.marketplaceId, b.partnerMetadata?.accountType, currency);
    for (const [type, field] of [['AVAILABLE', 'available'], ['DEFERRED', 'deferred'], ['ACCOUNT_LEVEL_RESERVE', 'reserve']] as const) {
      const m = find(b, type);
      if (m && !filled.has(a.id + type)) { a[field] = cents(m); filled.add(a.id + type); }
    }
  }

  for (const p of raw.payouts) {
    const currency = p.amount?.currencyCode;
    if (!currency || !p.creationDate) continue;
    const history = p.statusHistory ?? [];
    const at = (s: string) => history.filter((h) => h.status === s && h.lastUpdatedDate).map((h) => h.lastUpdatedDate!).sort()[0];
    const paid = p.currentStatus === 'PAID' ? at('PAID') : undefined;
    get(p.partnerMetadata?.marketplaceId, p.partnerMetadata?.accountType, currency).payouts.push({
      id: p.id, amount: cents(p.amount), started: day(at('STARTED') ?? p.creationDate), paid: paid ? day(paid) : null,
      status: p.currentStatus ?? 'STARTED', onDemand: p.type === 'ON_DEMAND',
    });
  }

  for (const e of raw.expected) {
    const m = e.partnerMetadata;
    const state = (e.status ?? 'SCHEDULED') as PayoutState;
    const expected = { state, amount: e.amount ? cents(e.amount) : null, date: e.scheduledDate ? day(e.scheduledDate) : null };
    if (e.amount?.currencyCode) { get(m?.marketplaceId, m?.accountType, e.amount.currencyCode).expected = expected; continue; }
    // A disabled or empty payout has no amount, so no currency. It applies to the accounts already known there.
    for (const a of accounts.values()) if (a.id.startsWith(`${connection}:${m?.marketplaceId ?? ''}:${typeKey(m?.accountType)}:`)) a.expected = expected;
  }

  /** Transactions can name the account type differently from balances. Prefer an account we already know. */
  const match = (t: ApiTransaction, currency: string): Account => {
    const mp = t.sellingPartnerMetadata?.marketplaceId ?? t.marketplaceDetails?.marketplaceId ?? '';
    const exact = accounts.get([connection, mp, typeKey(t.sellingPartnerMetadata?.accountType), currency].join(':'));
    if (exact) return exact;
    const near = [...accounts.values()].filter((a) => a.id.startsWith(`${connection}:${mp}:`) && a.currency === currency);
    return near.find((a) => a.id.includes(':STANDARD_ORDERS:')) ?? near[0] ?? get(mp, t.sellingPartnerMetadata?.accountType, currency);
  };

  const releases = new Map<Account, Map<string, { day: Day | null; amount: Cents; count: number }>>();
  const net = new Map<Account, Map<Day, Cents>>();
  const holds = new Map<Account, number[]>();
  const trades = new Map<Account, number>();
  for (const t of raw.transactions) {
    const currency = t.totalAmount?.currencyCode;
    if (!currency || !t.postedDate) continue;
    const a = match(t, currency);
    const posted = day(t.postedDate);
    const maturity = (t.contexts ?? []).find((c) => c.maturityDate)?.maturityDate;
    if (t.transactionStatus === 'DEFERRED') {
      const d = maturity ? day(maturity) : null;
      const m = releases.get(a) ?? releases.set(a, new Map()).get(a)!;
      const r = m.get(d ?? '') ?? { day: d, amount: 0, count: 0 };
      r.amount += cents(t.totalAmount); r.count++;
      m.set(d ?? '', r);
    }
    if (!isTrade(t)) continue;
    const n = net.get(a) ?? net.set(a, new Map()).get(a)!;
    n.set(posted, (n.get(posted) ?? 0) + cents(t.totalAmount));
    if (t.transactionType === 'Shipment') {
      trades.set(a, (trades.get(a) ?? 0) + 1);
      if (maturity) { const h = holds.get(a) ?? []; h.push(Math.max(0, diffDays(posted, day(maturity)))); holds.set(a, h); }
    }
  }
  const byDay = (x: { day: Day | null }, y: { day: Day | null }) => (x.day ?? '9').localeCompare(y.day ?? '9');
  for (const a of accounts.values()) {
    a.releases = [...(releases.get(a)?.values() ?? [])].sort(byDay);
    a.dailyNet = [...(net.get(a) ?? [])].map(([d, amount]) => ({ day: d, amount })).sort(byDay);
    a.payouts.sort((x, y) => y.started.localeCompare(x.started));
    const h = holds.get(a) ?? [];
    a.holdDays = h.length * 2 >= (trades.get(a) ?? 0) ? Math.round(median(h) ?? 0) : 0;
  }
  return [...accounts.values()].filter((a) => a.available || a.deferred || a.reserve || a.payouts.length || a.releases.length || a.expected);
}
