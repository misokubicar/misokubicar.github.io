/*
 * Sample portfolio for visitors without their own export.
 * Every trade, price and dividend is made up. Dates are relative to today so the
 * holding-test view always shows a mix of exempt, almost-exempt and fresh lots.
 */
(function (root) {
  'use strict';

  function build(todayIso, addDays) {
    const d = (daysAgo) => addDays(todayIso, -daysAgo);
    let n = 0;
    const tx = (daysAgo, broker, type, ticker, qty, priceEur) => {
      const date = d(daysAgo);
      n += 1;
      return {
        id: `demo_tx_${n}`,
        date,
        datetime: `${date} 15:${String(10 + (n % 40)).padStart(2, '0')}:00`,
        ts: Date.parse(`${date}T15:${String(10 + (n % 40)).padStart(2, '0')}:00Z`),
        broker,
        type,
        ticker,
        qty,
        priceEur,
        dedupKey: `DEMO_${n}`,
      };
    };
    let m = 0;
    const div = (daysAgo, broker, ticker, grossEur, taxPct) => {
      m += 1;
      const taxEur = Math.round(grossEur * taxPct * 100) / 10000;
      return {
        id: `demo_div_${m}`,
        date: d(daysAgo),
        broker,
        ticker,
        grossEur,
        taxEur,
        netEur: Math.round((grossEur - taxEur) * 10000) / 10000,
        dedupKey: `DEMO_DIV_${m}`,
      };
    };

    // Tickers are deliberately generic and unrelated to the author's own holdings.
    const transactions = [
      tx(1010, 'XTB', 'BUY', 'EUNL.DE', 12, 78.2),
      tx(880, 'XTB', 'BUY', 'EUNL.DE', 8, 82.5),
      tx(640, 'XTB', 'BUY', 'EUNL.DE', 10, 88.9),
      tx(300, 'XTB', 'BUY', 'EUNL.DE', 6, 95.4),
      tx(95, 'XTB', 'BUY', 'EUNL.DE', 5, 101.2),
      tx(940, 'XTB', 'BUY', 'V.US', 4, 221.0),
      tx(420, 'XTB', 'BUY', 'V.US', 2, 268.4),
      tx(760, 'XTB', 'BUY', 'ASML.NL', 2, 588.0),
      tx(372, 'XTB', 'BUY', 'ASML.NL', 1, 702.5),
      tx(700, 'XTB', 'BUY', 'AAPL.US', 10, 162.3),
      tx(260, 'XTB', 'BUY', 'AAPL.US', 5, 176.4),
      tx(80, 'XTB', 'SELL', 'AAPL.US', 6, 214.8),
      tx(352, 'XTB', 'BUY', 'MEUD.FR', 6, 205.4),
      tx(40, 'XTB', 'BUY', 'MEUD.FR', 2, 238.0),
      tx(820, 'T212', 'BUY', 'NVDA', 30, 41.2),
      tx(120, 'T212', 'SELL', 'NVDA', 12, 132.5),
      tx(200, 'T212', 'BUY', 'NVDA', 4, 118.0),
      tx(690, 'T212', 'BUY', 'O', 40, 50.6),
      tx(365, 'T212', 'BUY', 'O', 20, 52.1),
      tx(560, 'T212', 'BUY', 'KO', 15, 55.4),
      tx(150, 'T212', 'BUY', 'KO', 10, 60.2),
      tx(330, 'T212', 'BUY', 'VFEM', 35, 56.2),
      tx(30, 'T212', 'BUY', 'VFEM', 8, 61.8),
      tx(10, 'T212', 'SELL', 'VFEM', 12, 62.4),
    ];

    const dividends = [];
    // Realty Income pays monthly, Coca-Cola and Visa quarterly (US 15 % with W-8BEN).
    for (let k = 1; k <= 22; k++) dividends.push(div(k * 30 + 5, 'T212', 'O', k > 12 ? 8.5 : 11.6, 15));
    for (let k = 1; k <= 6; k++) dividends.push(div(k * 91 + 12, 'T212', 'KO', k > 2 ? 7.2 : 12.1, 15));
    for (let k = 1; k <= 9; k++) dividends.push(div(k * 91 + 40, 'XTB', 'V.US', k > 3 ? 1.6 : 2.4, 15));
    for (let k = 1; k <= 7; k++) dividends.push(div(k * 91 + 25, 'XTB', 'AAPL.US', 2.3, 15));
    for (let k = 1; k <= 3; k++) dividends.push(div(k * 182 + 60, 'XTB', 'ASML.NL', 3.9, 15));

    const today = todayIso;
    const price = (eur) => ({ eur, src: 'manual', at: today });
    const current = {
      'EUNL.DE': 104.6, 'V.US': 318.0, 'ASML.NL': 741.0, 'AAPL.US': 221.4, 'MEUD.FR': 252.3,
      NVDA: 151.8, O: 53.4, KO: 63.9, VFEM: 63.5,
    };

    return {
      transactions,
      dividends,
      history: buildHistory(transactions, current, todayIso, addDays),
      prices: {
        'EUNL.DE': price(104.6),
        'V.US': price(318.0),
        'ASML.NL': price(741.0),
        'AAPL.US': price(221.4),
        'MEUD.FR': price(252.3),
        NVDA: price(151.8),
        O: price(53.4),
        KO: price(63.9),
        VFEM: price(63.5),
      },
      meta: {
        'EUNL.DE': { category: 'ETF', sector: 'etfBroad', name: 'iShares Core MSCI World UCITS ETF' },
        'MEUD.FR': { category: 'ETF', sector: 'etfBroad', name: 'Amundi Stoxx Europe 600 UCITS ETF' },
        VFEM: { category: 'ETF', sector: 'etfOther', currency: 'EUR', isin: 'IE0000000001', name: 'Vanguard FTSE Emerging Markets UCITS ETF' },
        NVDA: { currency: 'USD', isin: 'US0000000001', sector: 'tech', name: 'NVIDIA Corp' },
        O: { currency: 'USD', isin: 'US0000000002', sector: 're', name: 'Realty Income Corp' },
        KO: { currency: 'USD', isin: 'US0000000003', sector: 'cstap', name: 'Coca-Cola Co' },
        'V.US': { sector: 'fin', name: 'Visa Inc' },
        'AAPL.US': { sector: 'tech', name: 'Apple Inc' },
        'ASML.NL': { sector: 'tech', name: 'ASML Holding NV' },
      },
    };
  }

  // Made-up daily closes: log-linear between the trade prices (and today's price) plus a
  // deterministic wiggle, so the demo's TWR chart looks like a real market.
  function buildHistory(transactions, current, todayIso, addDays) {
    const first = transactions.reduce((m, t) => (t.date < m ? t.date : m), todayIso);
    const dates = [];
    for (let d = addDays(first, -5); d <= todayIso; d = addDays(d, 1)) {
      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (wd !== 0 && wd !== 6) dates.push(d);
    }
    const dayNum = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000;
    const series = {};
    Object.keys(current).forEach((ticker, k) => {
      const anchors = transactions
        .filter((t) => t.ticker === ticker)
        .map((t) => [dayNum(t.date), Math.log(t.priceEur)])
        .concat([[dayNum(todayIso), Math.log(current[ticker])]])
        .sort((a, b) => a[0] - b[0]);
      series[ticker] = dates.map((d) => {
        const x = dayNum(d);
        let lo = anchors[0];
        let hi = anchors[anchors.length - 1];
        for (let i = 0; i < anchors.length - 1; i++) {
          if (anchors[i][0] <= x && anchors[i + 1][0] >= x) { lo = anchors[i]; hi = anchors[i + 1]; break; }
        }
        const f = hi[0] === lo[0] ? 0 : Math.min(1, Math.max(0, (x - lo[0]) / (hi[0] - lo[0])));
        const edge = Math.min(x - lo[0], hi[0] - x, 30) / 30; // no wiggle on trade days
        const wiggle = edge * (0.035 * Math.sin(x / (9 + k)) + 0.02 * Math.sin(x / (3.1 + k * 0.7)));
        return Math.round(Math.exp(lo[1] + f * (hi[1] - lo[1]) + wiggle) * 100) / 100;
      });
    });
    const x0 = dayNum(dates[0]);
    series.__BENCH__ = dates.map((d) => {
      const x = dayNum(d) - x0;
      return Math.round(100 * Math.exp(0.00024 * x + 0.04 * Math.sin(x / 41) + 0.015 * Math.sin(x / 7.3)) * 100) / 100;
    });
    return { dates, series, source: 'demo' };
  }

  root.FT = root.FT || {};
  // Sample plan, used only by the public demo (never in the full app, where settings are the user's).
  const targets = { ticker: { 'EUNL.DE': 30, 'V.US': 12, NVDA: 12, O: 10 }, type: { etf: 60, stock: 40 }, deposit: 500 };
  root.FT.demo = { build, targets };
})(window);
