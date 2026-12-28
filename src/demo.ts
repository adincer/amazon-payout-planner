import { randomUUID } from 'node:crypto';
import { addBankDays, addDays, addMonths, type Day } from './dates.ts';
import type { Store } from './store.ts';
import type { Account, Entry, Snapshot } from './types.ts';

/** An invented seller. Nothing here comes from a real account. */
function account(o: { id: string; marketplace: string; currency: string; perDay: number; available: number; reserve: number; next: Day; cycle: number; lag: number; hold: number; state?: 'AT_RISK' }, today: Day): Account {
  // A fixed weekly rhythm with small variation, so every demo looks the same.
  const shape = [1.05, 0.92, 0.88, 0.95, 1.02, 1.2, 1.1];
  const net = (back: number) => Math.round(o.perDay * shape[back % 7]! * (1 + ((back * 37) % 11 - 5) / 60)) * 100 + ((back * 53) % 100);
  const releases = Array.from({ length: o.hold }, (_, i) => ({ day: addDays(today, i + 1), amount: net(o.hold - i), count: Math.round(o.perDay / 24) + (i % 5) }));
  return {
    id: `demo:${o.id}`, marketplace: o.marketplace, accountType: 'Standard orders', currency: o.currency,
    available: o.available * 100, deferred: releases.reduce((s, r) => s + r.amount, 0), reserve: o.reserve * 100,
    expected: { state: o.state ?? 'SCHEDULED', amount: o.available * 100, date: o.next },
    payouts: Array.from({ length: 6 }, (_, i) => {
      const started = addDays(o.next, -o.cycle * (i + 1));
      const paid = addBankDays(started, o.lag);
      return { id: `demo-${o.id}-${i}`, amount: Math.round(o.perDay * o.cycle * (1 + ((i * 7) % 5 - 2) / 40)) * 100, started, paid: paid <= today ? paid : null, status: paid <= today ? 'PAID' : 'IN_TRANSIT', onDemand: false };
    }),
    releases, dailyNet: Array.from({ length: 31 }, (_, i) => ({ day: addDays(today, i - 31), amount: net(31 - i) })), holdDays: o.hold,
  };
}

export const demoSnapshot = (today: Day, now = new Date()): Snapshot => ({
  syncedAt: now.toISOString(), demo: true,
  accounts: [
    account({ id: 'us', marketplace: 'US', currency: 'USD', perDay: 1240, available: 9180, reserve: 2100, next: addDays(today, 5), cycle: 14, lag: 3, hold: 11 }, today),
    account({ id: 'uk', marketplace: 'UK', currency: 'GBP', perDay: 410, available: 2960, reserve: 0, next: addDays(today, 3), cycle: 14, lag: 2, hold: 10 }, today),
    account({ id: 'de', marketplace: 'Germany', currency: 'EUR', perDay: 365, available: 1870, reserve: 340, next: addDays(today, 8), cycle: 14, lag: 2, hold: 12, state: 'AT_RISK' }, today),
    account({ id: 'fr', marketplace: 'France', currency: 'EUR', perDay: 190, available: 1240, reserve: 0, next: addDays(today, 4), cycle: 14, lag: 2, hold: 9 }, today),
  ],
});

export function seedDemo(store: Store, today: Day): void {
  store.snapshot = demoSnapshot(today);
  const month = addMonths(today.slice(0, 8) + '01', 1);
  const e = (name: string, amount: number, currency: string, date: Day, repeat: Entry['repeat'] = 'once', direction: Entry['direction'] = 'out'): Entry =>
    ({ id: randomUUID(), name, direction, amount: amount * 100, currency, date, repeat, until: null });
  store.saveEntries([
    e('Supplier deposit, spring stock', 14500, 'USD', addDays(today, 12)),
    e('Supplier balance and freight', 21800, 'USD', addDays(today, 41)),
    e('Summer stock order', 19500, 'USD', addDays(today, 70)),
    e('Amazon Ads card bill', 4600, 'USD', addDays(month, 4), 'monthly'),
    e('Payroll', 5200, 'USD', addDays(month, 27), 'monthly'),
    e('Prep centre', 780, 'USD', addDays(today, 4), 'weekly'),
    e('Loan repayment', 1950, 'USD', addDays(month, 14), 'monthly'),
    e('Own website payouts', 1100, 'USD', addDays(today, 6), 'weekly', 'in'),
    e('UK VAT return', 6900, 'GBP', addDays(today, 38), 'quarterly'),
    e('UK warehouse', 1450, 'GBP', month, 'monthly'),
    e('UK stock reorder', 7900, 'GBP', addDays(today, 19), 'monthly'),
  ]);
  const base = { bankDate: addDays(today, -1), includeSales: true, salesChange: 0 };
  store.saveSettings('USD', { ...base, bankBalance: 1_080_000, floor: 500_000 });
  store.saveSettings('GBP', { ...base, bankBalance: 580_000, floor: 200_000 });
  // Nothing is entered for EUR, so it shows the payout forecast a new user starts with.
  store.saveBankDays('demo:fr', 5);
}
