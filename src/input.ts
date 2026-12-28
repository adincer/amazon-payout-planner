import { randomUUID } from 'node:crypto';
import { isDay } from './dates.ts';
import type { CurrencySettings, Entry, Repeat, Scenario } from './types.ts';

export class InputError extends Error {}
const REPEATS: Repeat[] = ['once', 'weekly', 'monthly', 'quarterly', 'yearly'];
const MAX = 1e13;

const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new InputError('Expected an object.');
  return v as Record<string, unknown>;
};
const int = (v: unknown, name: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new InputError(`${name} is not valid.`);
  return v;
};

export function parseCurrency(v: unknown): string {
  const c = String(v ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new InputError('Currency must be a three-letter code such as USD.');
  return c;
}

export function parseEntry(v: unknown, id: string = randomUUID()): Entry {
  const o = obj(v);
  const name = String(o.name ?? '').trim();
  if (!name || name.length > 120) throw new InputError('Name must be 1 to 120 characters.');
  if (o.direction !== 'in' && o.direction !== 'out') throw new InputError('Direction must be "in" or "out".');
  if (!isDay(o.date)) throw new InputError('Date must look like 2027-01-31.');
  const repeat = (o.repeat || 'once') as Repeat;
  if (!REPEATS.includes(repeat)) throw new InputError(`Repeat must be one of ${REPEATS.join(', ')}.`);
  const until = o.until || null;
  if (until !== null && !isDay(until)) throw new InputError('End date must look like 2027-01-31.');
  if (until && until < o.date) throw new InputError('End date is before the first date.');
  return { id, name, direction: o.direction, amount: int(o.amount, 'Amount', 1, MAX), currency: parseCurrency(o.currency), date: o.date, repeat, until };
}

export function parseSettings(v: unknown): CurrencySettings {
  const o = obj(v);
  if (o.bankDate !== null && !isDay(o.bankDate)) throw new InputError('Balance date must look like 2027-01-31.');
  return {
    bankBalance: int(o.bankBalance, 'Bank balance', -MAX, MAX), bankDate: o.bankDate, floor: int(o.floor, 'Lowest balance', -MAX, MAX),
    includeSales: o.includeSales === true, salesChange: int(o.salesChange, 'Sales change', -100, 500),
  };
}

/** null goes back to the time learned from past payouts. */
export function parseBankDays(v: unknown): { accountId: string; days: number | null } {
  const o = obj(v);
  return { accountId: String(o.accountId ?? ''), days: o.days === null ? null : int(o.days, 'Business days', 0, 30) };
}

export function parseScenario(v: unknown): Scenario {
  const o = obj(v ?? {});
  const entries = Array.isArray(o.entries) ? o.entries : [];
  if (entries.length > 50) throw new InputError('Too many what-if items.');
  const delays: Record<string, number> = {};
  for (const [k, n] of Object.entries(obj(o.delays ?? {}))) delays[k] = int(n, 'Delay', -365, 365);
  return {
    entries: entries.map((e, i) => parseEntry(e, `what-if-${i}`)), delays,
    salesChange: o.salesChange === null || o.salesChange === undefined ? null : int(o.salesChange, 'Sales change', -100, 500),
  };
}

/** RFC 4180 rows: quoted fields may hold commas, quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (quoted) throw new InputError('A quote is opened but never closed.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

/** Import costs from CSV. Every row must be valid, or nothing is imported. */
export function entriesFromCsv(text: string): Entry[] {
  const [head, ...rows] = parseCsv(text);
  if (!head || !rows.length) throw new InputError('The file has no rows.');
  const cols = head.map((h) => h.trim().toLowerCase());
  for (const need of ['name', 'amount', 'currency', 'date']) if (!cols.includes(need)) throw new InputError(`The first line must have a "${need}" column.`);
  if (rows.length > 2000) throw new InputError('Import at most 2,000 rows at a time.');
  return rows.map((r, i) => {
    const o = Object.fromEntries(cols.map((c, j) => [c, (r[j] ?? '').trim()]));
    // Only a point as the decimal mark. "1,234" would be ambiguous, so it is refused rather than guessed.
    if (!/^\d+(\.\d{1,2})?$/.test(o.amount ?? '')) throw new InputError(`Line ${i + 2}: write the amount like 1234.50, without a currency sign or thousands separator.`);
    try {
      return parseEntry({ ...o, amount: Math.round(Number(o.amount) * 100), direction: (o.direction || 'out').toLowerCase(), repeat: (o.repeat || 'once').toLowerCase() });
    } catch (e) {
      throw e instanceof InputError ? new InputError(`Line ${i + 2}: ${e.message}`) : e;
    }
  });
}
