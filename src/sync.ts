import { dayOf } from './dates.ts';
import { plan } from './app.ts';
import { normalize } from './normalize.ts';
import { SpApi, type ClientOptions, type Credentials } from './spapi.ts';
import type { Store } from './store.ts';
import type { Alert } from './types.ts';

export interface SyncOptions { store: Store; creds: Credentials; timeZone: string; webhook: string | null; client?: ClientOptions; now?: () => Date }

/** Read every connection, then replace the stored copy in one go. If any read fails, the old copy stays. */
export async function sync(o: SyncOptions): Promise<void> {
  const now = o.now?.() ?? new Date();
  try {
    const accounts = [];
    for (const c of o.creds.connections) accounts.push(...normalize(c.id, await new SpApi(o.creds, c, o.client).read(now.getTime()), o.timeZone));
    o.store.snapshot = { syncedAt: now.toISOString(), demo: false, accounts };
    o.store.set('syncError', null);
  } catch (e) {
    o.store.set('syncError', { message: (e as Error).message, at: now.toISOString() });
    throw e;
  } finally {
    if (o.webhook) await notify(o.store, plan(o.store, dayOf(now, o.timeZone)).alerts, o.webhook, o.client?.fetch ?? fetch).catch((e) => console.error('Could not send alerts:', (e as Error).message));
  }
}

/** Send each alert once. It is sent again only if it clears and then comes back. */
export async function notify(store: Store, list: Alert[], webhook: string, send: typeof fetch): Promise<void> {
  const sent = new Set(store.get<string[]>('sentAlerts') ?? []);
  const fresh = list.filter((a) => !sent.has(a.key));
  if (fresh.length) {
    const text = fresh.map((a) => `${a.title}. ${a.detail}`).join('\n');
    // Slack and Mattermost read "text"; Discord reads "content".
    const res = await send(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text.slice(0, 1900) }), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`the webhook answered ${res.status}`);
  }
  store.set('sentAlerts', list.map((a) => a.key));
}
