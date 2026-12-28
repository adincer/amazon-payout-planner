import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { normalize } from '../src/normalize.ts';
import { SpApi, credentialsFromEnv, type RawData } from '../src/spapi.ts';
import { Store } from '../src/store.ts';
import { notify, sync } from '../src/sync.ts';

const US = 'ATVPDKIKX0DER';
const usd = (currencyAmount: number) => ({ currencyCode: 'USD', currencyAmount });
const partner = (accountType: string) => ({ partnerId: 'A1', accountType, marketplaceId: US });
const tx = (id: string, status: string, amount: number, o: object = {}) => ({
  sellingPartnerMetadata: { sellingPartnerId: 'A1', accountType: 'Standard Orders', marketplaceId: US }, transactionId: id, transactionType: 'Shipment',
  transactionStatus: status, postedDate: '2027-02-20T12:00:00Z', totalAmount: usd(amount), ...o,
});
const held = (d: string) => ({ contexts: [{ contextType: 'DeferredContext', deferralReason: 'DD7', maturityDate: d }] });

// Shapes follow the examples in Amazon's published models.
const raw: RawData = {
  balances: [{ partnerMetadata: partner('Standard Orders'), balanceType: 'TOTAL', amount: usd(15000), balances: [
    { balanceType: 'AVAILABLE', amount: usd(8000.1) },
    { balanceType: 'RESERVED', amount: usd(7000), balances: [{ balanceType: 'DEFERRED', amount: usd(9000) }, { balanceType: 'ACCOUNT_LEVEL_RESERVE', amount: usd(-2000) }] }] }],
  expected: [{ partnerMetadata: partner('STANDARD_ORDERS'), amount: usd(2547.89), status: 'SCHEDULED', scheduledDate: '2027-03-05T14:00:00Z' }],
  payouts: [{ id: '1', partnerMetadata: partner('STANDARD_ORDERS'), currentStatus: 'PAID', type: 'SCHEDULED', amount: usd(1250.75), creationDate: '2027-02-19T00:00:00Z',
    statusHistory: [{ status: 'STARTED', lastUpdatedDate: '2027-02-19T00:00:00Z' }, { status: 'PAID', lastUpdatedDate: '2027-02-21T12:00:00Z' }] }],
  transactions: [
    tx('d1', 'DEFERRED', 10, held('2027-03-02T00:00:00Z')), tx('d2', 'DEFERRED', 5.5, held('2027-03-02T09:00:00Z')),
    tx('d3', 'DEFERRED_RELEASED', 20, held('2027-02-27T00:00:00Z')),
    tx('r3', 'RELEASED', 20, { relatedIdentifiers: [{ relatedIdentifierName: 'DEFERRED_TRANSACTION_ID', relatedIdentifierValue: 'd3' }] }),
    tx('f', 'RELEASED', -3, { transactionType: 'ServiceFee' }),
    tx('t', 'RELEASED', -1250.75, { transactionType: 'Transfer' }),
    tx('v', 'RELEASED', 800, { transactionType: 'Adjustment', description: 'Previous Reserve Amount Balance' }),
  ],
};

test('four Amazon answers become one account', () => {
  const list = normalize('NA', raw, 'UTC');
  assert.equal(list.length, 1);
  const a = list[0]!;
  assert.deepEqual([a.marketplace, a.accountType, a.available, a.deferred, a.reserve], ['US', 'Standard orders', 800010, 900000, -200000]);
  assert.deepEqual(a.expected, { state: 'SCHEDULED', amount: 254789, date: '2027-03-05' });
  assert.deepEqual(a.payouts, [{ id: '1', amount: 125075, started: '2027-02-19', paid: '2027-02-21', status: 'PAID', onDemand: false }]);
  assert.deepEqual(a.releases, [{ day: '2027-03-02', amount: 1550, count: 2 }]);
  // The release of d3, the transfer and the reserve movement are not new sales.
  assert.deepEqual(a.dailyNet, [{ day: '2027-02-20', amount: 1000 + 550 + 2000 - 300 }]);
  assert.equal(a.holdDays, 10);
});

test('balances sent as separate rows are read too', () => {
  const m = partner('Standard Orders');
  const [a] = normalize('NA', { ...raw, transactions: [], balances: [{ partnerMetadata: m, balanceType: 'AVAILABLE', amount: usd(7) }, { partnerMetadata: m, balanceType: 'DEFERRED', amount: usd(9) }] }, 'UTC');
  assert.deepEqual([a!.available, a!.deferred], [700, 900]);
});

