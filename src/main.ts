import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './app.ts';
import { dayOf } from './dates.ts';
import { demoSnapshot, seedDemo } from './demo.ts';
import { credentialsFromEnv } from './spapi.ts';
import { Store } from './store.ts';
import { sync } from './sync.ts';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const env = process.env;
const timeZone = env.TIME_ZONE || 'UTC';
try { dayOf(new Date(), timeZone); } catch { fail(`TIME_ZONE "${timeZone}" is not a known time zone. Use a name such as Europe/London.`); }

const creds = (() => { try { return env.DEMO === '1' ? null : credentialsFromEnv(env); } catch (e) { return fail((e as Error).message); } })();
const demo = !creds;
const password = env.APP_PASSWORD || null;
if (!demo && (password?.length ?? 0) < 10) fail('Set APP_PASSWORD to at least 10 characters. It protects your financial data.');

// The demo lives in memory, so it never mixes with real data and resets on restart.
const file = demo ? ':memory:' : resolve(env.DATA_DIR || 'data', 'planner.sqlite');
if (!demo) mkdirSync(dirname(file), { recursive: true });
const store = new Store(file);
if (demo) seedDemo(store, dayOf(new Date(), timeZone));

// The timer and the Sync button share one run, so Amazon is never read twice at once.
let current: Promise<void> | null = null;
const run = creds
  ? () => (current ??= sync({ store, creds, timeZone, webhook: env.ALERT_WEBHOOK_URL || null }).finally(() => { current = null; }))
  : undefined;
const port = Number(env.PORT || 8080);
const host = env.HOST || '127.0.0.1';
const server = createApp({ store, timeZone, password, webDir: resolve(import.meta.dirname, '../web/dist'), ...(run ? { sync: run } : {}) });
server.listen(port, host, () => console.log(`Payout Planner is running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}${demo ? ' with the demo store' : ''}`));

if (run) {
  const hours = Math.max(1, Number(env.SYNC_HOURS) || 6);
  const tick = async () => {
    const last = store.snapshot?.syncedAt;
    if (last && Date.now() - Date.parse(last) < hours * 3_600_000) return;
    try { await run(); console.log('Synced with Amazon.'); } catch (e) { console.error('Sync failed:', (e as Error).message); }
  };
  void tick();
  // Checks often, but only syncs when the data is old enough. A failed sync is tried again at the next check.
  setInterval(tick, 30 * 60_000);
} else {
  // Keep the invented dates in the future on a demo that runs for days.
  setInterval(() => { store.snapshot = demoSnapshot(dayOf(new Date(), timeZone)); }, 3_600_000);
}
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { server.close(); server.closeAllConnections(); store.close(); process.exit(0); });
