import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { entriesFromCsv } from '../src/input.ts';
import { Store } from '../src/store.ts';

async function start(t: TestContext, password: string | null) {
  const webDir = mkdtempSync(join(tmpdir(), 'pp-'));
  writeFileSync(join(webDir, 'index.html'), '<p>hi</p>');
  const store = new Store(':memory:');
  seedDemo(store, '2027-03-01');
  const app = createApp({ store, timeZone: 'UTC', password, webDir, now: () => new Date('2027-03-01T10:00:00Z') });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => { app.close(); app.closeAllConnections(); store.close(); });
  const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
  };
  return { base, call };
}

const rent = { name: 'Rent', direction: 'out', amount: 5000, currency: 'usd', date: '2027-03-10', repeat: 'monthly', until: null };

test('everything but the login needs a session', async (t) => {
  const { call } = await start(t, 'correct horse battery');
  assert.equal((await call('GET', '/api/plan')).status, 401);
  assert.equal((await call('POST', '/api/entries', rent)).status, 401);
  assert.equal((await call('GET', '/api/plan', undefined, { cookie: `session=9999999999999.${'0'.repeat(64)}` })).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'nope' })).status, 401);
  const ok = await call('POST', '/api/login', { password: 'correct horse battery' }, { 'x-forwarded-proto': 'https' });
  const set = ok.headers.get('set-cookie')!;
  assert.match(set, /HttpOnly; SameSite=Strict/);
  assert.match(set, /Secure/);
  const cookie = set.split(';')[0]!;
  assert.equal((await call('GET', '/api/plan', undefined, { cookie })).status, 200);
  for (let i = 0; i < 10; i++) await call('POST', '/api/login', { password: 'x' });
  assert.equal((await call('POST', '/api/login', { password: 'correct horse battery' })).status, 429);
});

test('costs can be added, changed, tried in a what-if, and removed', async (t) => {
  const { call } = await start(t, null);
  const made = await call('POST', '/api/entries', rent);
  assert.equal(made.status, 201);
  assert.equal(made.body.currency, 'USD');
  const before = (await call('GET', '/api/plan')).body;
  assert.ok(before.forecasts.every((f: any) => f.days.length === 91));
  const tried = (await call('POST', '/api/what-if', { entries: [{ ...rent, name: 'Big order', amount: 900000, repeat: 'once' }], delays: {}, salesChange: -20 })).body;
  const usd = (l: any[]) => l.find((f) => f.currency === 'USD');
  assert.ok(usd(tried.whatIf).lowest.balance < usd(tried.forecasts).lowest.balance);
  assert.deepEqual((await call('GET', '/api/plan')).body.entries, before.entries, 'a what-if saves nothing');
  assert.equal((await call('PUT', `/api/entries/${made.body.id}`, { ...rent, amount: 6000 })).body.amount, 6000);
  assert.equal((await call('DELETE', `/api/entries/${made.body.id}`)).status, 200);
  assert.equal((await call('PUT', `/api/entries/${made.body.id}`, rent)).status, 404);
});

test('without a bank balance the plan still forecasts payouts, and transfer days are set per account', async (t) => {
  const { call } = await start(t, null);
  const eur = async () => { const p = (await call('GET', '/api/plan')).body; return { p, f: p.forecasts.find((f: any) => f.currency === 'EUR') }; };
  const { p, f } = await eur();
  assert.equal(p.settings.EUR.bankDate, null);
  assert.ok(f.lines.length > 5 && f.lines.every((l: any) => l.kind === 'payout'));
  assert.ok(!p.alerts.some((a: any) => a.key === 'floor:EUR'), 'no balance, so no balance alert');
  const first = (x: any) => x.lines.find((l: any) => l.accountId === 'demo:de' && l.note === 'Scheduled by Amazon').day;
  assert.equal((await call('PUT', '/api/bank-days', { accountId: 'demo:de', days: 10 })).status, 200);
  const later = await eur();
  assert.ok(first(later.f) > first(f));
  assert.equal(later.p.accounts.find((a: any) => a.id === 'demo:fr').bankDays, 5, 'other accounts keep their own');
  await call('PUT', '/api/bank-days', { accountId: 'demo:de', days: null });
  assert.equal(first((await eur()).f), first(f));
  assert.equal((await call('PUT', '/api/bank-days', { accountId: 'demo:de', days: 2.5 })).status, 400);
  assert.equal((await call('PUT', '/api/bank-days', { accountId: 'nope', days: 2 })).status, 404);
});

test('bad input is refused with a reason', async (t) => {
  const { base, call } = await start(t, null);
  for (const bad of [{ ...rent, amount: 1.5 }, { ...rent, amount: 0 }, { ...rent, date: '2027-02-30' }, { ...rent, currency: 'dollars' }, { ...rent, until: '2027-01-01' }, [], null])
    assert.equal((await call('POST', '/api/entries', bad)).status, 400);
  const s = { bankBalance: 1, bankDate: '2027-03-02', floor: 0, includeSales: true, salesChange: 0 };
  assert.match((await call('PUT', '/api/settings/USD', s)).body.error, /future/);
  assert.equal((await call('PUT', '/api/settings/USD', { ...s, bankDate: '2027-03-01' })).status, 200);
  const form = await fetch(base + '/api/entries', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(rent) });
  assert.equal(form.status, 400);
  assert.equal((await call('POST', '/api/sync', {})).status, 409);
});

test('static files stay inside the web folder', async (t) => {
  const { base } = await start(t, null);
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/..%2f..%2fetc%2fpasswd')).status, 404);
  assert.equal((await fetch(base + '/%')).status, 400);
});

test('CSV import reads quotes and refuses the whole file on one bad line', () => {
  const list = entriesFromCsv('\uFEFFName,Amount,Currency,Date,Repeat\r\n"Freight, ""air""",1234.5,eur,2027-04-01,\r\nRent,900,EUR,2027-04-02,monthly\r\n');
  assert.deepEqual(list.map((e) => [e.name, e.amount, e.currency, e.repeat, e.direction]), [['Freight, "air"', 123450, 'EUR', 'once', 'out'], ['Rent', 90000, 'EUR', 'monthly', 'out']]);
  assert.throws(() => entriesFromCsv('name,amount,currency,date\nA,1,EUR,2027-04-01\nB,"1,234",EUR,2027-04-01'), /Line 3/);
  assert.throws(() => entriesFromCsv('name,amount\nA,1'), /currency/);
});