test('a disabled payout without a currency still reaches its account', () => {
  const [a] = normalize('NA', { ...raw, expected: [{ partnerMetadata: partner('STANDARD_ORDERS'), status: 'DISABLED' }] }, 'UTC');
  assert.equal(a!.expected!.state, 'DISABLED');
});

test('days follow the chosen time zone', () => {
  const [a] = normalize('NA', { ...raw, transactions: [tx('d', 'DEFERRED', 1, held('2027-03-02T03:00:00Z'))] }, 'America/Los_Angeles');
  assert.equal(a!.releases[0]!.day, '2027-03-01');
});

test('credentials are all or nothing', () => {
  assert.equal(credentialsFromEnv({}), null);
  assert.throws(() => credentialsFromEnv({ SPAPI_CLIENT_ID: 'x' }));
  const c = credentialsFromEnv({ SPAPI_CLIENT_ID: 'x', SPAPI_CLIENT_SECRET: 'y', SPAPI_REFRESH_TOKEN_EU: 'Atzr|1, Atzr|2' });
  assert.deepEqual(c!.connections.map((x) => x.id), ['EU', 'EU2']);
});

test('sync over HTTP: signs in, follows pages, retries when throttled, keeps old data on failure', async (t) => {
  const seen: string[] = [];
  let broken = false;
  let throttled = false;
  const server = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    seen.push(req.method + ' ' + u.pathname + u.search);
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (u.pathname === '/token') return send(200, { access_token: 'tok', expires_in: 3600 });
    if (req.headers['x-amz-access-token'] !== 'tok') return send(403, {});
    if (broken) return send(403, { errors: [{ code: 'Unauthorized', message: 'Access denied.' }] });
    if (u.pathname.endsWith('/balances')) {
      if (!throttled) { throttled = true; return send(429, {}); }
      return send(200, { balances: raw.balances });
    }
    if (u.pathname.endsWith('/expected')) return send(200, { expectedPayouts: raw.expected });
    if (u.pathname.endsWith('/payouts')) return send(200, { payouts: raw.payouts });
    if (u.searchParams.has('nextToken')) return send(200, { payload: { transactions: raw.transactions.slice(3) } });
    return send(200, { payload: { transactions: raw.transactions.slice(0, 3), nextToken: 'n1' } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const host = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const store = new Store(':memory:');
  t.after(() => { server.close(); store.close(); });
  const o = {
    store, timeZone: 'UTC', webhook: null, now: () => new Date('2027-03-01T10:00:00Z'), client: { host, tokenUrl: host + '/token', wait: async () => {} },
    creds: { clientId: 'c', clientSecret: 's', connections: [{ id: 'NA', region: 'NA' as const, refreshToken: 'r' }] },
  };
  await sync(o);
  const saved = store.snapshot!;
  // Pages of the sales read and the held read overlap. Nothing is counted twice.
  assert.equal(saved.accounts[0]!.releases[0]!.amount, 1550);
  assert.ok(seen.some((s) => s.includes('transactionStatus=DEFERRED') && s.includes('nextToken=n1')), 'later pages repeat the filters');
  assert.ok(seen.every((s) => s.startsWith('GET ') || s === 'POST /token'), 'never writes to Amazon');
  broken = true;
  await assert.rejects(sync(o), /Finance and Accounting/);
  assert.deepEqual(store.snapshot, saved);
  assert.match(store.get<{ message: string }>('syncError')!.message, /403/);
  await assert.rejects(new SpApi(o.creds, o.creds.connections[0]!, { ...o.client, tokenUrl: host + '/nope' }).listBalances(), /sign-in failed/);
});

test('an alert is sent once, and again only after it clears', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sent: string[] = [];
  let ok = true;
  const send = (async (_: unknown, i: RequestInit) => { sent.push(JSON.parse(String(i.body)).text); return new Response(null, { status: ok ? 200 : 500 }); }) as typeof fetch;
  const a = { key: 'k', level: 'warning' as const, title: 'T', detail: 'D' };
  ok = false;
  await assert.rejects(notify(store, [a], 'http://x', send));
  ok = true;
  await notify(store, [a], 'http://x', send);
  await notify(store, [a], 'http://x', send);
  assert.equal(sent.length, 2, 'a failed send is tried again, a good one is not');
  await notify(store, [], 'http://x', send);
  await notify(store, [a], 'http://x', send);
  assert.equal(sent.length, 3);
});
