import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { CurrencySettings, Entry, Snapshot } from './types.ts';

/** One SQLite file. Amazon credentials are never written to it. */
export class Store {
  #db: DatabaseSync;
  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS settings (currency TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
  }
  get<T>(key: string): T | null {
    const r = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : null;
  }
  set(key: string, value: unknown): void {
    this.#db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }
  get snapshot(): Snapshot | null { return this.get<Snapshot>('snapshot'); }
  set snapshot(s: Snapshot) { this.set('snapshot', s); }

  /** Signs login cookies. Created once and kept, so a restart does not sign everyone out. */
  secret(): Buffer {
    let hex = this.get<string>('secret');
    if (!hex) { hex = randomBytes(32).toString('hex'); this.set('secret', hex); }
    return Buffer.from(hex, 'hex');
  }

  entries(): Entry[] {
    return (this.#db.prepare('SELECT value FROM entries').all() as { value: string }[]).map((r) => JSON.parse(r.value) as Entry).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  }
  hasEntry(id: string): boolean { return !!this.#db.prepare('SELECT 1 FROM entries WHERE id = ?').get(id); }
  saveEntries(list: Entry[]): void {
    const q = this.#db.prepare('INSERT INTO entries VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value');
    this.#db.exec('BEGIN');
    try { for (const e of list) q.run(e.id, JSON.stringify(e)); this.#db.exec('COMMIT'); } catch (e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  deleteEntry(id: string): boolean { return this.#db.prepare('DELETE FROM entries WHERE id = ?').run(id).changes > 0; }

  settings(): Record<string, CurrencySettings> {
    return Object.fromEntries((this.#db.prepare('SELECT * FROM settings').all() as { currency: string; value: string }[]).map((r) => [r.currency, JSON.parse(r.value) as CurrencySettings]));
  }
  saveSettings(currency: string, s: CurrencySettings): void {
    this.#db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (currency) DO UPDATE SET value = excluded.value').run(currency, JSON.stringify(s));
  }
  /** Business days to the bank, by account ID. Kept apart from the snapshot so a sync never clears it. */
  bankDays(): Record<string, number> { return this.get('bankDays') ?? {}; }
  saveBankDays(accountId: string, days: number | null): void {
    const { [accountId]: _, ...rest } = this.bankDays();
    this.set('bankDays', days === null ? rest : { ...rest, [accountId]: days });
  }
  close(): void { this.#db.close(); }
}
