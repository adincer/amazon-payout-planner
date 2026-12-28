import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addBankDays, addMonths, bankDaysBetween, isDay, nextBankDay } from '../src/dates.ts';
import { alerts, bankDays, defaultSettings, forecast, futurePayouts, noScenario, occurrences, payoutCycle, releaseWindows, salesPerDay } from '../src/engine.ts';
import type { Account, Entry } from '../src/types.ts';

const TODAY = '2027-03-01'; // a Monday
const acc = (o: Partial<Account> = {}): Account => ({
  id: 'a', marketplace: 'US', accountType: 'Standard orders', currency: 'USD', available: 0, deferred: 0, reserve: 0,
  expected: null, payouts: [], releases: [], dailyNet: [], holdDays: 0, ...o,
});
const entry = (o: Partial<Entry> = {}): Entry => ({ id: 'e', name: 'Rent', direction: 'out', amount: 100, currency: 'USD', date: TODAY, repeat: 'once', until: null, ...o });
const bank = (o = {}) => ({ ...defaultSettings(), bankBalance: 1000, bankDate: '2027-02-28', includeSales: false, ...o });
const sched = (amount: number | null, date: string) => ({ state: 'SCHEDULED' as const, amount, date });

test('calendar helpers', () => {
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2027-01-31', 2), '2027-03-31');
  assert.equal(nextBankDay('2027-03-06'), '2027-03-08');
  assert.equal(isDay('2027-02-30'), false);
  assert.equal(addBankDays('2027-03-04', 3), '2027-03-09'); // Thursday, over a weekend
  assert.equal(addBankDays('2027-03-06', 0), '2027-03-08');
  assert.equal(addBankDays('2027-03-06', 1), '2027-03-08');
  assert.equal(bankDaysBetween('2027-03-06', '2027-03-08'), 1);
  assert.equal(bankDaysBetween('2027-03-04', '2027-03-09'), 3);
  assert.equal(bankDaysBetween('2027-03-04', '2027-03-04'), 0);
});

test('a monthly cost on the 31st keeps its day and stops at its end date', () => {
  assert.deepEqual(occurrences(entry({ date: '2027-01-31', repeat: 'monthly', until: '2027-04-30' }), '2027-02-01', '2027-12-31'), ['2027-02-28', '2027-03-31', '2027-04-30']);
});

test('payout timing is learned from history, without on-demand payouts', () => {
  const p = (started: string, paid: string, onDemand = false) => ({ id: started, amount: 1, started, paid, status: 'PAID', onDemand });
  const a = acc({ payouts: [p('2027-02-22', '2027-02-24'), p('2027-02-18', '2027-02-20', true), p('2027-02-08', '2027-02-10'), p('2027-01-25', '2027-01-27')] });
  assert.equal(payoutCycle(a), 14);
  assert.equal(bankDays(a), 2);
  assert.equal(futurePayouts(acc({ ...a, available: 500 }), TODAY, '2027-05-01', 0)[0]!.started, '2027-03-08');
});

test("the seller's own transfer time wins over the learned one, for that account only", () => {
  const p = (started: string, paid: string) => ({ id: started, amount: 1, started, paid, status: 'PAID', onDemand: false });
  const a = acc({ available: 500, expected: sched(500, '2027-03-04'), payouts: [p('2027-02-18', '2027-02-22'), p('2027-02-04', '2027-02-08')] });
  assert.equal(futurePayouts(a, TODAY, '2027-05-01', 0)[0]!.bank, '2027-03-08');
  const slow = { ...a, id: 'b', bankDays: 5 };
  assert.equal(futurePayouts(slow, TODAY, '2027-05-01', 0)[0]!.bank, '2027-03-11');
  assert.deepEqual(forecast('USD', [a, slow], [], bank(), TODAY).lines.map((l) => [l.accountId, l.started, l.day]), [['a', '2027-03-04', '2027-03-08'], ['b', '2027-03-04', '2027-03-11']]);
});

test('releases are grouped by how soon they come', () => {
  const r = (day: string | null) => ({ day, amount: 1, count: 1 });
  const days = ['2027-02-27', TODAY, '2027-03-04', '2027-03-05', '2027-03-08', '2027-03-15', '2027-03-16', null];
  assert.deepEqual(releaseWindows(acc({ releases: days.map(r) }), TODAY), { late: 1, days3: 2, days7: 2, days14: 1, later: 1 });
});

test('each release goes to the payout that follows it, then waits for the bank', () => {
  const a = acc({ available: 500, expected: sched(500, '2027-03-05'), releases: [
    { day: '2027-03-03', amount: 100, count: 1 }, { day: '2027-03-05', amount: 200, count: 1 }, { day: '2027-03-25', amount: 400, count: 1 } ] });
  const p = futurePayouts(a, TODAY, '2027-05-30', 0);
  assert.deepEqual(p.map((x) => [x.started, x.bank, x.amount]), [
    ['2027-03-05', '2027-03-10', 600], ['2027-03-19', '2027-03-24', 200], ['2027-04-02', '2027-04-07', 400]]);
});

