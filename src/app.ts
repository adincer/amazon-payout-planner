import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize as cleanPath, sep } from 'node:path';
import { addDays, dayOf, type Day } from './dates.ts';
import { alerts, bankDays, defaultSettings, forecast, overdue, payoutCycle, releaseWindows, salesPerDay, undated } from './engine.ts';
import { InputError, entriesFromCsv, parseBankDays, parseCurrency, parseEntry, parseScenario, parseSettings } from './input.ts';
import type { Store } from './store.ts';
import type { Alert, Forecast, Scenario } from './types.ts';

export interface AppOptions {
  store: Store;
  timeZone: string;
  password: string | null;
  webDir: string;
  /** Fetch fresh data from Amazon. Absent in demo mode. */
  sync?: () => Promise<void>;
  now?: () => Date;
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const SESSION_DAYS = 30;
const MAX_BODY = 1_000_000;

/** Everything one screen needs. */
export function plan(store: Store, today: Day, scenario?: Scenario) {
  const snapshot = store.snapshot;
  const own = store.bankDays();
  const accounts = (snapshot?.accounts ?? []).map((a) => (a.id in own ? { ...a, bankDays: own[a.id]! } : a));
  const entries = store.entries();
  const saved = store.settings();
  const currencies = [...new Set([...accounts.map((a) => a.currency), ...entries.map((e) => e.currency), ...Object.keys(saved)])].sort();
  const settings = Object.fromEntries(currencies.map((c) => [c, saved[c] ?? defaultSettings()]));
  const run = (s?: Scenario): Forecast[] => currencies.map((c) => forecast(c, accounts, entries, settings[c]!, today, s));
  const forecasts = run();
  const list: Alert[] = alerts(forecasts, accounts, settings, today);
  const syncError = store.get<{ message: string; at: string }>('syncError');
  if (syncError) list.unshift({ key: 'sync', level: 'critical', title: 'The last Amazon sync failed', detail: syncError.message });
  return {
    today, demo: snapshot?.demo ?? false, syncedAt: snapshot?.syncedAt ?? null, currencies, settings, entries, forecasts, alerts: list,
    whatIf: scenario ? run(scenario) : null,
    accounts: accounts.map((a) => ({
      id: a.id, marketplace: a.marketplace, accountType: a.accountType, currency: a.currency, available: a.available, deferred: a.deferred, reserve: a.reserve,
      expected: a.expected, cycle: payoutCycle(a), bankDays: bankDays(a), bankDaysSet: a.bankDays !== undefined, holdDays: a.holdDays, salesPerDay: salesPerDay(a, today), overdue: overdue(a, today), undated: undated(a), releases: releaseWindows(a, today),
      recentPayouts: a.payouts.filter((p) => p.started >= addDays(today, -30)),
    })),
  };
}
export type Plan = ReturnType<typeof plan>;

const digest = (s: string) => createHash('sha256').update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function createApp(opt: AppOptions): Server {
  const { store, password } = opt;
  const now = opt.now ?? (() => new Date());
  const today = () => dayOf(now(), opt.timeZone);
  // Changing the password changes the key, which signs out every old session.
  const key = createHmac('sha256', store.secret()).update(password ?? '').digest();
  const sign = (exp: string) => createHmac('sha256', key).update(exp).digest('hex');
  const failures = new Map<string, number[]>();

  const signedIn = (req: IncomingMessage): boolean => {
    if (password === null) return true;
    const m = /(?:^|;\s*)session=(\d+)\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie ?? '');
    return !!m && Number(m[1]) > now().getTime() && same(m[2]!, sign(m[1]!));
  };
  const cookie = (req: IncomingMessage, value: string, maxAge: number) =>
    `session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };
  async function body(req: IncomingMessage): Promise<any> {
    // A cross-site form cannot send this type without the browser asking first, which this server never allows.
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new InputError('Send JSON.');
    const parts: Buffer[] = [];
    let size = 0;
    for await (const c of req as AsyncIterable<Buffer>) {
      if ((size += c.length) > MAX_BODY) throw new InputError('That is too large.');
      parts.push(c);
    }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new InputError('That is not valid JSON.'); }
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const route = `${req.method} ${path}`;
    if (route === 'GET /api/health') return json(res, 200, { ok: true });
    if (route === 'GET /api/session') return json(res, 200, { signedIn: signedIn(req), needsPassword: password !== null });
    if (route === 'POST /api/login') {
      const from = req.socket.remoteAddress ?? '';
      const recent = (failures.get(from) ?? []).filter((t) => t > now().getTime() - 15 * 60_000);
      if (recent.length >= 10) return json(res, 429, { error: 'Too many wrong passwords. Wait 15 minutes.' });
      const given = (await body(req))?.password;
      if (password === null || typeof given !== 'string' || !same(given, password)) {
        failures.set(from, [...recent, now().getTime()]);
        return json(res, 401, { error: 'That password is not right.' });
      }
      failures.delete(from);
      const exp = String(now().getTime() + SESSION_DAYS * 86_400_000);
      res.setHeader('set-cookie', cookie(req, `${exp}.${sign(exp)}`, SESSION_DAYS * 86_400));
      return json(res, 200, { ok: true });
    }
    if (!signedIn(req)) return json(res, 401, { error: 'Sign in first.' });
    if (route === 'POST /api/logout') { res.setHeader('set-cookie', cookie(req, '', 0)); return json(res, 200, { ok: true }); }
    if (route === 'GET /api/plan') return json(res, 200, plan(store, today()));
    if (route === 'POST /api/what-if') return json(res, 200, plan(store, today(), parseScenario(await body(req))));
    if (route === 'POST /api/entries') { const e = parseEntry(await body(req)); store.saveEntries([e]); return json(res, 201, e); }
    if (route === 'POST /api/entries/import') {
      const list = entriesFromCsv(String((await body(req))?.csv ?? ''));
      store.saveEntries(list);
      return json(res, 201, { imported: list.length });
    }
    if (route === 'POST /api/sync') {
      if (!opt.sync) return json(res, 409, { error: 'This is the demo store. Connect Amazon to sync.' });
      await opt.sync();
      return json(res, 200, { ok: true });
    }
    if (route === 'PUT /api/bank-days') {
      const { accountId, days } = parseBankDays(await body(req));
      if (!store.snapshot?.accounts.some((a) => a.id === accountId)) return json(res, 404, { error: 'That account no longer exists.' });
      store.saveBankDays(accountId, days);
      return json(res, 200, { ok: true });
    }
    const m = /^\/api\/(entries|settings)\/([\w-]+)$/.exec(path);
    if (m?.[1] === 'entries') {
      const id = m[2]!;
      if (req.method === 'PUT') {
        const e = parseEntry(await body(req), id);
        if (!store.hasEntry(id)) return json(res, 404, { error: 'That item no longer exists.' });
        store.saveEntries([e]);
        return json(res, 200, e);
      }
      if (req.method === 'DELETE') return store.deleteEntry(id) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'That item no longer exists.' });
    }
    if (m?.[1] === 'settings' && req.method === 'PUT') {
      const s = parseSettings(await body(req));
      if (s.bankDate && s.bankDate > today()) throw new InputError('The balance date cannot be in the future.');
      store.saveSettings(parseCurrency(m[2]), s);
      return json(res, 200, s);
    }
    return json(res, 404, { error: 'Not found.' });
  }

  async function page(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Not allowed.' });
    const file = cleanPath(join(opt.webDir, path === '/' ? 'index.html' : path));
    if (!file.startsWith(opt.webDir + sep)) return json(res, 404, { error: 'Not found.' });
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch { json(res, 404, { error: path === '/' ? 'The web app is not built. Run "npm run build".' : 'Not found.' }); }
  }

  return createServer(async (req, res) => {
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      await (path.startsWith('/api/') ? api(req, res, path) : page(req, res, path));
    } catch (e) {
      if (res.headersSent) return void res.end();
      if (e instanceof InputError) return json(res, 400, { error: e.message });
      if (e instanceof URIError || (e as { code?: string }).code === 'ERR_INVALID_URL') return json(res, 400, { error: 'Bad address.' });
      const known = e instanceof Error && e.constructor.name === 'SpApiError';
      if (!known) console.error(e);
      json(res, known ? 502 : 500, { error: known ? (e as Error).message : 'Something went wrong. See the server log.' });
    }
  });
}
