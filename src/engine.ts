import { addBankDays, addDays, addMonths, bankDaysBetween, diffDays, median, type Day } from './dates.ts';
import type { Account, Alert, Cents, CurrencySettings, Entry, Forecast, Line, Scenario } from './types.ts';

export const HORIZON = 90;
export const DEFAULT_BANK_DAYS = 3;
const DEFAULT_CYCLE = 14;
/** Money Amazon should have released more than this many days ago is left out of the plan. */
export const OVERDUE_LIMIT = 7;
/** Amazon warns that the most recent 48 hours of transactions can be incomplete. */
const SALES_LAG = 2;
const SALES_WINDOW = 28;

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Every date an entry falls on, within [from, to]. */
export function occurrences(e: Entry, from: Day, to: Day): Day[] {
  const end = e.until && e.until < to ? e.until : to;
  const out: Day[] = [];
  for (let i = 0; ; i++) {
    const day = e.repeat === 'weekly' ? addDays(e.date, 7 * i)
      : e.repeat === 'monthly' ? addMonths(e.date, i)
      : e.repeat === 'quarterly' ? addMonths(e.date, 3 * i)
      : e.repeat === 'yearly' ? addMonths(e.date, 12 * i)
      : e.date;
    if (day > end) break;
    if (day >= from) out.push(day);
    if (e.repeat === 'once') break;
  }
  return out;
}

/** Business days from Amazon starting a payout to the money arriving: the seller's own setting, or learned from past payouts. */
export function bankDays(a: Account): number {
  if (a.bankDays !== undefined) return a.bankDays;
  const seen = a.payouts.filter((p) => p.paid).map((p) => bankDaysBetween(p.started, p.paid!));
  return seen.length >= 2 ? Math.max(0, Math.round(median(seen)!)) : DEFAULT_BANK_DAYS;
}

/** Days between scheduled payouts. On-demand payouts are ignored because they distort the gap. */
export function payoutCycle(a: Account): number {
  const days = a.payouts.filter((p) => !p.onDemand).map((p) => p.started).sort();
  const gaps = days.slice(1).map((d, i) => diffDays(days[i]!, d)).filter((g) => g > 0);
  const m = median(gaps);
  return m === null ? DEFAULT_CYCLE : Math.min(31, Math.max(1, Math.round(m)));
}

/** Average net proceeds per day over four weeks, skipping the days Amazon may not have finished reporting. */
export function salesPerDay(a: Account, today: Day): Cents {
  const to = addDays(today, -SALES_LAG);
  const from = addDays(to, -SALES_WINDOW);
  return Math.round(sum(a.dailyNet.filter((d) => d.day >= from && d.day < to).map((d) => d.amount)) / SALES_WINDOW);
}

export interface FuturePayout { started: Day; bank: Day; amount: Cents; estimated: Cents; fromAmazon: boolean }

/**
 * The payouts an account is likely to make.
 *
 * The first one uses Amazon's own expected amount and date when there is one. Each later
 * payout carries the deferred money released since the one before it, plus expected sales
 * once their holding period has passed.
 */
