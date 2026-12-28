# How the forecast works

Each currency has its own plan. Currencies are never converted or added together.

## Money from Amazon

The planner reads four things from Amazon's Selling Partner API:

| Operation | Used for |
| --- | --- |
| `listBalances` | Available, deferred and reserved money |
| `listExpectedPayouts` | Date, amount and state of the next payout |
| `listPayouts` | How often you are paid, and how long the bank takes |
| `listTransactions` | Release dates of deferred sales, and your recent sales rate |

**The next payout** uses Amazon's amount and date. If Amazon's amount is no more than your available balance, releases due before the payout are added. If it is higher, the planner assumes Amazon already counted them. This rule is an assumption: Amazon does not document it.

**Later payouts** follow your usual gap between scheduled payouts. Each one carries the deferred money released since the payout before it.

**Bank dates** add a number of business days to the day the money leaves Amazon. You can set it for each Amazon account, because banks and countries differ. Until you do, the planner uses the typical time of your past payouts, or 3 business days when there is no history. Saturday and Sunday are skipped. Bank holidays are not known.

**Expected sales** use your average net proceeds over four weeks, after Amazon's fees and refunds. The last two days are skipped because Amazon can report them late. A future sale is paid out only after your usual holding time. You can change the rate, or turn expected sales off.

A negative balance is taken from the next payout.

## What is left out

- The account-level reserve. Amazon does not say when it will be released.
- Deferred money with no release date, or more than 7 days past it. The second kind raises an alert.
- Season and growth. The sales rate is flat unless you change it.
- All payouts from an account where Amazon has disabled them.

## Your bank balance

Until you enter a balance for a currency, the planner shows only its Amazon payouts: when they arrive, how much is confirmed, and when deferred money is released.

You type the balance and the day it was true. Costs and payouts after that day are applied to reach today's figure, so you do not have to update it daily. On any day, costs are counted before income, so the lowest point is never hidden.

## What is stored

One SQLite file holds daily totals from Amazon, your costs and your settings. Orders, products and buyers are not stored. Amazon keys and the password stay in environment variables and are not written to the file.