test('releases are not counted twice when Amazon already includes them', () => {
  const a = acc({ available: 500, expected: sched(600, '2027-03-05'), releases: [{ day: '2027-03-03', amount: 100, count: 1 }] });
  assert.equal(futurePayouts(a, TODAY, '2027-05-30', 0)[0]!.amount, 600);
});

test('a negative balance is taken from the next payout', () => {
  const a = acc({ available: -300, expected: { state: 'NO_PAYOUT_EXPECTED', amount: null, date: '2027-03-05' }, releases: [{ day: '2027-03-10', amount: 1000, count: 1 }] });
  assert.deepEqual(futurePayouts(a, TODAY, '2027-05-30', 0).map((x) => x.amount), [700]);
});

test('disabled payouts bring in nothing and raise an alert', () => {
  const a = acc({ available: 9000, expected: { state: 'DISABLED', amount: null, date: null } });
  assert.deepEqual(futurePayouts(a, TODAY, '2027-05-30', 100), []);
  assert.equal(alerts([], [a], {}, TODAY)[0]!.level, 'critical');
});

test('expected sales wait for the holding period and stay separate from confirmed money', () => {
  const a = acc({ available: 500, expected: sched(500, '2027-03-05'), holdDays: 10 });
  const p = futurePayouts(a, TODAY, '2027-05-01', 50);
  // By 19 March only sales made on 1 to 8 March have been held for ten days.
  assert.deepEqual(p.slice(0, 3).map((x) => [x.amount, x.estimated]), [[500, 0], [400, 400], [700, 700]]);
});

test('money far past its release date is left out and reported', () => {
  const a = acc({ available: 0, releases: [{ day: '2027-02-01', amount: 900, count: 1 }, { day: '2027-02-27', amount: 100, count: 1 }, { day: null, amount: 50, count: 1 }] });
  assert.deepEqual(futurePayouts(a, TODAY, '2027-05-30', 0).map((x) => x.amount), [100]);
  assert.match(alerts([], [a], {}, TODAY)[0]!.title, /past its release date/);
});

test('sales rate ignores the last two days', () => {
  const a = acc({ dailyNet: [{ day: '2027-02-28', amount: 99999 }, { day: '2027-02-20', amount: 2800 }, { day: '2027-01-01', amount: 99999 }] });
  assert.equal(salesPerDay(a, TODAY), 100);
});

test('the balance starts from the day it was typed and skips what it already includes', () => {
  const pay = (id: string, paid: string) => ({ id, amount: 50, started: '2027-02-20', paid, status: 'PAID', onDemand: true });
  const a = acc({ expected: { state: 'DISABLED', amount: null, date: null }, payouts: [pay('x', '2027-02-24'), pay('y', '2027-02-26')] });
  const f = forecast('USD', [a], [entry({ date: '2027-02-25' }), entry({ id: 'f', date: '2027-02-27', amount: 30 })], bank({ bankDate: '2027-02-25' }), TODAY);
  assert.equal(f.opening, 1000 + 50 - 30);
});

test('a payout on its way arrives today at the earliest', () => {
  const a = acc({ expected: { state: 'DISABLED', amount: null, date: null }, payouts: [{ id: 'x', amount: 70, started: '2027-02-20', paid: null, status: 'IN_TRANSIT', onDemand: false }] });
  const f = forecast('USD', [a], [], bank(), TODAY);
  assert.deepEqual([f.opening, f.days[0]!.balance], [1000, 1070]);
});

test('the lowest point counts costs before income on the same day', () => {
  const f = forecast('USD', [], [entry({ date: '2027-03-10', amount: 900 }), entry({ id: 'i', direction: 'in', date: '2027-03-10', amount: 800 })], bank({ floor: 200 }), TODAY);
  assert.deepEqual(f.lowest, { day: '2027-03-10', balance: 100 });
  assert.equal(f.belowFloor, '2027-03-10');
  assert.equal(f.days.at(-1)!.balance, 900);
  assert.equal(f.days.length, 91);
});

test('what-if adds costs, delays only the next occurrence, and leaves the plan alone', () => {
  const rent = entry({ date: '2027-03-10', repeat: 'monthly' });
  const s = { ...noScenario(), entries: [entry({ id: 'w', name: 'Stock', amount: 500, date: '2027-03-20' })], delays: { e: 5 } };
  const f = forecast('USD', [], [rent], bank(), TODAY, s);
  assert.deepEqual(f.lines.map((l) => [l.day, l.amount]), [['2027-03-15', -100], ['2027-03-20', -500], ['2027-04-10', -100], ['2027-05-10', -100]]);
  assert.equal(forecast('USD', [], [rent], bank(), TODAY).lines[0]!.day, '2027-03-10');
});

test('currencies never mix', () => {
  const f = forecast('USD', [acc({ currency: 'EUR', available: 500, expected: sched(500, '2027-03-05') })], [entry({ currency: 'GBP' })], bank(), TODAY);
  assert.deepEqual(f.lines, []);
});