export function futurePayouts(a: Account, today: Day, end: Day, dailySales: Cents): FuturePayout[] {
  if (a.expected?.state === 'DISABLED') return [];
  const cycle = payoutCycle(a);
  const lag = bankDays(a);

  let started = a.expected?.date ?? null;
  if (!started) {
    const last = a.payouts.filter((p) => !p.onDemand).map((p) => p.started).sort().at(-1);
    started = last ? addDays(last, cycle) : addDays(today, cycle);
  }
  while (started < today) started = addDays(started, cycle);

  const releases = a.releases
    .filter((r): r is typeof r & { day: Day } => r.day !== null && diffDays(r.day, today) <= OVERDUE_LIMIT)
    .map((r) => ({ day: r.day < today ? today : r.day, amount: r.amount }));

  const out: FuturePayout[] = [];
  let from = today;
  let carryConfirmed = 0;
  let carryEstimated = 0;
  for (let i = 0; ; i++) {
    const bank = addBankDays(started, lag);
    if (bank > end) break;
    let confirmed = carryConfirmed + sum(releases.filter((r) => r.day >= from && r.day < started!).map((r) => r.amount));
    // A sale made on day d can be paid out from d + holdDays. Count the sale days that become payable in this period.
    const firstSale = addDays(from, -a.holdDays);
    const lastSale = addDays(started, -a.holdDays);
    const sellingDays = Math.max(0, diffDays(firstSale < today ? today : firstSale, lastSale));
    const estimated = carryEstimated + sellingDays * dailySales;
    let fromAmazon = false;
    if (i === 0) {
      const available = a.available ?? 0;
      const said = a.expected?.amount ?? null;
      if (said === null) confirmed += available;
      // Amazon's figure matches what is available right now, so releases before the payout come on top.
      else if (said <= available + Math.abs(available) * 0.01) { confirmed += said; fromAmazon = true; }
      // Otherwise Amazon has already counted money it will release before then.
      else { confirmed = said; fromAmazon = true; }
    }
    const amount = confirmed + estimated;
    if (amount > 0) {
      // Fees can exceed new releases; then part of the estimate only covers them.
      const est = Math.min(Math.max(estimated, 0), amount);
      out.push({ started, bank, amount, estimated: est, fromAmazon });
      carryConfirmed = carryEstimated = 0;
    } else {
      // Amazon does not pay out a negative balance. It is taken from the next payout.
      carryConfirmed = confirmed;
      carryEstimated = estimated;
    }
    from = started;
    started = addDays(started, cycle);
  }
  return out;
}

export const defaultSettings = (): CurrencySettings => ({ bankBalance: 0, bankDate: null, floor: 0, includeSales: true, salesChange: 0 });

export const noScenario = (): Scenario => ({ entries: [], delays: {}, salesChange: null });

export function forecast(
  currency: string, accounts: Account[], entries: Entry[], settings: CurrencySettings, today: Day,
  scenario: Scenario = noScenario(), horizon = HORIZON,
): Forecast {
  const end = addDays(today, horizon);
  const known = settings.bankDate && settings.bankDate <= today ? settings.bankDate : addDays(today, -1);
  const change = scenario.salesChange ?? settings.salesChange;
  const lines: Line[] = [];

  for (const a of accounts) {
    if (a.currency !== currency) continue;
    const lag = bankDays(a);
    for (const p of a.payouts) {
      if (p.amount <= 0 || !['STARTED', 'IN_TRANSIT', 'PAID'].includes(p.status)) continue;
      let day = p.paid ?? addBankDays(p.started, lag);
      if (!p.paid && day < today) day = today;
      if (day <= known && p.paid) continue; // already in the balance the seller typed
      lines.push({ day, kind: 'payout', label: `Amazon payout, ${a.marketplace}`, amount: p.amount, estimated: 0, accountId: a.id, started: p.started, note: p.paid ? 'Paid' : 'On its way to your bank' });
    }
    const daily = settings.includeSales ? Math.round(salesPerDay(a, today) * (1 + change / 100)) : 0;
    for (const p of futurePayouts(a, today, end, daily)) {
      lines.push({
        day: p.bank, kind: 'payout', label: `Amazon payout, ${a.marketplace}`, amount: p.amount, estimated: p.estimated, accountId: a.id, started: p.started,
        note: p.fromAmazon ? 'Scheduled by Amazon' : 'Estimated date',
      });
    }
  }

  const all = [...entries.map((e) => ({ e, whatIf: false })), ...scenario.entries.map((e) => ({ e, whatIf: true }))];
  for (const { e, whatIf } of all) {
    if (e.currency !== currency) continue;
    const days = occurrences(e, addDays(known, 1), end);
    const delay = scenario.delays[e.id] ?? 0;
    const next = delay ? days.findIndex((d) => d >= today) : -1;
    days.forEach((d, i) => {
      const day = i === next ? addDays(d, delay) : d;
      const at = day < today && d >= today ? today : day;
      if (at > end) return;
      lines.push({ day: at, kind: e.direction, label: e.name, amount: e.direction === 'out' ? -e.amount : e.amount, estimated: 0, entryId: e.id, whatIf: whatIf || i === next });
    });
  }
  // Money out first within a day, so the lowest point is never hidden by a payout landing the same day.
  lines.sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : x.amount - y.amount));

  let balance = settings.bankBalance;
  let confirmed = settings.bankBalance;
  let i = 0;
  for (; i < lines.length && lines[i]!.day < today; i++) { balance += lines[i]!.amount; confirmed += lines[i]!.amount; }
  const upcoming = lines.slice(i);
  const opening = balance;
  let lowest = { day: today, balance };
  let lowestConfirmed = { day: today, balance: confirmed };
  let belowFloor: Day | null = null;
  const days: Forecast['days'] = [];
  let n = 0;
  for (let day = today; day <= end; day = addDays(day, 1)) {
    for (; n < upcoming.length && upcoming[n]!.day === day; n++) {
      const l = upcoming[n]!;
      balance += l.amount;
      confirmed += l.amount - l.estimated;
      if (balance < lowest.balance) lowest = { day, balance };
      if (confirmed < lowestConfirmed.balance) lowestConfirmed = { day, balance: confirmed };
    }
    if (belowFloor === null && Math.min(balance, lowest.day === day ? lowest.balance : balance) < settings.floor) belowFloor = day;
    days.push({ day, balance, confirmed });
  }
  return { currency, start: today, end, opening, days, lines: upcoming, lowest, lowestConfirmed, belowFloor };
}

