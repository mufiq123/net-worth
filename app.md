# Net Worth — technical notes

A static dashboard on GitHub Pages (`https://mufiq123.github.io/net-worth/`). No server, no
client-side API calls, no runtime secrets. A GitHub Action pulls from Plaid, rebuilds a single HTML file, commits the data it fetched, and deploys.
The pipeline is the O.A. Investments one (`../oa-investments/app.md`), extended from one Plaid
Item to four.

```
cron (hourly) → fetch.js → build.js → dist/index.html → deploy-pages
                                  ↓
                     data/{latest,history,deposits}.json  (committed back to main)
```

## Files

| Path | Role |
|---|---|
| `scripts/institutions.js` | The four institutions, the secret holding each access token, and their after-tax rates. |
| `scripts/fetch.js` | Plaid → `data/*.json`. The only thing that touches credentials. |
| `scripts/invested.js` | What went into each institution. Shared by `fetch.js` and `build.js`. |
| `scripts/build.js` | `data/*.json` → `dist/index.html`. Pure function of the data; no network. |
| `scripts/link.js` | Local Plaid Link flow per institution; saves the token as a GitHub secret. |
| `data/latest.json` | Per-institution snapshot: total, cost basis, accounts, positions. |
| `data/history.json` | `[{date, value, by: {public, fidelity, merrill, vio}, gains: {value, invested, match}}]`, one point per month. |
| `data/deposits.json` | Per-institution net-deposit method and ledger. See below. |
| `.github/workflows/daily.yml` | Hourly schedule, fetch, build, commit, deploy. Runs on Node 24. |

## Institutions

| id | Accounts | Secret | Gains method |
|---|---|---|---|
| `public` | Brokerage, Roth IRA | `PLAID_TOKEN_PUBLIC` | ledger |
| `fidelity` | 401(k) | `PLAID_TOKEN_FIDELITY` | ledger |
| `merrill` | ESPP, Equity (Visa grant) | `PLAID_TOKEN_MERRILL` | cost basis (ESPP only) |
| `vio` | High-yield savings (bank account) | `PLAID_TOKEN_VIO` | bank ledger |

An institution whose secret isn't set is skipped, so the page works with any subset linked.
One login is one Plaid Item, and Items aren't refunded on delete, so broken connections are
repaired with `link.js --update` (same Item) rather than relinked.

## Design decisions

**Per-institution failover.** Each institution is fetched on its own. One that fails keeps its
last snapshot, with its older date, rather than dropping out of the total. Otherwise one
Fidelity outage would draw a crash of the 401(k)'s full value on the chart and then a rally
the next day. The whole run aborts only when *every* institution fails. Staleness is judged
per institution in the browser from `data-asof` (a `{name: date}` map), so an Item stuck on
`ITEM_LOGIN_REQUIRED` shows up as "Fidelity was last updated N days ago" rather than hiding
inside a fresh-looking total.

**Refresh once, wait once.** `/investments/refresh` goes to the three investment Items
(Public, Fidelity, Merrill) together, then a single 30s wait, rather than 90s in sequence. Vio
isn't refreshed on demand (see Bank accounts).

**Scheduled refreshes, not webhooks.** The page has no server to receive Plaid's webhooks, so
data updates only when the schedule runs. The owner chose this for all the institutions on
2026-11-03, knowing Plaid recommends webhooks.

**Hourly schedule.** One cron entry, `23 * * * *`: every hour, around the clock, at 23 minutes
past (GitHub's scheduler is busiest on the hour and starts those firings latest; even so, a
firing can start well after its time). The owner chose hourly on 2026-12-06 to see changes during
the day; before that it was three runs a day (9am, noon, 3pm Chicago) behind a gate job that
handled daylight saving. An hourly schedule needs no gate. Every run calls
`/investments/refresh` for each investment Item, so that's 72 refresh requests a day. Plaid
bills that endpoint per request on paid plans; the owner is on the free Trial plan. Set
`PLAID_REFRESH=false` on the fetch step to read Plaid's own copy instead, which it updates
1–4 times a day. A refresh that fails or is rate-limited isn't fatal: `fetch.js` falls back to
Plaid's copy. Snapshot commits happen only when the data changed, so quiet hours add none.

**"Last Updated" footer.** `fetch.js` stamps `updated_at` (an ISO time) in `latest.json` on
every run where at least one institution returned data, and the footer shows it in Chicago
time ("Last Updated: Dec 8, 2026, 2:24 PM CST"). So that the stamp doesn't make every run a
commit, the save step ignores a change to the `updated_at` line alone (`git diff -I`); the page
that run deploys still shows its time. When every institution fails, a scheduled run doesn't
deploy, so the live page keeps the time of the last run that worked rather than the older,
committed one. A manual run always deploys, so code changes go out even if Plaid is down.
Per-institution staleness is still the banner's job.

