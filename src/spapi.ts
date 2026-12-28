/** A small client for the four Amazon operations this app reads. It never writes to Amazon. */

const HOSTS = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
} as const;
export type Region = keyof typeof HOSTS;
export const REGIONS = Object.keys(HOSTS) as Region[];

export interface Connection { id: string; region: Region; refreshToken: string }
export interface Credentials { clientId: string; clientSecret: string; connections: Connection[] }

export interface Money { currencyCode?: string; currencyAmount?: number }
interface Partner { partnerId?: string; accountType?: string; marketplaceId?: string }
interface Identifier { relatedIdentifierName?: string; relatedIdentifierValue?: string }
export interface ApiBalance { partnerMetadata?: Partner; balanceType?: string; amount?: Money; balances?: ApiBalance[] }
export interface ApiExpectedPayout { partnerMetadata?: Partner; amount?: Money | null; status?: string; scheduledDate?: string }
export interface ApiPayout {
  id: string; partnerMetadata?: Partner; currentStatus?: string; type?: string | null; amount?: Money | null; creationDate?: string;
  statusHistory?: { status?: string; lastUpdatedDate?: string }[];
}
export interface ApiTransaction {
  sellingPartnerMetadata?: { sellingPartnerId?: string; accountType?: string; marketplaceId?: string };
  marketplaceDetails?: { marketplaceId?: string };
  relatedIdentifiers?: Identifier[];
  transactionType?: string; transactionId?: string; transactionStatus?: string; description?: string; postedDate?: string;
  totalAmount?: Money;
  contexts?: { contextType?: string; deferralReason?: string; maturityDate?: string }[];
  breakdowns?: { breakdownType?: string }[];
}
export interface RawData { balances: ApiBalance[]; expected: ApiExpectedPayout[]; payouts: ApiPayout[]; transactions: ApiTransaction[] }

export class SpApiError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ClientOptions { fetch?: typeof fetch; host?: string; tokenUrl?: string; wait?: (ms: number) => Promise<unknown> }

export class SpApi {
  #token: { value: string; expires: number } | null = null;
  #last = new Map<string, number>();
  #creds: Pick<Credentials, 'clientId' | 'clientSecret'>;
  #conn: Connection;
  #opt: Required<ClientOptions>;

  constructor(creds: Pick<Credentials, 'clientId' | 'clientSecret'>, conn: Connection, opt: ClientOptions = {}) {
    this.#creds = creds;
    this.#conn = conn;
    this.#opt = { fetch: opt.fetch ?? fetch, host: opt.host ?? HOSTS[conn.region], tokenUrl: opt.tokenUrl ?? 'https://api.amazon.com/auth/o2/token', wait: opt.wait ?? sleep };
  }

  async #accessToken(): Promise<string> {
    if (this.#token && this.#token.expires > Date.now() + 60_000) return this.#token.value;
    const res = await this.#opt.fetch(this.#opt.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.#conn.refreshToken, client_id: this.#creds.clientId, client_secret: this.#creds.clientSecret }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !body.access_token) throw new SpApiError(`Amazon sign-in failed for ${this.#conn.id} (${body.error ?? res.status}). Check the client ID, client secret and refresh token.`);
    this.#token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return this.#token.value;
  }

  async #get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = `${this.#opt.host}${path}?${new URLSearchParams(params)}`;
    for (let attempt = 0; ; attempt++) {
      // The usage plan is one request every two seconds per operation.
      const since = Date.now() - (this.#last.get(path) ?? 0);
      if (since < 2000) await this.#opt.wait(2000 - since);
      this.#last.set(path, Date.now());
      let res: Response;
      try {
        res = await this.#opt.fetch(url, {
          headers: { 'x-amz-access-token': await this.#accessToken(), 'user-agent': 'payout-planner/0.1 (Language=JavaScript)', accept: 'application/json' },
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        if (e instanceof SpApiError || attempt >= 4) throw e;
        await this.#opt.wait(1000 * 2 ** attempt);
        continue;
      }
      if (res.ok) return (await res.json()) as Record<string, unknown>;
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await res.body?.cancel();
        await this.#opt.wait(2000 * 2 ** attempt);
        continue;
      }
      const err = (await res.json().catch(() => ({}))) as { errors?: { code?: string; message?: string }[] };
      const why = err.errors?.[0]?.message ?? err.errors?.[0]?.code ?? '';
      const hint = res.status === 403 ? ' Check that your app has the "Finance and Accounting" role and that you authorized it again after adding the role.' : '';
      throw new SpApiError(`Amazon answered ${res.status} to ${path}. ${why}${hint}`.trim());
    }
  }

  async #all<T>(path: string, params: Record<string, string>, pick: (b: Record<string, any>) => { items?: T[]; next?: string | null }): Promise<T[]> {
    const out: T[] = [];
    let nextToken: string | null | undefined;
    do {
      const { items, next } = pick(await this.#get(path, nextToken ? { ...params, nextToken } : params));
      out.push(...(items ?? []));
      if (next && next === nextToken) throw new SpApiError(`Amazon repeated a page of ${path}.`);
      nextToken = next;
    } while (nextToken);
    return out;
  }

  listBalances = () => this.#all<ApiBalance>('/finances/2024-06-19/balances', {}, (b) => ({ items: b.balances, next: b.nextToken }));
  listExpectedPayouts = () => this.#all<ApiExpectedPayout>('/finances/transfers/2024-06-01/payouts/expected', {}, (b) => ({ items: b.expectedPayouts, next: b.nextToken }));
  listPayouts = (createdAfter: string) => this.#all<ApiPayout>('/finances/transfers/2024-06-01/payouts', { createdAfter }, (b) => ({ items: b.payouts, next: b.nextToken }));
  /** marketplaceId is left out on purpose: Amazon drops seller-fulfilled US orders when it is set. */
  listTransactions = (postedAfter: string, transactionStatus?: string) =>
    this.#all<ApiTransaction>('/finances/2024-06-19/transactions', { postedAfter, ...(transactionStatus ? { transactionStatus } : {}) }, (b) => ({ items: b.payload?.transactions, next: b.payload?.nextToken }));

  async read(now = Date.now()): Promise<RawData> {
    const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const [balances, expected, payouts] = await Promise.all([this.listBalances(), this.listExpectedPayouts(), this.listPayouts(ago(120))]);
    // Everything for the sales rate, then older sales that are still held.
    const recent = await this.listTransactions(ago(32));
    const held = await this.listTransactions(ago(150), 'DEFERRED');
    const seen = new Set(recent.map((t) => t.transactionId));
    return { balances, expected, payouts, transactions: [...recent, ...held.filter((t) => !t.transactionId || !seen.has(t.transactionId))] };
  }
}

export function credentialsFromEnv(env: NodeJS.ProcessEnv): Credentials | null {
  const connections = REGIONS.flatMap((region) =>
    (env[`SPAPI_REFRESH_TOKEN_${region}`] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      .map((refreshToken, i) => ({ id: i ? `${region}${i + 1}` : region, region, refreshToken })));
  const { SPAPI_CLIENT_ID: clientId, SPAPI_CLIENT_SECRET: clientSecret } = env;
  if (!clientId && !clientSecret && !connections.length) return null;
  if (!clientId || !clientSecret || !connections.length) {
    throw new Error('Set SPAPI_CLIENT_ID, SPAPI_CLIENT_SECRET and at least one of SPAPI_REFRESH_TOKEN_NA, SPAPI_REFRESH_TOKEN_EU or SPAPI_REFRESH_TOKEN_FE.');
  }
  return { clientId, clientSecret, connections };
}