export const overdue = (a: Account, today: Day): Cents =>
  sum(a.releases.filter((r) => r.day !== null && diffDays(r.day, today) > OVERDUE_LIMIT).map((r) => r.amount));
/** Deferred money grouped by how soon Amazon releases it. */
export function releaseWindows(a: Account, today: Day) {
  const w = { late: 0, days3: 0, days7: 0, days14: 0, later: 0 };
  for (const r of a.releases) {
    if (r.day === null) continue;
    const n = diffDays(today, r.day);
    w[n < 0 ? 'late' : n <= 3 ? 'days3' : n <= 7 ? 'days7' : n <= 14 ? 'days14' : 'later'] += r.amount;
  }
  return w;
}
export const undated = (a: Account): Cents => sum(a.releases.filter((r) => r.day === null).map((r) => r.amount));

export function money(c: Cents, currency: string): string {
  return new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: 0 }).format(c / 100);
}

export function alerts(forecasts: Forecast[], accounts: Account[], settings: Record<string, CurrencySettings>, today: Day): Alert[] {
  const out: Alert[] = [];
  for (const f of forecasts) {
    const s = settings[f.currency];
    if (f.belowFloor && s?.bankDate) {
      out.push({
        key: `floor:${f.currency}`, level: f.lowest.balance < 0 ? 'critical' : 'warning',
        title: `${f.currency} balance drops below ${money(s.floor, f.currency)} on ${f.belowFloor}`,
        detail: `The lowest point is ${money(f.lowest.balance, f.currency)} on ${f.lowest.day}.`,
      });
    }
  }
  for (const a of accounts) {
    const held = money((a.available ?? 0) + a.deferred + a.reserve, a.currency);
    if (a.expected?.state === 'DISABLED') out.push({ key: `disabled:${a.id}`, level: 'critical', title: `Amazon has disabled payouts for ${a.marketplace}`, detail: `${held} is held there. The plan expects no payouts from this account.` });
    if (a.expected?.state === 'AT_RISK') out.push({ key: `risk:${a.id}`, level: 'warning', title: `The next ${a.marketplace} payout may fail`, detail: 'Amazon says the deposit method is not valid. Check it in Seller Central.' });
    const late = overdue(a, today);
    if (late > 0) out.push({ key: `overdue:${a.id}`, level: 'warning', title: `${money(late, a.currency)} in ${a.marketplace} is past its release date`, detail: `It should have been released more than ${OVERDUE_LIMIT} days ago, so the plan leaves it out.` });
  }
  return out;
}