**Cash is one holding.** Securities with `type: cash` or `is_cash_equivalent` (`CUR:USD`,
SPAXX-style money market funds) become one `Cash` position per institution, and `build.js`
merges that across institutions like any other holding. Crypto is the exception: Plaid flags
Public's Bitcoin `is_cash_equivalent` although its type is `cryptocurrency` (seen 2026-12-25), so
that type always counts as a holding, shown with its full coin amount. `fetch.js` logs whenever account
balances and holdings disagree by more than $1, which is the sign that cash is being reported
outside the holdings.

**Account dropdown.** An institution with more than one funded account (Public: Roth IRA and
Brokerage) renders as a `<details>` element, so it opens and closes without script. Empty
sub-accounts that Plaid lists (Treasury, Bond, …) are left out, and the balances inside carry
`.money` so the privacy toggle covers them.

**Holding chips.** Each holding is tagged with its institution in that institution's colour.
Positions from an institution with more than one funded account also get an account chip
(`--a1` Roth IRA violet, `--a2` Brokerage pink); `fetch.js` records each position's
`accounts` for this. A tag's tint is derived from its colour with `color-mix()`.

**Holdings merge in build, not fetch.** `latest.json` keeps positions per institution, and
the combined list is derived at build time, keyed by ticker, or by name when there is none
(401(k) collective trusts often have no ticker). Each row carries tags for the institutions
it came from. Keeping the raw split means the merge rule can change without re-fetching.

**Data quirks handled.** Public reports `institution_price: 0` next to correct values and
quantities, so price falls back to value ÷ quantity. Public also keeps some uninvested cash
only in an account's balance, so per account, any positive balance-minus-holdings gap is
counted as cash. Fidelity's 401(k) trusts have no real tickers; Plaid invents ones like
`TRP.LRG.CAP.GR.TR.D`, and `DISPLAY` in `build.js` maps known ones to readable names. Names are
"Issuer - Fund" and usually shortened to the fund. When the suffix is a label rather than a
name (lowercase like "contribution", or "…shares of beneficial interest"), the issuer part is
kept instead.

