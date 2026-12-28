# Amazon Payout Planner

**See your real bank balance for the next 90 days, as an Amazon seller.**

Amazon tells you what you sold. It does not tell you whether you can pay your supplier on the 12th. Payout Planner puts Amazon's payouts, the money Amazon is still holding, and your own costs on one line, and shows you the lowest point before you get there.

![The planner with its demo store](docs/screenshot.png)

![The payout forecast, before anything is entered](docs/payouts.png)

- **Useful as soon as Amazon is connected.** You get a payout forecast without typing anything. Add your bank balance and costs when you want the full cash flow.
- **Payouts on the day they reach your bank**, not the day Amazon releases them. Set the number of business days for each account.
- **Confirmed money kept apart from expected sales**, so you can see how much of the plan is a guess.
- **What if?** Add a stock order, delay a payment or lower your sales, and watch the lowest point move.
- **Alerts** when the balance will drop below your limit, or when Amazon disables a payout. In the app, or in Slack or Discord.
- **Yours.** It runs on your own server with your own Amazon app. No account, no tracking, and it never writes to Amazon.

It works with several marketplaces and currencies, and on a phone.

> **Early version.** The Amazon connection is tested against Amazon's published API models, not yet against many real accounts. Compare the first numbers with Seller Central before you rely on them, and please open an issue if they differ.

## Try it

You need [Node.js](https://nodejs.org) 22.18 or newer. The demo has an invented store and needs no Amazon account.

```bash
git clone https://github.com/adincer/amazon-payout-planner.git
cd amazon-payout-planner
npm install
npm run build
npm run demo
```

Open http://localhost:8080.

## Run it with your own data

You need a small server with Docker, and a domain that points to it if you want to open the planner from anywhere.

1. Get your Amazon keys: [Connect your Amazon account](docs/connect-amazon.md).
2. Copy `.env.example` to `.env` and fill it in.
3. Start it:

   ```bash
   # On a server with a domain, with HTTPS set up for you
   docker compose --profile https up -d

   # Or on this machine only, at http://localhost:8080
   docker compose up -d
   ```

The payout forecast appears after the first sync. If a payout takes longer or shorter to reach one of your bank accounts, change its business days under **Your Amazon accounts**.

Enter your bank balance to see your whole cash flow, then add your costs. Costs can also be imported from CSV:

```csv
name,amount,currency,date,repeat
Supplier deposit,14500.00,USD,2027-02-12,once
Rent,900.00,USD,2027-02-01,monthly
```

`repeat` can be `once`, `weekly`, `monthly`, `quarterly` or `yearly`. Two more columns are optional: `until` for an end date, and `direction`, which is `out` unless you write `in`.

**Do not put the planner on the internet without HTTPS.** Your password and your finances would travel unprotected.

To back up, copy the `data` volume. To update, run `git pull` and then the start command with `--build`.

## How it calculates

[How the forecast works](docs/how-it-works.md) explains every rule, what is left out, and what is stored. It is a planning aid, not financial advice.

## Development

```bash
npm test            # forecast, Amazon client and server tests
npm run typecheck
npm run demo        # the server
npm run dev:web     # the web app with live reload, next to the server
```

The server is plain Node.js with no runtime dependencies. The forecast is one file without side effects: [`src/engine.ts`](src/engine.ts).

## License

[MIT](LICENSE). Not affiliated with or endorsed by Amazon.
