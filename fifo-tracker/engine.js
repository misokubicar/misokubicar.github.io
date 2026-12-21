/*
 * FIFO Portfolio & Dividend Tracker: calculation engine.
 * Pure functions only (no DOM, no storage), so every number shown in the UI
 * can be traced back to one place.
 */
(function (root) {
  'use strict';

  const EPS = 1e-6;
  const DAY_MS = 86400000;

  const round = (value, decimals) => {
    const f = 10 ** decimals;
    return Math.round(value * f) / f;
  };

  const pad2 = (n) => String(n).padStart(2, '0');

  // ---------------------------------------------------------------------------
  // Basic parsing helpers
  // ---------------------------------------------------------------------------

  // Keeps the exchange suffix (ABEA.DE, AAPL.US), drops spaces and XTB's "_9" suffix.
  function cleanTicker(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw).trim().toUpperCase().replace(/\s+/g, '').replace(/_[0-9]+$/, '');
  }

  // Parses numbers written as 1234.5, 1 234,5, 1.234,5 or 1,234.5.
  function parseNum(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
    if (val === null || val === undefined || val === '') return NaN;
    let s = String(val).trim().replace(/ /g, '').replace(/\s+/g, '');
    if (s === '' || s === '-') return NaN;
    if (s.includes(',') && !s.includes('.')) {
      s = s.replace(',', '.');
    } else if (s.includes(',') && s.includes('.')) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
        s = s.replace(/\./g, '').replace(',', '.');
      } else {
        s = s.replace(/,/g, '');
      }
    }
    s = s.replace(/[^0-9.-]/g, '');
    const parsed = parseFloat(s);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function fromDate(dt) {
    const iso = dt.toISOString();
    return { date: iso.slice(0, 10), datetime: iso.slice(0, 19).replace('T', ' '), ts: dt.getTime() };
  }

  function fromParts(y, mo, d, hh, mm, ss) {
    const date = `${y}-${pad2(mo)}-${pad2(d)}`;
    const time = `${pad2(hh || 0)}:${pad2(mm || 0)}:${pad2(ss || 0)}`;
    const ts = Date.parse(`${date}T${time}Z`);
    if (Number.isNaN(ts)) return null;
    return { date, datetime: `${date} ${time}`, ts };
  }

  // Accepts Date objects, Excel serial numbers, ISO strings and DD.MM.YYYY [HH:mm[:ss]].
  function parseDateTime(input) {
    if (input === null || input === undefined || input === '') return null;
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : fromDate(input);
    if (typeof input === 'number' && input > 20000 && input < 90000) {
      const dt = new Date(Math.round((input - 25569) * DAY_MS));
      return Number.isNaN(dt.getTime()) ? null : fromDate(dt);
    }
    const str = String(input).trim();
    if (!str) return null;
    if (/^\d{5}(\.\d+)?$/.test(str)) return parseDateTime(parseFloat(str));

    let m = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (m) return fromParts(m[1], m[2], m[3], m[4], m[5], m[6]);

    m = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (m) return fromParts(m[3], m[2], m[1], m[4], m[5], m[6]);

    const dt = new Date(str);
    return Number.isNaN(dt.getTime()) ? null : fromDate(dt);
  }

  // Brokers export times in UTC, but the tax year and the 1-year test follow the Slovak
  // calendar: a trade at 23:30 UTC on 31 Dec is already 1 Jan in Bratislava.
  let skFormatter = null;
  function skLocal(ts) {
    if (!Number.isFinite(ts)) return null;
    try {
      skFormatter = skFormatter || new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Bratislava', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      });
      const p = {};
      skFormatter.formatToParts(new Date(ts)).forEach((x) => { p[x.type] = x.value; });
      const date = `${p.year}-${p.month}-${p.day}`;
      return { date, datetime: `${date} ${p.hour}:${p.minute}:${p.second}` };
    } catch (e) {
      return null; // no time zone data: keep the UTC date
    }
  }
  // A parsed UTC time with its date and clock moved to Slovak local time (ts unchanged).
  function utcToSk(dt) {
    if (!dt) return dt;
    const local = skLocal(dt.ts);
    return local ? { ...dt, utcDate: dt.date, ...local } : dt;
  }

  // ---------------------------------------------------------------------------
  // Dates and the Slovak 1-year holding test
  // ---------------------------------------------------------------------------

  const isoMs = (iso) => Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z');

  function localTodayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function addDays(iso, days) {
    const d = new Date(isoMs(iso));
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function daysBetween(fromIso, toIso) {
    return Math.round((isoMs(toIso) - isoMs(fromIso)) / DAY_MS);
  }

  // The sale is exempt when the time between purchase and sale EXCEEDS one year,
  // i.e. from the day after the purchase anniversary. A period counted in years
  // ends on the same-numbered day; if the month has no such day (29 Feb), it ends
  // on the month's last day. This replaces the old "> 365 days" rule, which was
  // one day off whenever a 29 February fell inside the holding period.
  function taxFreeFrom(buyIso) {
    const [y, m, d] = String(buyIso).slice(0, 10).split('-').map(Number);
    const lastDay = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
    const anniversary = Date.UTC(y + 1, m - 1, Math.min(d, lastDay));
    return new Date(anniversary + DAY_MS).toISOString().slice(0, 10);
  }

  // ---------------------------------------------------------------------------
  // FIFO engine
  // ---------------------------------------------------------------------------

  function txTs(tx) {
    return Number.isFinite(tx.ts) ? tx.ts : isoMs(tx.date);
  }

  // Chronological; on an identical timestamp BUY, then SPLIT, then SELL. Trades in the same
  // second (partial fills, one XTB position closed in parts) are ordered by the broker's own
  // key (position / order ID), never by the random import id, so the same exports give the
  // same lots to the cent on every device and after every re-import.
  const TYPE_RANK = { BUY: 0, SPLIT: 1, SELL: 2 };
  const KEY_ORDER = new Intl.Collator('en', { numeric: true });
  function sortTransactions(txs) {
    return [...txs].sort((a, b) => {
      const d = txTs(a) - txTs(b);
      if (d !== 0) return d;
      const r = (TYPE_RANK[a.type] ?? 1) - (TYPE_RANK[b.type] ?? 1);
      if (r !== 0) return r;
      const k = KEY_ORDER.compare(String(a.dedupKey || ''), String(b.dedupKey || ''));
      if (k !== 0) return k;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function storedPrice(prices, ticker) {
    const p = prices ? prices[ticker] : undefined;
    const v = typeof p === 'number' ? p : p && p.eur;
    return Number.isFinite(v) && v > 0 ? v : NaN;
  }

  /**
   * Matches every SELL against the oldest open BUY lots of the same ticker at the
   * same broker (shares bought at XTB can only be sold at XTB).
   */
  function runFifo(transactions, prices, today) {
    const queues = new Map();
    const realized = [];
    const unmatchedSells = [];
    const lastTrade = {};

    for (const tx of sortTransactions(transactions)) {
      const ticker = cleanTicker(tx.ticker);
      const qty = Number(tx.qty);
      const price = Number(tx.priceEur);
      if (!ticker || !(qty > EPS) || !(price >= 0) || !tx.date) continue;

      const key = `${tx.broker}|${ticker}`;
      if (!queues.has(key)) queues.set(key, []);
      const queue = queues.get(key);

      // Stock split: every open lot keeps its purchase date (holding test) and total cost,
      // but gets ratio× more shares at 1/ratio of the price.
      if (tx.type === 'SPLIT') {
        const ratio = Number(tx.ratio);
        if (!(ratio > 0)) continue;
        for (const lot of queue) {
          lot.qty = round(lot.qty * ratio, 9);
          lot.remaining = round(lot.remaining * ratio, 9);
          lot.priceEur /= ratio;
          lot.splitRatio = (lot.splitRatio || 1) * ratio;
        }
        if (lastTrade[ticker] > 0) lastTrade[ticker] /= ratio;
        continue;
      }

      lastTrade[ticker] = price;

      if (tx.type === 'BUY') {
        queue.push({
          id: tx.id,
          date: tx.date,
          ts: txTs(tx),
          broker: tx.broker,
          ticker,
          qty,
          remaining: qty,
          priceEur: price,
        });
        continue;
      }
      if (tx.type !== 'SELL') continue;

      let toSell = qty;
      while (toSell > EPS && queue.length > 0) {
        const lot = queue[0];
        const matched = Math.min(toSell, lot.remaining);
        const freeFrom = taxFreeFrom(lot.date);
        const buyValue = matched * lot.priceEur;
        const sellValue = matched * price;
        realized.push({
          sellId: tx.id,
          lotId: lot.id,
          sellDate: tx.date,
          buyDate: lot.date,
          year: tx.date.slice(0, 4),
          ticker,
          broker: tx.broker,
          qty: round(matched, 9),
          buyPriceEur: lot.priceEur,
          sellPriceEur: price,
          buyValue,
          sellValue,
          pl: sellValue - buyValue,
          daysHeld: daysBetween(lot.date, tx.date),
          taxFree: tx.date >= freeFrom,
          taxFreeFrom: freeFrom,
        });
        lot.remaining = round(lot.remaining - matched, 9);
        toSell = round(toSell - matched, 9);
        if (lot.remaining <= EPS) queue.shift();
      }
      if (toSell > EPS) {
        unmatchedSells.push({ id: tx.id, date: tx.date, ticker, broker: tx.broker, qty: toSell });
      }
    }

    const openLots = [];
    const posMap = new Map();
    const brokerValues = {};
    let totalValue = 0;
    let totalCost = 0;
    let taxFreeValue = 0;

    for (const queue of queues.values()) {
      for (const lot of queue) {
        if (lot.remaining <= EPS) continue;
        const ticker = lot.ticker;
        const stored = storedPrice(prices, ticker);
        const priceSrc = Number.isFinite(stored) ? (prices[ticker].src || 'manual') : 'trade';
        const currentPrice = Number.isFinite(stored) ? stored : lastTrade[ticker];
        const freeFrom = taxFreeFrom(lot.date);
        const isFree = today >= freeFrom;
        const costBasis = lot.remaining * lot.priceEur;
        const marketValue = lot.remaining * currentPrice;
        const unrealized = marketValue - costBasis;

        openLots.push({
          ...lot,
          currentPrice,
          costBasis,
          marketValue,
          unrealized,
          unrealizedPct: costBasis > 0 ? (unrealized / costBasis) * 100 : 0,
          daysHeld: daysBetween(lot.date, today),
          taxFreeFrom: freeFrom,
          isFree,
          daysLeft: isFree ? 0 : daysBetween(today, freeFrom),
        });

        totalValue += marketValue;
        totalCost += costBasis;
        if (isFree) taxFreeValue += marketValue;
        brokerValues[lot.broker] = (brokerValues[lot.broker] || 0) + marketValue;

        if (!posMap.has(ticker)) {
          posMap.set(ticker, {
            ticker,
            brokers: new Set(),
            qty: 0,
            costBasis: 0,
            marketValue: 0,
            taxFreeValue: 0,
            currentPrice,
            priceSrc,
            priceAt: prices && prices[ticker] && prices[ticker].at ? prices[ticker].at : '',
          });
        }
        const p = posMap.get(ticker);
        p.brokers.add(lot.broker);
        p.qty = round(p.qty + lot.remaining, 9);
        p.costBasis += costBasis;
        p.marketValue += marketValue;
        if (isFree) p.taxFreeValue += marketValue;
      }
    }

    const positions = Array.from(posMap.values())
      .map((p) => {
        const unrealized = p.marketValue - p.costBasis;
        return {
          ...p,
          brokers: Array.from(p.brokers).sort(),
          avgCost: p.qty > 0 ? p.costBasis / p.qty : 0,
          unrealized,
          unrealizedPct: p.costBasis > 0 ? (unrealized / p.costBasis) * 100 : 0,
          weightPct: totalValue > 0 ? (p.marketValue / totalValue) * 100 : 0,
          taxFreePct: p.marketValue > 0 ? (p.taxFreeValue / p.marketValue) * 100 : 0,
        };
      })
      .sort((a, b) => b.marketValue - a.marketValue);

    openLots.sort((a, b) => a.ts - b.ts);
    // Buys of the same ticker at the same broker on the same day share the holding test,
    // so they are shown as one lot (weighted average cost).
    const dayLots = [];
    const dayIndex = new Map();
    for (const lot of openLots) {
      const key = `${lot.broker}|${lot.ticker}|${lot.date}`;
      if (!dayIndex.has(key)) {
        dayIndex.set(key, dayLots.length);
        dayLots.push({ ...lot, buys: 1 });
        continue;
      }
      const g = dayLots[dayIndex.get(key)];
      g.remaining = round(g.remaining + lot.remaining, 6);
      g.costBasis += lot.costBasis;
      g.marketValue += lot.marketValue;
      g.unrealized = g.marketValue - g.costBasis;
      g.unrealizedPct = g.costBasis > 0 ? (g.unrealized / g.costBasis) * 100 : 0;
      g.priceEur = g.remaining > 0 ? g.costBasis / g.remaining : g.priceEur;
      g.buys += 1;
    }
    realized.sort((a, b) => b.sellDate.localeCompare(a.sellDate) || b.buyDate.localeCompare(a.buyDate));

    const unrealized = totalValue - totalCost;
    return {
      openLots: dayLots,
      rawLots: openLots,
      realized,
      positions,
      unmatchedSells,
      summary: {
        totalValue,
        totalCost,
        unrealized,
        unrealizedPct: totalCost > 0 ? (unrealized / totalCost) * 100 : 0,
        taxFreeValue,
        taxFreePct: totalValue > 0 ? (taxFreeValue / totalValue) * 100 : 0,
        realizedPL: realized.reduce((acc, r) => acc + r.pl, 0),
        brokerValues,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Reports
  // ---------------------------------------------------------------------------

  function taxReport(realized, year) {
    const rows = realized.filter((r) => year === 'ALL' || r.year === year);
    const exempt = { proceeds: 0, cost: 0, pl: 0, count: 0 };
    const taxable = { proceeds: 0, cost: 0, pl: 0, count: 0 };
    const taxablePerYear = {};
    for (const r of rows) {
      const bucket = r.taxFree ? exempt : taxable;
      bucket.proceeds += r.sellValue;
      bucket.cost += r.buyValue;
      bucket.pl += r.pl;
      bucket.count += 1;
      if (!r.taxFree) taxablePerYear[r.year] = (taxablePerYear[r.year] || 0) + r.pl;
    }
    return {
      rows,
      exempt,
      taxable,
      // Gains and losses from taxable sales offset each other within ONE year; a yearly
      // loss is not deductible and does not carry over, so each year is floored at zero.
      taxableBase: Object.values(taxablePerYear).reduce((acc, pl) => acc + Math.max(0, pl), 0),
      totalPL: exempt.pl + taxable.pl,
    };
  }

  function dividendReport(dividends, year, ratePct) {
    const rate = Math.max(0, Number(ratePct) || 0) / 100;
    const rows = dividends
      .filter((d) => year === 'ALL' || String(d.date).startsWith(year))
      .map((d) => {
        const gross = Number(d.grossEur) || 0;
        const tax = Number(d.taxEur) || 0;
        const net = Number.isFinite(Number(d.netEur)) ? Number(d.netEur) : Math.max(0, gross - tax);
        return { ...d, gross, tax, net, ratePct: gross > 0 ? (tax / gross) * 100 : 0, topup: Math.max(0, gross * rate - tax) };
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    const byMonth = {};
    const byTicker = {};
    const sum = { gross: 0, tax: 0, net: 0, topup: 0 };
    for (const r of rows) {
      sum.gross += r.gross;
      sum.tax += r.tax;
      sum.net += r.net;
      sum.topup += r.topup;
      const ym = r.date.slice(0, 7);
      byMonth[ym] = (byMonth[ym] || 0) + r.net;
      byTicker[r.ticker] = (byTicker[r.ticker] || 0) + r.net;
    }
    return { rows, sum, byMonth, byTicker, avgRatePct: sum.gross > 0 ? (sum.tax / sum.gross) * 100 : 0 };
  }

  // Cost basis of open positions at the end of each month (buys minus FIFO cost of sales).
  function investedSeries(transactions, realized, today) {
    if (!transactions.length) return [];
    const deltas = {};
    for (const tx of transactions) {
      if (tx.type !== 'BUY') continue;
      const ym = tx.date.slice(0, 7);
      deltas[ym] = (deltas[ym] || 0) + tx.qty * tx.priceEur;
    }
    for (const r of realized) {
      const ym = r.sellDate.slice(0, 7);
      deltas[ym] = (deltas[ym] || 0) - r.buyValue;
    }
    const months = Object.keys(deltas).sort();
    if (!months.length) return [];
    const out = [];
    let [y, m] = months[0].split('-').map(Number);
    const end = today.slice(0, 7);
    let running = 0;
    for (let guard = 0; guard < 600; guard++) {
      const ym = `${y}-${pad2(m)}`;
      running += deltas[ym] || 0;
      out.push({ month: ym, value: Math.max(0, running) });
      if (ym >= end) break;
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return out;
  }

  // Annualised money-weighted return. Bisection is slower than Newton but cannot diverge.
  function xirr(flows) {
    const clean = flows
      .filter((f) => Number.isFinite(f.amount) && Math.abs(f.amount) > 1e-9 && f.date)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (clean.length < 2) return null;
    if (!clean.some((f) => f.amount < 0) || !clean.some((f) => f.amount > 0)) return null;
    const t0 = isoMs(clean[0].date);
    const years = clean.map((f) => (isoMs(f.date) - t0) / (365 * DAY_MS));
    const npv = (r) => clean.reduce((s, f, i) => s + f.amount / Math.pow(1 + r, years[i]), 0);
    let lo = -0.9999;
    let hi = 10;
    let fLo = npv(lo);
    const fHi = npv(hi);
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) return null;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      const fMid = npv(mid);
      if (Math.abs(fMid) < 1e-7 || hi - lo < 1e-9) return mid;
      if (fLo * fMid < 0) {
        hi = mid;
      } else {
        lo = mid;
        fLo = fMid;
      }
    }
    return (lo + hi) / 2;
  }

  // ---------------------------------------------------------------------------
  // Time-weighted return (TWR) from daily price history
  // ---------------------------------------------------------------------------

  const BENCH_KEY = '__BENCH__';

  /**
   * Published Google Sheet (or any CSV) in wide format:
   * Date | TICKER1 | TICKER2 | ... | __BENCH__   (prices in EUR)
   */
  function parseHistory(rows, fields) {
    if (!fields || fields.length < 2) return null;
    const dateCol = fields[0];
    const tickers = fields.slice(1).map((f) => (f === BENCH_KEY ? BENCH_KEY : cleanTicker(f))).filter(Boolean);
    const cols = fields.slice(1);
    const points = [];
    for (const row of rows) {
      const dt = parseDateTime(row[dateCol]);
      if (!dt) continue;
      const vals = cols.map((c) => {
        const v = parseNum(row[c]);
        return v > 0 ? v : null;
      });
      points.push({ date: dt.date, vals });
    }
    points.sort((a, b) => a.date.localeCompare(b.date));
    const dates = [];
    const series = {};
    tickers.forEach((tk) => { series[tk] = []; });
    let lastDate = '';
    for (const p of points) {
      if (p.date === lastDate) continue;
      lastDate = p.date;
      dates.push(p.date);
      tickers.forEach((tk, i) => series[tk].push(p.vals[i]));
    }
    if (!dates.length) return null;
    return { dates, series };
  }

  /**
   * Daily TWR of the securities portfolio. Buys are external inflows, sale proceeds
   * outflows, net dividends count as return. On a day with trades the portfolio is first
   * revalued at the trade prices (A), then flows are applied and it runs to the close (B):
   *   r_d = (V_pre / V_{d-1}) * ((V_d + D_d) / (V_pre - S_d + B_d)) - 1
   * Sub-period returns are chain-linked, so deposit timing does not affect the result.
   * The last point is valued with the current prices so it matches the KPIs.
   */
  function twrSeries(transactions, dividends, history, prices, today) {
    if (!history || !history.dates || !history.dates.length || !transactions.length) return null;
    const all = sortTransactions(transactions).filter((t) => t.qty > 0 && t.priceEur >= 0);
    // Price history from Google Finance is split-adjusted, so every trade is expressed in
    // today's share units: quantity × (product of all LATER splits of that holding).
    const splitList = all.filter((t) => t.type === 'SPLIT' && t.ratio > 0);
    const laterFactor = (t) => splitList
      .filter((s) => s.broker === t.broker && cleanTicker(s.ticker) === cleanTicker(t.ticker) && txTs(s) > txTs(t))
      .reduce((f, s) => f * s.ratio, 1);
    const txs = all.filter((t) => t.type === 'BUY' || t.type === 'SELL').map((t) => {
      const f = splitList.length ? laterFactor(t) : 1;
      return f === 1 ? t : { ...t, qty: t.qty * f, priceEur: t.priceEur / f };
    });
    if (!txs.length) return null;
    const firstDate = txs[0].date;
    // Trade days are points of their own: with weekly prices a trade then still belongs to its
    // own month and year (money in / out per calendar period). The TWR itself does not change:
    // on a trade day the other holdings keep their last close, so the next point carries the move.
    const tradeDays = new Set(txs.map((t) => t.date).filter((d) => d <= today));
    let dates = Array.from(new Set([...history.dates.filter((d) => d >= firstDate && d <= today), ...tradeDays])).sort();
    if (!dates.length || dates[0] > firstDate) dates = [firstDate, ...dates];
    if (dates[dates.length - 1] < today) dates.push(today);

    const idxOf = {};
    history.dates.forEach((d, i) => { idxOf[d] = i; });
    // Bucket an event onto the first evaluation date >= its own date.
    const bucket = (date) => {
      let lo = 0;
      let hi = dates.length - 1;
      if (date > dates[hi]) return hi;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (dates[mid] < date) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const flowsAt = new Map();
    for (const t of txs) {
      const i = bucket(t.date);
      if (!flowsAt.has(i)) flowsAt.set(i, []);
      flowsAt.get(i).push(t);
    }
    const divAt = new Map();
    for (const d of dividends) {
      if (d.date < firstDate || d.date > today) continue;
      const i = bucket(d.date);
      divAt.set(i, (divAt.get(i) || 0) + (Number(d.netEur) || 0));
    }

    const qty = {};
    const lastPx = {};
    const tradePx = {};
    const gapDays = {};
    let lastPositive = 0;
    const missing = new Set();
    const bench = history.series[BENCH_KEY] || null;
    let benchBase = null;
    let prevValue = 0;
    let index = 1;
    let netInvested = 0;
    let peak = 1;
    let maxDrawdown = 0;
    const points = [];

    dates.forEach((date, i) => {
      const hi = idxOf[date];
      // Exact TWR around trades: first revalue what was held before the trades at the trade
      // prices (sub-period A), then apply buys/sales and run to the close (sub-period B).
      const dayTrades = flowsAt.get(i) || [];
      const dayTradePx = {};
      for (const t of dayTrades) {
        const tk = cleanTicker(t.ticker);
        if (dayTradePx[tk] === undefined) dayTradePx[tk] = t.priceEur;
      }
      let preValue = 0;
      for (const [tk, q] of Object.entries(qty)) {
        if (Math.abs(q) <= EPS) continue;
        const px = dayTradePx[tk] !== undefined ? dayTradePx[tk] : lastPx[tk];
        preValue += q * (px || 0);
      }

      let bought = 0;
      let sold = 0;
      for (const t of dayTrades) {
        const tk = cleanTicker(t.ticker);
        const amount = t.qty * t.priceEur;
        qty[tk] = round((qty[tk] || 0) + (t.type === 'BUY' ? t.qty : -t.qty), 9);
        if (t.type === 'BUY') bought += amount;
        else sold += amount;
        // A trade is a real market price that day; it is used when history has no price.
        tradePx[tk] = t.priceEur;
      }
      const flow = bought - sold;
      netInvested += flow;

      let value = 0;
      for (const [tk, q] of Object.entries(qty)) {
        if (Math.abs(q) <= EPS) continue;
        let px = null;
        const isLast = i === dates.length - 1;
        const current = storedPrice(prices, tk);
        if (isLast && Number.isFinite(current)) px = current;
        else if (hi !== undefined && history.series[tk] && history.series[tk][hi] > 0) px = history.series[tk][hi];
        else if (tradePx[tk] !== undefined) px = tradePx[tk];
        if (px !== null) lastPx[tk] = px;
        if (!history.series[tk]) missing.add(tk);
        else if (hi !== undefined && !(history.series[tk][hi] > 0)) gapDays[tk] = (gapDays[tk] || 0) + 1;
        value += q * (lastPx[tk] || 0);
      }
      for (const k of Object.keys(tradePx)) delete tradePx[k];

      const div = divAt.get(i) || 0;
      const rA = prevValue > EPS ? preValue / prevValue : 1;
      const baseB = preValue - sold + bought;
      let rB;
      if (baseB > EPS) rB = (value + div) / baseB;
      else {
        // Everything was sold: a later dividend counts against the last invested value.
        const ref = preValue > EPS ? preValue : lastPositive;
        rB = 1 + (div > 0 && ref > EPS ? div / ref : 0);
      }
      const r = rA * rB - 1;
      index *= 1 + r;
      peak = Math.max(peak, index);
      maxDrawdown = Math.min(maxDrawdown, index / peak - 1);

      let benchIndex = null;
      if (bench) {
        let bpx = hi !== undefined ? bench[hi] : null;
        if (!(bpx > 0)) {
          for (let k = (hi === undefined ? history.dates.length : hi) - 1; k >= 0; k--) {
            if (bench[k] > 0 && history.dates[k] <= date) { bpx = bench[k]; break; }
          }
        }
        if (bpx > 0) {
          if (benchBase === null) benchBase = bpx;
          benchIndex = bpx / benchBase;
        }
      }

      points.push({ date, value, netInvested, flow, dividend: div, index, benchIndex });
      prevValue = value;
      if (value > EPS) lastPositive = value;
    });
    // A history column that is blank on more than 5 held days is treated as incomplete.
    Object.entries(gapDays).forEach(([tk, n]) => { if (n > 5) missing.add(tk); });

    return { points, maxDrawdown, missing: Array.from(missing) };
  }

  // Return between the last point BEFORE `fromIso` (or the first point) and the last point.
  function periodReturn(points, fromIso, key = 'index') {
    if (!points || points.length < 2) return null;
    let base = null;
    for (const p of points) {
      if (p.date < fromIso) base = p;
      else break;
    }
    if (!base) {
      if (fromIso > points[0].date) return null;
      base = { [key]: 1 };
    }
    const end = points[points.length - 1][key];
    const start = base[key];
    if (!(start > 0) || !(end > 0)) return null;
    return end / start - 1;
  }

  // First day of a chart period ending today: 1M, 3M, YTD, 1Y, 3Y, 5Y, 10Y (null = everything).
  const PERIOD_MONTHS = { '1M': 1, '3M': 3, '1Y': 12, '3Y': 36, '5Y': 60, '10Y': 120 };
  function periodStart(key, today) {
    const [y, m, d] = today.split('-').map(Number);
    if (key === 'YTD') return `${y}-01-01`;
    const months = PERIOD_MONTHS[key];
    if (!months) return null;
    const total = y * 12 + (m - 1) - months;
    const yy = Math.floor(total / 12);
    const mm = total % 12;
    // 31 March minus one month = 28/29 February, never 3 March.
    const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
    return `${yy}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
  }

  /**
   * The TWR points of one period, rebased so the period starts at 0 %. The base is the last
   * point before `fromIso` (same rule as periodReturn); without one the period starts at the
   * very beginning (index 1). The benchmark is rebased the same way; when its history starts
   * later, from its first known price.
   *   returns { base, points: [{ date, value, netInvested, twr, bench }], twr, bench }
   */
  function periodView(points, fromIso) {
    if (!points || !points.length) return null;
    let base = null;
    let start = 0;
    if (fromIso) {
      for (let i = 0; i < points.length; i++) {
        if (points[i].date < fromIso) { base = points[i]; start = i; } else break;
      }
    }
    const slice = base ? points.slice(start) : points;
    const baseIndex = base ? base.index : 1;
    let benchBase = base && base.benchIndex > 0 ? base.benchIndex : null;
    let benchFrom = benchBase ? base.date : null;
    if (!benchBase) {
      const firstB = slice.find((p) => p.benchIndex > 0);
      // Without a base point the whole history counts: the benchmark index already starts at 1.
      benchBase = firstB ? (base ? firstB.benchIndex : 1) : null;
      benchFrom = firstB ? firstB.date : null;
    }
    const out = slice.map((p) => ({
      date: p.date,
      value: p.value,
      netInvested: p.netInvested,
      dividend: p.dividend || 0,
      twr: baseIndex > 0 ? p.index / baseIndex - 1 : null,
      bench: benchBase && p.benchIndex > 0 ? p.benchIndex / benchBase - 1 : null,
    }));
    const lastP = out[out.length - 1];
    return {
      from: base ? base.date : points[0].date,
      // The benchmark can start later than the portfolio (shorter price history).
      benchFrom,
      to: lastP.date,
      points: out,
      twr: lastP.twr,
      bench: lastP.bench,
    };
  }

  function annualize(totalReturn, fromIso, toIso) {
    const years = daysBetween(fromIso, toIso) / 365.25;
    if (totalReturn === null || years < 1) return null;
    return Math.pow(1 + totalReturn, 1 / years) - 1;
  }

  // Calendar-year TWR (portfolio and benchmark), partial first/last year included.
  function yearlyReturns(points) {
    if (!points || points.length < 2) return [];
    const out = [];
    const years = Array.from(new Set(points.map((p) => p.date.slice(0, 4))));
    for (const y of years) {
      const inYear = points.filter((p) => p.date.slice(0, 4) === y);
      const before = points.filter((p) => p.date < `${y}-01-01`);
      const start = before.length ? before[before.length - 1] : { index: 1, benchIndex: inYear[0].benchIndex };
      const end = inYear[inYear.length - 1];
      out.push({
        year: y,
        twr: start.index > 0 ? end.index / start.index - 1 : null,
        bench: start.benchIndex > 0 && end.benchIndex > 0 ? end.benchIndex / start.benchIndex - 1 : null,
        partial: !before.length || y === points[points.length - 1].date.slice(0, 4),
      });
    }
    return out.reverse();
  }

  /**
   * Calendar months and years from TWR points (twrSeries().points).
   * Each period starts at the last point before it; the very first period starts from nothing
   * (value 0, index 1), exactly like yearlyReturns.
   *   profit = value at the end − value at the start − money put in (buys − sales) + dividends
   * so the profits of all periods add up to: last value − net money put in + all dividends.
   *   returns { months: [row], years: [row] }, oldest first
   *   row = { key, twr, bench, profit, flow, dividends, value, netInvested, partial }
   */
  function periodTable(points) {
    if (!points || points.length < 2) return { months: [], years: [] };
    const firstDate = points[0].date;
    const lastDate = points[points.length - 1].date;
    const monthEnd = (ym) => {
      const [y, m] = ym.split('-').map(Number);
      return `${ym}-${pad2(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
    };
    const group = (len) => {
      const out = [];
      let prev = null;
      let i = 0;
      while (i < points.length) {
        const key = points[i].date.slice(0, len);
        let j = i;
        let div = 0;
        while (j < points.length && points[j].date.slice(0, len) === key) {
          div += Number(points[j].dividend) || 0;
          j += 1;
        }
        const end = points[j - 1];
        const start = prev || { value: 0, netInvested: 0, index: 1, benchIndex: points[i].benchIndex };
        const flow = end.netInvested - start.netInvested;
        const firstDay = len === 4 ? `${key}-01-01` : `${key}-01`;
        const lastDay = len === 4 ? `${key}-12-31` : monthEnd(key);
        out.push({
          key,
          twr: start.index > 0 && end.index > 0 ? end.index / start.index - 1 : null,
          bench: start.benchIndex > 0 && end.benchIndex > 0 ? end.benchIndex / start.benchIndex - 1 : null,
          profit: end.value - start.value - flow + div,
          flow,
          dividends: div,
          value: end.value,
          netInvested: end.netInvested,
          partial: (!prev && firstDate > firstDay) || (j === points.length && lastDate < lastDay),
        });
        prev = end;
        i = j;
      }
      return out;
    };
    return { months: group(7), years: group(4) };
  }

  // Google Sheet that produces the wide history table. Dates are written as ISO text
  // so the published CSV does not depend on the sheet's locale.
  function historySheet(tickers, mappings, startIso, benchSymbol, meta) {
    const [y, m, d] = startIso.split('-').map(Number);
    const start = `DATE(${y},${m},${d})`;
    const gf = (symbol) => `QUERY(GOOGLEFINANCE("${symbol}","close",${start}-10,TODAY()),"select * offset 1",0)`;
    const look = (symbol) => `VLOOKUP(DATEVALUE($A$2:$A)+0.99,${gf(symbol)},2,TRUE)`;
    const col = (symbol, currency, divider) => {
      let expr = look(symbol);
      if (divider === 100) expr = `${expr}/100`;
      if (GOOGLE_CURRENCIES.includes(currency) && currency !== 'EUR') {
        expr = `${expr}*${look(`CURRENCY:${currency === 'GBX' ? 'GBP' : currency}EUR`)}`;
      }
      return `=ARRAYFORMULA(IF($A$2:$A="","",IFERROR(ROUND(${expr},4),"")))`;
    };
    const header = ['Date', ...tickers, BENCH_KEY];
    const dateFormula = `=ARRAYFORMULA(TEXT(WORKDAY(${start}-1,SEQUENCE(NETWORKDAYS(${start},TODAY()))),"yyyy-mm-dd"))`;
    const bench = cleanMapping({ symbol: benchSymbol || 'ETR:VWCE', currency: 'EUR', divider: 1 });
    const formulas = [
      dateFormula,
      ...tickers.map((tk) => {
        const cfg = inferGoogleMapping(tk, mappings, meta);
        return col(cfg.symbol, cfg.currency, cfg.divider);
      }),
      col(bench.symbol, benchSymbol && /^(NASDAQ|NYSE|NYSEARCA|INDEXSP|INDEXNASDAQ|INDEXDJX):/i.test(bench.symbol) ? 'USD' : 'EUR', 1),
    ];
    return [header.join('\t'), formulas.join('\t')].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Per-ticker performance, sale simulation, tax tips, tax filing summary,
  // dividend forecast, currency / country exposure
  // ---------------------------------------------------------------------------

  const SUFFIX_COUNTRY = {
    '.US': 'US', '.DE': 'DE', '.UK': 'GB', '.L': 'GB', '.FR': 'FR', '.NL': 'NL', '.IT': 'IT', '.ES': 'ES',
    '.PL': 'PL', '.CH': 'CH', '.SW': 'CH', '.CZ': 'CZ', '.DK': 'DK', '.BE': 'BE', '.PT': 'PT', '.FI': 'FI',
    '.SE': 'SE', '.NO': 'NO', '.AT': 'AT', '.IE': 'IE',
  };

  // Asset class: manual choice wins; then crypto (ETPs on Bitcoin/Ether...), ETF, stock.
  const CRYPTO_TICKERS = ['IB1T', 'BTCE', 'VBTC', 'ZETH', 'BTCW', 'ETHW', 'ABTC', 'AETH', 'BITC', 'ETHE', 'GBTC', 'IBIT', 'FBTC', 'BTC', 'ETH'];
  // Trading 212 drops "ETF" from fund names but marks share classes: "(Acc)", "(Dist)".
  const ETF_NAME = /\b(ETF|ETC|ETN|ETP|UCITS)\b|\((Acc|Dist|Inc)\)|iShares|Vanguard|Xtrackers|Amundi|SPDR|WisdomTree|Lyxor|VanEck|Global X|HANetf|KraneShares|Avantis|First Trust|Ossiam|Legal & General|L&G /i;
  const CRYPTO_NAME = /bitcoin|ethereum|\bether\b|crypto|solana|\bXRP\b|cardano|polkadot|litecoin/i;
  // Known instruments (instruments.js): sector, verified ISIN and, for ADRs/GDRs and holding
  // companies, the country the business is really from.
  const INSTRUMENT_BY_SYMBOL = {};
  const INSTRUMENT_BY_ISIN = {};
  for (const [syms, isin, sector, country] of (root.FT && root.FT.instruments) || []) {
    const fund = sector.startsWith('etf') || sector === 'crypto';
    const entry = { isin, sector, country: country || '', primary: syms[0], fund };
    syms.forEach((s) => { INSTRUMENT_BY_SYMBOL[s] = entry; });
    if (isin) INSTRUMENT_BY_ISIN[isin] = entry;
  }
  const entryCountry = (e) => e.country || (e.isin ? e.isin.slice(0, 2) : e.fund ? '' : 'US');
  // Irish-domiciled companies (most other IE ISINs are funds).
  const IE_STOCKS = ['IE00B4BNMY34', 'IE00BTN1Y115', 'IE000S9YS762', 'IE00B8KQN827', 'IE00BK9ZQ967', 'IE00BY7QL619',
    'IE00BKVD2N49', 'IE00BLP1HW54', 'IE00BFY8C754', 'IE00BWT6H894', 'IE00028FXN24', 'IE0001827041', 'IE00BYTBXV33',
    'IE0004906560', 'IE0004927939', 'IE00BF0L3536', 'IE00BD1RP616', 'IE00BFRT3W74', 'IE00BLS09M33', 'IE00BDB6Q211',
    'IE00B4Q5ZN47', 'IE00BGH1M568', 'IE0000669501', 'IE0005711209', 'IE00BLNN3691', 'IE00BJ3V9050'];

  function instrumentOf(ticker, meta) {
    const tk = cleanTicker(ticker);
    const m = (meta && meta[tk]) || {};
    if (m.isin && INSTRUMENT_BY_ISIN[m.isin]) return INSTRUMENT_BY_ISIN[m.isin];
    const exact = INSTRUMENT_BY_SYMBOL[tk];
    if (m.isin) {
      // The broker gave an ISIN the list does not have: trust the symbol only for an entry
      // without an ISIN, and only for a US listing in USD or a UCITS fund (IE/LU).
      const e = exact;
      if (!e || e.isin) return null;
      if (e.fund) return /^(IE|LU)/.test(m.isin) ? e : null;
      return m.currency === 'USD' && !/^(IE|LU)/.test(m.isin) ? e : null;
    }
    if (exact) return exact;
    // XTB adds the exchange (NVD.DE, ABEA.DE, EUNL.DE, AZN.US).
    const sm = tk.match(/^(.+)(\.[A-Z]{2,3})$/);
    if (!sm) return null;
    const e = INSTRUMENT_BY_SYMBOL[sm[1]];
    if (!e) return null;
    const usIsin = !e.isin || /^US/.test(e.isin);
    // US listing: US companies, ADRs and US funds; never a European company or a UCITS fund.
    if (sm[2] === '.US') return usIsin && !(e.fund && entryCountry(e) !== 'US' && e.isin) ? e : null;
    // European exchanges: UCITS funds, US companies (NVD.DE), others only on their home exchange.
    if (e.fund) return entryCountry(e) === 'US' ? null : e;
    if (entryCountry(e) === 'US') return e;
    return SUFFIX_COUNTRY[sm[2]] === entryCountry(e) ? e : null;
  }

  function assetTypeOf(ticker, meta) {
    const m = (meta && meta[ticker]) || {};
    if (m.assetType === 'stock' || m.assetType === 'etf' || m.assetType === 'crypto') return m.assetType;
    const known = instrumentOf(ticker, meta);
    if (known) return known.sector === 'crypto' ? 'crypto' : known.sector.startsWith('etf') ? 'etf' : 'stock';
    const base = ticker.replace(/\.[A-Z]{1,3}$/, '');
    const name = String(m.name || '');
    const cat = String(m.category || '').toUpperCase();
    if (CRYPTO_TICKERS.includes(base) || CRYPTO_NAME.test(name) || cat === 'CRT' || cat === 'CRYPTO') return 'crypto';
    if (cat.includes('ETF') || ETF_NAME.test(name)) return 'etf';
    // Irish and Luxembourg funds (UCITS) carry IE/LU ISINs; Irish companies are listed above.
    if (/^IE/.test(m.isin || '') && !IE_STOCKS.includes(m.isin)) return 'etf';
    return 'stock';
  }

  // Broad-market funds (world, S&P 500, Europe, emerging markets); everything else is "other".
  const BROAD_ETF = /all[- ]world|msci world|ftse all|acwi|s&p 500|core s&p|euro ?stoxx 50|stoxx europe 600|msci europe\b|msci usa\b|total (world|market)|developed world|emerging markets|msci em\b|prime global/i;

  // Sector: manual choice wins; then the built-in list; ETFs and crypto get their own groups.
  function sectorOf(ticker, meta) {
    const m = (meta && meta[ticker]) || {};
    if (m.sector) return m.sector;
    const type = assetTypeOf(ticker, meta);
    if (type === 'crypto') return 'crypto';
    const known = instrumentOf(ticker, meta);
    const knownFund = Boolean(known && (known.sector.startsWith('etf') || known.sector === 'crypto'));
    if (type === 'etf') {
      if (known && known.sector.startsWith('etf')) return known.sector;
      return BROAD_ETF.test(m.name || '') ? 'etfBroad' : 'etfOther';
    }
    return known && !knownFund ? known.sector : '';
  }

  // Issuer country for tax and exposure: the built-in list knows where ADRs/GDRs really
  // come from (TSM → TW); otherwise the ISIN prefix (ETFs → fund domicile, e.g. IE),
  // else the ticker suffix.
  function countryOf(ticker, meta) {
    const known = instrumentOf(ticker, meta);
    if (known && known.country) return known.country;
    const isin = meta && meta[ticker] && meta[ticker].isin;
    if (isin && /^[A-Z]{2}/.test(isin)) return isin.slice(0, 2);
    if (known && entryCountry(known)) return entryCountry(known);
    for (const [suf, c] of Object.entries(SUFFIX_COUNTRY)) if (ticker.endsWith(suf)) return c;
    return '';
  }

  // Quote currency of the listing (not the economic exposure of an ETF).
  function currencyOf(ticker, meta) {
    const cur = meta && meta[ticker] && meta[ticker].currency;
    if (cur) return cur === 'GBX' ? 'GBP' : cur;
    for (const [suf, cfg] of Object.entries(SUFFIX_MAP)) if (ticker.endsWith(suf)) return cfg.cur === 'GBX' ? 'GBP' : cfg.cur;
    return '';
  }

  // ---------------------------------------------------------------------------
  // ETF X-ray: what the portfolio holds when funds are split into their companies
  // (etf-holdings.js), and the concentration limits measured on it.
  // ---------------------------------------------------------------------------

  const ETF_DATA = (root.FT && root.FT.etf) || { companies: [], funds: [] };
  const ETF_FUND_BY_SYMBOL = {};
  ETF_DATA.funds.forEach((f) => f.symbols.forEach((s) => { ETF_FUND_BY_SYMBOL[s] = f; }));
  const COMPANY_BY_ISIN = {};
  const COMPANY_BY_SYMBOL = {}; // 'US:NVDA'
  ETF_DATA.companies.forEach(([, country, symbols, isins], i) => {
    symbols.split(' ').filter(Boolean).forEach((s) => { COMPANY_BY_SYMBOL[`${country}:${s}`] = i; });
    isins.split(' ').filter(Boolean).forEach((s) => { COMPANY_BY_ISIN[s] = i; });
  });
  // Money-market and ultrashort bond funds: cash-like, no companies inside. Symbol -> currency.
  const CASH_FUNDS = { XEON: 'EUR', ERNX: 'EUR' };
  const EURO_COUNTRIES = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK', 'BG'];
  const COUNTRY_CCY = {
    US: 'USD', JP: 'JPY', GB: 'GBP', CA: 'CAD', CH: 'CHF', AU: 'AUD', CN: 'CNY', HK: 'HKD', TW: 'TWD', IN: 'INR', KR: 'KRW', SE: 'SEK',
    DK: 'DKK', NO: 'NOK', SG: 'SGD', IL: 'ILS', NZ: 'NZD', BR: 'BRL', MX: 'MXN', ZA: 'ZAR', SA: 'SAR', AE: 'AED', TH: 'THB', MY: 'MYR',
    ID: 'IDR', PL: 'PLN', CZ: 'CZK', HU: 'HUF', TR: 'TRY', PH: 'PHP', CL: 'CLP', QA: 'QAR', KW: 'KWD',
  };
  const currencyOfCountry = (c) => (EURO_COUNTRIES.includes(c) ? 'EUR' : COUNTRY_CCY[c] || '');

  // Symbol the built-in list files the instrument under (EUNL.DE -> EUNL, ABEA.DE -> GOOGL).
  const primarySymbol = (ticker, meta) => {
    const known = instrumentOf(ticker, meta);
    return known ? known.primary : cleanTicker(ticker).replace(/\.[A-Z]{2,3}$/, '');
  };

  // Asian exchanges use numbers (Tencent = 700): show the letter symbol of its receipt, or none.
  const shownSymbol = (co) => co[2].split(' ').find((s) => /^[A-Z]/.test(s)) || '';

  /** Contents of a fund, or null when its holdings are not in the list. */
  function fundContents(ticker, meta) {
    return assetTypeOf(ticker, meta) === 'etf' ? ETF_FUND_BY_SYMBOL[primarySymbol(ticker, meta)] || null : null;
  }

  // US listings (ADRs) of companies filed under their home exchange, and companies the built-in
  // list files under another country than the fund data. Nothing is guessed from a symbol alone:
  // the same letters often belong to a different company abroad (MC = LVMH in Paris, Moelis in New York).
  const ADR_US = {
    SAP: 'DE:SAP', RIO: 'GB:RIO', BHP: 'AU:BHP', AZN: 'GB:AZN', SHEL: 'GB:SHEL', GSK: 'GB:GSK', BP: 'GB:BP.', UL: 'GB:ULVR', HSBC: 'GB:HSBA',
    BTI: 'GB:BATS', TTE: 'FR:TTE', SNY: 'FR:SAN', SAN: 'ES:SAN', UBS: 'CH:UBSG', ING: 'NL:INGA', MUFG: 'JP:8306', ARM: 'GB:ARM', SPOT: 'SE:SPOT',
    PDD: 'CN:PDD', SHOP: 'CA:SHOP', ENB: 'CA:ENB', CNI: 'CA:CNR', CP: 'CA:CP', RY: 'CA:RY', TD: 'CA:TD', BNS: 'CA:BNS', BMO: 'CA:BMO',
  };
  const FILED_AS = { AIR: 'FR:AIR', NXPI: 'US:NXPI', MELI: 'US:MELI' };
  // Letter symbols that stand next to a number (Tencent = 700 TCEHY) are receipts traded in the US.
  const RECEIPT_US = {};
  const SAME_SYMBOL = {}; // symbol -> companies in any country
  ETF_DATA.companies.forEach(([, , symbols], i) => {
    const list = symbols.split(' ').filter(Boolean);
    list.forEach((s) => {
      (Object.prototype.hasOwnProperty.call(SAME_SYMBOL, s) ? SAME_SYMBOL[s] : (SAME_SYMBOL[s] = [])).push(i);
      if (/^[A-Z]+$/.test(s) && list.some((x) => /^\d/.test(x))) RECEIPT_US[s] = i;
    });
  });
  const firstWord = (name) => String(name || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').trim().split(/ +/)[0];

  // Number of the company behind a stock position in ETF_DATA.companies, or -1.
  function companyIndex(ticker, meta) {
    const tk = cleanTicker(ticker);
    const m = (meta && (meta[ticker] || meta[tk])) || {};
    const find = (map, key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : -1);
    const bySymbol = (key) => find(COMPANY_BY_SYMBOL, key);
    const first = (...list) => { const hit = list.find((x) => x >= 0); return hit === undefined ? -1 : hit; };
    const sm = tk.match(/^(.+)(\.[A-Z]{1,3})$/);
    const base = sm ? sm[1] : tk;
    // One company with this symbol anywhere, confirmed by the first word of its name.
    const byName = () => {
      const w = firstWord(m.name);
      const hits = w.length > 2 ? (find(SAME_SYMBOL, base) === -1 ? [] : SAME_SYMBOL[base]).filter((n) => firstWord(ETF_DATA.companies[n][0]) === w) : [];
      return hits.length === 1 ? hits[0] : -1;
    };
    const isin = m.isin ? find(COMPANY_BY_ISIN, m.isin) : -1;
    if (isin >= 0) return isin;
    const known = instrumentOf(ticker, meta);
    if (known && !known.fund) {
      const p = known.primary.replace(/\.[A-Z]{2,3}$/, '');
      return first(known.isin ? find(COMPANY_BY_ISIN, known.isin) : -1, bySymbol(`${entryCountry(known)}:${p}`), FILED_AS[p] ? bySymbol(FILED_AS[p]) : -1, byName());
    }
    // Not in the built-in list: a US listing (".US" at XTB, USD at Trading 212) or the exchange suffix.
    const us = sm ? sm[2] === '.US' : m.currency === 'USD';
    if (us) {
      const adr = Object.prototype.hasOwnProperty.call(ADR_US, base) ? bySymbol(ADR_US[base]) : -1;
      return first(/^US/.test(m.isin || 'US') ? bySymbol(`US:${base}`) : -1, adr, find(RECEIPT_US, base), byName());
    }
    return first(sm && SUFFIX_COUNTRY[sm[2]] ? bySymbol(`${SUFFIX_COUNTRY[sm[2]]}:${base}`) : -1, byName());
  }

  /**
   * Splits positions into companies.
   *   positions: [{ ticker, value }]
   *   returns {
   *     total,
   *     companies: [{ key, name, symbol, value, direct, parts: [{ ticker, value, fund }] }] biggest first,
   *     small: { value, parts }   what the funds hold outside their listed companies,
   *     whole: [{ ticker, value, kind }]  not split: 'cash' | 'crypto' | 'etf' (holdings not in the list),
   *     pieces: { sector, country, ccy }  [{ key, ticker, value }], every list adds up to total,
   *     funds: the split funds, for the date of their data
   *   }
   * Keys '~ETF', '~CASH', '~CRYPTO' = parts that are not split; '' = not known.
   */
  function lookThrough(positions, meta) {
    const companies = {};
    const small = { value: 0, parts: [] };
    const whole = [];
    const pieces = { sector: [], country: [], ccy: [] };
    const funds = [];
    let total = 0;
    const add = (key, info, part) => {
      const c = companies[key] || (companies[key] = { key, ...info, value: 0, direct: 0, parts: [] });
      c.value += part.value;
      if (!part.fund) c.direct += part.value;
      c.parts.push(part);
    };
    const all = (ticker, value, sector, country, ccy) => {
      pieces.sector.push({ key: sector, ticker, value });
      pieces.country.push({ key: country, ticker, value });
      pieces.ccy.push({ key: ccy, ticker, value });
    };
    for (const { ticker, value } of positions) {
      if (!(value > 0)) continue;
      total += value;
      const type = assetTypeOf(ticker, meta);
      const fund = fundContents(ticker, meta);
      if (fund) {
        if (!funds.includes(fund)) funds.push(fund);
        let listed = 0;
        // Published weights are rounded: a list that adds up to 100.01 % is scaled back to 100 %.
        const base = (weights) => Math.max(100, weights.reduce((s, w) => s + w, 0));
        const all100 = base(fund.w);
        fund.i.forEach((n, k) => {
          const v = (value * fund.w[k]) / all100;
          listed += v;
          const co = ETF_DATA.companies[n];
          add(`c${n}`, { name: co[0], symbol: shownSymbol(co) }, { ticker, value: v, fund: true });
        });
        const rest = Math.max(0, value - listed);
        small.value += rest;
        small.parts.push({ ticker, value: rest, fund: true });
        const split = (list, weights, keyOf) => {
          let known = 0;
          const of = base(Object.values(weights));
          Object.entries(weights).forEach(([k, w]) => {
            const v = (value * w) / of;
            known += v;
            list.push({ key: keyOf(k), ticker, value: v });
          });
          if (value - known > 0) list.push({ key: '', ticker, value: value - known });
        };
        split(pieces.sector, fund.sectors, (k) => k);
        split(pieces.country, fund.countries, (k) => k);
        split(pieces.ccy, fund.countries, currencyOfCountry);
      } else if (type === 'crypto') {
        whole.push({ ticker, value, kind: 'crypto' });
        all(ticker, value, '~CRYPTO', '~CRYPTO', '~CRYPTO');
      } else if (type === 'etf') {
        const cash = CASH_FUNDS[primarySymbol(ticker, meta)];
        whole.push({ ticker, value, kind: cash ? 'cash' : 'etf' });
        if (cash) all(ticker, value, '~CASH', '~CASH', cash);
        else all(ticker, value, '~ETF', '~ETF', '~ETF');
      } else {
        const n = companyIndex(ticker, meta);
        const co = n >= 0 ? ETF_DATA.companies[n] : null;
        const symbol = co ? shownSymbol(co) : primarySymbol(ticker, meta);
        add(co ? `c${n}` : `s${symbol}`, { name: co ? co[0] : (meta && meta[ticker] && meta[ticker].name) || '', symbol }, { ticker, value, fund: false });
        // The same country as inside the funds (a receipt traded in New York is not a US company).
        const country = co ? co[1] : countryOf(ticker, meta);
        all(ticker, value, sectorOf(ticker, meta), country, currencyOfCountry(country));
      }
    }
    return { total, companies: Object.values(companies).sort((a, b) => b.value - a.value), small, whole, pieces, funds };
  }

  const LIMITS = { title: 15, sector: 40, usd: 70 };

  /**
   * Concentration against the limits (in % of the portfolio), measured after the split:
   *   title  = one company (shares + its part in funds), or a crypto / narrow fund that is not split
   *   sector = one sector, usd = companies from countries that use the US dollar
   * Broad funds and cash-like funds never count as one title.
   * returns [{ kind, limit, pct, over, top: [{ key, pct, name, symbol }] }]; top = everything over
   * the limit, or just the biggest one.
   */
  function concentration(look, limits, meta) {
    const lim = { ...LIMITS, ...(limits || {}) };
    const pct = (v) => (look.total > 0 ? (v / look.total) * 100 : 0);
    const titles = look.companies.map((c) => ({ key: c.key, name: c.name, symbol: c.symbol, pct: pct(c.value) }))
      .concat(look.whole.filter((w) => w.kind === 'crypto' || (w.kind === 'etf' && sectorOf(w.ticker, meta) !== 'etfBroad'))
        .map((w) => ({ key: `w${w.ticker}`, name: (meta && meta[w.ticker] && meta[w.ticker].name) || '', symbol: w.ticker, pct: pct(w.value) })));
    const bySector = {};
    look.pieces.sector.forEach((p) => { if (p.key && p.key[0] !== '~') bySector[p.key] = (bySector[p.key] || 0) + p.value; });
    const sectors = Object.entries(bySector).map(([key, v]) => ({ key, name: '', symbol: '', pct: pct(v) }));
    const usd = [{ key: 'USD', name: '', symbol: 'USD', pct: pct(look.pieces.ccy.reduce((s, p) => s + (p.key === 'USD' ? p.value : 0), 0)) }];
    return [['title', titles], ['sector', sectors], ['usd', usd]].map(([kind, list]) => {
      list.sort((a, b) => b.pct - a.pct);
      const over = list.filter((x) => x.pct > lim[kind] + 1e-9);
      const top = over.length ? over : list.slice(0, 1);
      return { kind, limit: lim[kind], pct: top.length ? top[0].pct : 0, over: over.length > 0, top };
    });
  }

  /**
   * Next deposit by target weights: buying only, nothing is sold.
   *   rows: [{ key, value, target }]   target in % of the portfolio, or null (no target)
   *   returns { total, targetSum, valid, left, rows: [{ key, value, target, now, buy, after, gap }] }
   * `total` = value after the deposit; `gap` = money missing to the target (negative = above it).
   * The deposit goes to the titles furthest below their target in proportion: all of them are
   * filled up to one common level (share of the target reached). `left` = what no target needs.
   */
  function depositPlan(rows, deposit) {
    const D = Math.max(0, Number(deposit) || 0);
    const V = rows.reduce((s, r) => s + (r.value || 0), 0);
    const total = V + D;
    const targeted = rows.filter((r) => r.target > 0);
    const targetSum = targeted.reduce((s, r) => s + r.target, 0);
    const valid = targetSum <= 100 + 1e-9;
    // Level = value / target (money per percentage point); full target = total / 100.
    const full = total / 100;
    const need = (lvl) => targeted.reduce((s, r) => s + Math.max(0, lvl * r.target - r.value), 0);
    let level = 0;
    if (valid && D > 0 && targeted.length) {
      if (need(full) <= D) level = full;
      else {
        // Exact fill: raise the level title by title, from the emptiest one.
        const by = targeted.slice().sort((a, b) => a.value / a.target - b.value / b.target);
        let v = 0;
        let w = 0;
        for (let i = 0; i < by.length; i++) {
          v += by[i].value;
          w += by[i].target;
          level = (D + v) / w;
          if (i === by.length - 1 || level <= by[i + 1].value / by[i + 1].target) break;
        }
        level = Math.min(level, full);
      }
    }
    let spent = 0;
    const out = rows.map((r) => {
      const has = r.target > 0;
      const buy = has ? Math.max(0, level * r.target - r.value) : 0;
      spent += buy;
      return {
        ...r,
        now: V > 0 ? (r.value / V) * 100 : 0,
        buy,
        after: total > 0 ? ((r.value + buy) / total) * 100 : 0,
        gap: has ? full * r.target - r.value : null,
      };
    });
    return { total, targetSum, valid, left: Math.max(0, D - spent), rows: out };
  }

  // Monday of the ISO week of a date.
  const weekOf = (iso) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));

  /**
   * Risk from periodView().points. Weekly returns between the last points of consecutive
   * calendar weeks (works for daily and weekly prices); the running week and the first,
   * incomplete one are left out. Below `minWeeks` returns the figures are null.
   *   vol, benchVol = sample standard deviation of weekly returns × √52
   *   beta          = covariance with the benchmark / variance of the benchmark (common weeks)
   */
  function riskStats(points, today, minWeeks = 26) {
    const none = { weeks: 0, vol: null, benchVol: null, beta: null, benchWeeks: 0 };
    if (!points || points.length < 2) return none;
    const lastOf = new Map();
    points.forEach((p) => { lastOf.set(weekOf(p.date), p); });
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const running = dow >= 1 && dow <= 5 ? weekOf(today) : '';
    const weeks = Array.from(lastOf.keys()).sort().filter((w) => w !== running);
    const r = [];
    for (let i = 1; i < weeks.length; i++) {
      if (daysBetween(weeks[i - 1], weeks[i]) !== 7) continue;
      const a = lastOf.get(weeks[i - 1]);
      const b = lastOf.get(weeks[i]);
      if (a.twr === null || b.twr === null || !(1 + a.twr > 0)) continue;
      const bench = a.bench !== null && b.bench !== null && 1 + a.bench > 0 ? (1 + b.bench) / (1 + a.bench) - 1 : null;
      r.push({ p: (1 + b.twr) / (1 + a.twr) - 1, b: bench });
    }
    const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
    const cov = (x, y) => { const mx = mean(x); const my = mean(y); return x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / (x.length - 1); };
    const both = r.filter((x) => x.b !== null);
    const res = { ...none, weeks: r.length, benchWeeks: both.length };
    if (r.length >= minWeeks) { const x = r.map((v) => v.p); res.vol = Math.sqrt(cov(x, x) * 52); }
    if (both.length >= minWeeks) {
      const x = both.map((v) => v.p);
      const y = both.map((v) => v.b);
      const vy = cov(y, y);
      res.benchVol = Math.sqrt(vy * 52);
      res.beta = vy > 1e-12 ? cov(x, y) / vy : null;
    }
    return res;
  }

  /**
   * Drawdown = distance below the highest point so far, from periodView().points.
   *   returns { series, max, from, to, back, now }: from = date of the peak before the deepest
   *   drop, to = its lowest day, back = first day at the old peak again ('' = not yet)
   */
  function drawdown(points, key = 'twr') {
    // A period starts at 0 %: a loss on its very first day counts too (same as twrSeries).
    let peak = 1;
    let peakDate = points.length ? points[0].date : '';
    let max = 0;
    let from = '';
    let to = '';
    let back = '';
    let level = 0;
    const series = points.map((p) => {
      if (p[key] === null || p[key] === undefined) return null;
      const v = 1 + p[key];
      if (v >= peak) { peak = v; peakDate = p.date; }
      const d = peak > 0 ? v / peak - 1 : 0;
      if (d < max - 1e-12) { max = d; from = peakDate; to = p.date; level = peak; back = ''; }
      else if (to && !back && v >= level) back = p.date;
      return d;
    });
    const known = series.filter((v) => v !== null);
    return { series, max, from, to, back, now: known.length ? known[known.length - 1] : 0 };
  }

  /**
   * Open lots of titles quoted in USD: profit split into the share price and the dollar.
   *   lots: [{ ticker, date, cost, value, priceDate }] in EUR; usdPer(date) = USD per 1 EUR
   *   fx    = cost × (rate at purchase / rate now − 1): the same dollars at today's rate
   *   price = the rest of the profit (price change in USD at today's rate, incl. broker's costs)
   */
  function currencyEffect(lots, usdPer) {
    const by = {};
    lots.forEach((l) => {
      const fx = l.cost * (usdPer(l.date) / usdPer(l.priceDate) - 1);
      const r = by[l.ticker] || (by[l.ticker] = { ticker: l.ticker, cost: 0, value: 0, fx: 0, price: 0, total: 0 });
      r.cost += l.cost;
      r.value += l.value;
      r.fx += fx;
      r.total += l.value - l.cost;
      r.price += l.value - l.cost - fx;
    });
    const rows = Object.values(by).sort((a, b) => b.value - a.value);
    const add = (k) => rows.reduce((s, r) => s + r[k], 0);
    return { rows, cost: add('cost'), value: add('value'), fx: add('fx'), price: add('price'), total: add('total') };
  }

  /** Every ticker ever traded: realized + unrealized + net dividends. */
  function tickerPerformance(transactions, dividends, fifo) {
    const map = {};
    const row = (tk) => (map[tk] = map[tk] || { ticker: tk, bought: 0, realized: 0, unrealized: 0, dividends: 0, value: 0, cost: 0, open: false, brokers: new Set(), firstDate: '', lastDate: '' });
    for (const tx of transactions) {
      if (tx.type !== 'BUY' && tx.type !== 'SELL') continue;
      const r = row(cleanTicker(tx.ticker));
      if (tx.type === 'BUY') r.bought += tx.qty * tx.priceEur;
      r.brokers.add(tx.broker);
      if (!r.firstDate || tx.date < r.firstDate) r.firstDate = tx.date;
      if (!r.lastDate || tx.date > r.lastDate) r.lastDate = tx.date;
    }
    for (const x of fifo.realized) row(x.ticker).realized += x.pl;
    for (const p of fifo.positions) {
      const r = row(p.ticker);
      r.unrealized += p.unrealized;
      r.value += p.marketValue;
      r.cost += p.costBasis;
      r.open = true;
    }
    for (const d of dividends) row(cleanTicker(d.ticker)).dividends += Number(d.netEur) || 0;
    return Object.values(map)
      .map((r) => {
        const total = r.realized + r.unrealized + r.dividends;
        return { ...r, brokers: Array.from(r.brokers).sort(), total, totalPct: r.bought > 0 ? (total / r.bought) * 100 : 0 };
      })
      .sort((a, b) => b.total - a.total);
  }

  // Slovak tax on the year's taxable securities result: 500 € exemption on the net, then 19 %.
  function securitiesTax(net, opts = {}) {
    const exemption = opts.exemption === undefined ? 500 : opts.exemption;
    const rate = opts.rate === undefined ? 0.19 : opts.rate;
    const base = Math.max(0, net - exemption);
    return { base, tax: base * rate };
  }

  /**
   * What would selling `qty` shares of `ticker` at `broker` for `price` (EUR) today do?
   * FIFO: the oldest open lots at that broker go first.
   */
  function simulateSale(rawLots, broker, ticker, qty, price, today, ytdTaxable, opts = {}) {
    const lots = rawLots
      .filter((l) => l.broker === broker && l.ticker === ticker)
      .sort((a, b) => a.ts - b.ts);
    const available = lots.reduce((s, l) => s + l.remaining, 0);
    let left = Math.min(qty, available);
    const parts = [];
    for (const l of lots) {
      if (left <= EPS) break;
      const q = Math.min(left, l.remaining);
      const cost = q * l.priceEur;
      const proceeds = q * price;
      const free = today >= l.taxFreeFrom;
      parts.push({ date: l.date, qty: q, cost, proceeds, pl: proceeds - cost, free, taxFreeFrom: l.taxFreeFrom, daysHeld: daysBetween(l.date, today) });
      left = round(left - q, 9);
    }
    const sum = (f) => parts.reduce((s, p) => s + f(p), 0);
    const exemptPl = sum((p) => (p.free ? p.pl : 0));
    const taxablePl = sum((p) => (p.free ? 0 : p.pl));
    const before = securitiesTax(ytdTaxable, opts);
    const after = securitiesTax(ytdTaxable + taxablePl, opts);
    // Lots in this sale that become exempt soon: waiting would make their gain tax-free.
    const soon = parts.filter((p) => !p.free && p.pl > 0 && daysBetween(today, p.taxFreeFrom) <= 60);
    return {
      parts,
      available,
      qty: sum((p) => p.qty),
      proceeds: sum((p) => p.proceeds),
      cost: sum((p) => p.cost),
      exemptPl,
      taxablePl,
      extraTax: after.tax - before.tax,
      // Health insurance only on the part of the gain that is really taxed (after the 500 € exemption).
      healthBase: Math.max(0, after.base - before.base),
      waitHint: soon.length ? { date: soon.reduce((m, p) => (p.taxFreeFrom > m ? p.taxFreeFrom : m), ''), pl: soon.reduce((s, p) => s + p.pl, 0) } : null,
    };
  }

  /**
   * FIFO-aware tax tips for the current year:
   *  - wait: lots with a gain that turn exempt within `waitDays`
   *  - harvest: selling a whole holding (oldest lots first) would realize a taxable LOSS,
   *    which offsets this year's taxable gains
   *  - headroom: how much taxable gain still fits under the 500 € exemption
   */
  function taxTips(fifo, today, opts = {}) {
    const waitDays = opts.waitDays || 60;
    const year = today.slice(0, 4);
    const ytdTaxable = fifo.realized.filter((r) => r.year === year && !r.taxFree).reduce((s, r) => s + r.pl, 0);
    const wait = fifo.rawLots
      .filter((l) => !l.isFree && l.unrealized > 0.5 && l.daysLeft <= waitDays)
      .sort((a, b) => a.daysLeft - b.daysLeft)
      .map((l) => ({ ticker: l.ticker, broker: l.broker, date: l.date, qty: l.remaining, pl: l.unrealized, taxFreeFrom: l.taxFreeFrom, daysLeft: l.daysLeft }));
    const groups = {};
    for (const l of fifo.rawLots) (groups[`${l.broker}|${l.ticker}`] = groups[`${l.broker}|${l.ticker}`] || []).push(l);
    const harvest = [];
    for (const lots of Object.values(groups)) {
      lots.sort((a, b) => a.ts - b.ts);
      let qty = 0;
      let taxable = 0;
      let best = { pl: 0, qty: 0 };
      for (const l of lots) {
        qty += l.remaining;
        if (!l.isFree) taxable += l.unrealized;
        if (taxable < best.pl) best = { pl: taxable, qty };
      }
      if (best.pl < -1) harvest.push({ ticker: lots[0].ticker, broker: lots[0].broker, qty: best.qty, pl: best.pl, all: Math.abs(best.qty - qty) < EPS });
    }
    harvest.sort((a, b) => a.pl - b.pl);
    const exemption = opts.exemption === undefined ? 500 : opts.exemption;
    return { year, ytdTaxable, wait, harvest, headroom: Math.max(0, exemption - Math.max(0, ytdTaxable)) };
  }

  // Health insurance rate on § 8 income (Act 580/2004) for a tax year: 15 % up to 2025,
  // 16 % from 2026 (amendment; sources state it for 2026 and 2027). Later years are not
  // verified and use the last known rate.
  function healthRatePct(year) {
    return Number(String(year).slice(0, 4)) >= 2026 ? 16 : 15;
  }

  // Upper end of the 19 % band of an individual's tax base (§ 15 písm. a): employment, rental
  // and § 8 income (incl. sales of securities) TOGETHER. Above it 25 % (and from 2026 also
  // 30 % and 35 %). 2024 and 2025: 176,8 × životné minimum; 2026: 154,8 × 284,13 € (Finančná
  // správa). Later years depend on the životné minimum of that year: null = not known yet.
  const TAX_BAND_19 = { 2024: 47537.98, 2025: 48441.43, 2026: 43983.32 };
  function taxBand19(year) {
    return TAX_BAND_19[Number(String(year).slice(0, 4))] || null;
  }

  // XTB "Category" of a real stock or ETF. Any other category from an XTB export (CFD, index,
  // FX, commodity, crypto) is a derivative, not a security: the holding test and the 500 €
  // exemption do not apply to it the same way. The calculation still treats it as a security.
  const XTB_CASH_CATEGORIES = ['STOCK', 'STOCKS', 'STK', 'ETF', 'ETFS'];
  function isCfdCategory(category) {
    const c = String(category || '').trim().toUpperCase();
    return Boolean(c) && (c.includes('CFD') || !XTB_CASH_CATEGORIES.includes(c));
  }

  /** Numbers for the Slovak tax return (DPFO type B) of one calendar year. */
  function taxFiling(fifo, dividends, income, year, opts = {}) {
    const rep = taxReport(fifo.realized, year);
    const sec = securitiesTax(rep.taxable.pl, opts);
    const healthPct = Number.isFinite(opts.healthRatePct) ? opts.healthRatePct : healthRatePct(year);
    const divRate = (Number(opts.divRatePct) || 0) / 100;
    const byCountry = {};
    for (const d of dividends) {
      if (!String(d.date).startsWith(year)) continue;
      const c = countryOf(cleanTicker(d.ticker), opts.meta) || '??';
      const b = (byCountry[c] = byCountry[c] || { country: c, gross: 0, tax: 0, net: 0, topup: 0, count: 0 });
      const gross = Number(d.grossEur) || 0;
      const tax = Number(d.taxEur) || 0;
      b.gross += gross;
      b.tax += tax;
      b.net += Number(d.netEur) || 0;
      b.topup += Math.max(0, gross * divRate - tax);
      b.count += 1;
    }
    const inc = income.filter((x) => String(x.date).startsWith(year));
    const incGross = inc.reduce((s, x) => s + (Number(x.grossEur) || 0), 0);
    const incTax = inc.reduce((s, x) => s + (Number(x.taxEur) || 0), 0);
    return {
      year,
      securities: {
        proceeds: rep.taxable.proceeds,
        cost: rep.taxable.cost,
        result: rep.taxable.pl,
        exemptionUsed: Math.min(Math.max(0, rep.taxable.pl), opts.exemption === undefined ? 500 : opts.exemption),
        base: sec.base,
        tax: sec.tax,
        healthRatePct: healthPct,
        health: sec.base * (healthPct / 100),
        exemptProceeds: rep.exempt.proceeds,
        exemptResult: rep.exempt.pl,
        count: rep.taxable.count,
      },
      dividends: Object.values(byCountry).sort((a, b) => b.gross - a.gross),
      interest: { gross: incGross, withheld: incTax, skTax: Math.max(0, incGross * 0.19 - incTax), count: inc.length },
    };
  }

  // Shares of each ticker held at the end of `date` (all brokers; splits applied).
  function sharesAt(transactions, ticker, date) {
    let q = 0;
    for (const t of sortTransactions(transactions)) {
      if (t.date > date) break;
      if (cleanTicker(t.ticker) !== ticker) continue;
      if (t.type === 'BUY') q += t.qty;
      else if (t.type === 'SELL') q -= t.qty;
      else if (t.type === 'SPLIT' && t.ratio > 0) q *= t.ratio;
    }
    return Math.max(0, round(q, 9));
  }

  /**
   * Next 12 months of dividends: each payment of the last 12 months, per share held on its
   * pay date, times the shares held today, moved one year forward. Only current holdings.
   */
  function dividendForecast(transactions, dividends, positions, today) {
    const held = {};
    positions.forEach((p) => { held[p.ticker] = p.qty; });
    const from = addDays(today, -365);
    const out = [];
    for (const d of dividends) {
      const tk = cleanTicker(d.ticker);
      if (!(held[tk] > 0) || d.date <= from || d.date > today) continue;
      // Shares held on the pay date, expressed in today's units (later splits applied).
      const laterSplits = transactions
        .filter((t) => t.type === 'SPLIT' && cleanTicker(t.ticker) === tk && t.date > d.date && t.ratio > 0)
        .reduce((f, t) => f * t.ratio, 1);
      const sh = sharesAt(transactions, tk, d.date) * laterSplits;
      if (!(sh > 0)) continue;
      const perShareNet = (Number(d.netEur) || 0) / sh;
      const perShareGross = (Number(d.grossEur) || 0) / sh;
      out.push({ ticker: tk, date: addDays(d.date, 365), net: perShareNet * held[tk], gross: perShareGross * held[tk] });
    }
    out.sort((a, b) => a.date.localeCompare(b.date));
    const byMonth = {};
    out.forEach((x) => { const ym = x.date.slice(0, 7); byMonth[ym] = (byMonth[ym] || 0) + x.net; });
    return { payments: out, byMonth, total: out.reduce((s, x) => s + x.net, 0) };
  }

  function cashFlows(transactions, dividends, terminalValue, today) {
    const flows = transactions.map((tx) => ({
      date: tx.date,
      amount: (tx.type === 'BUY' ? -1 : 1) * tx.qty * tx.priceEur,
    }));
    for (const d of dividends) flows.push({ date: d.date, amount: Number(d.netEur) || 0 });
    if (terminalValue > 0) flows.push({ date: today, amount: terminalValue });
    return flows.sort((a, b) => a.date.localeCompare(b.date));
  }

  // ---------------------------------------------------------------------------
  // Broker import parsers. They return data and never touch app state.
  // ---------------------------------------------------------------------------

  function findHeaderRow(rows, predicate) {
    const limit = Math.min(40, rows.length);
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      if (!Array.isArray(row)) continue;
      const norm = row.map((c) => String(c === null || c === undefined ? '' : c).toLowerCase().trim());
      if (predicate(norm)) return { index: i, headers: norm };
    }
    return null;
  }

  function findCol(headers, exact, partial = []) {
    for (const c of exact) {
      const idx = headers.indexOf(c);
      if (idx !== -1) return idx;
    }
    for (const p of partial) {
      const idx = headers.findIndex((h) => h.includes(p));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  const cell = (row, idx) => (idx === -1 ? '' : row[idx]);

  const isOpenHeader = (h) =>
    (h.includes('ticker') || h.includes('symbol')) && (h.includes('volume') || h.some((x) => x.includes('open price')));
  const isClosedHeader = (h) =>
    (h.includes('ticker') || h.includes('symbol')) && h.some((x) => x.includes('close time') || x.includes('close price'));
  const isCashHeader = (h) => h.includes('type') && h.includes('amount') && h.some((x) => x.includes('time'));

  // "Date to" from the report header block (the export's end date), used to tell which of
  // two exports of the same account is newer.
  function detectDateTo(sheets) {
    for (const rows of sheets) {
      for (let r = 0; r < Math.min(12, rows.length); r++) {
        const row = rows[r] || [];
        for (let i = 0; i < row.length; i++) {
          if (!/date\s*to|do\s*d[aá]tumu/i.test(String(row[i] || ''))) continue;
          const candidates = [row[i + 1], row[i + 2], (rows[r + 1] || [])[i]];
          for (const v of candidates) {
            const dt = parseDateTime(v);
            if (dt) return dt.date;
          }
        }
      }
    }
    return '';
  }

  /**
   * XTB Excel export (Open Positions + Closed Positions + Cash Operations).
   *
   * How repeated imports stay exact:
   *  - Every Closed Positions row is an immutable fact (one partial or full close of a
   *    position): it becomes a BUY + SELL pair keyed by position ID + close time + volume.
   *    XTB lists one position several times when it was sold in parts, so the position ID
   *    alone is NOT unique.
   *  - Open Positions is a snapshot of what is held right now. Its lots are marked
   *    src 'xtb-open' and replaced as a whole on the next import of the same account.
   *  Together, closed rows (accumulated) + the latest open snapshot = the full history.
   *  - SEC fees from Cash Operations reduce the sale proceeds of their position.
   */
  function parseXtbWorkbook(wb, XLSX, opts = {}) {
    const account = String(opts.account || 'XTB');
    const names = wb.SheetNames || [];
    const rowsOf = (name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' });
    const allRows = {};
    const getRows = (name) => (allRows[name] = allRows[name] || rowsOf(name));

    // Prefer sheets by name; otherwise look for a matching header in any sheet (CSV / older exports).
    const locate = (namePart, predicate, exclude) => {
      const named = names.find((n) => n.toLowerCase().includes(namePart));
      const candidates = named ? [named] : names.filter((n) => !exclude.includes(n));
      for (const n of candidates) {
        const rows = getRows(n);
        const header = findHeaderRow(rows, predicate);
        if (header) return { name: n, rows, header };
      }
      return null;
    };

    // Current XTB exports state "(UTC)" in the headers; only then move times to Slovak time.
    const isUtc = names.some((n) => getRows(n).slice(0, 15).some((row) => Array.isArray(row) && row.some((c) => /\(utc\)/i.test(String(c || '')))));
    const xtbTime = (v) => (isUtc ? utcToSk(parseDateTime(v)) : parseDateTime(v));
    const closed = locate('closed position', isClosedHeader, []);
    const open = locate('open position', (h) => isOpenHeader(h) && !isClosedHeader(h), closed ? [closed.name] : []);
    const cash = locate('cash operation', isCashHeader, []);

    const out = {
      broker: 'XTB',
      account,
      recognized: Boolean(open || closed || cash),
      replaceOpenSnapshot: Boolean(open),
      txs: [],
      divs: [],
      income: [],
      meta: {},
      prices: {},
      openQty: open ? {} : null,
      stats: { mode: open || closed ? 'xtbFull' : 'xtbCash', openLots: 0, closedTrades: 0, prices: 0, ignored: 0, fees: 0, fxMissing: 0 },
      dateTo: opts.dateTo || detectDateTo(names.map(getRows)),
    };

    // Account currency → EUR. XTB values are in the account currency (file name starts with it);
    // a non-EUR sub-account is converted at the ECB rate of each amount's own date.
    const currency = String(opts.currency || 'EUR').toUpperCase();
    const eurPerFn = typeof opts.eurPer === 'function' ? opts.eurPer : () => NaN;
    const todayIso = localTodayIso();
    out.currency = currency;
    const acc = (v, date) => {
      if (!Number.isFinite(v) || currency === 'EUR') return v;
      const rate = eurPerFn(currency, date || todayIso);
      if (!(rate > 0)) { out.stats.fxMissing++; return NaN; }
      return v * rate;
    };

    // 1) Cash Operations first: dividends, withholding tax, interest, SEC fees (+ trades as a fallback).
    const feesByPos = {};
    if (cash) {
      const h = cash.header.headers;
      const c = {
        type: findCol(h, ['type', 'typ']),
        time: findCol(h, ['time', 'time (utc)', 'date'], ['time']),
        ticker: findCol(h, ['ticker', 'symbol']),
        comment: findCol(h, ['comment', 'komentár'], ['comment']),
        amount: findCol(h, ['amount', 'suma'], ['amount']),
        id: findCol(h, ['id']),
        pos: findCol(h, ['position id', 'position'], ['position']),
      };
      const hasPositions = Boolean(open || closed);
      const dividends = [];
      const taxes = [];
      const interest = [];
      const interestTax = [];

      for (let r = cash.header.index + 1; r < cash.rows.length; r++) {
        const row = cash.rows[r];
        if (!row || !row.length) continue;
        const type = String(cell(row, c.type) || '').trim().toLowerCase();
        if (!type || type === 'total') continue;
        const dt = xtbTime(cell(row, c.time));
        const ticker = cleanTicker(cell(row, c.ticker));
        const amount = acc(parseNum(cell(row, c.amount)), dt && dt.date);
        const comment = String(cell(row, c.comment) || '');
        const opId = String(cell(row, c.id) || '').trim();
        const posId = String(cell(row, c.pos) || '').trim();
        if (!dt || !Number.isFinite(amount)) continue;

        if (type.includes('withholding tax')) {
          if (ticker && Math.abs(amount) > 0) taxes.push({ date: dt.date, ticker, posId, tax: -amount });
          continue;
        }
        if (type.includes('dividend') || type.includes('divident')) {
          if (amount > 0 && ticker) dividends.push({ date: dt.date, keyDate: dt.utcDate || dt.date, ticker, posId, opId, gross: amount, tax: 0 });
          continue;
        }
        if (type.includes('free funds interest tax')) {
          interestTax.push({ date: dt.date, tax: -amount });
          continue;
        }
        if (type.includes('interest')) {
          interest.push({ date: dt.date, keyDate: dt.utcDate || dt.date, opId, gross: amount });
          continue;
        }
        if (type.includes('sec fee') || type.includes('commission') || type.includes('transaction fee')) {
          if (posId) feesByPos[posId] = (feesByPos[posId] || 0) - amount; // fee rows are negative
          else out.stats.ignored++;
          continue;
        }
        const isTrade = type.includes('stock purchase') || type.includes('stock sale') || type.includes('stock sell');
        if (isTrade && !hasPositions && ticker) {
          // Comment looks like "CLOSE BUY 9/170 @ 123.45": the first number is the traded volume.
          const m = comment.match(/(?:OPEN|CLOSE)\s+(?:BUY|SELL)\s+([0-9.,]+)(?:\/[0-9.,]+)?\s*@\s*([0-9.,]+)/i);
          const qty = m ? Math.abs(parseNum(m[1])) : NaN;
          if (!(qty > EPS)) { out.stats.ignored++; continue; }
          const total = Math.abs(amount);
          const priceEur = total > 0 ? total / qty : Math.abs(parseNum(m[2]));
          if (!(priceEur > 0)) { out.stats.ignored++; continue; }
          const tType = type.includes('purchase') ? 'BUY' : 'SELL';
          out.txs.push({
            date: dt.date,
            datetime: dt.datetime,
            ts: dt.ts,
            broker: 'XTB',
            account,
            src: 'xtb-cash',
            type: tType,
            ticker,
            qty: round(qty, 6),
            priceEur: round(priceEur, 4),
            dedupKey: opId ? `XTB_CASH_${opId}` : `XTB_CASH_${tType}_${ticker}_${dt.ts}_${qty.toFixed(6)}_${priceEur.toFixed(4)}`,
          });
          continue;
        }
        if (!isTrade) out.stats.ignored++;
      }

      // Withholding tax → its dividend: by position ID + date + ticker, then date + ticker.
      for (const wt of taxes) {
        let target = wt.posId ? dividends.find((d) => d.posId === wt.posId && d.date === wt.date && d.ticker === wt.ticker) : null;
        if (!target) {
          target = dividends.find((d) => d.date === wt.date && d.ticker === wt.ticker && d.tax === 0)
            || dividends.find((d) => d.date === wt.date && d.ticker === wt.ticker);
        }
        if (target) target.tax += wt.tax;
      }
      const seen = {};
      for (const d of dividends) {
        const tax = Math.min(d.gross, Math.max(0, round(d.tax, 4)));
        const base = `XTB_DIV_${d.keyDate || d.date}_${d.ticker}_${d.gross.toFixed(4)}_${tax.toFixed(4)}`;
        seen[base] = (seen[base] || 0) + 1;
        out.divs.push({
          date: d.date,
          broker: 'XTB',
          ticker: d.ticker,
          grossEur: round(d.gross, 4),
          taxEur: tax,
          netEur: Math.max(0, round(d.gross - tax, 4)),
          // The operation ID is unique and stable across exports.
          dedupKey: d.opId ? `XTB_DIV_${d.opId}` : (seen[base] > 1 ? `${base}_${seen[base]}` : base),
        });
      }
      for (const it of interest) {
        const tx = interestTax.find((x) => x.date === it.date && !x.used);
        if (tx) tx.used = true;
        const tax = tx ? Math.max(0, round(tx.tax, 4)) : 0;
        out.income.push({
          date: it.date,
          broker: 'XTB',
          kind: 'interest',
          grossEur: round(it.gross, 4),
          taxEur: tax,
          netEur: round(it.gross - tax, 4),
          dedupKey: it.opId ? `XTB_INT_${it.opId}` : `XTB_INT_${it.keyDate || it.date}_${it.gross.toFixed(4)}`,
        });
      }
    }

    // 2) Open Positions (snapshot): detail rows have Type BUY/SELL, summary rows an empty Type.
    if (open) {
      const h = open.header.headers;
      const c = {
        ticker: findCol(h, ['ticker', 'symbol']),
        type: findCol(h, ['type', 'typ']),
        cat: findCol(h, ['category', 'kategória']),
        vol: findCol(h, ['volume', 'qty', 'quantity']),
        openTime: findCol(h, ['open time (utc)', 'open time'], ['open time']),
        openPrice: findCol(h, ['open price'], ['open price']),
        currPrice: findCol(h, ['current price', 'market price'], ['current price']),
        // "Purchase value" is what was paid, "Value" / "Market value" what the lot is worth now.
        purchaseVal: findCol(h, ['purchase value', 'open value'], ['purchase value']),
        marketVal: findCol(h, ['market value', 'value', 'current value'], ['market value']),
        profit: findCol(h, ['net profit', 'gross profit', 'profit', 'net p/l', 'gross p/l', 'p/l', 'profit/loss'], ['profit', 'p/l']),
        openFx: findCol(h, ['open conversion rate', 'open rate'], ['open conversion']),
        pos: findCol(h, ['position id', 'position', 'instrument/position', 'id'], ['position']),
      };

      for (let r = open.header.index + 1; r < open.rows.length; r++) {
        const row = open.rows[r];
        if (!row || !row.length) continue;
        const ticker = cleanTicker(cell(row, c.ticker));
        if (!ticker || ticker === 'TOTAL' || ticker === 'SUMMARY') continue;
        const type = String(cell(row, c.type) || '').trim().toUpperCase();
        const cat = String(cell(row, c.cat) || '').trim().toUpperCase();
        if (!type) {
          const instName = String(cell(row, c.pos) || '').trim();
          if (cat || instName) out.meta[ticker] = { ...(out.meta[ticker] || {}), ...(cat ? { category: cat, fromOpen: true } : {}), ...(instName && !/^\d+$/.test(instName) ? { name: instName } : {}) };
          continue;
        }
        if (type !== 'BUY') { out.stats.ignored++; continue; } // CFD shorts are not securities

        const qty = Math.abs(parseNum(cell(row, c.vol)));
        if (qty > EPS) out.openQty[ticker] = round((out.openQty[ticker] || 0) + qty, 6);
        const dt = xtbTime(cell(row, c.openTime));
        if (!(qty > EPS) || !dt) continue;

        const openPrice = parseNum(cell(row, c.openPrice));
        const openFx = parseNum(cell(row, c.openFx));
        const purchaseEur = acc(parseNum(cell(row, c.purchaseVal)), dt.date);
        const marketEur = acc(parseNum(cell(row, c.marketVal)));
        const profitEur = acc(parseNum(cell(row, c.profit)));
        const currPrice = currency === 'EUR' ? parseNum(cell(row, c.currPrice)) : NaN;

        let totalEur = NaN;
        if (purchaseEur > 0) totalEur = purchaseEur;
        else if (Number.isFinite(marketEur) && Number.isFinite(profitEur) && marketEur - profitEur > 0) totalEur = marketEur - profitEur;
        else if (openPrice > 0) totalEur = acc(qty * openPrice * (openFx > 0 ? openFx : 1), dt.date);
        if (!(totalEur > 0)) continue;

        const priceEur = totalEur / qty;
        if (cat) out.meta[ticker] = { category: cat, fromOpen: true };
        if (marketEur > 0) out.prices[ticker] = round(marketEur / qty, 4);
        else if (purchaseEur > 0 && Number.isFinite(profitEur) && purchaseEur + profitEur > 0) out.prices[ticker] = round((purchaseEur + profitEur) / qty, 4);
        else if (currPrice > 0) out.prices[ticker] = currPrice;

        const posId = String(cell(row, c.pos) || '').trim();
        out.txs.push({
          date: dt.date,
          datetime: dt.datetime,
          ts: dt.ts,
          broker: 'XTB',
          account,
          src: 'xtb-open',
          posId,
          type: 'BUY',
          ticker,
          qty: round(qty, 6),
          priceEur: round(priceEur, 6),
          dedupKey: `XTBO_${account}_${posId || ticker}_${dt.ts}_${qty.toFixed(6)}`,
        });
        out.stats.openLots++;
      }
      out.stats.prices = Object.keys(out.prices).length;
    }

    // 3) Closed Positions: every row is one (partial) close → BUY + SELL pair.
    if (closed) {
      const h = closed.header.headers;
      const c = {
        ticker: findCol(h, ['ticker', 'symbol']),
        type: findCol(h, ['type', 'typ']),
        cat: findCol(h, ['category', 'kategória']),
        vol: findCol(h, ['volume', 'qty', 'quantity']),
        openTime: findCol(h, ['open time (utc)', 'open time'], ['open time']),
        closeTime: findCol(h, ['close time (utc)', 'close time'], ['close time']),
        openPrice: findCol(h, ['open price'], ['open price']),
        closePrice: findCol(h, ['close price'], ['close price']),
        purchaseVal: findCol(h, ['purchase value', 'open value'], ['purchase value']),
        saleVal: findCol(h, ['sale value', 'close value'], ['sale value']),
        commission: findCol(h, ['commission'], ['commission']),
        inst: findCol(h, ['instrument'], []),
        openFx: findCol(h, ['open conversion rate', 'open rate'], ['open conversion']),
        closeFx: findCol(h, ['close conversion rate', 'close rate'], ['close conversion']),
        pos: findCol(h, ['position id', 'position', 'id'], ['position']),
      };

      const rowsOut = [];
      for (let r = closed.header.index + 1; r < closed.rows.length; r++) {
        const row = closed.rows[r];
        if (!row || !row.length) continue;
        const ticker = cleanTicker(cell(row, c.ticker));
        if (!ticker || ticker === 'TOTAL' || ticker === 'SUMMARY') continue;
        const type = String(cell(row, c.type) || '').trim().toUpperCase();
        if (type !== 'BUY') { out.stats.ignored++; continue; }

        const qty = Math.abs(parseNum(cell(row, c.vol)));
        const openDt = xtbTime(cell(row, c.openTime));
        const closeDt = xtbTime(cell(row, c.closeTime));
        if (!(qty > EPS) || !openDt || !closeDt) continue;

        const openPrice = parseNum(cell(row, c.openPrice));
        const closePrice = parseNum(cell(row, c.closePrice));
        const openFx = parseNum(cell(row, c.openFx));
        const closeFx = parseNum(cell(row, c.closeFx));
        const purchaseVal = parseNum(cell(row, c.purchaseVal));
        const saleVal = parseNum(cell(row, c.saleVal));
        const commission = acc(Math.abs(parseNum(cell(row, c.commission))) || 0, closeDt.date) || 0;

        const buyTotal = acc(purchaseVal > 0 ? purchaseVal : (Number.isFinite(openPrice) ? qty * openPrice * (openFx > 0 ? openFx : 1) : NaN), openDt.date);
        const sellGross = acc(saleVal > 0 ? saleVal : (Number.isFinite(closePrice) ? qty * closePrice * (closeFx > 0 ? closeFx : 1) : NaN), closeDt.date);
        if (!(buyTotal > 0) || !(sellGross >= 0)) continue;

        const posId = String(cell(row, c.pos) || '').trim();
        const cat = String(cell(row, c.cat) || '').trim().toUpperCase();
        if (cat && !out.meta[ticker]) out.meta[ticker] = { category: cat, fromOpen: false };
        const instName = String(cell(row, c.inst) || '').trim();
        if (instName && out.meta[ticker] && !out.meta[ticker].name) out.meta[ticker].name = instName;
        else if (instName && !out.meta[ticker]) out.meta[ticker] = { name: instName };
        rowsOut.push({ ticker, qty, openDt, closeDt, buyTotal, sellGross, commission, posId, r });
      }

      // Spread each position's SEC fees over its close rows by volume.
      const volByPos = {};
      rowsOut.forEach((x) => { if (x.posId) volByPos[x.posId] = (volByPos[x.posId] || 0) + x.qty; });

      for (const x of rowsOut) {
        const fee = x.posId && feesByPos[x.posId] ? (feesByPos[x.posId] * x.qty) / volByPos[x.posId] : 0;
        if (fee) out.stats.fees += fee;
        const sellTotal = Math.max(0, x.sellGross - x.commission - fee);
        // Same open and close time: nudge the SELL by 1 ms so FIFO keeps the order.
        const sellTs = x.closeDt.ts <= x.openDt.ts ? x.openDt.ts + 1 : x.closeDt.ts;
        const key = `${x.posId || x.ticker}_${x.closeDt.ts}_${x.qty.toFixed(6)}`;
        const common = { broker: 'XTB', account, src: 'xtb-closed', posId: x.posId, ticker: x.ticker, qty: round(x.qty, 6) };
        out.txs.push({
          ...common,
          date: x.openDt.date,
          datetime: x.openDt.datetime,
          ts: x.openDt.ts,
          type: 'BUY',
          priceEur: round(x.buyTotal / x.qty, 6),
          dedupKey: `XTBC_B_${key}`,
        });
        out.txs.push({
          ...common,
          date: x.closeDt.date,
          datetime: x.closeDt.datetime,
          ts: sellTs,
          type: 'SELL',
          priceEur: round(sellTotal / x.qty, 6),
          feeEur: round(x.commission + fee, 4),
          dedupKey: `XTBC_S_${key}`,
        });
        out.stats.closedTrades++;
      }
    }

    return out;
  }

  /**
   * Trading 212 history CSV, already split into objects by PapaParse.
   * opts.eurPer(currency, isoDate) returns how many EUR one unit of that currency was
   * worth that day (ECB reference rate). Needed for trades settled in the USD wallet.
   */
  function parseT212(rows, fields, opts = {}) {
    const lower = fields.map((f) => String(f).toLowerCase().trim());
    const isT212 = lower.includes('action') && (lower.includes('ticker') || lower.includes('no. of shares'));
    if (!isT212) return null;
    const eurPer = typeof opts.eurPer === 'function' ? opts.eurPer : () => NaN;

    const col = (names) => fields.find((f) => names.includes(String(f).toLowerCase().trim()));
    const c = {
      action: col(['action']),
      time: col(['time', 'time (utc)']),
      ticker: col(['ticker']),
      shares: col(['no. of shares']),
      price: col(['price / share']),
      priceCur: col(['currency (price / share)']),
      isin: col(['isin']),
      name: col(['name']),
      totalEur: col(['total (eur)']),
      total: col(['total']),
      totalCur: col(['currency (total)']),
      fx: col(['exchange rate']),
      wht: col(['withholding tax']),
      whtCur: col(['currency (withholding tax)']),
      id: col(['id']),
    };

    const out = {
      broker: 'T212',
      recognized: true,
      replaceOpenSnapshot: false,
      txs: [],
      divs: [],
      income: [],
      meta: {},
      prices: {},
      openQty: null,
      stats: { mode: 't212', ignored: 0, fxConverted: 0, fxMissing: 0, splits: 0 },
    };

    // Converts an amount to EUR; returns { eur, rate } (rate 1 for EUR) or null when no rate is known.
    const toEur = (amount, currency, date) => {
      const cur = String(currency || 'EUR').trim().toUpperCase() || 'EUR';
      if (cur === 'EUR') return { eur: amount, rate: 1, cur };
      const rate = eurPer(cur, date);
      if (!(rate > 0)) return null;
      return { eur: amount * rate, rate, cur };
    };

    const splits = {};
    rows.forEach((row) => {
      const action = String(row[c.action] || '').trim().toLowerCase();
      const dt = utcToSk(parseDateTime(row[c.time]));
      const ticker = cleanTicker(row[c.ticker]);
      const rowId = c.id ? String(row[c.id] || '').trim() : '';
      if (!dt) { out.stats.ignored++; return; }

      if (action.startsWith('stock split')) {
        const key = `${ticker}|${dt.ts}`;
        splits[key] = splits[key] || { ticker, dt };
        const qty = Math.abs(parseNum(row[c.shares]));
        if (action.includes('close')) splits[key].closeQty = qty;
        else { splits[key].openQty = qty; splits[key].openId = rowId; }
        return;
      }

      if (action.includes('interest')) {
        const amount = parseNum(row[c.total]);
        const conv = Number.isFinite(amount) ? toEur(amount, row[c.totalCur], dt.date) : null;
        if (!conv) { out.stats.fxMissing += Number.isFinite(amount) ? 1 : 0; out.stats.ignored++; return; }
        out.income.push({
          date: dt.date,
          broker: 'T212',
          kind: action.includes('lending') ? 'lending' : 'interest',
          grossEur: round(conv.eur, 4),
          taxEur: 0,
          netEur: round(conv.eur, 4),
          dedupKey: `T212_INT_${rowId || `${dt.ts}_${amount}`}`,
        });
        return;
      }

      const isTrade = /\b(buy|sell)\b/.test(action);
      const isDividend = action.includes('dividend');
      if (!ticker || !(isTrade || isDividend)) {
        out.stats.ignored++;
        return;
      }

      if (isTrade) {
        const type = /\bbuy\b/.test(action) ? 'BUY' : 'SELL';
        const qty = Math.abs(parseNum(row[c.shares]));
        if (!(qty > EPS)) { out.stats.ignored++; return; }
        const totalEurCol = c.totalEur ? Math.abs(parseNum(row[c.totalEur])) : NaN;
        const total = c.total ? Math.abs(parseNum(row[c.total])) : NaN;
        const totalCur = c.totalCur ? String(row[c.totalCur] || '').trim().toUpperCase() : 'EUR';

        let totalEur = NaN;
        let ccy = 'EUR';
        let fxRate = 1;
        if (totalEurCol > 0) totalEur = totalEurCol;
        else if (total > 0) {
          const conv = toEur(total, totalCur || 'EUR', dt.date);
          if (!conv) { out.stats.fxMissing++; return; }
          totalEur = conv.eur;
          ccy = conv.cur;
          fxRate = conv.rate;
          if (ccy !== 'EUR') out.stats.fxConverted++;
        } else {
          // Very old exports without a Total column: price / exchange rate.
          const rawPrice = Math.abs(parseNum(row[c.price]));
          const fx = parseNum(row[c.fx]);
          if (rawPrice > 0) totalEur = (fx > 0 ? rawPrice / fx : rawPrice) * qty;
        }
        if (!(totalEur > 0)) { out.stats.ignored++; return; }

        const instName = c.name ? String(row[c.name] || '').trim() : '';
        if (instName) out.meta[ticker] = { ...(out.meta[ticker] || {}), name: instName };
        const priceCur = c.priceCur ? String(row[c.priceCur] || '').trim().toUpperCase() : '';
        const isin = c.isin ? String(row[c.isin] || '').trim().toUpperCase() : '';
        if (priceCur || isin) out.meta[ticker] = { ...(out.meta[ticker] || {}), ...(priceCur ? { currency: priceCur } : {}), ...(isin ? { isin } : {}) };
        const tx = {
          date: dt.date,
          datetime: dt.datetime,
          ts: dt.ts,
          broker: 'T212',
          src: 't212',
          type,
          ticker,
          qty: round(qty, 10),
          priceEur: round(totalEur / qty, 6),
          dedupKey: `T212_${rowId || `${type}_${ticker}_${dt.ts}_${qty.toFixed(6)}_${total}`}`,
        };
        if (ccy !== 'EUR') {
          tx.ccy = ccy;
          tx.amountCcy = round(total, 4);
          tx.fxRate = fxRate;
        }
        out.txs.push(tx);
        return;
      }

      // Dividend: Total is the net amount; withholding tax may be in another currency.
      const netRaw = c.totalEur ? Math.abs(parseNum(row[c.totalEur])) : Math.abs(parseNum(row[c.total]));
      if (!(netRaw > 0)) { out.stats.ignored++; return; }
      const netConv = c.totalEur ? { eur: netRaw } : toEur(netRaw, row[c.totalCur], dt.date);
      let wht = c.wht ? Math.abs(parseNum(row[c.wht])) : 0;
      if (!Number.isFinite(wht)) wht = 0;
      const whtConv = wht > 0 ? toEur(wht, row[c.whtCur], dt.date) : { eur: 0 };
      if (!netConv || !whtConv) { out.stats.fxMissing++; return; }

      out.divs.push({
        date: dt.date,
        broker: 'T212',
        ticker,
        grossEur: round(netConv.eur + whtConv.eur, 4),
        taxEur: round(whtConv.eur, 4),
        netEur: round(netConv.eur, 4),
        dedupKey: `T212_DIV_${rowId || `${dt.utcDate || dt.date}_${ticker}_${netRaw.toFixed(4)}_${wht.toFixed(4)}`}`,
      });
    });

    // Stock split: "close" N old shares + "open" M new shares at the same moment → ratio M/N.
    for (const s of Object.values(splits)) {
      if (!(s.closeQty > 0) || !(s.openQty > 0)) { out.stats.ignored++; continue; }
      out.txs.push({
        date: s.dt.date,
        datetime: s.dt.datetime,
        ts: s.dt.ts,
        broker: 'T212',
        src: 't212',
        type: 'SPLIT',
        ticker: s.ticker,
        qty: round(s.openQty, 10),
        ratio: s.openQty / s.closeQty,
        priceEur: 0,
        dedupKey: `T212_SPLIT_${s.openId || `${s.ticker}_${s.dt.ts}`}`,
      });
      out.stats.splits++;
    }

    return out;
  }

  // v2 data used other keys; XTB ones are dropped and re-imported (see app.js), others kept.
  function migrateDedupKey(key) {
    return typeof key === 'string' ? key : '';
  }

  // True for XTB rows created by the v2 app or earlier v3 builds (replaced on the next XTB import).
  const isLegacyXtbKey = (key) => typeof key === 'string' && /^XTB_(OPEN|CL_BUY|CL_SELL|BUY|SELL)_/.test(key);

  // ---------------------------------------------------------------------------
  // Google Sheets bridge
  // ---------------------------------------------------------------------------

  const SUFFIX_MAP = {
    '.DE': { ex: 'ETR', cur: 'EUR', div: 1 },
    '.US': { ex: 'NASDAQ', cur: 'USD', div: 1 },
    '.UK': { ex: 'LON', cur: 'GBX', div: 100 },
    '.L': { ex: 'LON', cur: 'GBX', div: 100 },
    '.FR': { ex: 'EPA', cur: 'EUR', div: 1 },
    '.NL': { ex: 'AMS', cur: 'EUR', div: 1 },
    '.IT': { ex: 'BIT', cur: 'EUR', div: 1 },
    '.ES': { ex: 'BME', cur: 'EUR', div: 1 },
    '.PL': { ex: 'WSE', cur: 'PLN', div: 1 },
    '.CH': { ex: 'SWX', cur: 'CHF', div: 1 },
    '.SW': { ex: 'SWX', cur: 'CHF', div: 1 },
    '.CZ': { ex: 'PRG', cur: 'CZK', div: 1 },
    '.DK': { ex: 'CPH', cur: 'DKK', div: 1 },
  };
  const LON_USD_ETFS = ['CSPX', 'VUAA', 'VWRA', 'EQQQ'];
  // Popular UCITS ETFs that trade on Xetra in EUR (used only when a ticker has no suffix).
  const XETRA_ETFS = ['EUNL', 'IS3N', 'EXSA', 'XDWD', 'IUSQ', 'EQQQ', 'VUAA', 'VFEM'];

  const GOOGLE_CURRENCIES = ['EUR', 'USD', 'GBP', 'GBX', 'CHF', 'PLN', 'CZK', 'DKK', 'SEK', 'NOK'];

  // Mappings can come from a restored backup, so keep them to symbol characters and known
  // currencies: they end up in a sheet the user pastes into Google Sheets.
  function cleanMapping(m) {
    return {
      symbol: String((m && m.symbol) || '').toUpperCase().replace(/[^A-Z0-9:._-]/g, ''),
      currency: GOOGLE_CURRENCIES.includes(m && m.currency) ? m.currency : 'EUR',
      divider: Number(m && m.divider) === 100 ? 100 : 1,
    };
  }

  // `meta` may carry the instrument currency from the broker export (Trading 212 has it).
  function inferGoogleMapping(ticker, saved, meta) {
    if (saved && saved[ticker]) return cleanMapping(saved[ticker]);
    const known = meta && meta[ticker] && meta[ticker].currency;
    for (const [suf, cfg] of Object.entries(SUFFIX_MAP)) {
      if (ticker.endsWith(suf)) {
        const base = ticker.slice(0, -suf.length);
        if (suf === '.UK' && LON_USD_ETFS.includes(base)) return { symbol: `LON:${base}`, currency: 'USD', divider: 1 };
        return { symbol: `${cfg.ex}:${base}`, currency: cfg.cur, divider: cfg.div };
      }
    }
    if (XETRA_ETFS.includes(ticker)) return { symbol: `ETR:${ticker}`, currency: 'EUR', divider: 1 };
    // No exchange suffix: let Google pick the main listing; currency from the export if known.
    if (known && GOOGLE_CURRENCIES.includes(known)) {
      return { symbol: ticker, currency: known, divider: known === 'GBX' ? 100 : 1 };
    }
    return { symbol: ticker, currency: 'USD', divider: 1 };
  }

  function googleFormula(rowNum, currency, divider) {
    const base = divider === 100 ? `(GOOGLEFINANCE(B${rowNum},"price")/100)` : `GOOGLEFINANCE(B${rowNum},"price")`;
    if (!GOOGLE_CURRENCIES.includes(currency) || currency === 'EUR') return `=${base}`;
    const fx = currency === 'GBX' ? 'GBP' : currency;
    return `=${base}*GOOGLEFINANCE("CURRENCY:${fx}EUR")`;
  }

  // ---------------------------------------------------------------------------
  // Alpha Vantage bridge (free API key): symbol guesses, response parsing and the
  // EUR price history the TWR uses. Network and storage stay in app.js.
  // ---------------------------------------------------------------------------

  // Alpha Vantage writes share classes with a dash (BRK.B -> BRK-B).
  const avBase = (s) => String(s || '').toUpperCase().replace(/\./g, '-').replace(/[^A-Z0-9-]/g, '');
  const cleanAvSymbol = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9.-]/g, '').slice(0, 24);
  const AV_CURRENCIES = ['EUR', 'USD', 'GBX', 'GBP', 'CHF', 'DKK', 'SEK', 'NOK', 'PLN', 'CZK', 'CAD', 'JPY', 'HKD', 'AUD'];

  /**
   * Ordered symbol guesses for one ticker, each with the currency its prices are quoted in.
   * `manual` is the user's own symbol for the ticker and always comes first.
   */
  function avCandidates(ticker, meta, manual) {
    const out = [];
    const add = (sym, cur) => {
      const s = cleanAvSymbol(sym);
      if (s && AV_CURRENCIES.includes(cur) && !out.some((c) => c.sym === s)) out.push({ sym: s, cur });
    };
    if (manual && manual.sym) add(manual.sym, AV_CURRENCIES.includes(manual.cur) ? manual.cur : 'EUR');
    const tk = cleanTicker(ticker);
    if (!tk) return out;
    const m = (meta && meta[tk]) || {};
    // A US company traded elsewhere (AMZN.DE, NVD, ABEA.DE…): its US listing is the same share.
    const known = instrumentOf(tk, meta);
    if (known && !known.fund && entryCountry(known) === 'US') add(avBase(known.primary), 'USD');
    if (tk.endsWith('.US')) add(avBase(tk.slice(0, -3)), 'USD');
    else if (tk.endsWith('.DE')) add(`${avBase(tk.slice(0, -3))}.DEX`, 'EUR');
    else if (tk.endsWith('.UK') || tk.endsWith('.L')) {
      const base = tk.replace(/\.(UK|L)$/, '');
      add(`${avBase(base)}.LON`, LON_USD_ETFS.includes(base) ? 'USD' : 'GBX');
    } else if (!tk.includes('.') || /^[A-Z0-9]+\.[A-Z]$/.test(tk)) {
      // Trading 212 tickers carry no exchange; the export tells the currency and the ISIN.
      const cur = m.currency;
      // The same ISIN bought in USD elsewhere in the portfolio is the US listing of this share.
      const peer = m.isin
        ? Object.entries(meta || {}).find(([k, v]) => k !== tk && v && v.isin === m.isin && v.currency === 'USD' && !/\.[A-Z]{2,}$/.test(k))
        : null;
      if (cur === 'USD') {
        // Irish/Luxembourg funds and GDRs in USD at Trading 212 trade in London.
        if (/^(IE|LU|GB|JE|XS)/.test(m.isin || '') || /\bGDR\b/i.test(m.name || '')) add(`${avBase(tk)}.LON`, 'USD');
        add(avBase(tk), 'USD');
      } else if (cur === 'GBX' || cur === 'GBP') add(`${avBase(tk)}.LON`, cur);
      else {
        if (peer && /^US/.test(m.isin || '')) add(avBase(peer[0]), 'USD');
        add(`${avBase(tk)}.DEX`, 'EUR');
        if (peer) add(avBase(peer[0]), 'USD');
        if (!cur) add(avBase(tk), 'USD');
      }
    }
    // Last resort for other exchanges (ASML.NL…): the US listing / ADR with the same symbol.
    // A different company with that symbol is rejected later by the price check.
    if (!tk.endsWith('.US') && /\.[A-Z]{2,}$/.test(tk)) add(avBase(tk.replace(/\.[A-Z]{2,}$/, '')), 'USD');
    return out;
  }

  /** Reads one Alpha Vantage time-series answer: { pts: [[date, close, adjClose]], last } or { error }. */
  function parseAvSeries(json) {
    if (!json || typeof json !== 'object') return { error: 'invalid' };
    const msg = String(json['Error Message'] || json.Note || json.Information || '');
    if (msg) {
      if (/apikey|api key is invalid/i.test(msg) && !/rate limit|per day/i.test(msg)) return { error: 'badkey', message: msg };
      if (/per second|per minute|sparingly|spreading out|burst/i.test(msg)) return { error: 'burst', message: msg };
      if (/rate limit|requests per day|per day/i.test(msg)) return { error: 'limit', message: msg };
      if (/this is a premium endpoint/i.test(msg)) return { error: 'premium', message: msg };
      if (/invalid api call/i.test(msg)) return { error: 'invalid', message: msg };
      return { error: 'unknown', message: msg };
    }
    const key = Object.keys(json).find((k) => /time series/i.test(k));
    const rows = key ? json[key] : null;
    if (!rows || typeof rows !== 'object') return { error: 'invalid' };
    const pts = [];
    for (const [d, row] of Object.entries(rows)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !row) continue;
      const close = Number(row['4. close']);
      const adj = Number(row['5. adjusted close']);
      if (close > 0) pts.push([d, close, adj > 0 ? adj : close]);
    }
    pts.sort((a, b) => a[0].localeCompare(b[0]));
    if (!pts.length) return { error: 'empty' };
    return { pts, last: pts[pts.length - 1][0] };
  }

  /**
   * Guards against a symbol that exists but is another security (e.g. a US fund with the
   * same ticker as a UCITS fund): its EUR price on the user's own trade dates must be
   * within ±30 % of the trade prices for at least half of the trades, otherwise the series is rejected.
   * Returns { ok, ratio, checked }.
   */
  function avPlausible(pts, cur, trades, eurPer) {
    const useful = (trades || []).filter((t) => (t.type === 'BUY' || t.type === 'SELL') && t.priceEur > 0 && t.date);
    if (!useful.length || !pts || !pts.length) return { ok: true, ratio: null, checked: 0 };
    const fxCur = cur === 'GBX' ? 'GBP' : cur;
    const div = cur === 'GBX' ? 100 : 1;
    const splits = avSplits(pts);
    const ratios = [];
    let noFx = 0;
    for (const t of useful.slice(-12)) {
      // first weekly close on/after the trade date (weekly rows are dated at the week's end)
      const p = pts.find((x) => x[0] >= t.date);
      if (!p || daysBetween(t.date, p[0]) > 7) continue;
      const fx = fxCur === 'EUR' ? 1 : eurPer(fxCur, p[0]);
      if (!(fx > 0)) {
        noFx++;
        continue;
      }
      // A broker that restates old trades after a split shows them in today's units.
      const raw = ((p[1] / div) * fx) / t.priceEur;
      const adj = raw / splits.filter((s) => s.date > p[0]).reduce((f, s) => f * s.ratio, 1);
      ratios.push(Math.abs(Math.log(adj)) < Math.abs(Math.log(raw)) ? adj : raw);
    }
    // Trades exist but no rate to compare them: cannot verify now (try again later).
    if (!ratios.length) return noFx ? { ok: false, unverified: true, ratio: null, checked: 0 } : { ok: false, ratio: null, checked: 0 };
    ratios.sort((a, b) => a - b);
    const med = ratios[Math.floor(ratios.length / 2)];
    // At least half of the trades must match: a free promo share bought for 0.01 € must not
    // block the right symbol, while another security matches (almost) none of them.
    const inBand = ratios.filter((r) => r > 0.7 && r < 1.43).length;
    return { ok: inBand * 2 >= ratios.length, ratio: round(med, 3), checked: ratios.length };
  }

  /**
   * Splits found in a weekly adjusted series: the raw/adjusted ratio only changes on corporate
   * actions, so a jump of 1.5x or more between two weeks is a split (ratio = shares per old share).
   * Returns [{ date: first week after the split, ratio }]; none when the series has no adjusted close.
   */
  function avSplits(pts) {
    const out = [];
    for (let i = 1; i < (pts || []).length; i++) {
      const [, c0, a0] = pts[i - 1];
      const [d1, c1, a1] = pts[i];
      if (!(a0 > 0 && a1 > 0 && c0 > 0 && c1 > 0)) continue;
      const k = (c0 / a0) / (c1 / a1);
      if (k < 1.5 && k > 1 / 1.5) continue;
      const nice = k >= 1 ? Math.round(k) : 1 / Math.round(1 / k);
      out.push({ date: d1, ratio: Math.abs(k / nice - 1) < 0.05 ? nice : round(k, 4) });
    }
    return out;
  }

  /** Picks the best SYMBOL_SEARCH match for a ticker: exact symbol first, then the expected currency. */
  function pickAvSearch(json, ticker, meta) {
    const list = json && Array.isArray(json.bestMatches) ? json.bestMatches : [];
    const tk = cleanTicker(ticker).replace(/\.[A-Z]{2,}$/, '');
    const want = (meta && meta[cleanTicker(ticker)] && meta[cleanTicker(ticker)].currency) || 'EUR';
    const scored = list
      .map((r) => ({ sym: cleanAvSymbol(r['1. symbol']), cur: String(r['8. currency'] || '').toUpperCase(), score: Number(r['9. matchScore']) || 0 }))
      .filter((r) => r.sym && AV_CURRENCIES.includes(r.cur === 'GBP' && /\.LON$/.test(r.sym) ? 'GBX' : r.cur))
      .map((r) => ({ ...r, cur: r.cur === 'GBP' && /\.LON$/.test(r.sym) ? 'GBX' : r.cur }))
      .map((r) => ({ ...r, rank: (r.sym.split('.')[0] === avBase(tk) ? 2 : 0) + (r.cur === want ? 1 : 0) + r.score }));
    scored.sort((a, b) => b.rank - a.rank);
    // A weak match costs one request at most: the price check rejects another security.
    return scored.length && scored[0].rank >= 0.6 ? { sym: scored[0].sym, cur: scored[0].cur } : null;
  }

  /**
   * Wide EUR price history (same shape as parseHistory) from per-symbol weekly closes.
   * Raw closes are put into today's share units with the portfolio's own split records,
   * exactly like twrSeries expresses quantities; the benchmark uses the adjusted close.
   *   links: { ticker: symbol }, series: { symbol: { cur, pts } }, benchSym,
   *   splits: [{ ticker, date, ratio }], eurPer(currency, date) -> EUR per unit, from: ISO date,
   *   trades: [{ ticker, date, priceEur }] (buys and sales, to pick the right split units)
   */
  function buildAvHistory({ links, series, benchSym, splits, eurPer, from, trades }) {
    const start = addDays(from, -21);
    // Does column B fit the user's trade prices better than column A? Only trades in weeks where
    // the two columns really differ (> 10 %) vote, each for the column closer to its price.
    const fitsBetter = (a, b, own) => {
      const ds = Array.from(a.keys()).sort();
      let votesA = 0;
      let votesB = 0;
      for (const t of own) {
        const d = ds.find((x) => x >= t.date && daysBetween(t.date, x) <= 7) || ds.filter((x) => x < t.date && daysBetween(x, t.date) <= 7).pop();
        if (!d || !(b.get(d) > 0)) continue;
        if (Math.abs(Math.log(a.get(d) / b.get(d))) < 0.1) continue;
        if (Math.abs(Math.log(t.px / b.get(d))) < Math.abs(Math.log(t.px / a.get(d)))) votesB++;
        else votesA++;
      }
      return votesB > votesA;
    };
    const dateSet = new Set();
    const convert = (sym, useAdj, factorFor) => {
      const s = series[sym];
      if (!s || !Array.isArray(s.pts)) return null;
      const factor = factorFor(s);
      const cur = s.cur === 'GBX' ? 'GBP' : s.cur;
      const div = s.cur === 'GBX' ? 100 : 1;
      const out = new Map();
      for (const [d, close, adj] of s.pts) {
        if (d < start) continue;
        const fx = cur === 'EUR' ? 1 : eurPer(cur, d);
        if (!(fx > 0)) continue;
        const px = ((useAdj ? adj : close) / div) * fx / factor(d);
        if (px > 0) {
          out.set(d, round(px, 6));
          dateSet.add(d);
        }
      }
      return out.size ? out : null;
    };
    const cols = {};
    for (const [tk, sym] of Object.entries(links)) {
      const own = (splits || []).filter((s) => cleanTicker(s.ticker) === tk && s.ratio > 0);
      const seen = new Set();
      const uniq = own.filter((s) => {
        const k = `${s.date}|${s.ratio}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      // Prices must be in the same share units as twrSeries puts the trades: trade units times
      // the user's own LATER split records. Two cases:
      //  - the broker recorded the split (Trading 212) or the position was sold before it:
      //    raw close ÷ the user's later splits;
      //  - the broker restated old trades without a split record (XTB): raw close ÷ every
      //    later split seen in the series (raw vs. adjusted close).
      // When the two differ, the one that matches the user's own trade prices wins.
      const s = series[sym];
      if (!s || !Array.isArray(s.pts)) continue;
      const byList = (list) => () => (d) => list.filter((x) => x.date > d).reduce((f, x) => f * x.ratio, 1);
      const hasAdj = s.pts.some((p) => Math.abs(p[2] - p[1]) > 1e-9);
      const seriesSplits = hasAdj ? avSplits(s.pts) : [];
      let col = convert(sym, false, byList(hasAdj ? seriesSplits : uniq));
      if (hasAdj && col && (seriesSplits.length || uniq.length)) {
        const alt = convert(sym, false, byList(uniq));
        const mine = (trades || []).filter((t) => cleanTicker(t.ticker) === tk && t.priceEur > 0)
          .map((t) => ({ date: t.date, px: t.priceEur / uniq.filter((x) => x.date > t.date).reduce((f, x) => f * x.ratio, 1) }));
        if (alt && mine.length && fitsBetter(col, alt, mine)) col = alt;
      }
      if (col) cols[tk] = col;
    }
    if (benchSym) {
      const col = convert(benchSym, true, () => () => 1);
      if (col) cols[BENCH_KEY] = col;
    }
    const dates = Array.from(dateSet).sort();
    if (!dates.length) return null;
    // Weekly closes of different exchanges can fall on different days (holidays):
    // carry the last close forward for up to three weeks so the columns line up.
    const out = {};
    for (const [k, col] of Object.entries(cols)) {
      let last = null;
      let lastD = '';
      out[k] = dates.map((d) => {
        if (col.has(d)) {
          last = col.get(d);
          lastD = d;
          return last;
        }
        return last !== null && daysBetween(lastD, d) <= 21 ? last : null;
      });
    }
    return { dates, series: out };
  }

  root.FT = root.FT || {};
  root.FT.engine = {
    EPS,
    round,
    cleanTicker,
    parseNum,
    parseDateTime,
    isoMs,
    skLocal,
    utcToSk,
    localTodayIso,
    addDays,
    daysBetween,
    taxFreeFrom,
    runFifo,
    taxReport,
    dividendReport,
    investedSeries,
    xirr,
    cashFlows,
    BENCH_KEY,
    parseHistory,
    twrSeries,
    periodReturn,
    periodStart,
    periodView,
    annualize,
    yearlyReturns,
    periodTable,
    historySheet,
    countryOf,
    currencyOf,
    assetTypeOf,
    sectorOf,
    instrumentOf,
    fundContents,
    companyIndex,
    lookThrough,
    concentration,
    depositPlan,
    riskStats,
    drawdown,
    currencyEffect,
    LIMITS,
    tickerPerformance,
    securitiesTax,
    simulateSale,
    taxTips,
    healthRatePct,
    taxBand19,
    isCfdCategory,
    taxFiling,
    dividendForecast,
    parseXtbWorkbook,
    parseT212,
    migrateDedupKey,
    isLegacyXtbKey,
    inferGoogleMapping,
    cleanMapping,
    googleFormula,
    GOOGLE_CURRENCIES,
    avCandidates,
    parseAvSeries,
    pickAvSearch,
    avPlausible,
    avSplits,
    buildAvHistory,
    LON_USD_ETFS,
    cleanAvSymbol,
    AV_CURRENCIES,
  };
})(typeof window !== 'undefined' ? window : globalThis);
