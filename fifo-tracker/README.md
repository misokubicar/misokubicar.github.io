# FIFO Portfolio & Dividend Tracker

**Live demo:** https://misokubicar.github.io/fifo-tracker/?demo=1 (made-up sample data)

A personal portfolio tracker for Slovak investors who use **XTB** and **Trading 212**. Built for tax filing and for knowing exactly where the money is. UI in Slovak, English toggle.

## What it does

- **FIFO per broker.** Every sale is matched to the oldest open purchase of the same ticker at the same broker. Buys from the same day form one lot.
- **Slovak 1-year holding test.** A sale is exempt from the day after the purchase anniversary (29 Feb → 28 Feb). Each open lot shows days held and the date it becomes exempt.
- **Sales & tax report per year.** Exempt vs. taxable proceeds, cost and result. Gains and losses offset within a year, and each year is floored at zero. Exports to CSV.
- **Dividends.** Gross, foreign withholding tax, net and an estimated Slovak top-up at a configurable rate. Exports to CSV. Cash interest is read from the exports but left out of the tax views.
- **Performance.** Time-weighted return (TWR) since start, YTD, 12 months and per calendar year, compared with a benchmark. Also max drawdown, money-weighted return (XIRR) and value vs. money put in.
- **Portfolio dashboard.** Value and TWR at the top, a return / value chart (1M to Max) with the last value at the end of each line, twelve key figures, return by year (profit, TWR, benchmark, net deposits, return on capital), a month-by-month return map and the latest trades with the FIFO profit or loss of each sale. Dragging the mouse over a chart marks a stretch and shows its return (and its profit in the value chart).
- **EUR or USD view.** The dashboard and the Performance tab can be shown in US dollars: every amount is converted at the ECB rate of its own day (a purchase at the purchase-day rate, a sale at the sale-day rate, a price at the rate of the price's day), so currency moves show up in the returns. Taxes, lots and dividends always stay in EUR.
- **Price dates.** Under the portfolio value: the date and source of every held title's price (stale ones marked) and the ECB rate in use.
- **Automatic prices.** With a free [Alpha Vantage](https://www.alphavantage.co/support/#api-key) key the app downloads weekly closes for the positions held now, converts them to EUR at ECB rates and uses them for current prices and the TWR history. The free plan allows 25 requests a day: open positions are refreshed in rotation (no price older than about two days). The history of sold positions, which makes the TWR more precise, is an optional switch.
- **Allocation.** One donut chart with views for titles, sectors, asset classes, currencies, countries, brokers and the holding test, by market value or by money put in. Click a title to open it in the positions table, or a group to list its titles. Known instruments are classified from a built-in list; ETFs and crypto form their own groups in the country view.
- **ETF X-ray.** Splits ETFs into the companies inside them, so the donut shows how much of a company you hold directly and through funds together, and the true sectors, countries and currencies. Covers funds on the S&P 500, Nasdaq 100, MSCI World, FTSE All-World and KWEB; other funds are shown as "not split". Every view adds up to the portfolio value.
- **Concentration limits.** Biggest company, biggest sector and the share of dollar companies (ETFs included) against limits you set, with a warning at the top when one is exceeded.
- **Target weights and next deposit.** Set targets by title or by asset class; the app splits the next deposit by buying only, starting where you are proportionally furthest below the target. For titles above it, it shows how much passes the holding test today and could be sold tax-exempt.
- **Risk.** Yearly volatility (from weekly returns), beta against the benchmark and a drawdown chart with the dates of the deepest drop, for the chosen period.
- **Effect of the dollar.** Splits the profit of open USD titles into the share price and the EUR/USD rate.
- **Positions.** Company name under each ticker, weight with a bar, and a search box (ticker or name).
- **Removing a position.** A position can be removed by hand; its records are kept so it can be restored, and later imports do not bring it back.

## Accuracy rules

| Topic | Rule |
|---|---|
| XTB closed positions | Every row is one (partial) close. XTB repeats a position ID when a position was sold in parts, so rows are keyed by ID + close time + volume. |
| XTB open positions | Treated as a snapshot and replaced on each import, so monthly exports never double a lot. |
| Fees | Trading 212 totals include FX fees, stamp duty and FTT. XTB SEC fees are deducted from the sale they belong to. |
| Currency | Trades settled in the Trading 212 USD wallet are converted at the **ECB reference rate** of the trade date. |
| Health insurance | Estimate on the taxable base at the rate of the tax year: 15 % up to 2025, 16 % from 2026. A rate set by hand applies to all years. |
| Stock splits | Lots keep their purchase date and total cost; shares × ratio, price ÷ ratio. |
| Re-imports | Idempotent: importing the same or overlapping files again adds nothing. |
| Downloaded prices | Each guessed symbol is checked against the user's own trade prices (at least half within ±30 %), so a different security with the same ticker is rejected. Raw closes are put into today's share units with the portfolio's own split records. |

Checked against real exports: per fully closed ticker, realized P/L matches XTB's own Profit/Loss to the cent. It matches Trading 212's Result minus exactly the FX fees, which Trading 212 leaves out.

## Privacy, modes and installation

No backend and no account. Files are parsed in the browser and the data stays in `localStorage` on the device.

- **Public page = demo only.** Visitors see a generated sample portfolio; nothing is read from or written to storage.
- **Full app on own devices.** Opening the private link once (`?app=1`) switches that device to the full app for good. It installs as a PWA ("My Tracker") on Windows, Android and iOS and works offline.
- **Profiles.** Besides your own portfolio you can load a friend's portfolio from the file they share (read-only, as of its date). Nothing is synced through a server.
- Prices come from Alpha Vantage, which only sees ticker symbols. The API key stays on the device and is never in backups or shared files.

## Code

Plain HTML, CSS and JavaScript, no build step.

| File | Role |
|---|---|
| `engine.js` | Pure functions: FIFO, holding test, TWR, XIRR, reports, XTB and Trading 212 parsers |
| `app.js` | State, persistence, ECB rates, import flow, rendering |
| `i18n.js` | Slovak and English UI strings |
| `etf-holdings.js` | Snapshot of what is inside the ETFs (300 biggest companies, sectors, countries), with its date |
| `demo.js` | Generated sample portfolio and price history |

Libraries: [Chart.js](https://www.chartjs.org/); [SheetJS](https://sheetjs.com/) and [PapaParse](https://www.papaparse.com/) load only when needed. Exchange rates: [ECB Data Portal](https://data.ecb.europa.eu/).

## Limitations

- Accounts in EUR. Trading 212 USD-wallet trades are converted as described above.
- ETF holdings are a dated snapshot refreshed by hand about once a quarter, so the X-ray is an estimate.
- Not tax advice. The exemption also requires the security to be admitted to trading on a regulated market and not held as a business asset; for securities traded only on an MTF, check with a tax advisor. The app does not check that.
- CFDs at XTB (export category other than stock or ETF) are flagged, but still calculated as securities. The holding test and the €500 exemption do not apply to them the same way.
