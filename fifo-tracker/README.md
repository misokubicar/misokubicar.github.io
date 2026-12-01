# FIFO Portfolio & Dividend Tracker

**Live demo:** https://misokubicar.github.io/fifo-tracker/?demo=1 (made-up sample data)

A personal portfolio tracker for Slovak investors who use **XTB** and **Trading 212**. Built for tax filing and for knowing exactly where the money is. UI in Slovak, English toggle.

## What it does

- **FIFO per broker.** Every sale is matched to the oldest open purchase of the same ticker at the same broker. Buys from the same day form one lot.
- **Slovak 1-year holding test.** A sale is exempt from the day after the purchase anniversary (29 Feb → 28 Feb). Each open lot shows days held and the date it becomes exempt.
- **Sales & tax report per year.** Exempt vs. taxable proceeds, cost and result. Gains and losses offset within a year, and each year is floored at zero. Exports to CSV.
- **Dividends & interest.** Gross, foreign withholding tax, net, an estimated Slovak top-up at a configurable rate, and cash interest. Exports to CSV.
- **Performance.** Daily time-weighted return (TWR) since start, YTD, 12 months and per calendar year, compared with a benchmark. Also max drawdown, money-weighted return (XIRR) and value vs. money put in.
- **Allocation.** Position weights, broker split, and the share of value that already passed the holding test.

## Accuracy rules

| Topic | Rule |
|---|---|
| XTB closed positions | Every row is one (partial) close. XTB repeats a position ID when a position was sold in parts, so rows are keyed by ID + close time + volume. |
| XTB open positions | Treated as a snapshot and replaced on each import, so monthly exports never double a lot. |
| Fees | Trading 212 totals include FX fees, stamp duty and FTT. XTB SEC fees are deducted from the sale they belong to. |
| Currency | Trades settled in the Trading 212 USD wallet are converted at the **ECB reference rate** of the trade date. |
| Stock splits | Lots keep their purchase date and total cost; shares × ratio, price ÷ ratio. |
| Re-imports | Idempotent: importing the same or overlapping files again adds nothing. |

Checked against real exports: per fully closed ticker, realized P/L matches XTB's own Profit/Loss to the cent. It matches Trading 212's Result minus exactly the FX fees, which Trading 212 leaves out.

## Privacy, modes and installation

No backend and no account. Files are parsed in the browser and the data stays in `localStorage` on the device.

- **Public page = demo only.** Visitors see a generated sample portfolio; nothing is read from or written to storage.
- **Full app on own devices.** Opening the private link once (`?app=1`) switches that device to the full app for good. It installs as a PWA ("My Tracker") on Windows, Android and iOS and works offline.
- **Profiles.** Besides your own portfolio you can load a friend's portfolio from the file they share (read-only, as of its date). Nothing is synced through a server.
- Price history for TWR comes from your own published Google Sheet, which holds only tickers and prices.

## Code

Plain HTML, CSS and JavaScript, no build step.

| File | Role |
|---|---|
| `engine.js` | Pure functions: FIFO, holding test, TWR, XIRR, reports, XTB and Trading 212 parsers |
| `app.js` | State, persistence, ECB rates, import flow, rendering |
| `i18n.js` | Slovak and English UI strings |
| `demo.js` | Generated sample portfolio and price history |

Libraries: [Chart.js](https://www.chartjs.org/); [SheetJS](https://sheetjs.com/) and [PapaParse](https://www.papaparse.com/) load only when needed. Exchange rates: [ECB Data Portal](https://data.ecb.europa.eu/).

## Limitations

- Accounts in EUR. Trading 212 USD-wallet trades are converted as described above.
- Not tax advice. The exemption also requires the security to be traded on a regulated market or MTF and not held as a business asset. The app does not check that.
