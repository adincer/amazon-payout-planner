import type { Day } from './dates.ts';

/** All money is a whole number of hundredths of the currency unit. */
export type Cents = number;

export type PayoutState = 'SCHEDULED' | 'AT_RISK' | 'DISABLED' | 'NO_PAYOUT_EXPECTED';

/** One Amazon balance: a marketplace, account type and currency of one seller account. */
export interface Account {
  id: string;
  marketplace: string;
  accountType: string;
  currency: string;
  /** null when Amazon did not return a balance for this account. */
  available: Cents | null;
  deferred: Cents;
  reserve: Cents;
  expected: { state: PayoutState; amount: Cents | null; date: Day | null } | null;
  /** Payouts Amazon has already started, newest first. */
  payouts: { id: string; amount: Cents; started: Day; paid: Day | null; status: string; onDemand: boolean }[];
  /** Deferred money by the day Amazon releases it. null = Amazon gave no date. */
  releases: { day: Day | null; amount: Cents; count: number }[];
  /** Net proceeds of recent sales and refunds, by day posted. */
  dailyNet: { day: Day; amount: Cents }[];
  /** Median days between a sale being posted and its release, or 0 when sales are not held. */
  holdDays: number;
  /** Business days from payout to bank, set by the seller. Unset means learned from past payouts. */
  bankDays?: number;
}

export interface Snapshot { syncedAt: string; demo: boolean; accounts: Account[] }

export type Repeat = 'once' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';

export interface Entry {
  id: string;
  name: string;
  direction: 'out' | 'in';
  amount: Cents;
  currency: string;
  date: Day;
  repeat: Repeat;
  until: Day | null;
}

export interface CurrencySettings {
  /** Bank balance the seller typed in, and the day it was true (end of day). */
  bankBalance: Cents;
  bankDate: Day | null;
  /** Warn when the forecast goes below this. */
  floor: Cents;
  includeSales: boolean;
  /** Change expected sales by this percentage; -20 means 20% lower. */
  salesChange: number;
}

export interface Scenario {
  entries: Entry[];
  /** Move the next occurrence of an entry by this many days. */
  delays: Record<string, number>;
  salesChange: number | null;
}

export interface Line {
  day: Day;
  kind: 'payout' | 'in' | 'out';
  label: string;
  amount: Cents;
  /** Part of a payout that depends on sales that have not happened yet. */
  estimated: Cents;
  entryId?: string;
  /** For payouts: the Amazon account, and the day the money leaves Amazon. */
  accountId?: string;
  started?: Day;
  whatIf?: boolean;
  note?: string;
}

export interface Forecast {
  currency: string;
  start: Day;
  end: Day;
  /** Estimated bank balance at the start of `start`. */
  opening: Cents;
  days: { day: Day; balance: Cents; confirmed: Cents }[];
  lines: Line[];
  lowest: { day: Day; balance: Cents };
  lowestConfirmed: { day: Day; balance: Cents };
  belowFloor: Day | null;
}

export interface Alert { key: string; level: 'warning' | 'critical'; title: string; detail: string }
