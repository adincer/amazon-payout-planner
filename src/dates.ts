/** Calendar days as "YYYY-MM-DD" strings. They sort and compare correctly as plain strings. */
export type Day = string;

const MS = 86_400_000;
const toMs = (d: Day) => Date.parse(d + 'T00:00:00Z');
const fromMs = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

export function isDay(s: unknown): s is Day {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = toMs(s);
  return !Number.isNaN(ms) && fromMs(ms) === s;
}

export const addDays = (d: Day, n: number): Day => fromMs(toMs(d) + n * MS);
export const diffDays = (a: Day, b: Day): number => Math.round((toMs(b) - toMs(a)) / MS);

/** Same day of the month, n months later. The 31st becomes the last day of shorter months. */
export function addMonths(d: Day, n: number): Day {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return fromMs(Date.UTC(y, m - 1 + n, Math.min(day, last)));
}

/** Banks do not settle on weekends, so Saturday and Sunday move to Monday. */
export function nextBankDay(d: Day): Day {
  const wd = new Date(toMs(d)).getUTCDay();
  return wd === 6 ? addDays(d, 2) : wd === 0 ? addDays(d, 1) : d;
}

/** n business days after a day. From a Saturday, Monday is the first one. Zero only moves a weekend to Monday. */
export function addBankDays(d: Day, n: number): Day {
  if (n === 0) return nextBankDay(d);
  let out = d;
  for (let i = 0; i < n; i++) out = nextBankDay(addDays(out, 1));
  return out;
}

/** Business days from one day to a later one. */
export function bankDaysBetween(a: Day, b: Day): number {
  let n = 0;
  for (let d = a; d < b; d = nextBankDay(addDays(d, 1))) n++;
  return n;
}

/** The calendar day of an instant, in the given IANA time zone. */
export function dayOf(instant: string | number | Date, timeZone: string): Day {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2;
}
