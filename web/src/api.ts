import type { Plan } from '../../src/app.ts';
import type { CurrencySettings, Entry, Scenario } from '../../src/types.ts';
export type { Plan, CurrencySettings, Entry, Scenario };
export type { Forecast, Line, Repeat } from '../../src/types.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch { throw new ApiError(0, 'The server cannot be reached. Check that it is running.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `The server answered ${res.status}.`);
  return data as T;
}

export const money = (cents: number, currency: string, digits = 0) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(cents / 100);
export const date = (d: string, long = false) =>
  new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', ...(long ? { weekday: 'short' } : {}) }).format(new Date(d + 'T00:00:00Z'));
/** "1234.5" to 123450. null when it is not a plain amount. */
export const toCents = (s: string): number | null => (/^-?\d+(\.\d{1,2})?$/.test(s.trim()) ? Math.round(Number(s) * 100) : null);