**Two ways to measure what went in.**
- *Ledger* (Public, Fidelity): `base` + id-keyed ledger, as on O.A. Investments.
  `base` covers history Plaid can't see; Public's is 0 because Plaid has its whole history
  (first deposit 2025-10-20). For a newly linked institution, `base_through` is set
  automatically on its first successful run. What counts, checked against every real Plaid
  row on 2026-10-11:
  - `cash/deposit`, `cash/contribution`, `cash/withdrawal` and `transfer` rows count as
    `-amount` (Plaid signs money leaving positive). A move between two Public accounts shows
    as "Deposit" into one and "Disbursement - XFER" out of the other, so both legs count and
    net to zero; a disbursement to a bank is a withdrawal.
  - Excluded: "Cash adjusted" (Public's internal cash, interest and dividend shuffles),
    "realizedGainLoss" (Fidelity's gain or loss on a fund exchange), sweeps and money market
    legs, and zero-amount rows (position changes such as the NFLX and VGT splits).
  - Every transaction Plaid still shows is re-judged on each run, so an entry recorded under an
    older rule corrects itself. Entries that have aged out of Plaid's window are kept.
  - The log reports counts only (counted, internal, position changes, added/removed/changed).
- *Cost basis* (Merrill): Plaid's `cost_basis` for the ESPP is its "invested" figure, so new
  purchases update it without a ledger. `sharesOnly` in `institutions.js` is the owner's rule
  that Merrill counts only shares and their value: cash in those accounts is left out of every
  total, and account values come from holdings, not balances. Plaid returned no transactions for
  Merrill and no cost for the Equity grant (2026-11-03), so `fetch.js` doesn't ask for its
  transactions unless the ESPP's cost goes missing. `grantAccounts` in `institutions.js`
  marks the grant `exclude_from_gains`: it counts in the total, chart, bar and holdings, but its
  value is taken out before gains are measured (a $0 basis would count it all as gain). The page
  doesn't note the excluded amount (the owner had that note removed on 2026-11-18); the grant's
  value shows on its own line in Accounts. `accountLabels` keeps the page's "ESPP" and
  "Equity" names, since Plaid calls them "Visa ESPP LIIA" and "Visa Equity Plan".

**Per-holding gains.** Each holdings row shows value ÷ cost − 1, green or red. Plaid sends no
cost basis for Public or Fidelity, so `fetch.js` rebuilds it per account and security from buys,
sells, 401(k) contributions and splits, at average cost (what Public's app shows). Within a day
sells go first, because the Roth's QQQM sells and rebuys most days with the proceeds; a sell
larger than the shares held waits for that day's buys. A holding is matched to its rebuilt
position by account and security, or else by a unique exact share count in the same account
(Plaid files Fidelity's Vanguard trust under different securities in holdings and transactions).
A holding whose share count doesn't reconcile gets no cost, so its row shows no gain rather than
a wrong one. On 2026-10-11 all 15 Public and Fidelity holdings reconciled exactly.
`data/costbasis.json` holds each position's shares and cost as of `as_of` (rolled forward to six
months ago once it is a year old), so history that ages out of Plaid's two-year window isn't
lost. Plaid's own `cost_basis` wins when present, as it does for Merrill's ESPP. Rows combined across accounts or
institutions use the summed cost; the equity grant is left out, so the Visa row's gain is the
ESPP's, and any other part without a cost blanks the row.

**Bank accounts (Vio's HYSA).** `kind: 'bank'` in `institutions.js`. Link asks for
`transactions` with 730 days of history, Plaid's maximum, because history is fetched only at
link time. The value is the account balance from `/accounts/get`: Plaid's cached copy,
updated by Plaid roughly 1–4 times a day. The separately billed on-demand refresh isn't used.
Deposits come from `/transactions/sync`: the cursor is saved in `deposits.json` with the
ledger, written only after every page is read, and a page that changes mid-read restarts from
the same cursor. Posted deposits and withdrawals count; pending rows, interest and bank fees
don't, so interest is the gain. A row is judged once, so after a rule change, set `cursor` to
null and `ledger` to [] to replay Plaid's history. Until Plaid reports
`HISTORICAL_UPDATE_COMPLETE`, what went in is taken as the balance, so the account shows no
gain and adds none to the totals rather than counting the whole balance as gain. It's one
holdings row, "High-yield savings", with the interest as its gain. At a $0 balance it still
shows in Accounts and in the legend at 0%, with no holdings row and no slice in the bar.

**After-tax toggle.** The rates are the owner's, in `afterTax` in `institutions.js`, and
`build.js` works out each institution's value when it builds the page:
- *Public brokerage:* 25% on gains only. *Public Roth:* 35% on earnings only. Principal is what
  was deposited to that account type, including transfers. Public's cash rewards are earnings
  here, though "Net invested" still counts them as money in. Each ledger row records its
  `account` type, and rewards are marked `reward`.
- *Fidelity:* 35% on the whole value.
- *Merrill:* 33% on ESPP profit. The unvested equity grant is left out of the after-tax total.
- *Vio:* 25% on interest. Deposits are never taxed.
A loss earns no credit. If principal isn't known, the whole value is treated as gain, so the
figure errs low.

The toggle switches the whole page, not just the hero card. Both versions are built into the
page and a class on `<body>` (`after-tax`) shows one or the other (`.pre-only` / `.tax-only`):
- *Net Worth chart:* the same line scaled down by today's after-tax share (after-tax total ÷
  pre-tax total) at every point, on the same axis so it visibly drops. Past after-tax values
  aren't known, so this is an approximation. The scrubber reads the line that's showing.
- *Stats:* Net invested is unchanged; gain is after-tax value − net invested, so the 401(k)'s
  tax on its deposits shows as a loss. Return follows from that.
- *Accounts:* each institution's after-tax value and gain, and each sub-account's where what
  went into that account is known. Account gains add up to the stats-row gain. The unvested
  grant's line reads "Unvested, not counted".
- *Holdings:* hidden, with a note. Holdings carry Plaid's cost basis, which for Public differs
  from the deposits the account totals use, so per-holding after-tax figures wouldn't add up.

**Fidelity's employer match.** Visa adds $2 for every $1 the owner contributes (200% of
their 5%, unchanged since the account opened). Plaid's contribution rows don't say which part is
whose (checked 2026-11-18), so `employerMatch: 2` in `institutions.js` makes "invested" a third
of everything paid in (base + ledger); the match counts as gain in both views. Holdings still
show Plaid's cost basis for the 401(k) funds, which includes the match.

Because the match counts as gain, Return mixes two things: how the investments did and the
free money from the match. So the pre-tax view adds a "Market return" line under the stats,
the same gain with the match counted as money in: (gain − match) ÷ (net invested + match).
The after-tax view doesn't show it, at the owner's request.

**Combined gains need every institution.** The stats row appears only when every linked
institution has an invested figure. A total that silently left one out would overstate the
gain. Per-institution gains show in the Accounts card as soon as each is known.

**Hosting: public repo + GitHub Pages.** GitHub Free only serves Pages from a public repo, and
the owner chose that over Cloudflare Access. So the page, `data/*.json` and the Actions logs
are all public, as on O.A. Investments. `fetch.js` logs totals and transaction-kind counts,
never individual transactions. `noindex` keeps it out of search engines but doesn't protect
anything.

**Monthly history.** `history.json` holds one point per month. The current month's point is
overwritten on each run, so it follows the headline total and freezes at the month's last run.

**Gains chart.** The two-arrow button beside "Net Worth" swaps the net worth line for the market
return over time: (value − invested − match) ÷ (invested + match), the owner's choice over
Return, which the 401(k) match pushes above 200% in the first months. The area is green above 0%
and red below. Every run saves `gains` on the current month's history point (value without the
equity grant, the owner's money in, the match), so value and money in always come from the same
run and past months aren't recomputed. The last point is measured at build time, so it equals
the Market return figure. It's pre-tax, like that figure: the after-tax view hides the button and
shows the net worth line.

*Backfilled 2026-12-25* for the months before that:
- *Public:* the ledger, less what sat outside the two accounts its past values cover: $2,250
  deposited to the RIA (Nov 21, Jan 9, Feb 4; moved to the brokerage Jun 4, 2026), and the TAPX
  account ($18.69 at the end of Jan, $229.67 Feb–Apr; closed in May). Checked against the statements.
- *Fidelity:* the dated `Contributions` rows in `history.csv`, which add up to `base` exactly.
- *Merrill:* the ESPP only. Shares per month from the values above; each purchase cost 85% of
  Visa's month-end close, which gives the known $10,893.57 for 38 shares to within a cent.
- *Oct and Nov 2026:* the deposits each month's last run had recorded.

**Backfill (2026-09-28), from statements not kept in the repo.**
- *Public:* the month-end value is the closing "total priced portfolio" on each Apex statement,
  brokerage (5OF, opened Oct 2025) plus Roth (5OD, opened Jan 2026). July 2026 has no point,
  because the brokerage sent one combined Jul–Aug statement. Net deposits of $18,062.79
  through Aug 31 = ACH deposits + journals in − ACH disbursements − journals out + Public's
  IRA contribution match, taken from each statement's "Funds Paid and Received". CONTRIBUTION
  rows repeat their ACH rows and cash-sweep XFERs net to zero, so neither is counted.
  `base_through` is Aug 31, so Plaid's ledger adds September.
  *Replaced 2026-10-11:* Plaid turned out to hold Public's full history, which gives $17,749.25
  through Aug 31 rather than $18,062.79. The statement figure counted the $2,575.33 moved in
  from the RIA (managed index) account as new money, but only $2,250 was ever deposited there;
  the other $325.33 was gains. A further $11.79 difference is unexplained. Public's net
  deposits now come entirely from Plaid.
- *Fidelity:* NetBenefits `history.csv` (Jul 2025 onward) records shares per transaction, and
  adding them up gives exactly Plaid's current share counts. Month-end value = shares held ×
  that fund's price at its latest contribution or exchange (amount ÷ shares). That price is
  up to two weeks old, so these points are close, not exact. Net deposits = the sum of
  `Contributions` rows, $19,417.04 (employee + match; the one dividend is income).

**Inherited unchanged from O.A. Investments:** history
`continue-on-error` on fetch, themed custom properties (a neutral palette: blue `--accent` only for the chart line, green and
red for gains and losses, and one colour per institution, `--c1..3`, for the allocation bar,
legend and badge letter), the privacy blur, and the
snapping chart scrubber. The x-axis reads in days ("Sep 28") until the history spans about 300
days, then switches to months.

## Secrets

`PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `PLAID_TOKEN_PUBLIC`,
`PLAID_TOKEN_FIDELITY`, `PLAID_TOKEN_MERRILL`, `PLAID_TOKEN_VIO`. `link.js` writes the Plaid ones through `gh secret set`. Plaid access
is read-only and cannot move money.

## Known limitations

- **Merrill history backfill:** ESPP shares per month from the lot table (first purchase
  2025-10-31), plus all 69 Equity shares from 2025-08-31 (grant date), valued at Visa's
  month-end close. Merrill has been live from Plaid since 2026-11-03. Before that its numbers
  were kept by hand.
- **Prices are end-of-day** (Plaid investments update about once a day after close).
- **History starts at the first link.** Plaid provides no past balances, so the chart begins
  on day one.
