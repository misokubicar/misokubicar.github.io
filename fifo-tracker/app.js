/* FIFO Portfolio & Dividend Tracker: UI, state and persistence. */
(function () {
  'use strict';

  const E = window.FT.engine;
  const I18N = window.FT.i18n;

  const STORAGE_KEY = 'fifo-tracker:v3';
  const LANG_KEY = 'fifo-tracker:lang';
  const TAB_KEY = 'fifo-tracker:tab';
  const MODE_KEY = 'fifo-tracker:mode';
  const PROFILES_KEY = 'fifo-tracker:profiles';
  const CCY_KEY = 'fifo-tracker:ccy';
  const FX_USD_KEY = 'fifo-tracker:fx-usd';
  // The private link that switches a device to the full app (data still stays on that device).
  const APP_URL = 'https://misokubicar.github.io/fifo-tracker/?app=1';
  // Libraries from CDNs are pinned and checked (SRI): a changed file on the CDN is refused, never run.
  // '?sri=1' gives them new cache keys, so a copy cached without CORS by an older service worker is never reused.
  const QR_LIB = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js?sri=1';
  const QR_SRI = 'sha384-3zSEDfvllQohrq0PHL1fOXJuC/jSOO34H46t6UQfobFOmxE5BpjjaIJY5F2/bMnU';
  const V2_KEYS = {
    TXS: 'fifo_tracker_v2_txs',
    DIVS: 'fifo_tracker_v2_divs',
    PRICES: 'fifo_tracker_v2_prices',
    META: 'fifo_tracker_v2_meta',
    GMAP: 'fifo_tracker_v2_gmap',
    GSHEET_URL: 'fifo_tracker_v2_gsheet_url',
    LAST_SYNC: 'fifo_tracker_v2_last_sync',
  };
  const LIBS = {
    xlsx: { url: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js?sri=1', global: 'XLSX', sri: 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT' },
    papa: { url: 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js?sri=1', global: 'Papa', sri: 'sha384-D/t0ZMqQW31H3az8ktEiNb39wyKnS82iFY52QPACM+IjKW3jDUhyIgh2PApRqJZs' },
  };
  const BROKER_NAMES = { XTB: 'XTB', T212: 'Trading 212' };
  const PRICE_SOURCES = ['xtb', 'manual', 'google', 'trade', 'av'];
  const SECTORS = ['', 'tech', 'comm', 'cdisc', 'cstap', 'fin', 'health', 'ind', 'energy', 'mat', 'util', 're', 'etfBroad', 'etfOther', 'crypto', 'other'];
  const CAT_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'];
  const TABS = ['overview', 'performance', 'lots', 'tax', 'dividends', 'data', 'prices'];

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const emptyData = () => ({
    v: 3,
    transactions: [],
    dividends: [],
    income: [],
    prices: {},
    meta: {},
    googleMap: {},
    googleSheetUrl: '',
    lastSync: '',
    history: null,
    historySync: '',
    xtbSnapshots: {},
    av: { map: {}, links: {}, series: {}, bad: {}, fail: {}, bench: 'VWCE.DEX', sold: false },
    removed: {},
    // healthPct: null = the rate of each tax year (E.healthRatePct); a number = set by hand, all years.
    settings: { divTaxRate: 7, healthPct: null, historyUrl: '', benchSymbol: 'ETR:VWCE', limits: { ...E.LIMITS }, targets: { ticker: {}, type: {}, deposit: 0 } },
    demo: false,
  });

  let data = emptyData();
  let calc = null;
  // What the Overview and Performance tabs show: { calc, src, ccy }. In EUR it is `calc` itself;
  // in USD a separate run of the same engine on data converted with ECB rates. Taxes always use `calc` (EUR).
  let view = null;
  let storageWarned = false;
  let showAppWhenEmpty = false;
  // 'demo' = public showcase (generated data, nothing stored); 'full' = the real app on own devices.
  let mode = 'full';
  // Several portfolios on one device: 'me' plus friends' portfolios loaded from their backups.
  let profiles = { active: 'me', list: [{ id: 'me', name: '' }] };
  let deferredInstall = null;
  let friendTarget = null;
  let lastImportResults = null;
  const charts = {};
  const ui = {
    tab: 'overview',
    lang: 'sk',
    lotsSearch: '',
    expanded: new Set(),
    // Composition card: view, basis (market value / money put in) and the open group ('sector:tech').
    allocDim: 'ticker',
    allocBasis: 'value',
    allocOpen: '',
    // ETF X-ray: funds split into the companies, sectors and countries inside them.
    allocLook: false,
    // Target weights by title or by asset class.
    tgtBy: '', // chosen by hand; empty = whichever list has targets
    tickAll: false,
    // Open sale groups in the sales table (broker|ticker|date).
    saleOpen: new Set(),
    lotsBroker: 'ALL',
    lotsType: 'ALL',
    posType: 'ALL',
    posSearch: '',
    tickType: 'ALL',
    taxYear: 'ALL',
    divYear: 'ALL',
    txSearch: '',
    divTaxMode: 'EUR',
    tickFilter: 'ALL',
    perfRange: (() => { try { return localStorage.getItem('fifo-tracker:range') || 'MAX'; } catch (e) { return 'MAX'; } })(),
    ccy: (() => { try { return localStorage.getItem('fifo-tracker:ccy') === 'USD' ? 'USD' : 'EUR'; } catch (e) { return 'EUR'; } })(),
    ovMode: 'twr',
    filingYear: '',
    simPos: '',
    simQty: '',
    simPrice: '',
  };

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const t = (key, vars) => I18N.t(ui.lang, key, vars);
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ESC[c]);
  const uid = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const sum = (arr, fn) => arr.reduce((acc, x) => acc + fn(x), 0);

  function safeGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  function safeRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      /* storage unavailable */
    }
  }

  // ---------------------------------------------------------------------------
  // Formatting (locale follows the UI language)
  // ---------------------------------------------------------------------------

  const fmtCache = {};
  function formatter(kind) {
    const locale = ui.lang === 'sk' ? 'sk-SK' : 'en-GB';
    const key = `${locale}|${kind}`;
    if (fmtCache[key]) return fmtCache[key];
    const opts = {
      eur: { style: 'currency', currency: 'EUR' },
      eur0: { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 },
      usd: { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' },
      usd0: { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 },
      num2: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
      num1: { minimumFractionDigits: 1, maximumFractionDigits: 1 },
      qty: { maximumFractionDigits: 4 },
      date: ui.lang === 'sk'
        ? { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' }
        : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' },
      month: { month: 'short', timeZone: 'UTC' },
    }[kind];
    fmtCache[key] = kind === 'date' || kind === 'month'
      ? new Intl.DateTimeFormat(locale, opts)
      : new Intl.NumberFormat(locale, opts);
    return fmtCache[key];
  }

  const pctSuffix = () => (ui.lang === 'sk' ? ' %' : '%');
  const fmtEur = (v) => formatter('eur').format(Number(v) || 0);
  const fmtEur0 = (v) => formatter('eur0').format(Number(v) || 0);
  const fmtSignedEur = (v) => (v >= 0.005 ? '+' : '') + fmtEur(v);
  // Money in the currency the Overview / Performance tabs are shown in (taxes keep fmtEur).
  const viewCcy = () => (view ? view.ccy : 'EUR');
  const fmtM = (v) => formatter(viewCcy() === 'USD' ? 'usd' : 'eur').format(Number(v) || 0);
  const fmtM0 = (v) => formatter(viewCcy() === 'USD' ? 'usd0' : 'eur0').format(Number(v) || 0);
  const fmtSignedM = (v) => (v >= 0.005 ? '+' : '') + fmtM(v);
  const fmtPct = (v, signed) => (signed && v >= 0.005 ? '+' : '') + formatter('num2').format(Number(v) || 0) + pctSuffix();
  const fmtPct1 = (v) => formatter('num1').format(Number(v) || 0) + pctSuffix();
  const fmtQty = (v) => formatter('qty').format(Number(v) || 0);
  const fmtDate = (iso) => (iso ? formatter('date').format(new Date(E.isoMs(iso))) : '');
  // "feb 25" / "Feb 25": month name + 2-digit year (sk-SK would otherwise render "2/25").
  const fmtMonth = (ym) => `${formatter('month').format(new Date(E.isoMs(`${ym}-01`))).replace('.', '')} ${ym.slice(2, 4)}`;
  const plClass = (v) => (v > 0.004 ? 'gain' : v < -0.004 ? 'loss' : 'flat');
  // Plain number for editable inputs, with the decimal separator people type in that language.
  // Slovak plural forms: 1 → .one, 2–4 → .few, else the base key (English falls back the same way).
  const pluralKey = (base, n) => {
    const pick = n === 1 ? `${base}.one` : n >= 2 && n <= 4 ? `${base}.few` : base;
    return I18N.has(ui.lang, pick) ? pick : base;
  };
  const plural = (base, n, vars) => I18N.t(ui.lang, pluralKey(base, n), { n, ...(vars || {}) });
  const localNum = (v) => (ui.lang === 'sk' ? String(v).replace('.', ',') : String(v));

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  const dataKey = (id) => (id === 'me' ? STORAGE_KEY : `${STORAGE_KEY}:${id}`);
  const activeProfile = () => profiles.list.find((p) => p.id === profiles.active) || profiles.list[0];
  const isReadonly = () => mode === 'full' && activeProfile().readonly === true;

  function save() {
    if (mode === 'demo') return; // the public showcase never writes to storage
    if (isReadonly()) return; // a friend's portfolio is only replaced by loading their newer file
    const ok = safeSet(dataKey(profiles.active), JSON.stringify(data));
    if (!ok && !storageWarned) {
      storageWarned = true;
      toast(t('toast.storageFail'), 'warning');
    }
  }

  const isPlainObject = (o) => o && typeof o === 'object' && !Array.isArray(o);
  const isIsoDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s);

  const BROKER_SRCS = ['t212', 'xtb-closed', 'xtb-open', 'xtb-cash'];

  function normalizeTx(tx) {
    if (!isPlainObject(tx) || !isIsoDate(tx.date)) return null;
    const type = String(tx.type || '').toUpperCase();
    const qty = Number(tx.qty);
    const priceEur = Number(tx.priceEur);
    const ticker = E.cleanTicker(tx.ticker);
    if (!['BUY', 'SELL', 'SPLIT'].includes(type) || !ticker || !(qty > 0) || !(priceEur >= 0)) return null;
    if (type === 'SPLIT' && !(Number(tx.ratio) > 0)) return null;
    let date = tx.date.slice(0, 10);
    let datetime = typeof tx.datetime === 'string' ? tx.datetime : date;
    // Imported trades carry the broker's UTC time: their date is the Slovak calendar day
    // (also fixes data saved by builds that used the UTC date).
    if (BROKER_SRCS.includes(tx.src) && Number.isFinite(tx.ts)) {
      const local = E.skLocal(tx.ts);
      if (local) { date = local.date; datetime = local.datetime; }
    }
    const out = {
      id: String(tx.id || uid('tx')),
      date,
      datetime,
      ts: Number.isFinite(tx.ts) ? tx.ts : E.isoMs(date),
      broker: String(tx.broker || 'XTB'),
      type,
      ticker,
      qty,
      priceEur,
      dedupKey: E.migrateDedupKey(tx.dedupKey || ''),
    };
    // Optional audit fields (where a number came from).
    if (type === 'SPLIT') out.ratio = Number(tx.ratio);
    ['src', 'account', 'posId', 'ccy'].forEach((k) => { if (typeof tx[k] === 'string' && tx[k]) out[k] = tx[k]; });
    ['amountCcy', 'fxRate', 'feeEur'].forEach((k) => { if (Number.isFinite(Number(tx[k])) && tx[k] !== '' && tx[k] !== null) out[k] = Number(tx[k]); });
    return out;
  }

  function normalizeIncome(x) {
    if (!isPlainObject(x) || !isIsoDate(x.date)) return null;
    const gross = Number(x.grossEur);
    if (!Number.isFinite(gross) || gross === 0) return null;
    const tax = Number(x.taxEur) || 0;
    return {
      id: String(x.id || uid('inc')),
      date: x.date.slice(0, 10),
      broker: String(x.broker || 'XTB'),
      kind: ['interest', 'lending'].includes(x.kind) ? x.kind : 'interest',
      grossEur: gross,
      taxEur: tax,
      netEur: Number.isFinite(Number(x.netEur)) ? Number(x.netEur) : gross - tax,
      dedupKey: String(x.dedupKey || ''),
    };
  }

  function normalizeDiv(d) {
    if (!isPlainObject(d) || !isIsoDate(d.date)) return null;
    const gross = Number(d.grossEur);
    const tax = Math.max(0, Number(d.taxEur) || 0);
    const ticker = E.cleanTicker(d.ticker);
    if (!ticker || !(gross > 0)) return null;
    const net = Number.isFinite(Number(d.netEur)) ? Number(d.netEur) : Math.max(0, gross - tax);
    return {
      id: String(d.id || uid('div')),
      date: d.date.slice(0, 10),
      broker: String(d.broker || 'XTB'),
      ticker,
      grossEur: gross,
      taxEur: tax,
      netEur: net,
      dedupKey: String(d.dedupKey || ''),
    };
  }

  function normalizePrices(prices) {
    const out = {};
    if (!isPlainObject(prices)) return out;
    for (const [rawTicker, p] of Object.entries(prices)) {
      const ticker = E.cleanTicker(rawTicker);
      if (!ticker) continue;
      if (typeof p === 'number' && p > 0) out[ticker] = { eur: p, src: 'manual', at: '' };
      else if (isPlainObject(p) && Number(p.eur) > 0) {
        const src = PRICE_SOURCES.includes(p.src) ? p.src : 'manual';
        out[ticker] = { eur: Number(p.eur), src, at: isIsoDate(p.at) ? p.at.slice(0, 10) : '' };
      }
    }
    return out;
  }

  // Keeps the first row per dedup key. v2 data could hold the same XTB position twice
  // (once from Open Positions, once from Closed Positions); after key migration they collide.
  function uniqueByKey(rows) {
    const seen = new Set();
    return rows.filter((r) => {
      if (!r.dedupKey) return true;
      if (seen.has(r.dedupKey)) return false;
      seen.add(r.dedupKey);
      return true;
    });
  }

  function normalizeData(input) {
    const d = emptyData();
    if (!isPlainObject(input)) return d;
    d.transactions = Array.isArray(input.transactions) ? uniqueByKey(input.transactions.map(normalizeTx).filter(Boolean)) : [];
    d.dividends = Array.isArray(input.dividends) ? uniqueByKey(input.dividends.map(normalizeDiv).filter(Boolean)) : [];
    d.income = Array.isArray(input.income) ? uniqueByKey(input.income.map(normalizeIncome).filter(Boolean)) : [];
    d.prices = normalizePrices(input.prices);
    d.meta = isPlainObject(input.meta) ? input.meta : {};
    d.googleMap = isPlainObject(input.googleMap) ? input.googleMap : {};
    d.googleSheetUrl = typeof input.googleSheetUrl === 'string' ? input.googleSheetUrl : '';
    d.lastSync = typeof input.lastSync === 'string' ? input.lastSync : '';
    const rate = Number(input.settings && input.settings.divTaxRate);
    d.settings.divTaxRate = Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : 7;
    const s = input.settings || {};
    const pct = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
    const okPct = (v) => Number.isFinite(v) && v >= 0 && v <= 100;
    if (Object.prototype.hasOwnProperty.call(s, 'healthPct')) {
      const hp = pct(s.healthPct);
      d.settings.healthPct = okPct(hp) ? hp : null;
    } else {
      // Older data: healthRate had a fixed default of 15 %, so only another value was set by hand.
      const old = pct(s.healthRate);
      d.settings.healthPct = okPct(old) && old !== 15 ? old : null;
    }
    d.settings.historyUrl = typeof s.historyUrl === 'string' && /^https:\/\//i.test(s.historyUrl) ? s.historyUrl : '';
    d.settings.benchSymbol = typeof s.benchSymbol === 'string' && s.benchSymbol ? E.cleanMapping({ symbol: s.benchSymbol }).symbol : 'ETR:VWCE';
    const lim = isPlainObject(s.limits) ? s.limits : {};
    Object.keys(E.LIMITS).forEach((k) => {
      const v = pct(lim[k]);
      d.settings.limits[k] = Number.isFinite(v) && v >= 1 && v <= 100 ? v : E.LIMITS[k];
    });
    const tgt = isPlainObject(s.targets) ? s.targets : {};
    ['ticker', 'type'].forEach((by) => {
      Object.entries(isPlainObject(tgt[by]) ? tgt[by] : {}).forEach(([k, raw]) => {
        const key = by === 'type' ? k : E.cleanTicker(k);
        const v = pct(raw);
        if (!key || key in Object.prototype || (by === 'type' && !['etf', 'stock', 'crypto'].includes(key))) return;
        if (Number.isFinite(v) && v > 0 && v <= 100) d.settings.targets[by][key] = v;
      });
    });
    const dep = Number(tgt.deposit);
    if (Number.isFinite(dep) && dep > 0 && dep <= 1e7) d.settings.targets.deposit = dep;
    d.history = normalizeHistory(input.history);
    d.historySync = typeof input.historySync === 'string' ? input.historySync : '';
    d.xtbSnapshots = isPlainObject(input.xtbSnapshots) ? input.xtbSnapshots : {};
    d.av = normalizeAv(input.av);
    d.removed = normalizeRemoved(input.removed);
    d.demo = Boolean(input.demo);
    return d;
  }

  // Positions the user removed by hand: their records are kept here so they can be restored.
  function normalizeRemoved(r) {
    const out = {};
    if (!isPlainObject(r)) return out;
    for (const [k, v] of Object.entries(r)) {
      const tk = E.cleanTicker(k);
      if (!tk || !isPlainObject(v)) continue;
      out[tk] = {
        at: isIsoDate(v.at) ? v.at.slice(0, 10) : '',
        txs: Array.isArray(v.txs) ? v.txs.map(normalizeTx).filter(Boolean) : [],
        divs: Array.isArray(v.divs) ? v.divs.map(normalizeDiv).filter(Boolean) : [],
        price: v.price ? normalizePrices({ [tk]: v.price })[tk] || null : null,
      };
    }
    return out;
  }

  function normalizeHistory(h) {
    if (!isPlainObject(h) || !Array.isArray(h.dates) || !isPlainObject(h.series)) return null;
    if (!h.dates.length || !h.dates.every(isIsoDate)) return null;
    const series = {};
    for (const [k, arr] of Object.entries(h.series)) {
      if (!Array.isArray(arr) || arr.length !== h.dates.length) continue;
      const key = k === E.BENCH_KEY ? k : E.cleanTicker(k);
      series[key] = arr.map((v) => (Number(v) > 0 ? Number(v) : null));
    }
    return { dates: h.dates.map((x) => x.slice(0, 10)), series, source: ['demo', 'av'].includes(h.source) ? h.source : 'sheet' };
  }

  function load() {
    data = emptyData();
    const raw = safeGet(dataKey(profiles.active));
    if (raw) {
      try {
        data = normalizeData(JSON.parse(raw));
        return;
      } catch (e) {
        console.error('Stored data is corrupt', e);
      }
    }
    // One-time migration from the v2 single-file app (same origin only).
    const v2 = profiles.active === 'me' ? safeGet(V2_KEYS.TXS) : null;
    if (v2) {
      try {
        const parse = (k, fallback) => JSON.parse(safeGet(k) || fallback);
        data = normalizeData({
          transactions: JSON.parse(v2),
          dividends: parse(V2_KEYS.DIVS, '[]'),
          prices: parse(V2_KEYS.PRICES, '{}'),
          meta: parse(V2_KEYS.META, '{}'),
          googleMap: parse(V2_KEYS.GMAP, '{}'),
          googleSheetUrl: safeGet(V2_KEYS.GSHEET_URL) || '',
          lastSync: safeGet(V2_KEYS.LAST_SYNC) || '',
        });
        save();
      } catch (e) {
        console.error('v2 migration failed', e);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Toasts & confirm dialog
  // ---------------------------------------------------------------------------

  function toast(message, type = 'info') {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 250);
    }, 4200);
  }

  function confirmAction(message, onConfirm) {
    const dialog = $('#confirmDialog');
    $('#confirmText').textContent = message;
    if (typeof dialog.showModal !== 'function') {
      if (window.confirm(message)) onConfirm();
      return;
    }
    dialog.returnValue = '';
    dialog.onclose = () => {
      if (dialog.returnValue === 'ok') onConfirm();
    };
    dialog.showModal();
  }

  // ---------------------------------------------------------------------------
  // Lazy-loaded libraries (SheetJS is ~900 kB, only needed for an import)
  // ---------------------------------------------------------------------------

  const libPromises = {};
  function loadLib(name) {
    const lib = LIBS[name];
    if (window[lib.global]) return Promise.resolve(window[lib.global]);
    if (!libPromises[name]) {
      libPromises[name] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = lib.url;
        s.integrity = lib.sri;
        s.crossOrigin = 'anonymous';
        s.async = true;
        s.onload = () => resolve(window[lib.global]);
        s.onerror = () => {
          delete libPromises[name];
          s.remove();
          reject(new Error(t('toast.libFail', { lib: lib.global })));
        };
        document.head.appendChild(s);
      });
    }
    return libPromises[name];
  }

  // ---------------------------------------------------------------------------
  // Calculation
  // ---------------------------------------------------------------------------

  // `src` = data, or the same data converted to USD (usdData). Every amount in it is per its date.
  function compute(src = data) {
    const today = E.localTodayIso();
    const fifo = E.runFifo(src.transactions, src.prices, today);
    const netDivs = sum(src.dividends, (d) => Number(d.netEur) || 0);
    const ttmFrom = E.addDays(today, -365);
    const ttm = sum(src.dividends.filter((d) => d.date > ttmFrom), (d) => Number(d.netEur) || 0);
    const flows = E.cashFlows(src.transactions, src.dividends, fifo.summary.totalValue, today);
    const spanDays = flows.length ? E.daysBetween(flows[0].date, today) : 0;
    const twr = E.twrSeries(src.transactions, src.dividends, src.history, src.prices, today);
    return {
      ...fifo,
      twr,
      today,
      netDivs,
      ttm,
      yoc: fifo.summary.totalCost > 0 ? (ttm / fifo.summary.totalCost) * 100 : 0,
      irr: spanDays >= 90 ? E.xirr(flows) : null,
      totalReturn: fifo.summary.unrealized + fifo.summary.realizedPL + netDivs,
    };
  }

  function refresh() {
    calc = compute();
    buildView();
    renderShell();
    renderPriceWarning();
    renderTab(ui.tab);
    keepUsdFresh();
  }

  // ---------------------------------------------------------------------------
  // Display currency (EUR / USD). FIFO, taxes and dividends tax stay in EUR; USD only re-states
  // the portfolio: every amount is converted with the ECB rate of its own day (a purchase at the
  // purchase-day rate, a sale at the sale-day rate, a price at the rate of the price's day).
  // ---------------------------------------------------------------------------

  let usdFx = null; // { dates: [...], usd: [...] USD per 1 EUR, checked: 'YYYY-MM-DD' }
  let usdLoading = null;

  function loadUsdCache() {
    try {
      const v = JSON.parse(safeGet(FX_USD_KEY) || 'null');
      if (!isPlainObject(v) || !Array.isArray(v.dates) || !Array.isArray(v.usd) || !v.dates.length || v.dates.length !== v.usd.length) return;
      if (!v.dates.every((d, i) => isIsoDate(d) && Number(v.usd[i]) > 0 && (i === 0 || d > v.dates[i - 1]))) return;
      usdFx = { dates: v.dates, usd: v.usd.map(Number), checked: isIsoDate(v.checked) ? v.checked : '', checkedAt: Number(v.checkedAt) || 0 };
    } catch (e) {
      /* broken cache: loaded again from the ECB */
    }
  }

  // First day an amount has to be converted for (first trade or dividend).
  function usdNeedFrom() {
    let first = E.localTodayIso();
    data.transactions.forEach((tx) => { if (tx.date < first) first = tx.date; });
    data.dividends.forEach((d) => { if (d.date < first) first = d.date; });
    return first;
  }

  // Rates cover the data when the first rate is no later than the first trade (or within a
  // weekend / holiday after it: the ECB publishes on working days only).
  function usdCovers() {
    return Boolean(usdFx && usdFx.dates.length && E.daysBetween(usdFx.dates[0], usdNeedFrom()) >= -5);
  }

  // USD per 1 EUR on `date`: that day's ECB rate, or the last one before it.
  function usdPer(date) {
    const ds = usdFx.dates;
    if (date <= ds[0]) return usdFx.usd[0];
    let lo = 0;
    let hi = ds.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ds[mid] <= date) lo = mid;
      else hi = mid - 1;
    }
    return usdFx.usd[lo];
  }

  // Rates are up to date when they were checked today and either hold the rate of the last
  // working day or were checked less than 3 hours ago (the ECB publishes about 16:00 CET).
  function usdFresh() {
    const today = E.localTodayIso();
    if (!usdCovers() || usdFx.checked !== today) return false;
    const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
    const lastWorkday = wd === 0 ? E.addDays(today, -2) : wd === 6 ? E.addDays(today, -1) : today;
    return usdFx.dates[usdFx.dates.length - 1] >= lastWorkday || Date.now() - (usdFx.checkedAt || 0) < 3 * 3600 * 1000;
  }

  // Loads / refreshes ECB USD rates. Resolves true when rates cover the data.
  function ensureUsd() {
    const today = E.localTodayIso();
    if (usdFresh()) return Promise.resolve(true);
    if (usdLoading) return usdLoading;
    // A second check on the same day must really ask the ECB (not the in-memory copy).
    const recheck = Boolean(usdFx && usdFx.checked === today);
    usdLoading = (async () => {
      try {
        // Twice at most: a profile switch during the load can move the first trade earlier.
        for (let round = 0; round < 2; round++) {
          const need = usdNeedFrom();
          await loadEcb('USD', E.addDays(need, -7), today, recheck && round === 0);
          const fx = fxRates.USD;
          if (fx && fx.dates.length) {
            usdFx = { dates: fx.dates.slice(), usd: fx.eurPer.map((x) => 1 / x), checked: today, checkedAt: Date.now() };
            // The public demo stores nothing; rates are public data, kept for offline use.
            if (mode === 'full') safeSet(FX_USD_KEY, JSON.stringify(usdFx));
          }
          if (usdCovers() || usdNeedFrom() >= need) break;
        }
      } catch (e) {
        console.warn(e);
      } finally {
        usdLoading = null;
      }
      return usdCovers();
    })();
    return usdLoading;
  }

  // The same data with every amount in USD (rate of the amount's own day).
  function usdData(src) {
    const today = E.localTodayIso();
    const transactions = src.transactions.map((tx) => {
      const k = usdPer(tx.date);
      const out = { ...tx, priceEur: tx.priceEur * k };
      if (Number.isFinite(tx.feeEur)) out.feeEur = tx.feeEur * k;
      return out;
    });
    const dividends = src.dividends.map((d) => {
      const k = usdPer(d.date);
      return { ...d, grossEur: d.grossEur * k, taxEur: d.taxEur * k, netEur: d.netEur * k };
    });
    const prices = {};
    Object.entries(src.prices || {}).forEach(([tk, p]) => {
      if (typeof p === 'number') prices[tk] = p * usdPer(today);
      else if (p && Number(p.eur) > 0) prices[tk] = { ...p, eur: p.eur * usdPer(p.at || today) };
    });
    let history = null;
    if (src.history && src.history.dates) {
      const ks = src.history.dates.map(usdPer);
      const series = {};
      Object.entries(src.history.series).forEach(([k, arr]) => {
        series[k] = arr.map((v, i) => (v > 0 ? v * ks[i] : v));
      });
      history = { ...src.history, series };
    }
    return { ...src, transactions, dividends, prices, history };
  }

  function buildView() {
    if (ui.ccy === 'USD' && usdCovers()) {
      const src = usdData(data);
      view = { calc: compute(src), src, ccy: 'USD' };
    } else {
      view = { calc, src: data, ccy: 'EUR' };
    }
  }

  // Switches the display currency; USD needs ECB rates (cached on the device).
  let ccyRequest = 0;
  let ccyPending = false; // USD rates are loading after a click on USD
  async function setCcy(c) {
    const want = c === 'USD' ? 'USD' : 'EUR';
    const request = ++ccyRequest;
    ccyPending = false;
    if (want === 'USD' && !usdCovers()) {
      // Only USD waits for the rates; EUR stays clickable and cancels the switch.
      ccyPending = true;
      syncCcyButtons();
      const ok = await ensureUsd();
      if (request !== ccyRequest) {
        syncCcyButtons();
        return;
      }
      ccyPending = false;
      if (!ok) {
        syncCcyButtons();
        toast(t('ccy.noRates'), 'error');
        return;
      }
    }
    ui.ccy = want;
    if (mode === 'full') safeSet(CCY_KEY, ui.ccy);
    buildView();
    renderTab(ui.tab);
    syncCcyButtons();
    keepUsdFresh();
  }

  // USD chosen: refresh the rates in the background (at most once a day; after a failure
  // not again for 10 minutes) and redraw when they change.
  let usdFailedAt = 0;
  function keepUsdFresh() {
    if (ui.ccy !== 'USD' || usdLoading) return;
    if (usdFresh()) return;
    if (Date.now() - usdFailedAt < 10 * 60 * 1000) return;
    const stamp = () => (usdFx ? `${usdFx.dates.length}|${usdFx.dates[usdFx.dates.length - 1]}` : '');
    const before = stamp();
    ensureUsd().then((ok) => {
      if (!usdFx || usdFx.checked !== E.localTodayIso()) usdFailedAt = Date.now();
      if (ok && ui.ccy === 'USD' && (stamp() !== before || view.ccy !== 'USD')) {
        buildView();
        renderTab(ui.tab);
      }
      syncCcyButtons();
    });
    syncCcyButtons();
  }

  // Line under the EUR / USD buttons: the rate used, "loading" or "could not load".
  function ccyStatusText() {
    if (viewCcy() === 'USD') {
      const today = E.localTodayIso();
      const ds = usdFx.dates.filter((d) => d <= today);
      const at = ds.length ? ds[ds.length - 1] : usdFx.dates[0];
      return t('ccy.note', { rate: localNum(E.round(usdPer(at), 4)), date: fmtDate(at) });
    }
    if (ccyPending || (ui.ccy === 'USD' && usdLoading)) return t('ccy.loading');
    if (ui.ccy === 'USD') return t('ccy.fallback');
    return '';
  }

  // Buttons on the Overview and Performance tabs follow the shown currency; USD is disabled
  // while its rates load.
  function syncCcyButtons() {
    const busy = viewCcy() !== 'USD' && (ccyPending || (ui.ccy === 'USD' && Boolean(usdLoading)));
    $$('[data-action="ccy"]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.c === viewCcy()));
      if (b.dataset.c === 'USD') b.disabled = busy;
    });
    const txt = ccyStatusText();
    $$('.ccy-status').forEach((el) => {
      el.textContent = txt;
      el.hidden = !txt;
    });
  }

  // ---------------------------------------------------------------------------
  // Shell: empty state, demo banner, tabs, static i18n
  // ---------------------------------------------------------------------------

  function hasData() {
    return data.transactions.length > 0 || data.dividends.length > 0;
  }

  function renderShell() {
    const empty = !hasData();
    document.body.classList.toggle('mode-demo', mode === 'demo');
    document.body.classList.toggle('profile-readonly', isReadonly());
    $('#emptyState').hidden = !empty;
    $('#app').hidden = empty && !showAppWhenEmpty;
    $('#demoBanner').hidden = !data.demo;
    $('#demoBannerText').textContent = t(mode === 'demo' ? 'demo.public' : 'demo.banner');
    $('#refreshBtn').hidden = isReadonly() || mode === 'demo' || (!data.googleSheetUrl && !data.settings.historyUrl && !avKey());
    $('#installBtn').hidden = mode !== 'full' || !deferredInstall;
    const prof = activeProfile();
    $('#profileBanner').hidden = !isReadonly();
    if (isReadonly()) {
      $('#profileBannerText').textContent = t('prof.viewing', { name: prof.name || t('prof.friendDefault'), date: prof.updatedAt ? fmtDate(prof.updatedAt) : '—' });
    }
    const sel = $('#profileSel');
    sel.hidden = mode !== 'full' || profiles.list.length < 2;
    sel.innerHTML = profiles.list.map((p) => `<option value="${esc(p.id)}">${esc(profileLabel(p))}</option>`).join('');
    sel.value = profiles.active;
  }

  function profileLabel(p) {
    if (p.id === 'me') return p.name ? t('prof.mineNamed', { name: p.name }) : t('prof.mine');
    return p.name || t('prof.friendDefault');
  }

  function applyStaticI18n() {
    document.documentElement.lang = ui.lang;
    $$('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    $$('[data-i18n-ph]').forEach((el) => {
      el.placeholder = t(el.dataset.i18nPh);
    });
    $$('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });
    const langBtn = $('#langBtn');
    langBtn.textContent = ui.lang === 'sk' ? 'EN' : 'SK';
    langBtn.setAttribute('aria-label', t('lang.switch'));
    langBtn.title = t('lang.switch');
    $('#delXtb').textContent = t('data.deleteBroker', { b: 'XTB' });
    $('#delT212').textContent = t('data.deleteBroker', { b: 'Trading 212' });
    updateDivTaxModeUi();
  }

  // Scrolling is not animated for people who turned animations off.
  const smooth = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');

  function switchTab(tab, focus) {
    if (!TABS.includes(tab) || ((mode === 'demo' || isReadonly()) && tab === 'prices')) tab = 'overview';
    const changed = ui.tab !== tab;
    ui.tab = tab;
    if (mode === 'full') safeSet(TAB_KEY, tab);
    $$('.tab').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) btn.focus();
      // on a phone the row of tabs scrolls sideways: keep the chosen one in view
      const row = btn.parentElement;
      if (active) row.scrollLeft = btn.offsetLeft - (row.clientWidth - btn.offsetWidth) / 2;
    });
    $$('.panel').forEach((panel) => {
      panel.hidden = panel.id !== `panel-${tab}`;
    });
    renderTab(tab);
    const top = $(`#panel-${tab}`).getBoundingClientRect().top;
    const bar = $('.tabs').getBoundingClientRect().bottom;
    if (changed && top < bar) window.scrollTo({ top: window.scrollY + top - bar - 12, behavior: 'instant' });
  }

  // Overview: the button of the section being read is marked (the last one at the end of the page).
  let jumpedTo = '';
  function spySections() {
    if (ui.tab !== 'overview') return;
    const line = $('#ovNav').getBoundingClientRect().bottom + 24;
    const secs = $$('.ov-sec').filter((s) => !s.hidden);
    const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4 && window.scrollY > 0;
    let now = '';
    secs.forEach((s) => { if (s.getBoundingClientRect().top <= line) now = s.id; });
    if (atEnd && secs.length) now = jumpedTo || secs[secs.length - 1].id;
    $$('#ovNav .ov-jump').forEach((b) => {
      if (`sec-${b.dataset.s}` === now) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
  }

  function renderTab(tab) {
    if (!calc) return;
    if (tab === 'overview') renderOverview();
    else if (tab === 'performance') renderPerformance();
    else if (tab === 'lots') renderLots();
    else if (tab === 'tax') renderTax();
    else if (tab === 'dividends') renderDividends();
    else if (tab === 'data') renderData();
    else if (tab === 'prices') renderPrices();
  }

  // ---------------------------------------------------------------------------
  // KPIs
  // ---------------------------------------------------------------------------

  function setPl(el, value) {
    el.classList.remove('gain', 'loss', 'flat');
    el.classList.add(plClass(value));
  }

  function renderPriceWarning() {
    const warn = $('#priceWarn');
    if (mode !== 'full' || data.demo || !calc.positions.length) {
      warn.hidden = true;
      return;
    }
    // A price is stale when it is only the last trade price, or older than 3 days.
    const stale = calc.positions.filter((p) => p.priceSrc === 'trade' || !p.priceAt || E.daysBetween(p.priceAt, calc.today) > 3);
    if (!stale.length) {
      warn.hidden = true;
      return;
    }
    const share = calc.summary.totalValue > 0 ? (sum(stale, (p) => p.marketValue) / calc.summary.totalValue) * 100 : 0;
    $('#priceWarnText').textContent = t(avKey() ? 'warn.pricesAv' : 'warn.prices', { n: stale.length, all: calc.positions.length, pct: fmtPct1(share) });
    warn.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Shared render bits
  // ---------------------------------------------------------------------------

  function brokerBadge(broker) {
    const cls = broker === 'XTB' ? 'b-xtb' : broker === 'T212' ? 'b-t212' : '';
    return `<span class="broker ${cls}">${esc(broker === 'T212' ? 'T212' : broker)}</span>`;
  }

  const typeOf = (ticker) => E.assetTypeOf(ticker, data.meta);
  const typeMatches = (ticker, filter) => filter === 'ALL' || typeOf(ticker) === filter;

  // Small badge next to a ticker: ETF / Krypto (stocks need no badge).
  function categoryBadge(ticker, brokers) {
    if (isCfd(ticker) && (!brokers || brokers.includes('XTB'))) return cfdBadge();
    const type = typeOf(ticker);
    if (type === 'stock') return '';
    return `<span class="cat cat-${type}">${esc(t(`type.${type}Short`))}</span>`;
  }

  // CFD = XTB export category that is not a stock or ETF. Only the XTB parser sets a category.
  const isCfd = (ticker) => E.isCfdCategory((data.meta[ticker] || {}).category);
  const cfdBadge = () => `<span class="cat cat-cfd" title="${esc(t('type.cfdHint'))}">CFD</span>`;

  // "US500 (IND), BTC (CRT)": XTB CFD tickers among the given transactions or sales.
  function cfdList(rows) {
    const tickers = Array.from(new Set(rows.filter((r) => r.broker === 'XTB' && isCfd(r.ticker)).map((r) => r.ticker))).sort();
    if (!tickers.length) return '';
    const shown = tickers.slice(0, 8).map((tk) => `${tk} (${data.meta[tk].category})`);
    return shown.join(', ') + (tickers.length > 8 ? ` +${tickers.length - 8}` : '');
  }

  // Health insurance rate of a tax year, unless the user set one by hand.
  function healthPctFor(year) {
    const manual = data.settings.healthPct;
    return Number.isFinite(manual) ? manual : E.healthRatePct(year);
  }

  function emptyRow(cols, key) {
    return `<tr class="empty-row"><td colspan="${cols}">${esc(t(key))}</td></tr>`;
  }

  function plCell(label, value, pct, fm = fmtSignedEur) {
    const pctLine = pct === undefined ? '' : `<span class="sub ${plClass(value)}">${esc(fmtPct(pct, true))}</span>`;
    return `<td class="num" data-label="${esc(label)}"><span class="${plClass(value)} strong">${esc(fm(value))}</span>${pctLine}</td>`;
  }

  function statusFree(dateIso) {
    return `<span class="status s-free"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>${esc(t('status.free'))}</span>${dateIso ? `<span class="sub">${esc(t('status.from', { date: fmtDate(dateIso) }))}</span>` : ''}`;
  }

  function statusWaiting(daysLeft, dateIso) {
    return `<span class="status s-wait"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>${esc(t('status.left', { n: daysLeft }))}</span><span class="sub">${esc(t('status.from', { date: fmtDate(dateIso) }))}</span>`;
  }

  function fillYearSelect(select, years, current, allKey) {
    const opts = [`<option value="ALL">${esc(t(allKey))}</option>`]
      .concat(years.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`));
    select.innerHTML = opts.join('');
    select.value = years.includes(current) ? current : 'ALL';
    return select.value;
  }

  // ---------------------------------------------------------------------------
  // Charts (Chart.js, loaded with defer; the app works without it)
  // ---------------------------------------------------------------------------

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function destroyChart(id) {
    // A performance chart's mouse selection lives on the canvas: drop it with the chart.
    const canvas = document.getElementById(id);
    if (canvas && canvas.selOff) canvas.selOff();
    const selBox = canvas && canvas.parentElement.nextElementSibling;
    if (selBox && selBox.classList.contains('chart-sel')) selBox.remove();
    if (charts[id]) {
      charts[id].destroy();
      delete charts[id];
    }
  }

  function makeChart(id, config) {
    destroyChart(id);
    const canvas = document.getElementById(id);
    if (!canvas) return;
    const wrap = canvas.parentElement;
    if (!window.Chart) {
      wrap.dataset.fallback = t('ov.noChart');
      return;
    }
    delete wrap.dataset.fallback;
    const Chart = window.Chart;
    Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
    Chart.defaults.font.size = 11;
    Chart.defaults.color = cssVar('--ink-3');
    charts[id] = new Chart(canvas.getContext('2d'), config);
  }

  const tooltipBase = () => ({
    backgroundColor: cssVar('--surface-2'),
    borderColor: cssVar('--border-strong'),
    borderWidth: 1,
    titleColor: cssVar('--ink'),
    bodyColor: cssVar('--ink-2'),
    padding: 10,
    cornerRadius: 8,
    displayColors: false,
  });

  function horizontalBars(id, labels, values, tooltipLabel, tickFmt, onPick) {
    const wrap = document.getElementById(id).parentElement;
    const needed = `${Math.max(120, labels.length * 30 + 36)}px`;
    // Cards that stretch to the row height (.fill) grow the chart; others size it to the bars.
    if (wrap.closest('.fill')) wrap.style.minHeight = needed;
    else wrap.style.height = needed;
    makeChart(id, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          data: values,
          backgroundColor: cssVar('--series-1'),
          hoverBackgroundColor: cssVar('--series-1-hover'),
          borderRadius: 4,
          borderSkipped: 'start',
          barThickness: 14,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        onClick: onPick ? (evt, els) => { if (els.length) onPick(els[0].index); } : undefined,
        onHover: onPick ? (evt, els, chart) => { chart.canvas.style.cursor = els.length && onPick(els[0].index, true) ? 'pointer' : 'default'; } : undefined,
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltipBase(), callbacks: { label: tooltipLabel } },
        },
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: cssVar('--grid') },
            border: { display: false },
            ticks: { callback: tickFmt, maxTicksLimit: 5 },
          },
          y: {
            grid: { display: false },
            border: { color: cssVar('--axis') },
            ticks: { color: cssVar('--ink-2'), font: { family: "'JetBrains Mono', monospace", size: 11 } },
          },
        },
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Tab: Overview
  // ---------------------------------------------------------------------------

  // Percent of a fraction (0.12 → "+12,00 %"); '—' when unknown.
  const pctOr = (v, signed = true) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : fmtPct(v * 100, signed));
  // Net money put in: purchases − sale proceeds (the same quantity the TWR value chart uses).
  const netInvestedOf = (txs) => sum(txs.filter((tx) => tx.type === 'BUY' || tx.type === 'SELL'), (tx) => (tx.type === 'BUY' ? 1 : -1) * tx.qty * tx.priceEur);
  const twrPoints = (V) => (V.twr && V.twr.points.length > 1 ? V.twr.points : null);


  function renderOverview() {
    const V = view.calc;
    const pts = twrPoints(V);
    renderOvHero(V, pts);
    renderOvChart(V, pts);
    renderOvKpis(V, pts);
    renderOvPeriods(pts);
    renderOvTrades();
    renderUpcoming(V);
    renderAllocation();
    renderConcentration();
    renderTargets();
    renderPositionsTable();
    spySections();
  }

  function renderOvHero(V, pts) {
    const s = V.summary;
    syncCcyButtons();
    $('#ovValue').textContent = fmtM(s.totalValue);
    const change = $('#ovTwr');
    if (pts) {
      const total = pts[pts.length - 1].index - 1;
      change.textContent = pctOr(total);
      change.className = `ov-change ${plClass(total)}`;
      $('#ovTwrSub').textContent = t('ov.sinceStart', { date: fmtDate(pts[0].date) });
    } else {
      change.textContent = fmtSignedM(V.totalReturn);
      change.className = `ov-change ${plClass(V.totalReturn)}`;
      $('#ovTwrSub').textContent = t('kpi.totalSub');
    }
    $('#ovMeta').textContent = t('kpi.valueSub', { positions: plural('n.pos', V.positions.length), lots: plural('n.lot', V.openLots.length) });
    renderOvFresh(V);

    const miss = $('#ovMissing');
    const held = new Set(V.positions.map((p) => p.ticker));
    const missHeld = pts ? V.twr.missing.filter((tk) => held.has(tk)) : [];
    miss.hidden = !missHeld.length;
    miss.textContent = missHeld.length ? t('perf.missing', { list: missHeld.join(', ') }) : '';
  }

  // "Prices as of ..." under the value: date and source of every held title's price and the
  // ECB rate in use, oldest first; stale prices (last trade or older than 3 days) are marked.
  function renderOvFresh(V) {
    const box = $('#ovFresh');
    if (!V.positions.length) {
      box.hidden = true;
      return;
    }
    const today = E.localTodayIso();
    const rows = V.positions
      .map((p) => ({ tk: p.ticker, src: p.priceSrc, at: p.priceAt || '', age: p.priceAt ? E.daysBetween(p.priceAt, today) : null }))
      .sort((a, b) => a.at.localeCompare(b.at) || a.tk.localeCompare(b.tk));
    const stale = (r) => r.src === 'trade' || r.age === null || r.age > 3;
    const dated = rows.filter((r) => r.at);
    const newest = dated.length ? dated[dated.length - 1].at : '';
    const nOk = rows.filter((r) => !stale(r)).length;
    const ageText = (r) => (r.age === null ? '' : r.age <= 0 ? t('fresh.today') : r.age === 1 ? t('fresh.yesterday') : t('fresh.days', { n: r.age }));
    let fxAt = '';
    if (usdFx && usdFx.dates.length) {
      const ds = usdFx.dates.filter((d) => d <= today);
      fxAt = ds.length ? ds[ds.length - 1] : usdFx.dates[0];
    }
    $('#ovFreshSum').innerHTML = `${esc(t('fresh.sum', { date: newest ? fmtDate(newest) : '—' }))} <span class="${nOk === rows.length ? 'good' : 'warn'}">${esc(t('fresh.ok', { ok: nOk, all: rows.length }))}</span>${fxAt ? ` · ${esc(t('fresh.fx', { date: fmtDate(fxAt) }))}` : ''}`;
    const fxRow = fxAt
      ? `<li class="fx"><span class="ticker">EUR/USD</span><span>ECB</span><span>${esc(fmtDate(fxAt))}</span><span>${esc(t('fresh.rate', { rate: localNum(E.round(usdPer(fxAt), 4)) }))}</span></li>`
      : '';
    $('#ovFreshList').innerHTML = rows
      .map((r) => `<li class="${stale(r) ? 'stale' : ''}"><span class="ticker">${esc(r.tk)}</span><span>${esc(t(`price.src.${r.src}`))}</span><span>${esc(r.at ? fmtDate(r.at) : '—')}</span><span>${esc(ageText(r))}</span></li>`)
      .join('') + fxRow;
    box.hidden = false;
  }

  // Chart period (shared by the Overview and Performance tabs): validates the choice, syncs
  // every period button and returns the rebased points of that period.
  function pickPeriod(pts, today) {
    const first = pts[0].date;
    const starts = {};
    PERF_RANGES.forEach((k) => { starts[k] = E.periodStart(k, today); });
    if (!PERF_RANGES.includes(ui.perfRange) || (ui.perfRange !== 'MAX' && !(starts[ui.perfRange] > first))) ui.perfRange = 'MAX';
    $$('[data-action="perf-range"]').forEach((b) => {
      const k = b.dataset.r;
      b.disabled = k !== 'MAX' && !(starts[k] > first);
      b.setAttribute('aria-pressed', String(k === ui.perfRange));
    });
    return E.periodView(pts, ui.perfRange === 'MAX' ? null : starts[ui.perfRange]);
  }

  // "Portfolio +75 % · Benchmark +25 % · Difference +50 p. b. · dates" line above a chart.
  function periodSummary(period) {
    // Per-year figures only for periods longer than a year (the 1Y period is already one year).
    const perA = (v, fromIso) => (ui.perfRange !== '1Y' && v !== null && fromIso ? E.annualize(v, fromIso, period.to) : null);
    const okNum = (v) => v !== null && v !== undefined && Number.isFinite(v);
    // A benchmark with a shorter history than the period is not comparable.
    const benchShort = Boolean(period.benchFrom && period.benchFrom > period.from);
    const diffPp = (a, b) => (okNum(a) && okNum(b) && !benchShort ? `${fmtPct((a - b) * 100, true).replace(pctSuffix(), '')} ${t('unit.pp')}` : '—');
    const pPa = perA(period.twr, period.from);
    const bPa = perA(period.bench, period.benchFrom);
    const ppItem = (label, v, pa, cls) => `
      <span class="pp-item"><span class="pp-label">${esc(label)}</span><strong class="${cls}">${esc(v)}</strong>${pa === null ? '' : `<span class="pp-sub">${esc(t('perf.pa', { v: pctOr(pa) }))}</span>`}</span>`;
    return [
      ppItem(t('perf.portfolio'), pctOr(period.twr), pPa, okNum(period.twr) ? plClass(period.twr) : ''),
      ppItem(`${t('perf.benchmark')} (${benchLabel()})`, pctOr(period.bench), bPa, ''),
      ppItem(t('perf.diff'), diffPp(period.twr, period.bench), null, okNum(period.twr) && okNum(period.bench) && !benchShort ? plClass(period.twr - period.bench) : ''),
      `<span class="pp-item pp-dates">${esc(fmtDate(period.from))} – ${esc(fmtDate(period.to))}${benchShort ? ` · ${esc(t('perf.benchFrom', { date: fmtDate(period.benchFrom) }))}` : ''}</span>`,
    ].join('');
  }

  // "#3987e5" + alpha -> "rgba(57, 135, 229, a)" (chart fills from the theme colours).
  function hexAlpha(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  // Line chart of one period: kind 'twr' = portfolio vs benchmark in %, 'value' = value vs money put in.
  // The last value of each line is written at its end and in the legend. Dragging the mouse over
  // the chart marks a stretch and shows the return of just that stretch.
  function perfChart(id, period, kind) {
    const shown = thin(period.points, 420);
    const labels = shown.map((p) => fmtDate(p.date));
    // Every measured point is drawn as a dot while there are few of them (shorter periods).
    const dot = shown.length <= 80 ? 2.5 : shown.length <= 160 ? 1.5 : 0;
    const narrow = window.matchMedia('(max-width: 640px)').matches;
    const lineDs = (label, values, color, fill, dots = false) => ({
      label,
      data: values,
      borderColor: color,
      backgroundColor: color,
      borderWidth: 2,
      pointRadius: dots ? dot : 0,
      pointBackgroundColor: color,
      pointBorderWidth: 0,
      pointHoverRadius: 4,
      pointHoverBorderColor: cssVar('--surface'),
      pointHoverBorderWidth: 2,
      tension: 0,
      spanGaps: true,
      ...(fill ? {
        fill: 'start',
        // Soft area under the line, fading towards the bottom of the chart.
        backgroundColor: (c) => {
          const area = c.chart.chartArea;
          if (!area) return hexAlpha(color, 0.12);
          const g = c.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
          g.addColorStop(0, hexAlpha(color, 0.26));
          g.addColorStop(1, hexAlpha(color, 0));
          return g;
        },
      } : { fill: false }),
    });
    const isPct = kind !== 'value';
    const fmtEnd = isPct ? (v) => fmtPct(v, true) : (v) => fmtM0(v);
    const lastOf = (ds) => {
      for (let i = ds.data.length - 1; i >= 0; i--) if (ds.data[i] !== null && ds.data[i] !== undefined) return i;
      return -1;
    };

    // Value at the end of each line (dot + label right of the plot; labels pushed apart when close).
    const endLabels = {
      id: 'endLabels',
      afterDatasetsDraw(chart) {
        const { ctx } = chart;
        const items = [];
        chart.data.datasets.forEach((ds, di) => {
          if (!chart.isDatasetVisible(di)) return;
          const i = lastOf(ds);
          const el = i >= 0 ? chart.getDatasetMeta(di).data[i] : null;
          if (!el) return;
          items.push({ x: el.x, y: el.y, color: ds.borderColor, text: fmtEnd(ds.data[i]) });
        });
        items.sort((a, b) => a.y - b.y);
        for (let k = 1; k < items.length; k++) items[k].ly = Math.max(items[k].y, (items[k - 1].ly ?? items[k - 1].y) + 15);
        ctx.save();
        ctx.font = `600 11.5px ${chartFont()}`;
        ctx.textBaseline = 'middle';
        items.forEach((it) => {
          ctx.beginPath();
          ctx.arc(it.x, it.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = it.color;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = cssVar('--surface');
          ctx.stroke();
          // On a phone the plot is narrow: the dot stays, the number is in the legend.
          if (narrow) return;
          ctx.fillStyle = it.color;
          ctx.fillText(it.text, it.x + 9, it.ly ?? it.y);
        });
        ctx.restore();
      },
    };

    // Mouse selection: shaded stretch between the press and the current point.
    const sel = { a: null, b: null };
    const selection = {
      id: 'selection',
      beforeDatasetsDraw(chart) {
        if (sel.a === null || sel.b === null || sel.a === sel.b) return;
        const { ctx, chartArea: area, scales } = chart;
        const x1 = scales.x.getPixelForValue(Math.min(sel.a, sel.b));
        const x2 = scales.x.getPixelForValue(Math.max(sel.a, sel.b));
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
        ctx.fillRect(x1, area.top, x2 - x1, area.bottom - area.top);
        ctx.strokeStyle = cssVar('--axis');
        ctx.lineWidth = 1;
        [x1, x2].forEach((x) => { ctx.beginPath(); ctx.moveTo(x, area.top); ctx.lineTo(x, area.bottom); ctx.stroke(); });
        ctx.restore();
      },
    };

    const sets = [];
    if (kind === 'dd') {
      const pctOf = (v) => (v === null ? null : E.round(v * 100, 2));
      sets.push({ ...lineDs(t('perf.portfolio'), shown.map((p) => pctOf(p.dd)), cssVar('--series-1'), false), fill: 'origin', backgroundColor: hexAlpha(cssVar('--series-1'), 0.16) });
      if (shown.some((p) => p.ddBench !== null)) sets.push(lineDs(`${t('perf.benchmark')} (${benchLabel()})`, shown.map((p) => pctOf(p.ddBench)), cssVar('--series-2')));
    } else if (kind === 'twr') {
      sets.push(lineDs(t('perf.portfolio'), shown.map((p) => (p.twr === null ? null : E.round(p.twr * 100, 2))), cssVar('--series-1'), true, true));
      if (shown.some((p) => p.bench !== null)) sets.push(lineDs(`${t('perf.benchmark')} (${benchLabel()})`, shown.map((p) => (p.bench === null ? null : E.round(p.bench * 100, 2))), cssVar('--series-2'), false, true));
    } else {
      sets.push(lineDs(t('perf.value'), shown.map((p) => E.round(p.value, 2)), cssVar('--series-1'), true));
      sets.push(lineDs(t('perf.invested'), shown.map((p) => E.round(p.netInvested, 2)), cssVar('--ink-3')));
    }
    // Room right of the plot for the end labels.
    const longest = Math.max(0, ...sets.map((ds) => { const i = lastOf(ds); return i >= 0 ? fmtEnd(ds.data[i]).length : 0; }));
    const padRight = narrow ? 8 : Math.ceil(longest * 6.9) + 16;
    // Percent ticks: as many decimals as the step needs (1 → 0, 0.5 → 1, 0.05 → 2).
    const pctTick = (v, ticks) => {
      const step = ticks && ticks.length > 1 ? Math.abs(ticks[1].value - ticks[0].value) : 1;
      const dec = Math.min(3, (String(Number(step.toFixed(6))).split('.')[1] || '').length);
      return `${localNum(E.round(v, dec))}${pctSuffix()}`;
    };
    const fmtY = isPct ? (v) => fmtPct(v, true) : (v) => fmtM0(v);
    const fmtTick = isPct ? pctTick : (v) => fmtM0(v);
    makeChart(id, {
      type: 'line',
      data: { labels, datasets: sets },
      plugins: [selection, endLabels],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { right: padRight, top: 6 } },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            align: 'start',
            labels: {
              color: cssVar('--ink-2'),
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              pointStyle: 'rectRounded',
              // "Portfolio  +75,4 %": the legend carries the last value of each line.
              generateLabels(chart) {
                const items = window.Chart.defaults.plugins.legend.labels.generateLabels(chart);
                items.forEach((it) => {
                  const ds = chart.data.datasets[it.datasetIndex];
                  const i = ds ? lastOf(ds) : -1;
                  if (i >= 0) it.text = `${ds.label}  ${fmtEnd(ds.data[i])}`;
                  it.fillStyle = ds ? ds.borderColor : it.fillStyle;
                });
                return items;
              },
            },
          },
          tooltip: { ...tooltipBase(), displayColors: true, callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtY(c.parsed.y)}` } },
        },
        scales: {
          // Denser grid: a vertical line per date label, more steps on the value axis, a stronger 0 line.
          x: { grid: { display: true, color: cssVar('--grid'), drawTicks: false }, border: { color: cssVar('--axis') }, ticks: { maxTicksLimit: narrow ? 4 : 12, maxRotation: 0, padding: 6, autoSkipPadding: 14 } },
          y: {
            grid: { color: (c) => (c.tick && c.tick.value === 0 ? cssVar('--axis') : cssVar('--grid')), lineWidth: (c) => (c.tick && c.tick.value === 0 ? 1.5 : 1) },
            border: { display: false },
            ticks: { callback: (v, i, ticks) => fmtTick(v, ticks), maxTicksLimit: narrow ? 7 : 11 },
          },
        },
      },
    });
    if (kind !== 'dd') attachSelection(id, sel, shown, period, kind);
  }

  function chartFont() {
    return (window.Chart && window.Chart.defaults.font.family) || 'system-ui, sans-serif';
  }

  // Mouse drag over a performance chart: marks a stretch and writes its return (and, for the
  // value chart, the profit in money) into a box over the chart. A click without dragging or
  // a new tab / period clears it. Touch is left for scrolling the page.
  function attachSelection(id, sel, shown, period, kind) {
    const chart = charts[id];
    const canvas = document.getElementById(id);
    if (!canvas) return;
    if (canvas.selOff) canvas.selOff();
    // The result line sits right under the chart (in place of the tip), so it never covers
    // the legend or the lines.
    const wrap = canvas.parentElement;
    let box = wrap.nextElementSibling;
    if (box && box.classList.contains('chart-sel')) box.remove();
    if (!chart || shown.length < 2) return;
    box = document.createElement('div');
    box.className = 'chart-sel';
    box.hidden = true;
    wrap.after(box);
    let dragging = false;
    const idxAt = (ev) => {
      const r = canvas.getBoundingClientRect();
      const v = chart.scales.x.getValueForPixel(ev.clientX - r.left);
      return Math.max(0, Math.min(shown.length - 1, Math.round(v)));
    };
    const inPlot = (ev) => {
      const r = canvas.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      const a = chart.chartArea;
      return a && x >= a.left && x <= a.right && y >= a.top && y <= a.bottom;
    };
    const show = () => {
      if (sel.a === null || sel.b === null || sel.a === sel.b) {
        box.hidden = true;
        return;
      }
      const p = shown[Math.min(sel.a, sel.b)];
      const q = shown[Math.max(sel.a, sel.b)];
      const ret = (x, y) => (x !== null && y !== null && 1 + x > 0 ? (1 + y) / (1 + x) - 1 : null);
      const twr = ret(p.twr, q.twr);
      const bench = ret(p.bench, q.bench);
      const parts = [
        `<span class="cs-dates">${esc(fmtDate(p.date))} – ${esc(fmtDate(q.date))}</span>`,
        `<span>${esc(t('perf.portfolio'))} <strong class="${twr === null ? '' : plClass(twr)}">${esc(pctOr(twr))}</strong></span>`,
      ];
      if (bench !== null) parts.push(`<span>${esc(t('perf.benchmark'))} <strong>${esc(pctOr(bench))}</strong></span>`);
      if (kind === 'value') {
        // Profit of the stretch = change in value - money put in + dividends paid in it.
        const divs = period.points.filter((x) => x.date > p.date && x.date <= q.date).reduce((s, x) => s + (x.dividend || 0), 0);
        const profit = q.value - p.value - (q.netInvested - p.netInvested) + divs;
        parts.push(`<span>${esc(t('perf.selProfit'))} <strong class="${plClass(profit)}">${esc(fmtSignedM(profit))}</strong></span>`);
      }
      box.innerHTML = parts.join('');
      box.hidden = false;
    };
    const down = (ev) => {
      if (ev.pointerType !== 'mouse' || ev.button !== 0 || !inPlot(ev)) return;
      dragging = true;
      sel.a = idxAt(ev);
      sel.b = sel.a;
      show();
      chart.draw();
    };
    const move = (ev) => {
      if (!dragging) return;
      sel.b = idxAt(ev);
      show();
      chart.draw();
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      if (sel.a === sel.b) {
        sel.a = null;
        sel.b = null;
        show();
        chart.draw();
      }
    };
    canvas.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    canvas.selOff = () => {
      canvas.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      delete canvas.selOff;
    };
  }

  function renderOvChart(V, pts) {
    $('#ovModeSeg').hidden = !pts;
    $('#ovRangeSeg').hidden = !pts;
    $('#ovPeriod').hidden = !pts;
    $('#ovNoHistory').hidden = Boolean(pts);
    if (pts) {
      $$('[data-action="ov-mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === ui.ovMode)));
      const twr = ui.ovMode !== 'value';
      $('#ovChartTitle').textContent = t(twr ? 'perf.chartTwr' : 'perf.chartValue');
      $('#ovChartSub').textContent = t(twr ? 'perf.chartTwrSub' : 'perf.chartValueSub');
      const period = pickPeriod(pts, V.today);
      $('#ovPeriod').innerHTML = periodSummary(period);
      perfChart('chartOv', period, twr ? 'twr' : 'value');
      return;
    }
    // Without price history: money invested in open positions over time.
    $('#ovChartTitle').textContent = t('ov.invested');
    $('#ovChartSub').textContent = t('ov.investedSub');
    const series = E.investedSeries(view.src.transactions, V.realized, V.today);
    makeChart('chartOv', {
      type: 'line',
      data: {
        labels: series.map((p) => fmtMonth(p.month)),
        datasets: [{
          data: series.map((p) => E.round(p.value, 2)),
          borderColor: cssVar('--series-1'),
          backgroundColor: cssVar('--series-1-fill'),
          borderWidth: 2,
          fill: 'origin',
          pointRadius: 0,
          pointHoverRadius: 4,
          pointHoverBackgroundColor: cssVar('--series-1'),
          pointHoverBorderColor: cssVar('--surface'),
          pointHoverBorderWidth: 2,
          tension: 0,
          stepped: 'after',
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltipBase(), callbacks: { label: (c) => ` ${fmtM(c.parsed.y)}` } },
        },
        scales: {
          x: { grid: { display: false }, border: { color: cssVar('--axis') }, ticks: { maxTicksLimit: 8, maxRotation: 0 } },
          y: { beginAtZero: true, grid: { color: cssVar('--grid') }, border: { display: false }, ticks: { callback: (v) => fmtM0(v), maxTicksLimit: 5 } },
        },
      },
    });
  }

  function renderOvKpis(V, pts) {
    const s = V.summary;
    const total = pts ? pts[pts.length - 1].index - 1 : null;
    const first = pts ? pts[0].date : null;
    const last = pts ? pts[pts.length - 1].date : null;
    const pa = pts ? E.annualize(total, first, last) : null;
    const years = pts ? E.daysBetween(first, last) / 365.25 : 0;

    const net = netInvestedOf(view.src.transactions);
    const divYield = s.totalValue > 0 ? (V.ttm / s.totalValue) * 100 : null;

    const cls = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '' : plClass(v));
    const tile = (label, value, sub, c = '', extra = '') => `
      <article class="kpi${extra}">
        <span class="kpi-label">${esc(label)}</span>
        <strong class="kpi-value ${c}">${esc(value)}</strong>
        <span class="kpi-sub">${esc(sub)}</span>
      </article>`;
    const need = t('ov.k.needHistory');
    // Two rows of six on a wide screen: money first, then returns. The benchmark is in the chart.
    $('#ovKpis').innerHTML = [
      tile(t('kpi.value'), fmtM(s.totalValue), t('ov.k.valueSub'), '', ' kpi-main'),
      tile(t('ov.k.cost'), fmtM(s.totalCost), t('ov.k.costSub')),
      tile(t('ov.k.net'), fmtM(net), t('ov.k.netSub')),
      tile(t('ov.k.realized'), fmtSignedM(s.realizedPL), t('ov.k.realizedSub'), plClass(s.realizedPL)),
      tile(t('kpi.unrealized'), fmtSignedM(s.unrealized), t('ov.k.unrealSub', { v: fmtPct(s.unrealizedPct, true) }), plClass(s.unrealized)),
      tile(t('kpi.dividends'), fmtM(V.netDivs), t('ov.k.divSub', { v: fmtM(V.ttm) })),
      tile(t('ov.k.yield'), divYield === null ? '—' : fmtPct(divYield), t('ov.k.yieldSub', { v: fmtPct(V.yoc) })),
      tile(t('perf.total'), pctOr(total), pts ? t('perf.since', { date: fmtDate(first) }) : need, cls(total)),
      tile(t('ov.k.twrPa'), pctOr(pa), pa !== null ? t('ov.k.cagr', { n: localNum(E.round(years, 1)) }) : pts ? t('ov.k.underYear') : need, cls(pa)),
      tile(t('ov.k.mwr'), pctOr(V.irr), V.irr === null ? t('ov.k.mwrShort') : t('ov.k.mwrSub'), cls(V.irr)),
      // No % here: P/L of positions sold long ago over the cost of what is held now can be huge.
      tile(t('kpi.total'), fmtSignedM(V.totalReturn), t('kpi.totalSub'), plClass(V.totalReturn)),
      tile(t('kpi.taxFree'), fmtM(s.taxFreeValue), t('kpi.taxFreeSub', { pct: fmtPct1(s.taxFreePct) })),
    ].join('');
  }

  // Money result of one period: "+38 764 €" (whole units from 100 up).
  const fmtProfit = (v) => (v >= 0.005 ? '+' : '') + (Math.abs(v) >= 100 ? fmtM0(v) : fmtM(v));
  // TWR with one decimal; small non-zero values with two so they do not read as 0.
  const fmtPctShort = (v) => {
    const x = v * 100;
    const ax = Math.abs(x);
    // 1 decimal; tiny non-zero values get 2 or 3 so they never read as "-0,0 %".
    const dec = ax >= 0.05 ? 1 : ax >= 0.005 ? 2 : 3;
    if (Number(ax.toFixed(dec)) === 0) return `${formatter('num1').format(0)}${pctSuffix()}`;
    const txt = new Intl.NumberFormat(ui.lang === 'sk' ? 'sk-SK' : 'en-GB', { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(x);
    return (x > 0 ? '+' : '') + txt + pctSuffix();
  };

  function renderOvPeriods(pts) {
    $('#ovYearsCard').hidden = !pts;
    $('#ovMonthsCard').hidden = !pts;
    if (!pts) return;
    const tab = E.periodTable(pts);
    const star = (p) => (p.partial ? '*' : '');
    $('#ovYearsBody').innerHTML = tab.years.slice().reverse().map((y) => {
      const roc = y.netInvested > 0.005 ? y.profit / y.netInvested : null;
      return `
        <tr>
          <td class="cell-head" data-label="${esc(t('perf.year'))}"><strong>${esc(y.key)}${star(y)}</strong></td>
          <td class="num" data-label="${esc(t('ov.y.profit'))}"><span class="${plClass(y.profit)} strong">${esc(fmtProfit(y.profit))}</span></td>
          <td class="num" data-label="${esc(t('ov.y.twr'))}"><span class="${y.twr === null ? '' : plClass(y.twr)}">${esc(y.twr === null ? '—' : fmtPctShort(y.twr))}</span></td>
          <td class="num" data-label="${esc(t('ov.y.bench'))}">${esc(y.bench === null ? '—' : fmtPctShort(y.bench))}</td>
          <td class="num" data-label="${esc(t('ov.y.flow'))}">${esc(fmtM0(y.flow))}</td>
          <td class="num" data-label="${esc(t('ov.y.invested'))}">${esc(fmtM0(y.netInvested))}</td>
          <td class="num" data-label="${esc(t('ov.y.roc'))}"><span class="${roc === null ? '' : plClass(roc)}">${esc(roc === null ? '—' : fmtPctShort(roc))}</span></td>
        </tr>`;
    }).join('');

    const monthName = (mm) => formatter('month').format(new Date(E.isoMs(`2000-${mm}-01`))).replace('.', '');
    const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
    const byKey = {};
    tab.months.forEach((m) => { byKey[m.key] = m; });
    const tint = (r) => {
      if (r === null || Math.abs(r) < 0.00005) return '';
      const a = (0.06 + Math.min(1, Math.abs(r) / 0.1) * 0.34).toFixed(3);
      return ` style="background:${r > 0 ? `rgba(16, 185, 129, ${a})` : `rgba(248, 113, 113, ${a})`}"`;
    };
    const cell = (p, label, extra = '') => (p
      ? `<div class="hm-cell${extra}"${tint(p.twr)} title="${esc(`${label}: ${p.twr === null ? '—' : fmtPct(p.twr * 100, true)} · ${fmtSignedM(p.profit)}`)}">
          <span class="hm-m">${esc(label)}</span>
          <strong class="${p.twr === null ? '' : plClass(p.twr)}">${esc(p.twr === null ? '—' : fmtPctShort(p.twr))}${star(p)}</strong>
          <span class="hm-amt">${esc(fmtProfit(p.profit))}</span>
        </div>`
      : `<div class="hm-cell hm-empty${extra}" aria-hidden="true"><span class="hm-m">${esc(label)}</span></div>`);
    const head = `<div class="hm-row hm-head" aria-hidden="true"><div></div>${MONTHS.map((mm) => `<div>${esc(monthName(mm))}</div>`).join('')}<div>${esc(t('ov.yearCol'))}</div></div>`;
    $('#ovMonths').innerHTML = head + tab.years.slice().reverse().map((y) => `
      <div class="hm-row">
        <div class="hm-label">${esc(y.key)}</div>
        ${MONTHS.map((mm) => cell(byKey[`${y.key}-${mm}`], monthName(mm))).join('')}
        ${cell(y, t('ov.yearCol'), ' hm-year')}
      </div>`).join('');
  }

  function renderOvTrades() {
    const txs = view.src.transactions
      .filter((tx) => tx.type === 'BUY' || tx.type === 'SELL')
      .sort((a, b) => b.date.localeCompare(a.date) || (Number(b.ts) || 0) - (Number(a.ts) || 0))
      .slice(0, 8);
    const L = (k) => esc(t(k));
    // FIFO result of each sale (same records as the Sales tab), in the chosen currency
    const sold = {};
    for (const r of view.calc.realized) {
      const s = (sold[r.sellId] = sold[r.sellId] || { pl: 0, cost: 0 });
      s.pl += r.pl;
      s.cost += r.buyValue;
    }
    const plCell = (tx) => {
      if (tx.type !== 'SELL') return '';
      const s = sold[tx.id];
      if (!s) return '—';
      const pct = s.cost > 0 ? `<span class="tr-plp">${esc(fmtPct((s.pl / s.cost) * 100, true))}</span>` : '';
      return `<span class="${plClass(s.pl)}">${esc(fmtSignedM(s.pl))}</span>${pct}`;
    };
    $('#ovTradesBody').innerHTML = txs.length
      ? txs.map((tx) => `
        <tr>
          <td class="cell-head tr-act" data-label="${L('ov.t.action')}"><span class="act ${tx.type === 'BUY' ? 'act-buy' : 'act-sell'}">${L(tx.type === 'BUY' ? 'ov.t.buy' : 'ov.t.sell')}</span></td>
          <td class="tr-tk" data-label="${L('col.ticker')}"><span class="ticker">${esc(tx.ticker)}</span>${brokerBadge(tx.broker)}</td>
          <td class="num tr-qty" data-label="${L('col.qty')}">${esc(fmtQty(tx.qty))}<span class="tr-mob"> × ${esc(fmtM(tx.priceEur))}</span></td>
          <td class="num tr-px" data-label="${L('ov.t.price')}">${esc(fmtM(tx.priceEur))}</td>
          <td class="num strong tr-tot" data-label="${L('ov.t.total')}">${esc(fmtM(tx.qty * tx.priceEur))}</td>
          <td class="num tr-pl${tx.type === 'SELL' ? '' : ' tr-none'}" data-label="${L('col.pl')}">${plCell(tx)}</td>
          <td class="num tr-date" data-label="${L('ov.t.date')}">${esc(fmtDate(tx.date))}</td>
        </tr>`).join('')
      : emptyRow(7, 'ov.tradesEmpty');
  }

  function renderUpcoming(V) {
    const upcoming = V.openLots.filter((l) => !l.isFree).sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 5);
    $('#upcomingList').innerHTML = upcoming.length
      ? upcoming
        .map((l) => `
          <li>
            <div class="up-main">
              <span class="ticker">${esc(l.ticker)}</span>${brokerBadge(l.broker)}
              <span class="sub">${esc(fmtQty(l.remaining))} ${esc(t('sh'))} · ${esc(fmtM(l.marketValue))}</span>
            </div>
            <div class="up-when">
              <strong>${esc(fmtDate(l.taxFreeFrom))}</strong>
              <span class="sub">${esc(t('ov.inDays', { n: l.daysLeft }))}</span>
            </div>
            <div class="up-bar" aria-hidden="true"><span style="width:${Math.min(100, Math.round((l.daysHeld / 366) * 100))}%"></span></div>
          </li>`)
        .join('')
      : `<li class="up-empty">${esc(t(V.openLots.length ? 'ov.upcomingEmpty' : 'lots.empty'))}</li>`;
  }

  // Allocation: top 10 + "Other"
  // Portfolio composition: one donut + legend per view (titles, sectors, asset types, currencies,
  // countries, brokers, holding test), by market value or by money put in (cost of open lots).
  const ALLOC_DIMS = ['ticker', 'sector', 'type', 'ccy', 'country', 'broker', 'tax'];

  const XRAY_DIMS = ['ticker', 'sector', 'ccy', 'country'];
  const XRAY_COMPANIES = 14;

  // Positions with ETFs split into companies (engine: lookThrough), in the shown currency.
  const lookNow = (basis) => E.lookThrough(
    view.calc.positions.map((p) => ({ ticker: p.ticker, value: (basis === 'cost' ? p.costBasis : p.marketValue) || 0 })),
    data.meta,
  );

  // X-ray by company: the biggest companies, all the others, the unlisted rest of the funds and
  // the positions that cannot be split. Each group keeps `parts` = where its money sits.
  function companyGroups(look) {
    const big = look.companies.slice(0, XRAY_COMPANIES);
    const more = look.companies.slice(XRAY_COMPANIES).filter((c) => c.value > 0);
    const out = big.map((c) => ({ key: c.key, label: c.symbol || c.name, chip: c.symbol, name: c.name, value: c.value, parts: c.parts }));
    if (more.length) out.push({ key: '__more', label: t('ov.xr.more', { n: more.length }), value: sum(more, (c) => c.value), list: more });
    if (look.small.value > 0.005) out.push({ key: '__small', label: t('ov.xr.small'), value: look.small.value, parts: look.small.parts });
    look.whole.slice().sort((a, b) => b.value - a.value).forEach((w) => out.push({
      key: `w${w.ticker}`,
      label: w.ticker,
      chip: w.ticker,
      name: (data.meta[w.ticker] && data.meta[w.ticker].name) || t(`ov.xr.kind.${w.kind}`),
      value: w.value,
      parts: [{ ticker: w.ticker, value: w.value, fund: false }],
      kind: w.kind,
    }));
    return out.filter((g) => g.value > 0.005);
  }

  function allocGroups(dim, basis, look) {
    const V = view.calc;
    const amount = (x) => (basis === 'cost' ? x.costBasis : x.marketValue) || 0;
    // Stocks by the company's country; funds and crypto are spread over many countries,
    // so they get their own groups instead of the fund's domicile (Ireland for most ETFs).
    const countryKey = (p) => {
      const type = typeOf(p.ticker);
      if (type === 'etf') return '~ETF';
      if (type === 'crypto') return '~CRYPTO';
      return E.countryOf(p.ticker, data.meta) || '';
    };
    const keyOf = {
      ticker: (p) => p.ticker,
      sector: (p) => E.sectorOf(p.ticker, data.meta) || '',
      type: (p) => typeOf(p.ticker),
      ccy: (p) => E.currencyOf(p.ticker, data.meta) || '',
      country: countryKey,
    };
    const WHOLE = { '~ETF': t(look ? 'ov.xr.kind.etf' : 'ov.countryEtf'), '~CASH': t('ov.xr.kind.cash'), '~CRYPTO': t('ov.countryCrypto') };
    const labelOf = {
      ticker: (k) => k,
      sector: (k) => WHOLE[k] || (k ? t(`sec.${k}`) : t(look ? 'ov.xr.unsorted' : 'sec.notSet')),
      type: (k) => t(`type.${k}`),
      ccy: (k) => WHOLE[k] || k || t(look ? 'ov.xr.unsorted' : 'sec.unknown'),
      country: (k) => WHOLE[k] || (k ? countryName(k) : t(look ? 'ov.xr.unsorted' : 'sec.unknown')),
      broker: (k) => BROKER_NAMES[k] || k,
      tax: (k) => t(k === 'free' ? 'ov.free' : 'ov.waiting'),
    };
    // Brokers and the holding test come from the lots: one position can be at both brokers
    // and only partly past the holding test.
    const pieces = look && dim !== 'ticker' ? look.pieces[dim] : dim === 'broker' || dim === 'tax'
      ? V.openLots.map((l) => ({ key: dim === 'broker' ? l.broker : l.isFree ? 'free' : 'wait', ticker: l.ticker, value: amount(l) }))
      : V.positions.map((p) => ({ key: keyOf[dim](p), ticker: p.ticker, value: amount(p) }));
    const by = {};
    pieces.forEach((x) => {
      const g = by[x.key] || (by[x.key] = { key: x.key, value: 0, pieces: [] });
      g.value += x.value;
      g.pieces.push(x);
    });
    let groups = Object.values(by).filter((g) => g.value > 0.005).sort((a, b) => b.value - a.value);
    const companies = look && dim === 'ticker' ? companyGroups(look) : null;
    if (companies) groups = companies;
    // Titles are all listed; other views keep the 8 biggest groups and sum the rest.
    if (dim !== 'ticker' && groups.length > 9) {
      const rest = groups.slice(8);
      groups = groups.slice(0, 8);
      groups.push({ key: '__other', value: rest.reduce((s, g) => s + g.value, 0), pieces: rest.flatMap((g) => g.pieces) });
    }
    const total = groups.reduce((s, g) => s + g.value, 0);
    const colors = { free: cssVar('--good'), wait: cssVar('--warn') };
    // More slices than palette colours (titles): each further round of the palette is lighter
    // or darker, neighbours always differ, and the last slice (next to the first one in the
    // ring) never takes the first slice's colour.
    const shade = (hex, round) => {
      const mix = [0, 0.38, -0.32, 0.62][round % 4];
      const n = parseInt(hex.slice(1), 16);
      const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(mix >= 0 ? v + (255 - v) * mix : v * (1 + mix)));
      return `rgb(${ch.join(', ')})`;
    };
    const colorAt = (i) => {
      let j = i % CAT_COLORS.length;
      if (groups.length > CAT_COLORS.length && i === groups.length - 1 && j === 0) j = 4;
      return shade(CAT_COLORS[j], Math.floor(i / CAT_COLORS.length));
    };
    return {
      total,
      groups: companies ? companies.map((g, i) => ({ ...g, color: g.key.startsWith('__') ? cssVar(g.key === '__more' ? '--ink-2' : '--ink-3') : colorAt(i) })) : groups.map((g, i) => ({
        key: g.key,
        label: g.key === '__other' ? t('ov.other') : labelOf[dim](g.key),
        name: dim === 'ticker' ? ((data.meta[g.key] && data.meta[g.key].name) || '') : '',
        value: g.value,
        color: colors[g.key] || (g.key === '__other' || g.key === '' ? cssVar('--ink-3') : colorAt(i)),
        members: memberList(g.pieces),
      })),
    };
  }

  let allocPick = () => {};

  function renderAllocation() {
    if (!ALLOC_DIMS.includes(ui.allocDim)) ui.allocDim = 'ticker';
    const dim = ui.allocDim;
    const basis = ui.allocBasis === 'cost' ? 'cost' : 'value';
    $$('[data-action="alloc-dim"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.d === dim)));
    $$('[data-action="alloc-basis"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.b === basis)));
    // X-ray: only where splitting a fund changes something, and only with a fund whose holdings are known.
    // (From the concentration card it also opens without one: it groups by company and its country.)
    const canLook = XRAY_DIMS.includes(dim) && (ui.allocLook || view.calc.positions.some((p) => E.fundContents(p.ticker, data.meta)));
    const look = canLook && ui.allocLook ? lookNow(basis) : null;
    const byCompany = Boolean(look && dim === 'ticker');
    $('#allocXbar').hidden = !canLook;
    $$('[data-action="alloc-look"]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.x === '1') === Boolean(look))));
    $('#allocXdate').textContent = look && look.funds.length ? t('ov.xr.date', { list: fundDates(look.funds) }) : t('ov.xr.hint');
    $('#allocNote').textContent = t(look ? 'ov.xr.note' : 'ov.al.note');
    $('#allocFirstTab').textContent = t(byCompany ? 'ov.xr.companies' : 'ov.al.ticker');
    const { total, groups } = allocGroups(dim, basis, look);
    const pct = (v) => (total > 0 ? (v / total) * 100 : 0);
    const center = $('#allocCenter');
    const showCenter = (g) => {
      center.innerHTML = g
        ? `<strong>${esc(fmtPct1(pct(g.value)))}</strong><span>${esc(dim === 'ticker' && g.name ? g.name : g.label)}</span>`
        : '';
    };
    if (!groups.length) {
      destroyChart('chartAlloc');
      showCenter(null);
      $('#allocLegend').innerHTML = `<li class="muted small">${esc(t('noData'))}</li>`;
      $('#allocMembers').innerHTML = '';
      return;
    }
    showCenter(groups[0]);
    const pick = (i) => {
      const g = groups[i];
      if (!g) return;
      if (dim === 'ticker' && !byCompany) {
        openPosition(g.key);
        return;
      }
      ui.allocOpen = ui.allocOpen === `${dim}:${g.key}` ? '' : `${dim}:${g.key}`;
      renderAllocation();
    };
    makeChart('chartAlloc', {
      type: 'doughnut',
      data: {
        labels: groups.map((g) => g.label),
        datasets: [{
          data: groups.map((g) => E.round(g.value, 2)),
          backgroundColor: groups.map((g) => g.color),
          borderColor: cssVar('--surface'),
          borderWidth: groups.length > 1 ? 2 : 0,
          hoverOffset: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '70%',
        animation: { duration: 250 },
        layout: { padding: 6 },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        onHover: (ev, els) => {
          showCenter(els.length ? groups[els[0].index] : groups[0]);
          ev.native.target.style.cursor = els.length ? 'pointer' : 'default';
        },
        onClick: (ev, els) => { if (els.length) pick(els[0].index); },
      },
    });
    const chart = charts.chartAlloc;
    const open = ui.allocOpen.startsWith(`${dim}:`) ? ui.allocOpen.slice(dim.length + 1) : '';
    $('#allocLegend').className = `alloc-legend${dim === 'ticker' ? ' is-titles' : ''}`;
    $('#allocLegend').innerHTML = groups.map((g, i) => {
      const clickable = byCompany || (dim === 'ticker' ? g.key !== '__other' : g.members.length > 0);
      const head = byCompany
        ? `<span class="${g.chip ? 'ticker al-chip' : ''}">${esc(g.chip || '')}</span><span class="al-name">${esc(g.name || g.label)}</span>`
        : dim === 'ticker'
        ? `<span class="ticker al-chip">${esc(g.label)}</span><span class="al-name">${esc(g.name)}</span>`
        : `<span class="al-name">${esc(g.label)} <span class="lg-count">${esc(String(g.members.length))}</span></span>`;
      return `
        <li><button type="button" class="al-item${open === g.key ? ' open' : ''}" data-action="alloc-pick" data-i="${i}"${clickable ? '' : ' disabled'}
          title="${esc(`${g.label}${g.name && g.name !== g.label ? ` · ${g.name}` : ''} · ${fmtM(g.value)}`)}"${dim === 'ticker' && !byCompany ? '' : ` aria-expanded="${open === g.key}"`}>
          <span class="swatch" style="background:${g.color}"></span>${head}
          <span class="al-pct">${esc(fmtPct1(pct(g.value)))}</span>
          ${dim === 'ticker' ? '' : `<span class="al-val">${esc(fmtM(g.value))}</span>`}
        </button></li>`;
    }).join('');
    // Hovering a legend row lights up its slice and writes it in the middle of the donut.
    $$('#allocLegend .al-item').forEach((b) => {
      const i = Number(b.dataset.i);
      b.onmouseenter = () => {
        if (chart) {
          chart.setActiveElements([{ datasetIndex: 0, index: i }]);
          chart.update('none');
        }
        showCenter(groups[i]);
      };
      b.onmouseleave = () => {
        if (chart) {
          chart.setActiveElements([]);
          chart.update('none');
        }
        showCenter(groups[0]);
      };
    });
    allocPick = pick;
    const g = groups.find((x) => x.key === open);
    $('#allocMembers').innerHTML = !g ? ''
      : `<h4 class="mini-title">${esc(byCompany && g.name ? g.name : g.label)}</h4>${byCompany ? companyMembers(g, total) : splitMembers(g, total)}`;
  }

  // "S&P 500, Nasdaq 100: 18. 12. 2026 · FTSE All-World: 30. 11. 2026"
  function fundDates(funds) {
    const by = {};
    funds.forEach((f) => { (by[f.asOf] = by[f.asOf] || []).push(f.index); });
    return Object.keys(by).sort().reverse().map((d) => `${by[d].join(', ')}: ${fmtDate(d)}`).join(' · ');
  }

  // Opened company in the X-ray: how much is held directly and how much through each fund.
  function companyMembers(g, total) {
    const num = (v) => `<span class="lg-mnum"><strong>${esc(fmtM(v))}</strong><span class="sub">${esc(fmtPct1((v / total) * 100))}</span></span>`;
    if (g.list) {
      const shown = g.list.slice(0, 30);
      const rows = shown.map((c) => `
        <li><span class="lg-member"><span class="lg-mname"><span class="ticker">${esc(c.symbol)}</span><span class="sub">${esc(c.name)}</span></span>${num(c.value)}</span></li>`).join('');
      return `<ul class="lg-members">${rows}</ul>${g.list.length > shown.length ? `<p class="alloc-note">${esc(t('ov.xr.listTop', { n: shown.length, all: g.list.length }))}</p>` : ''}`;
    }
    const rows = g.parts.slice().sort((a, b) => b.value - a.value).filter((p) => p.value > 0.005).map((p) => `
      <li><button type="button" class="lg-member" data-action="split-pos" data-ticker="${esc(p.ticker)}" title="${esc(t('ov.openPos'))}">
        <span class="lg-mname"><span class="ticker">${esc(p.ticker)}</span><span class="sub">${esc(p.fund ? t('ov.xr.via') : t(g.kind ? `ov.xr.kind.${g.kind}` : 'ov.xr.direct'))}</span></span>${num(p.value)}
      </button></li>`).join('');
    return `<ul class="lg-members">${rows}</ul>`;
  }

  // Concentration: biggest company, sector and the dollar against the limits, always by market
  // value and with ETFs split. The hero shows a short warning when something is over.
  function renderConcentration() {
    const look = lookNow('value');
    const card = $('#concCard');
    card.hidden = !(look.total > 0);
    const warn = $('#ovConc');
    warn.hidden = true;
    if (card.hidden) return;
    const rows = E.concentration(look, data.settings.limits, data.meta);
    const nameOf = (kind, x) => (kind === 'usd' ? t('conc.usdName') : kind === 'sector' ? t(`sec.${x.key}`) : x.name || x.symbol);
    const dimOf = { title: 'ticker', sector: 'sector', usd: 'ccy' };
    $('#concBody').innerHTML = rows.map((r) => {
      const best = r.top[0];
      const others = r.top.slice(1);
      return `
        <div class="conc${r.over ? ' is-over' : ''}">
          <div class="conc-head"><span>${esc(t(`conc.${r.kind}`))}</span><span class="status ${r.over ? 's-wait' : 's-free'}">${esc(t(r.over ? 'conc.over' : 'conc.ok'))}</span></div>
          <button type="button" class="conc-main" data-action="conc-open" data-d="${dimOf[r.kind]}" data-key="${esc(best ? best.key : '')}" title="${esc(t('conc.open'))}">
            <strong>${esc(fmtPct1(r.pct))}</strong><span>${esc(best ? nameOf(r.kind, best) : '—')}</span>
          </button>
          <div class="conc-bar" aria-hidden="true"><span style="width:${Math.min(100, r.pct)}%"></span><i style="left:${Math.min(100, r.limit)}%"></i></div>
          ${others.length ? `<p class="conc-more">${esc(t('conc.also', { list: others.map((x) => `${nameOf(r.kind, x)} ${fmtPct1(x.pct)}`).join(', ') }))}</p>` : ''}
          <label class="inline-label conc-limit"><span>${esc(t('conc.limit'))}</span>
            <input type="text" inputmode="decimal" class="input input-xs" data-change="conc-limit" data-k="${r.kind}" value="${esc(localNum(r.limit))}"${isReadonly() ? ' disabled' : ''} /></label>
        </div>`;
    }).join('');
    const open = look.whole.filter((w) => w.kind === 'etf').map((w) => w.ticker);
    $('#concNote').hidden = !open.length;
    $('#concNote').textContent = open.length ? t('conc.notSplit', { list: open.join(', ') }) : '';
    const over = rows.filter((r) => r.over);
    warn.hidden = !over.length;
    if (over.length) {
      warn.textContent = t('conc.hero', { list: over.map((r) => `${nameOf(r.kind, r.top[0])} ${fmtPct1(r.pct)} (${t('conc.limitShort', { v: `${localNum(r.limit)} %` })})`).join(' · ') });
    }
  }

  // Positions passing the type filter and the search box (ticker or company name).
  // Target weights: how to split the next deposit so the portfolio moves to the plan without a
  // sale, and for titles above the target how much could go tax-free today (holding test).
  const TARGET_TYPES = ['etf', 'stock', 'crypto'];
  const MAX_DEPOSIT = 1e7;
  // The deposit is stored in EUR; the USD view shows it converted.
  const depositRate = () => (viewCcy() === 'USD' ? usdPer(E.localTodayIso()) : 1);

  // Titles when any has a target, else asset classes: three rows ready to be filled in.
  const targetsBy = () => ui.tgtBy || (Object.keys(data.settings.targets.ticker).length ? 'ticker' : 'type');

  function renderTargets() {
    const V = view.calc;
    const card = $('#tgtCard');
    card.hidden = !V.positions.length;
    if (card.hidden) return;
    const T = data.settings.targets;
    const by = targetsBy();
    const set = T[by];
    $$('[data-action="tgt-by"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.b === by)));
    const groups = {};
    const group = (k) => groups[k] || (groups[k] = { key: k, value: 0, free: 0, price: 0, cfd: false });
    if (by === 'type') TARGET_TYPES.forEach(group);
    V.positions.forEach((p) => {
      const g = group(by === 'type' ? typeOf(p.ticker) : p.ticker);
      g.value += p.marketValue;
      g.price = p.currentPrice;
    });
    // CFDs at XTB: the holding test may not apply, so they are never counted as exempt here.
    V.openLots.forEach((l) => {
      const g = group(by === 'type' ? typeOf(l.ticker) : l.ticker);
      if (l.broker === 'XTB' && isCfd(l.ticker)) g.cfd = true;
      else if (l.isFree) g.free += l.marketValue;
    });
    // A target of a title that is no longer held stays: the plan can be to buy it again.
    Object.keys(set).forEach(group);
    const rate = depositRate();
    const plan = E.depositPlan(Object.values(groups).map((g) => ({ ...g, target: set[g.key] || null })), T.deposit * rate);
    const rows = plan.rows.filter((r) => by === 'type' || set[r.key]).sort((a, b) => (by === 'type' ? TARGET_TYPES.indexOf(a.key) - TARGET_TYPES.indexOf(b.key) : b.target - a.target || b.value - a.value));
    const off = isReadonly() ? ' disabled' : '';
    const dep = $('#tgtDeposit');
    dep.value = T.deposit ? localNum(E.round(T.deposit * rate, 2)) : '';
    dep.disabled = isReadonly();
    $('#tgtDepositLabel').textContent = t('tgt.deposit', { c: viewCcy() === 'USD' ? '$' : '€' });
    const free = plan.rows.filter((r) => !set[r.key]).sort((a, b) => b.value - a.value);
    $('#tgtAddBox').hidden = by === 'type' || isReadonly() || !free.length;
    const picked = $('#tgtAdd').value;
    $('#tgtAdd').innerHTML = free.map((r) => `<option value="${esc(r.key)}">${esc(`${r.key} · ${fmtPct1(r.now)}`)}</option>`).join('');
    if (free.some((r) => r.key === picked)) $('#tgtAdd').value = picked;
    const L = (k) => esc(t(k));
    const nameOf = (k) => (by === 'type' ? t(`type.${k}`) : (data.meta[k] && data.meta[k].name) || '');
    const hasDeposit = T.deposit > 0 && plan.valid;
    $('#tgtTable').hidden = !rows.length;
    $('#tgtBody').innerHTML = rows.map((r) => {
      const over = r.gap !== null && r.gap < -0.005 ? -r.gap : 0;
      const sellFree = Math.min(over, r.free);
      const units = by === 'ticker' && r.buy > 0.005 && r.price > 0 ? t('tgt.units', { n: fmtQty(r.buy / r.price) }) : '';
      return `
        <tr>
          <td class="cell-head" data-label="${L(by === 'type' ? 'ov.al.type' : 'col.ticker')}">${by === 'type' ? `<strong>${esc(nameOf(r.key))}</strong>` : `<span class="ticker">${esc(r.key)}</span>${nameOf(r.key) ? `<span class="sub">${esc(nameOf(r.key))}</span>` : ''}`}</td>
          <td class="num" data-label="${L('tgt.now')}">${esc(fmtPct1(r.now))}</td>
          <td class="num" data-label="${L('tgt.target')}"><input class="price-input tgt-input" type="text" inputmode="decimal" data-change="tgt" data-k="${esc(r.key)}" value="${r.target ? esc(localNum(r.target)) : ''}" placeholder="—" aria-label="${esc(`${t('tgt.target')} ${by === 'type' ? nameOf(r.key) : r.key}`)}"${off} /></td>
          <td class="num t-buy${hasDeposit && r.buy > 0.005 ? '' : ' nil'}" data-label="${L('tgt.buy')}">${hasDeposit && r.buy > 0.005 ? `<strong class="gain">${esc(fmtM(r.buy))}</strong>${units ? `<span class="sub">${esc(units)}</span>` : ''}` : '—'}</td>
          <td class="num t-after${hasDeposit ? '' : ' nil'}" data-label="${L('tgt.after')}">${esc(hasDeposit ? fmtPct1(r.after) : '—')}</td>
          <td class="num t-over${over && plan.valid ? '' : ' nil'}" data-label="${L('tgt.over')}">${over && plan.valid ? `<strong>${esc(fmtM(over))}</strong><span class="sub">${esc(sellFree > 0.005 ? t('tgt.free', { v: fmtM(sellFree) }) : t(r.cfd ? 'tgt.cfd' : 'tgt.noFree'))}</span>` : '—'}</td>
        </tr>`;
    }).join('');
    const sumEl = $('#tgtSum');
    sumEl.classList.toggle('loss', !plan.valid);
    sumEl.textContent = !rows.some((r) => r.target)
      ? t('tgt.empty')
      : !plan.valid
        ? t('tgt.tooMuch', { v: fmtPct1(plan.targetSum) })
        : [t('tgt.sum', { v: fmtPct1(plan.targetSum) }), hasDeposit && plan.left > 0.005 ? t('tgt.left', { v: fmtM(plan.left) }) : ''].filter(Boolean).join(' ');
  }

  // Risk of the chosen period: weekly volatility, beta and the way below the last peak.
  function renderRisk(period) {
    const R = E.riskStats(period.points, view.calc.today);
    const P = E.drawdown(period.points);
    const B = E.drawdown(period.points, 'bench');
    const num = (v) => localNum(E.round(v, 2).toFixed(2));
    const short = t('risk.short', { n: R.weeks });
    const cell = (label, value, sub) => `
      <article class="stat"><span class="kpi-label">${esc(label)}</span><strong>${esc(value)}</strong><span class="kpi-sub">${esc(sub)}</span></article>`;
    const hasB = B.series.some((v) => v !== null);
    $('#riskStats').innerHTML = [
      cell(t('risk.vol'), R.vol === null ? '—' : fmtPct1(R.vol * 100), R.vol === null ? short : R.benchVol === null ? t('risk.weeks', { n: R.weeks }) : t('perf.vsBench', { v: fmtPct1(R.benchVol * 100) })),
      cell(t('risk.beta'), R.beta === null ? '—' : num(R.beta), R.beta === null ? t('risk.short', { n: R.benchWeeks }) : t('risk.betaSub', { v: num(R.beta), s: benchLabel() })),
      cell(t('perf.dd'), fmtPct1(P.max * 100), P.to ? `${fmtDate(P.from)} – ${fmtDate(P.to)}${hasB ? ` · ${t('perf.vsBench', { v: fmtPct1(B.max * 100) })}` : ''}` : t('risk.noDrop')),
      cell(t('risk.now'), fmtPct1(P.now * 100), !P.to ? t('risk.atPeak') : P.back ? t('risk.back', { date: fmtDate(P.back) }) : t('risk.notBack', { date: fmtDate(P.from) })),
    ].join('');
    const points = period.points.map((p, i) => ({ ...p, dd: P.series[i], ddBench: B.series[i] }));
    perfChart('chartDd', { ...period, points }, 'dd');
  }

  // Profit of titles quoted in USD split into the share price and the dollar rate (always EUR).
  let fxTriedAt = 0;
  function renderFxEffect() {
    const card = $('#fxCard');
    const usd = calc.positions.filter((p) => E.currencyOf(p.ticker, data.meta) === 'USD');
    card.hidden = !usd.length;
    if (!usd.length) return;
    const ready = usdCovers();
    $('#fxBody').hidden = !ready;
    $('#fxWait').hidden = ready;
    // Missing or old rates are loaded (again after a failure in 10 minutes); old ones are shown meanwhile.
    const failed = Date.now() - fxTriedAt < 10 * 60 * 1000 && !usdLoading;
    if (!usdFresh() && !failed) {
      fxTriedAt = Date.now();
      ensureUsd().then(() => { if (ui.tab === 'performance') renderFxEffect(); });
    }
    if (!ready) {
      $('#fxWait').textContent = t(failed ? 'ccy.noRates' : 'ccy.loading');
      return;
    }
    const priceDate = {};
    // Without a downloaded price the value is the last trade price: its own day gives the rate.
    usd.forEach((p) => {
      const last = data.transactions.filter((x) => x.type !== 'SPLIT' && E.cleanTicker(x.ticker) === p.ticker).reduce((d, x) => (x.date > d ? x.date : d), '');
      priceDate[p.ticker] = p.priceSrc === 'trade' ? last || calc.today : p.priceAt || calc.today;
    });
    const rateDays = usdFx.dates.filter((x) => x <= calc.today);
    const rateAt = rateDays.length ? rateDays[rateDays.length - 1] : usdFx.dates[0];
    const R = E.currencyEffect(
      calc.openLots.filter((l) => priceDate[l.ticker]).map((l) => ({ ticker: l.ticker, date: l.date, cost: l.costBasis, value: l.marketValue, priceDate: priceDate[l.ticker] })),
      usdPer,
    );
    const pct = (v, c) => (c > 0 ? fmtPct((v / c) * 100, true) : '');
    const cell = (label, v, sub) => `
      <article class="stat"><span class="kpi-label">${esc(label)}</span><strong class="${plClass(v)}">${esc(fmtSignedEur(v))}</strong><span class="kpi-sub">${esc(sub)}</span></article>`;
    $('#fxStats').innerHTML = [
      cell(t('fxe.total'), R.total, t('fxe.ofCost', { v: pct(R.total, R.cost) })),
      cell(t('fxe.price'), R.price, t('fxe.ofCost', { v: pct(R.price, R.cost) })),
      cell(t('fxe.fx'), R.fx, `${t('fxe.ofCost', { v: pct(R.fx, R.cost) })} · ${t('fxe.rate', { rate: localNum(E.round(usdPer(rateAt), 4)), date: fmtDate(rateAt) })}`),
    ].join('');
    const L = (k) => esc(t(k));
    $('#fxListSum').textContent = t('fxe.list', { n: R.rows.length });
    $('#fxRows').innerHTML = R.rows.map((r) => `
      <tr>
        <td class="cell-head" data-label="${L('col.ticker')}"><span class="ticker">${esc(r.ticker)}</span></td>
        ${plCell(t('fxe.total'), r.total, r.cost > 0 ? (r.total / r.cost) * 100 : 0)}
        ${plCell(t('fxe.price'), r.price, r.cost > 0 ? (r.price / r.cost) * 100 : 0)}
        ${plCell(t('fxe.fx'), r.fx, r.cost > 0 ? (r.fx / r.cost) * 100 : 0)}
      </tr>`).join('');
  }

  function shownPositions() {
    const nameOf = (tk) => (data.meta[tk] && data.meta[tk].name) || '';
    const q = ui.posSearch.trim().toLowerCase();
    return view.calc.positions.filter((p) => typeMatches(p.ticker, ui.posType)
      && (!q || p.ticker.toLowerCase().includes(q) || nameOf(p.ticker).toLowerCase().includes(q)));
  }

  function renderPositionsTable() {
    const nameOf = (tk) => (data.meta[tk] && data.meta[tk].name) || '';
    const q = ui.posSearch.trim().toLowerCase();
    const positions = shownPositions();
    $('#posType').value = ui.posType;
    const search = $('#posSearch');
    if (document.activeElement !== search) search.value = ui.posSearch;
    const maxWeight = Math.max(0, ...view.calc.positions.map((p) => p.weightPct));
    $('#posCount').textContent = `${positions.length} · ${fmtM(sum(positions, (p) => p.marketValue))}`;
    const L = (k) => esc(t(k));
    // Prices are typed in EUR; the USD view only shows them.
    const usd = viewCcy() === 'USD';
    $('#posPriceTh').textContent = t('col.priceCcy', { c: usd ? '$' : '€' });
    $('#posSub').textContent = t(usd ? 'ov.positionsSubUsd' : 'ov.positionsSub');
    $('#positionsBody').innerHTML = positions.length
      ? positions
        .map((p) => {
          const srcLabel = t(`price.src.${p.priceSrc}`);
          const srcDate = p.priceAt ? ` · ${fmtDate(p.priceAt)}` : '';
          const exemptCls = p.taxFreePct >= 99.95 ? 'good' : p.taxFreePct > 0 ? 'warn' : 'muted';
          const lots = view.calc.openLots.filter((l) => l.ticker === p.ticker).sort((a, b) => a.date.localeCompare(b.date) || a.broker.localeCompare(b.broker));
          const open = ui.expanded.has(p.ticker);
          return `
            <tr class="pos-row${open ? ' open' : ''}" tabindex="0" data-action="toggle-pos" data-ticker="${esc(p.ticker)}" aria-expanded="${open}">
              <td class="cell-head" data-label="${L('col.ticker')}">
                <span class="chev" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg></span>
                <span class="ticker">${esc(p.ticker)}</span>${categoryBadge(p.ticker, p.brokers)}
                ${nameOf(p.ticker) ? `<span class="sub pos-name" title="${esc(nameOf(p.ticker))}">${esc(nameOf(p.ticker))}</span>` : ''}
                <span class="sub pos-meta">${esc(t(pluralKey('pos.lots', lots.length), { n: lots.length, date: fmtDate(lots[0] ? lots[0].date : '') }))}</span>
              </td>
              <td data-label="${L('col.broker')}"><span class="badges">${p.brokers.map(brokerBadge).join('')}</span></td>
              <td class="num" data-label="${L('col.qty')}">${esc(fmtQty(p.qty))}</td>
              <td class="num" data-label="${L('col.avgCost')}">${esc(fmtM(p.avgCost))}</td>
              <td class="num" data-label="${L('col.price')}">
                ${usd ? `<span class="price-usd">${esc(fmtM(p.currentPrice))}</span>` : `<input class="price-input" type="text" inputmode="decimal"${isReadonly() || mode === 'demo' ? ' disabled' : ''} value="${esc(localNum(E.round(p.currentPrice, 4)))}"
                  data-change="price" data-ticker="${esc(p.ticker)}" aria-label="${esc(`${t('col.price')} ${p.ticker}`)}" />`}
                <span class="sub">${esc(srcLabel + srcDate)}</span>
              </td>
              <td class="num strong" data-label="${L('col.value')}">${esc(fmtM(p.marketValue))}</td>
              ${plCell(t('col.pl'), p.unrealized, p.unrealizedPct, fmtSignedM)}
              <td class="num" data-label="${L('col.weight')}"><span class="weight-cell">${esc(fmtPct(p.weightPct))}<span class="weight-bar" aria-hidden="true"><span style="width:${maxWeight > 0 ? Math.max(2, (p.weightPct / maxWeight) * 100).toFixed(1) : 0}%"></span></span></span></td>
              <td class="num" data-label="${L('col.exempt')}"><span class="${exemptCls} strong">${esc(fmtPct(p.taxFreePct))}</span></td>
            </tr>${open ? lotDetailRow(lots, p.ticker) : ''}`;
        })
        .join('')
      : emptyRow(9, q && view.calc.positions.length ? 'ov.posNone' : 'lots.empty');
    const allOpen = positions.length > 0 && positions.every((p) => ui.expanded.has(p.ticker));
    $('#expandAll').textContent = t(allOpen ? 'pos.collapseAll' : 'pos.expandAll');
  }

  // Every purchase (same-day buys at one broker form one lot) of one position.
  function lotDetailRow(lots, ticker) {
    const L = (k) => esc(t(k));
    const rows = lots.map((l) => {
      const progress = Math.min(100, Math.round((l.daysHeld / 366) * 100));
      return `
        <div class="lot">
          <div class="lot-date"><strong>${esc(fmtDate(l.date))}</strong>${brokerBadge(l.broker)}${l.buys > 1 ? `<span class="sub">${esc(t(pluralKey('pos.buys', l.buys), { n: l.buys }))}</span>` : ''}</div>
          <div class="lot-cell" data-label="${L('col.qty')}">${esc(fmtQty(l.remaining))} ${esc(t('sh'))}</div>
          <div class="lot-cell" data-label="${L('col.costShare')}">${esc(fmtM(l.priceEur))}</div>
          <div class="lot-cell" data-label="${L('pos.invested')}">${esc(fmtM(l.costBasis))}</div>
          <div class="lot-cell strong" data-label="${L('col.value')}">${esc(fmtM(l.marketValue))}</div>
          <div class="lot-cell" data-label="${L('col.pl')}"><span class="${plClass(l.unrealized)} strong">${esc(fmtSignedM(l.unrealized))}</span> <span class="${plClass(l.unrealized)} small">${esc(fmtPct(l.unrealizedPct, true))}</span></div>
          <div class="lot-cell lot-held" data-label="${L('col.held')}">
            <span>${esc(t('days', { n: l.daysHeld }))}</span>
            <div class="progress ${l.isFree ? 'done' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><span style="width:${progress}%"></span></div>
          </div>
          <div class="lot-cell lot-status">${l.isFree ? statusFree(l.taxFreeFrom) : statusWaiting(l.daysLeft, l.taxFreeFrom)}</div>
        </div>`;
    }).join('');
    return `<tr class="lot-detail"><td colspan="9"><div class="lots-grid"><div class="lot lot-head" aria-hidden="true">
      <div>${L('col.bought')}</div><div>${L('col.qty')}</div><div>${L('col.costShare')}</div><div>${L('pos.invested')}</div><div>${L('col.value')}</div><div>${L('col.pl')}</div><div>${L('col.held')}</div><div>${L('col.status')}</div>
      </div>${rows}</div>
      <div class="lot-actions full-only own-only"><button type="button" class="btn btn-ghost btn-xs danger-text" data-action="delete-pos" data-ticker="${esc(ticker)}">${L('pos.remove')}</button></div></td></tr>`;
  }

  // Overview splits. Every group can be opened to show the positions in it.
  // [{ ticker, value }] (several pieces per ticker possible) -> one row per ticker, biggest first.
  function memberList(pieces) {
    const m = {};
    pieces.forEach((x) => { m[x.ticker] = (m[x.ticker] || 0) + x.value; });
    return Object.entries(m).filter(([, v]) => v > 0.005).map(([ticker, value]) => ({ ticker, value })).sort((a, b) => b.value - a.value);
  }

  // Shows one position in the positions table: opened, scrolled to and briefly highlighted.
  function openPosition(ticker) {
    if (!calc.positions.some((p) => p.ticker === ticker)) return;
    if (!typeMatches(ticker, ui.posType)) ui.posType = 'ALL';
    ui.posSearch = '';
    $('#posSearch').value = '';
    ui.expanded.add(ticker);
    renderPositionsTable();
    const row = $$('#positionsBody .pos-row').find((r) => r.dataset.ticker === ticker);
    if (!row) return;
    row.scrollIntoView({ behavior: smooth(), block: 'center' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1600);
  }

  function splitMembers(part, total) {
    const posBy = {};
    view.calc.positions.forEach((p) => { posBy[p.ticker] = p; });
    const rows = part.members.map((m) => {
      const p = posBy[m.ticker];
      const name = (data.meta[m.ticker] && data.meta[m.ticker].name) || '';
      const pl = p && p.costBasis > 0 ? p.unrealizedPct : null;
      return `
        <li><button type="button" class="lg-member" data-action="split-pos" data-ticker="${esc(m.ticker)}" title="${esc(`${t('ov.openPos')} · ${t('ov.ofGroup', { v: fmtPct1((m.value / part.value) * 100) })}`)}">
          <span class="lg-mname"><span class="ticker">${esc(m.ticker)}</span>${name ? `<span class="sub">${esc(name)}</span>` : ''}</span>
          <span class="lg-mnum"><strong>${esc(fmtM(m.value))}</strong><span class="sub">${esc(fmtPct1((m.value / total) * 100))}${pl === null || pl === undefined ? '' : ` · <span class="${plClass(pl)}">${esc(fmtPct(pl, true))}</span>`}</span></span>
        </button></li>`;
    }).join('');
    return `<ul class="lg-members">${rows}</ul>`;
  }

  // ---------------------------------------------------------------------------
  // Tab: Performance (TWR)
  // ---------------------------------------------------------------------------

  // Keep charts light: at most ~`max` points, always keeping the last one.
  function thin(points, max) {
    if (points.length <= max) return points;
    const step = Math.ceil(points.length / max);
    const out = points.filter((_, i) => i % step === 0);
    if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
    return out;
  }

  const PERF_RANGES = ['1M', '3M', 'YTD', '1Y', '3Y', '5Y', '10Y', 'MAX'];

  // While the downloaded history is still incomplete: how far it is and roughly how many
  // more days it needs (free key = 25 requests a day, a few go to refreshing today's prices).
  function avHistoryProgress() {
    if (!data.history || data.history.source !== 'av' || !avActive()) return null;
    const tks = avTickers().filter((x) => x.open || data.av.sold);
    const has = (tk) => Boolean(data.av.links[tk] && data.av.series[data.av.links[tk].sym]);
    const have = tks.filter(({ tk }) => has(tk)).length;
    const pending = tks.filter(({ tk }) => !has(tk) && !data.av.bad[tk]).length;
    // A benchmark that could not be downloaded is not "still loading" (its warning is in Prices).
    const b = data.av.bench;
    const bench = Boolean(data.av.series[b]) || Boolean(data.av.fail[b]) || avState.benchBad === b;
    if (!pending && bench) return null;
    return { have, all: tks.length, bench, days: Math.max(1, Math.ceil((pending + (bench ? 0 : 1)) / 18)) };
  }

  // The benchmark symbol of whichever source built the history.
  const benchLabel = () => (data.history && data.history.source === 'av' ? data.av.bench : data.settings.benchSymbol);

  function renderPerformance() {
    syncCcyButtons();
    renderTickers();
    renderFxEffect();
    const V = view.calc;
    const tw = V.twr;
    const ready = Boolean(tw && tw.points.length > 1);
    $('#perfSetup').hidden = ready;
    $('#perfContent').hidden = !ready;
    if (!ready) {
      Object.keys(charts).filter((k) => k.startsWith('chartTwr') || k === 'chartValue' || k === 'chartDd').forEach(destroyChart);
      return;
    }
    const pts = tw.points;
    const first = pts[0].date;
    const last = pts[pts.length - 1].date;
    const year = V.today.slice(0, 4);
    const total = pts[pts.length - 1].index - 1;
    const pa = E.annualize(total, first, last);
    const ytd = E.periodReturn(pts, `${year}-01-01`);
    const y1 = E.periodReturn(pts, E.addDays(V.today, -365));
    const hasBench = pts.some((p) => p.benchIndex > 0);
    const benchTotal = hasBench ? pts[pts.length - 1].benchIndex - 1 : null;
    // Same rule as the YTD chart period (works when the benchmark starts during the year).
    const benchYtd = hasBench ? E.periodView(pts, `${year}-01-01`).bench : null;

    const pctOrDash = (v, signed = true) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : fmtPct(v * 100, signed));
    const stat = (label, value, sub, rawForClass) => `
      <article class="stat">
        <span class="kpi-label">${esc(label)}</span>
        <strong class="${rawForClass === undefined || rawForClass === null ? '' : plClass(rawForClass)}">${esc(value)}</strong>
        <span class="kpi-sub">${esc(sub)}</span>
      </article>`;
    $('#perfStats').innerHTML = [
      stat(t('perf.total'), pctOrDash(total), pa === null ? t('perf.since', { date: fmtDate(first) }) : t('perf.pa', { v: pctOrDash(pa) }), total),
      stat(t('perf.ytd'), pctOrDash(ytd), hasBench ? t('perf.vsBench', { v: pctOrDash(benchYtd) }) : '', ytd),
      stat(t('perf.y1'), pctOrDash(y1), t('perf.y1Sub'), y1),
      stat(t('perf.bench'), pctOrDash(benchTotal), t('perf.benchSub', { s: benchLabel() }), benchTotal),
      stat(t('perf.dd'), pctOrDash(tw.maxDrawdown, false), t('perf.ddSub'), tw.maxDrawdown < -0.0001 ? -1 : 0),
      stat(t('perf.xirr'), V.irr === null ? '—' : pctOrDash(V.irr), t('perf.xirrSub'), V.irr),
    ].join('');

    const miss = $('#perfMissing');
    const loading = avHistoryProgress();
    // Sold positions are skipped on purpose unless their download is switched on.
    const held = new Set(V.positions.map((p) => p.ticker));
    const soldOff = avActive() && !data.av.sold && data.history && data.history.source === 'av';
    const missSold = soldOff ? tw.missing.filter((tk) => !held.has(tk)) : [];
    const missHeld = tw.missing.filter((tk) => !missSold.includes(tk));
    const missText = loading
      ? t('perf.loading', { have: loading.have, all: loading.all, bench: loading.bench ? '' : t('perf.loadingBench'), days: loading.days })
      : tw.missing.length ? [missHeld.length ? t('perf.missing', { list: missHeld.join(', ') }) : '', missSold.length ? t('perf.missingSold', { list: missSold.join(', ') }) : ''].filter(Boolean).join(' ') : '';
    miss.hidden = !missText;
    miss.textContent = missText;

    // Chosen period (1M … 10Y, MAX): both lines start at 0 % on its first day.
    const period = pickPeriod(pts, V.today);
    $('#perfPeriod').innerHTML = periodSummary(period);
    perfChart('chartTwr', period, 'twr');
    perfChart('chartValue', period, 'value');
    renderRisk(period);

    const years = E.yearlyReturns(pts);
    $('#perfYearsBody').innerHTML = years
      .map((y) => {
        const diff = y.twr !== null && y.bench !== null ? y.twr - y.bench : null;
        return `
          <tr>
            <td class="cell-head" data-label="${esc(t('perf.year'))}"><strong>${esc(y.year)}</strong>${y.partial ? `<span class="sub">${esc(t('perf.partial'))}</span>` : ''}</td>
            <td class="num" data-label="${esc(t('perf.portfolio'))}"><span class="${y.twr === null ? '' : plClass(y.twr)} strong">${esc(pctOrDash(y.twr))}</span></td>
            <td class="num" data-label="${esc(t('perf.benchmark'))}">${esc(pctOrDash(y.bench))}</td>
            <td class="num" data-label="${esc(t('perf.diff'))}"><span class="${diff === null ? '' : plClass(diff)}">${esc(diff === null ? '—' : `${fmtPct(diff * 100, true).replace(pctSuffix(), '')} ${t('unit.pp')}`)}</span></td>
          </tr>`;
      })
      .join('');
    $('#perfSource').textContent = data.history && data.history.source === 'demo'
      ? t('perf.sourceDemo')
      : t(data.history.source === 'av' ? 'perf.sourceAv' : 'perf.sourceSheet', { from: fmtDate(data.history.dates[0]), to: fmtDate(data.history.dates[data.history.dates.length - 1]), when: data.historySync ? fmtDate(data.historySync) : '—' });
  }

  async function fetchHistory(silent) {
    const profileAtStart = profiles.active;
    const url = data.settings.historyUrl;
    if (!url) {
      if (!silent) toast(t('prices.enterUrl'), 'warning');
      return;
    }
    try {
      const Papa = await loadLib('papa');
      const sep = url.includes('?') ? '&' : '?';
      const res = await fetch(`${url}${sep}_ts=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = Papa.parse((await res.text()).replace(/^﻿/, ''), { header: true, skipEmptyLines: true });
      if (profiles.active !== profileAtStart) return; // user switched portfolio meanwhile
      const h = E.parseHistory(parsed.data || [], (parsed.meta && parsed.meta.fields) || []);
      if (!h) throw new Error(t('hist.noRows'));
      data.history = { ...h, source: 'sheet' };
      data.historySync = E.localTodayIso();
      save();
      refresh();
      if (!silent) toast(t('hist.loaded', { n: h.dates.length, k: Object.keys(h.series).length }), 'success');
    } catch (err) {
      console.error(err);
      toast(t('hist.error', { msg: err.message }), 'error');
    }
  }

  function saveHistoryUrl() {
    const url = $('#historyUrl').value.trim();
    if (!/^https:\/\//i.test(url)) {
      toast(t('prices.invalidUrl'), 'warning');
      return;
    }
    data.settings.historyUrl = url;
    save();
    renderShell();
    fetchHistory(false);
  }

  async function copyHistorySheet() {
    const tickers = Array.from(new Set(data.transactions.map((tx) => tx.ticker))).sort();
    if (!tickers.length) {
      toast(t('prices.empty'), 'warning');
      return;
    }
    const start = data.transactions.reduce((m, tx) => (tx.date < m ? tx.date : m), E.localTodayIso());
    const text = E.historySheet(tickers, data.googleMap, start, data.settings.benchSymbol, data.meta);
    try {
      await navigator.clipboard.writeText(text);
      toast(t('hist.copied'), 'success');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        toast(t('hist.copied'), 'success');
      } catch (err) {
        toast(t('prices.copyFail'), 'error');
      }
      ta.remove();
    }
  }

  async function refreshAll() {
    if (avKey()) avSync(true);
    if (!data.googleSheetUrl && !data.settings.historyUrl) {
      if (avKey()) return;
      switchTab('prices');
      toast(t('prices.enterUrl'), 'info');
      return;
    }
    if (data.googleSheetUrl) await fetchSheetPrices();
    if (data.settings.historyUrl) await fetchHistory(false);
  }

  // ---------------------------------------------------------------------------
  // Automatic prices and price history from Alpha Vantage (free API key).
  // The key stays on this device (never in backups or shared files). The free plan
  // allows 25 requests a day, so work is queued: open positions first, then the
  // benchmark, then old positions; whatever is left continues the next day.
  // ---------------------------------------------------------------------------

  const AV_KEY_STORE = 'fifo-tracker:avkey';
  const AV_QUOTA_STORE = 'fifo-tracker:avquota';
  const AV_FN_STORE = 'fifo-tracker:avfn';
  const AV_DAILY = 25;
  const AV_GAP_MS = 13000; // free plan: at most 5 requests a minute
  const AV_BAD_RETRY_DAYS = 7;
  // Errors that end today's run (nothing is remembered about the symbol).
  // Default benchmark → the same world market listed in the US, if Alpha Vantage lacks it.
  const AV_BENCH_FALLBACK = { 'VWCE.DEX': 'VT' };
  const AV_HARD_STOP = ['limit', 'badkey', 'stopped', 'network', 'http', 'burst', 'premium', 'nofx'];
  // Answers that prove a symbol is wrong: remembered so it is not tried again.
  const AV_WRONG = ['mismatch', 'invalid', 'empty'];
  const AV_FAIL_BACKOFF_DAYS = 3;
  const avState = { busy: false, done: 0, planned: 0, note: '', lastCall: 0, stop: false, external: false, benchBad: '' };

  const avKey = () => (safeGet(AV_KEY_STORE) || '').trim();
  const avActive = () => mode === 'full' && !isReadonly() && !data.demo && Boolean(avKey());

  function avQuota() {
    const day = new Date().toISOString().slice(0, 10); // the provider counts days in UTC
    try {
      const q = JSON.parse(safeGet(AV_QUOTA_STORE) || '{}');
      return q.day === day ? { day, n: Number(q.n) || 0 } : { day, n: 0 };
    } catch (e) {
      return { day, n: 0 };
    }
  }
  function avSetQuota(n) {
    safeSet(AV_QUOTA_STORE, JSON.stringify({ day: avQuota().day, n }));
  }

  function normalizeAv(av) {
    // sold: also download the history of sold positions (off = every request goes to what is held now).
    const out = { map: {}, links: {}, series: {}, bad: {}, fail: {}, bench: 'VWCE.DEX', sold: false };
    if (!isPlainObject(av)) return out;
    const cur = (c) => (E.AV_CURRENCIES.includes(c) ? c : 'EUR');
    if (isPlainObject(av.map)) {
      for (const [k, v] of Object.entries(av.map)) {
        const sym = E.cleanAvSymbol(v && v.sym);
        if (sym) out.map[E.cleanTicker(k)] = { sym, cur: cur(v.cur) };
      }
    }
    if (isPlainObject(av.links)) {
      for (const [k, v] of Object.entries(av.links)) {
        const sym = E.cleanAvSymbol(v && v.sym);
        if (sym) out.links[E.cleanTicker(k)] = { sym, cur: cur(v.cur), how: ['guess', 'search', 'manual'].includes(v.how) ? v.how : 'guess' };
      }
    }
    if (isPlainObject(av.series)) {
      for (const [k, v] of Object.entries(av.series)) {
        const sym = E.cleanAvSymbol(k);
        if (!sym || !v || !Array.isArray(v.pts)) continue;
        const pts = v.pts.filter((p) => Array.isArray(p) && isIsoDate(p[0]) && Number(p[1]) > 0)
          .map((p) => [p[0].slice(0, 10), Number(p[1]), Number(p[2]) > 0 ? Number(p[2]) : Number(p[1])]);
        if (pts.length) out.series[sym] = { cur: cur(v.cur), pts, at: isIsoDate(v.at) ? v.at.slice(0, 10) : '', from: isIsoDate(v.from) ? v.from.slice(0, 10) : '' };
      }
    }
    if (isPlainObject(av.bad)) {
      for (const [k, v] of Object.entries(av.bad)) {
        if (v && isIsoDate(v.at)) out.bad[E.cleanTicker(k)] = { at: v.at.slice(0, 10), tried: Array.isArray(v.tried) ? v.tried.map(E.cleanAvSymbol).filter(Boolean).slice(0, 12) : [] };
      }
    }
    if (isPlainObject(av.fail)) {
      for (const [k, v] of Object.entries(av.fail)) {
        const sym = E.cleanAvSymbol(k);
        if (sym && isIsoDate(v)) out.fail[sym] = v.slice(0, 10);
      }
    }
    if (typeof av.bench === 'string' && E.cleanAvSymbol(av.bench)) out.bench = E.cleanAvSymbol(av.bench);
    out.sold = av.sold === true;
    return out;
  }

  // Tickers that need prices: everything ever traded (the TWR covers closed positions too).
  function avTickers() {
    const last = {};
    for (const tx of data.transactions) {
      if (tx.type !== 'BUY' && tx.type !== 'SELL') continue;
      const tk = E.cleanTicker(tx.ticker);
      if (!last[tk] || tx.date > last[tk]) last[tk] = tx.date;
    }
    const open = new Set(calc.positions.map((p) => p.ticker));
    return Object.keys(last).sort().map((tk) => ({ tk, open: open.has(tk), lastTrade: last[tk] }));
  }

  function avTrades(tk) {
    return data.transactions
      .filter((tx) => E.cleanTicker(tx.ticker) === tk)
      .slice()
      .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  }

  const avWait = (ms) => new Promise((r) => setTimeout(r, ms));

  // One request within the daily allowance; returns the parsed JSON or { error }.
  async function avCall(params) {
    const key = avKey();
    if (!key) return { error: 'badkey' };
    if (avQuota().n >= AV_DAILY) return { error: 'limit' };
    const wait = avState.lastCall + AV_GAP_MS - Date.now();
    if (wait > 0) await avWait(wait);
    if (avState.stop) return { error: 'stopped' };
    avState.lastCall = Date.now();
    avSetQuota(avQuota().n + 1);
    const qs = new URLSearchParams({ ...params, apikey: key });
    try {
      const res = await fetch(`https://www.alphavantage.co/query?${qs}`, { cache: 'no-store' });
      if (!res.ok) return { error: 'http', message: `HTTP ${res.status}` };
      return await res.json();
    } catch (err) {
      return { error: 'network', message: err.message };
    }
  }

  // Weekly closes for one symbol (raw close + adjusted close).
  async function avSeries(sym) {
    const fn = safeGet(AV_FN_STORE) || 'TIME_SERIES_WEEKLY_ADJUSTED';
    let json = await avCall({ function: fn, symbol: sym });
    if (json.error) return json;
    let res = E.parseAvSeries(json);
    if (res.error === 'burst') {
      await avWait(65000);
      json = await avCall({ function: fn, symbol: sym });
      if (json.error) return json;
      res = E.parseAvSeries(json);
    }
    if (res.error === 'premium' && fn !== 'TIME_SERIES_WEEKLY') {
      safeSet(AV_FN_STORE, 'TIME_SERIES_WEEKLY');
      return avSeries(sym);
    }
    return res;
  }

  function avStoreSeries(sym, cur, res) {
    const first = data.transactions.reduce((m, tx) => (tx.date < m ? tx.date : m), E.localTodayIso());
    const from = E.addDays(first, -35);
    data.av.series[sym] = { cur, pts: res.pts.filter((p) => p[0] >= from), at: E.localTodayIso(), from };
    delete data.av.fail[sym];
  }

  async function ensureFx(cur, fromIso) {
    const c = cur === 'GBX' ? 'GBP' : cur;
    if (c === 'EUR') return;
    try {
      await loadEcb(c, E.addDays(fromIso, -30), E.localTodayIso());
    } catch (e) {
      console.error(e);
    }
  }

  // Finds the symbol of one ticker: own symbol and guesses first, then a name search.
  // Every guess is checked against the user's own trade prices.
  async function avResolve(tk) {
    const manual = data.av.map[tk];
    const tried = new Set((data.av.bad[tk] && data.av.bad[tk].tried) || []);
    const trades = avTrades(tk);
    const isCached = (c) => Boolean(data.av.series[c.sym] && data.av.series[c.sym].cur === c.cur);
    // Symbols already downloaded for another ticker cost nothing, so they are tried first.
    const cands = manual
      ? E.avCandidates('', {}, manual)
      : E.avCandidates(tk, data.meta, null).filter((c) => !tried.has(c.sym))
        .map((c, i) => ({ c, i }))
        .sort((x, y) => Number(isCached(y.c)) - Number(isCached(x.c)) || x.i - y.i)
        .map((x) => x.c);
    const check = async (c, how) => {
      const cached = data.av.series[c.sym] && data.av.series[c.sym].cur === c.cur;
      const res = cached ? { pts: data.av.series[c.sym].pts } : await avSeries(c.sym);
      if (res.error) return res;
      await ensureFx(c.cur, trades.length ? trades[0].date : E.localTodayIso());
      if (how !== 'manual') {
        const pl = E.avPlausible(res.pts, c.cur, trades, eurPer);
        if (pl.unverified) return { error: 'nofx' };
        if (!pl.ok) return { error: 'mismatch' };
      }
      if (!cached) avStoreSeries(c.sym, c.cur, res);
      data.av.links[tk] = { sym: c.sym, cur: c.cur, how };
      delete data.av.bad[tk];
      return { ok: true };
    };
    for (const c of cands) {
      const r = await check(c, manual && c.sym === manual.sym ? 'manual' : 'guess');
      if (r.ok) return r;
      if (!AV_WRONG.includes(r.error)) return r; // temporary problem: try again next time
      tried.add(c.sym);
    }
    if (!manual) {
      const name = (data.meta[tk] && data.meta[tk].name) || tk.replace(/\.[A-Z]{2,}$/, '');
      const json = await avCall({ function: 'SYMBOL_SEARCH', keywords: String(name).slice(0, 60) });
      if (json.error) return json;
      if (!Array.isArray(json.bestMatches)) {
        const p = E.parseAvSeries(json);
        if (AV_HARD_STOP.includes(p.error)) return p;
      }
      const pick = E.pickAvSearch(json, tk, data.meta);
      if (pick && !tried.has(pick.sym)) {
        const r = await check(pick, 'search');
        if (r.ok) return r;
        if (!AV_WRONG.includes(r.error)) return r;
        tried.add(pick.sym);
      }
    }
    data.av.bad[tk] = { at: E.localTodayIso(), tried: Array.from(tried) };
    delete data.av.links[tk];
    return { error: 'notfound' };
  }

  // Rebuilds the TWR history and the current prices from the stored weekly series.
  // Returns false when the portfolio changed while waiting (profile switch): nothing is written.
  async function avApply() {
    const d = data;
    const today = E.localTodayIso();
    const tks = avTickers();
    if (!tks.length) return true;
    const first = data.transactions.reduce((m, tx) => (tx.date < m ? tx.date : m), today);
    const links = {};
    const curs = new Set();
    for (const { tk } of tks) {
      const l = data.av.links[tk];
      if (l && data.av.series[l.sym]) {
        links[tk] = l.sym;
        curs.add(data.av.series[l.sym].cur);
      }
    }
    const bench = data.av.series[data.av.bench];
    if (bench) curs.add(bench.cur);
    for (const c of curs) await ensureFx(c, first);
    if (data !== d) return false;
    const splits = data.transactions.filter((tx) => tx.type === 'SPLIT' && tx.ratio > 0).map((tx) => ({ ticker: tx.ticker, date: tx.date, ratio: tx.ratio }));
    const trades = data.transactions.filter((tx) => tx.type === 'BUY' || tx.type === 'SELL').map((tx) => ({ ticker: tx.ticker, date: tx.date, priceEur: tx.priceEur }));
    const hist = E.buildAvHistory({ links, series: data.av.series, benchSym: bench ? data.av.bench : '', splits, eurPer, from: first, trades });
    // A Google Sheet history that is still configured is not replaced by a partial download.
    const sheetHistory = data.history && data.history.source === 'sheet' && data.settings.historyUrl;
    if (hist && !sheetHistory) {
      data.history = { ...hist, source: 'av' };
      data.historySync = today;
    }
    // Current price of every open position = its latest close in EUR.
    for (const { tk, open } of tks) {
      if (!open || !links[tk]) continue;
      const s = data.av.series[links[tk]];
      const lastPt = s.pts[s.pts.length - 1];
      const c = s.cur === 'GBX' ? 'GBP' : s.cur;
      const fx = c === 'EUR' ? 1 : eurPer(c, lastPt[0]);
      if (!(fx > 0)) continue;
      const later = splits.filter((sp) => E.cleanTicker(sp.ticker) === tk && sp.date > lastPt[0]).reduce((f, sp) => f * sp.ratio, 1);
      const eur = E.round(((lastPt[1] / (s.cur === 'GBX' ? 100 : 1)) * fx) / later, 4);
      const curP = data.prices[tk];
      // Never replace a newer price (a later export or a manual price); on the same day the broker's own price wins.
      if (curP && curP.at && curP.at > lastPt[0]) continue;
      if (curP && curP.at === lastPt[0] && (curP.src === 'xtb' || curP.src === 'manual')) continue;
      data.prices[tk] = { eur, src: 'av', at: lastPt[0] };
    }
    return true;
  }

  // Builds today's work list and runs it within the daily allowance.
  async function avSync(manual) {
    if (!avActive()) {
      if (manual) toast(t('av.needKey'), 'info');
      return;
    }
    if (avState.busy) {
      if (manual) toast(t('av.busy'), 'info');
      return;
    }
    const profileAtStart = profiles.active;
    const today = E.localTodayIso();
    // On a weekend nothing new can arrive once Friday's close is in.
    const dow = new Date().getDay();
    const lastFriday = dow === 6 ? E.addDays(today, -1) : dow === 0 ? E.addDays(today, -2) : '';
    const fresh = (s) => s.at >= today || (lastFriday && s.pts[s.pts.length - 1][0] >= lastFriday);
    const value = {};
    calc.positions.forEach((p) => { value[p.ticker] = p.marketValue; });
    // A symbol that failed recently waits a few days (no request burnt on every open).
    const backoff = (sym) => Boolean(data.av.fail[sym] && E.daysBetween(data.av.fail[sym], today) < AV_FAIL_BACKOFF_DAYS);
    // Series stored before older trades were imported must be downloaded again once.
    const firstAll = data.transactions.reduce((m, tx) => (tx.date < m ? tx.date : m), today);
    const needFrom = E.addDays(firstAll, -35);

    // Work per symbol: several tickers (AMZ, AMZN, AMZN.DE…) can share one listing = one request.
    const openResolve = [];
    const closedWork = [];
    const bySym = {};
    for (const { tk, open, lastTrade } of avTickers()) {
      if (!open && !data.av.sold) continue;
      const link = data.av.links[tk];
      const s = link ? data.av.series[link.sym] : null;
      const bad = data.av.bad[tk];
      if (!link || !s) {
        // Not found recently: wait a week (or until the user types a symbol) before spending requests again.
        if (!link && bad && E.daysBetween(bad.at, today) < AV_BAD_RETRY_DAYS) continue;
        (open ? openResolve : closedWork).push({ kind: 'resolve', tk, value: value[tk] || 0 });
        continue;
      }
      if (backoff(link.sym)) continue;
      const w = bySym[link.sym] || (bySym[link.sym] = { kind: 'fetch', sym: link.sym, cur: link.cur, value: 0, open: false, closedStale: false, s });
      if (s.from && needFrom < s.from) w.closedStale = true;
      if (open) {
        w.open = true;
        w.value += value[tk] || 0;
      } else if (s.pts[s.pts.length - 1][0] < lastTrade && s.at <= lastTrade) w.closedStale = true;
    }
    // Rotation: anything not refreshed for 2+ days goes first (oldest first), then the biggest
    // positions. With more holdings than daily requests no price gets older than ~2 days.
    const ageDays = (w) => (w.s.at ? E.daysBetween(w.s.at, today) : 9999);
    const openRefresh = Object.values(bySym).filter((w) => w.open && !fresh(w.s))
      .sort((a, b) => Number(ageDays(b) >= 2) - Number(ageDays(a) >= 2) || ageDays(b) - ageDays(a) || b.value - a.value);
    Object.values(bySym).filter((w) => w.closedStale && (!w.open || fresh(w.s))).forEach((w) => closedWork.push(w));
    openResolve.sort((a, b) => b.value - a.value);

    // The benchmark only drives the TWR comparison: every 3 days is enough.
    const bs = data.av.series[data.av.bench];
    const benchDue = !bs || E.daysBetween(bs.at || '2000-01-01', today) >= 3 || (bs.from && needFrom < bs.from);
    const benchTask = benchDue && !backoff(data.av.bench)
      ? [{ kind: 'fetch', sym: data.av.bench, cur: avBenchCur(data.av.bench), bench: true }]
      : [];
    // Daily allowance: today's prices of the biggest positions first, but keep a few requests
    // for loading the history of sold positions until that is complete.
    const left = Math.max(0, AV_DAILY - avQuota().n);
    const reserve = closedWork.length ? Math.min(8, closedWork.length) : 0;
    const firstOpen = Math.max(0, left - openResolve.length - reserve - benchTask.length);
    // The benchmark goes first: one request, and the TWR comparison needs it from day one.
    const tasks = [
      ...benchTask,
      ...openResolve,
      ...openRefresh.slice(0, firstOpen),
      ...closedWork,
      ...openRefresh.slice(firstOpen),
    ];

    if (!tasks.length) {
      if (!(await avApply()) || profiles.active !== profileAtStart) return;
      save();
      refresh();
      if (manual) toast(t('av.upToDate'), 'success');
      return;
    }
    if (avQuota().n >= AV_DAILY) {
      avState.note = t('av.quotaOut', { n: tasks.length });
      renderPrices();
      if (manual) toast(avState.note, 'info');
      return;
    }

    avState.busy = true;
    avState.stop = false;
    avState.external = false;
    avState.done = 0;
    avState.planned = tasks.length;
    avState.note = '';
    renderPrices();
    $('#refreshIcon').classList.add('spin');
    let stopReason = '';
    let changed = 0;
    try {
      for (const task of tasks) {
        if (profiles.active !== profileAtStart) { stopReason = 'stopped'; break; }
        if (avState.stop) { stopReason = 'stopped'; break; }
        let r;
        const already = task.kind === 'fetch' ? data.av.series[task.sym] : null;
        if (already && already.at >= today && !(already.from && needFrom < already.from)) {
          // Fetched earlier in this run (e.g. the benchmark is also a holding).
          avState.done++;
          continue;
        }
        if (task.kind === 'resolve') r = await avResolve(task.tk);
        else {
          const res = await avSeries(task.sym);
          if (!res.error) {
            avStoreSeries(task.sym, task.cur, res);
            r = { ok: true };
          } else {
            r = res;
            if (!AV_HARD_STOP.includes(res.error)) data.av.fail[task.sym] = today;
          }
          if (task.bench && (res.error === 'invalid' || res.error === 'empty')) {
            const alt = AV_BENCH_FALLBACK[task.sym];
            if (alt && data.av.bench === task.sym) {
              // The default world ETF is not available on Xetra: use the same market in USD
              // (converted to EUR with the ECB rate) and try it right away.
              data.av.bench = alt;
              tasks.splice(tasks.indexOf(task) + 1, 0, { kind: 'fetch', sym: alt, cur: avBenchCur(alt), bench: true });
              avState.planned++;
            } else avState.benchBad = task.sym;
          }
        }
        if (profiles.active !== profileAtStart) { stopReason = 'stopped'; break; }
        // A title the run stopped on was not finished, so it still counts as waiting.
        if (AV_HARD_STOP.includes(r.error)) { stopReason = r.error; break; }
        avState.done++;
        if (r.ok) changed++;
        if (avState.external) { stopReason = 'stopped'; break; }
        if (r.ok) {
          if (!(await avApply())) { stopReason = 'stopped'; break; }
          save();
          refresh();
        } else {
          save();
          renderAvProgress();
        }
      }
    } finally {
      avState.busy = false;
      $('#refreshIcon').classList.remove('spin');
    }
    if (profiles.active !== profileAtStart) return;
    if (avState.external) {
      // Another window saved newer data: do not overwrite it with this window's copy.
      avState.note = t('av.otherTab');
      renderAvProgress();
      toast(t('av.otherTab'), 'warning');
      return;
    }
    if (stopReason === 'limit') avSetQuota(AV_DAILY);
    if (!(await avApply())) return;
    save();
    refresh();
    const remaining = Math.max(0, avState.planned - avState.done);
    if (stopReason === 'badkey') toast(t('av.badKey'), 'error');
    else if (stopReason === 'network' || stopReason === 'http') toast(t('av.network'), 'error');
    if (remaining > 0 && stopReason !== 'badkey') avState.note = t('av.continues', { n: remaining });
    if (manual && !['badkey', 'network', 'http'].includes(stopReason)) {
      toast(remaining > 0 ? t('av.partial', { n: changed, r: remaining }) : t('av.done', { n: changed }), remaining > 0 ? 'info' : 'success');
    }
    renderPrices();
  }

  function avStatusOf(tk, open) {
    const l = data.av.links[tk];
    const s = l && data.av.series[l.sym];
    if (s) return { cls: 'ok', text: t('av.stOk', { d: fmtDate(s.pts[s.pts.length - 1][0]) }) };
    if (!open && !data.av.sold) return { cls: '', text: t('av.stOff') };
    if (data.av.bad[tk]) return { cls: 'bad', text: t('av.stBad') };
    return { cls: '', text: t('av.stWait') };
  }

  function renderAvProgress() {
    const el = $('#avProgress');
    if (!el) return;
    const text = avState.busy ? t('av.progress', { d: avState.done, n: avState.planned }) : avState.note;
    el.hidden = !text;
    el.textContent = text || '';
  }

  function renderAv() {
    const keyInput = $('#avKey');
    const has = Boolean(avKey());
    if (document.activeElement !== keyInput) keyInput.value = '';
    keyInput.placeholder = has ? t('av.keySaved') : t('av.keyPh');
    $('#avClear').hidden = !has;
    const benchInput = $('#avBench');
    if (document.activeElement !== benchInput) benchInput.value = data.av.bench;
    $('#avSold').checked = data.av.sold;
    $('#avBenchWarn').hidden = avState.benchBad !== data.av.bench;
    const tks = avTickers();
    const okCount = (list) => list.filter(({ tk }) => data.av.links[tk] && data.av.series[data.av.links[tk].sym]).length;
    const openTks = tks.filter((x) => x.open);
    const st = $('#avStatus');
    st.className = `status-line ${has ? 'on' : ''}`;
    st.textContent = has
      ? t(data.av.sold ? 'av.status' : 'av.statusHeld', { ok: okCount(tks), all: tks.length, open: okCount(openTks), openAll: openTks.length, used: avQuota().n, max: AV_DAILY })
      : t('av.none');
    renderAvProgress();
    // Open positions first: those are the ones whose price matters today.
    const rows = tks.slice().sort((a, b) => Number(b.open) - Number(a.open) || a.tk.localeCompare(b.tk));
    $('#avBody').innerHTML = rows.length
      ? rows.map(({ tk, open }) => {
        const l = data.av.links[tk];
        const manual = data.av.map[tk];
        const sym = (manual && manual.sym) || (l && l.sym) || '';
        const cur = (manual && manual.cur) || (l && l.cur) || ((data.meta[tk] && data.meta[tk].currency) || 'EUR');
        const s = avStatusOf(tk, open);
        const T = esc(tk);
        // Sold and switched off: an edit would drop its downloaded history and never load it again.
        const lock = open || data.av.sold ? '' : ' disabled';
        return `
          <tr>
            <td class="cell-head" data-label="${esc(t('col.ticker'))}"><span class="ticker">${T}</span>${open ? '' : `<span class="sub">${esc(t('av.closed'))}</span>`}</td>
            <td data-label="${esc(t('av.colSymbol'))}"><input class="input input-sm mono upper" type="text" value="${esc(sym)}" placeholder="${esc(t('av.auto'))}" data-change="av-sym"${lock} data-ticker="${T}" aria-label="${esc(`${t('av.colSymbol')} ${tk}`)}" /></td>
            <td data-label="${esc(t('prices.colCurrency'))}"><select class="input input-sm" data-change="av-cur"${lock} data-ticker="${T}" aria-label="${esc(`${t('prices.colCurrency')} ${tk}`)}">${E.AV_CURRENCIES.map((c) => `<option value="${c}"${cur === c ? ' selected' : ''}>${c}</option>`).join('')}</select></td>
            <td data-label="${esc(t('av.colStatus'))}"><span class="av-st ${s.cls}">${esc(s.text)}</span></td>
          </tr>`;
      }).join('')
      : emptyRow(4, 'prices.empty');
  }

  function avSaveKey() {
    const v = $('#avKey').value.trim();
    if (!/^[A-Za-z0-9]{8,40}$/.test(v)) {
      toast(t('av.keyInvalid'), 'warning');
      return;
    }
    safeSet(AV_KEY_STORE, v);
    $('#avKey').value = '';
    renderShell();
    renderPrices();
    toast(t('av.keyOk'), 'success');
    avSync(true);
  }

  function avClearKey() {
    avState.stop = true;
    safeRemove(AV_KEY_STORE);
    renderShell();
    renderPrices();
    toast(t('av.keyRemoved'), 'info');
  }

  function avSetSymbol(tk, field, value) {
    const prev = data.av.map[tk] || {};
    const link = data.av.links[tk] || {};
    const next = { sym: prev.sym || link.sym || '', cur: prev.cur || link.cur || 'EUR' };
    if (field === 'sym') next.sym = E.cleanAvSymbol(value);
    else next.cur = E.AV_CURRENCIES.includes(value) ? value : 'EUR';
    if (!next.sym) delete data.av.map[tk];
    else data.av.map[tk] = next;
    // A changed symbol is looked up again on the next sync.
    delete data.av.links[tk];
    delete data.av.bad[tk];
    save();
    renderPrices();
  }

  // Currency of the benchmark: Xetra/Frankfurt/Paris/Amsterdam in EUR, London in GBX, plain US symbols in USD.
  function avBenchCur(sym) {
    const link = Object.values(data.av.links).find((l) => l.sym === sym);
    if (link) return link.cur;
    if (/\.LON$/.test(sym)) return E.LON_USD_ETFS.includes(sym.replace(/\.LON$/, '')) ? 'USD' : 'GBX';
    if (/\.[A-Z]{2,4}$/.test(sym)) return 'EUR';
    return 'USD';
  }

  function avSetBench(value) {
    const sym = E.cleanAvSymbol(value) || 'VWCE.DEX';
    if (sym === data.av.bench) return;
    data.av.bench = sym;
    avState.benchBad = '';
    save();
    renderPrices();
  }

  // ---------------------------------------------------------------------------
  // Exposure: currency, country, sector (overview)
  // ---------------------------------------------------------------------------

  function autoSectorLabel(ticker) {
    const auto = E.sectorOf(ticker, { [ticker]: { ...(data.meta[ticker] || {}), sector: '' } });
    return t('type.auto', { t: auto ? t(`sec.${auto}`) : t('sec.notSet') });
  }

  function countryName(code) {
    if (code === 'XS') return t('country.XS');
    try {
      const dn = new Intl.DisplayNames([ui.lang === 'sk' ? 'sk' : 'en'], { type: 'region' });
      return `${dn.of(code)} (${code})`;
    } catch (e) {
      return code;
    }
  }

  // ---------------------------------------------------------------------------
  // Per-ticker performance (performance tab, works without price history)
  // ---------------------------------------------------------------------------

  const TICK_ROWS = 12;

  function renderTickers() {
    $$('[data-action="tick-filter"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.f === ui.tickFilter)));
    const all = E.tickerPerformance(view.src.transactions, view.src.dividends, view.calc);
    $('#tickType').value = ui.tickType;
    const rows = all.filter((r) => (ui.tickFilter === 'ALL' || (ui.tickFilter === 'OPEN' ? r.open : !r.open)) && typeMatches(r.ticker, ui.tickType));
    const L = (k) => esc(t(k));
    const cut = !ui.tickAll && rows.length > TICK_ROWS + 3;
    const more = $('#tickMore');
    more.hidden = !cut;
    more.textContent = t('tick.more', { n: rows.length });
    $('#tickBody').innerHTML = rows.length
      ? (cut ? rows.slice(0, TICK_ROWS) : rows).map((r) => `
          <tr>
            <td class="cell-head" data-label="${L('col.ticker')}"><span class="ticker">${esc(r.ticker)}</span>${r.brokers.map(brokerBadge).join('')}<span class="sub">${esc(r.open ? t('tick.isOpen') : t('tick.isClosed', { date: fmtDate(r.lastDate) }))}</span></td>
            <td class="num" data-label="${L('tick.bought')}">${esc(fmtM(r.bought))}</td>
            <td class="num" data-label="${L('tick.realized')}"><span class="${plClass(r.realized)}">${esc(fmtSignedM(r.realized))}</span></td>
            <td class="num" data-label="${L('tick.unrealized')}"><span class="${plClass(r.unrealized)}">${esc(r.open ? fmtSignedM(r.unrealized) : '—')}</span></td>
            <td class="num" data-label="${L('tick.dividends')}">${esc(r.dividends ? fmtM(r.dividends) : '—')}</td>
            <td class="num" data-label="${L('tick.total')}"><span class="${plClass(r.total)} strong">${esc(fmtSignedM(r.total))}</span></td>
            <td class="num" data-label="${L('tick.pct')}"><span class="${plClass(r.total)}">${esc(fmtPct(r.totalPct, true))}</span></td>
          </tr>`).join('')
      : emptyRow(7, 'data.empty');
  }

  // ---------------------------------------------------------------------------
  // Tax return summary (DPFO type B)
  // ---------------------------------------------------------------------------

  function filingYears() {
    const ys = new Set();
    calc.realized.forEach((r) => ys.add(r.year));
    data.dividends.forEach((d) => ys.add(d.date.slice(0, 4)));
    data.income.forEach((x) => ys.add(x.date.slice(0, 4)));
    return Array.from(ys).sort().reverse();
  }

  function currentFiling() {
    const years = overviewYears();
    const prev = String(Number(calc.today.slice(0, 4)) - 1);
    if (!years.includes(ui.filingYear)) ui.filingYear = years.includes(prev) ? prev : (years[0] || calc.today.slice(0, 4));
    return filingFor(ui.filingYear);
  }

  function renderFiling() {
    const sel = $('#filingYear');
    const years = overviewYears();
    const f = currentFiling();
    sel.innerHTML = years.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
    sel.value = ui.filingYear;
    $('#filingTitle').textContent = t('file.title', { y: f.year });
    const s = f.securities;
    const hi = $('#healthRate');
    if (document.activeElement !== hi) hi.value = localNum(s.healthRatePct);
    const healthNote = Number.isFinite(data.settings.healthPct)
      ? t('file.healthManual', { d: localNum(E.healthRatePct(f.year)) })
      : t('file.healthNote');
    const cfdSold = cfdList(calc.realized.filter((r) => r.year === f.year));
    const line = (label, value, cls, note) => `<div class="fl-row ${cls || ''}"><span>${esc(label)}${note ? `<small>${esc(note)}</small>` : ''}</span><strong>${esc(value)}</strong></div>`;
    const divRows = f.dividends.length
      ? `<div class="table-wrap bordered"><table class="rt compact stack"><thead><tr><th>${esc(t('file.country'))}</th><th class="num">${esc(t('col.gross'))}</th><th class="num">${esc(t('col.withheld'))}</th><th class="num">${esc(t('col.net'))}</th><th class="num">${esc(t('col.topup'))}</th></tr></thead><tbody>${
        f.dividends.map((d) => `<tr><td class="cell-head" data-label="${esc(t('file.country'))}">${esc(d.country === '??' ? t('sec.unknown') : countryName(d.country))}<span class="sub">${esc(plural('div.entries', d.count))}</span></td><td class="num" data-label="${esc(t('col.gross'))}">${esc(fmtEur(d.gross))}</td><td class="num" data-label="${esc(t('col.withheld'))}">${esc(fmtEur(d.tax))}</td><td class="num" data-label="${esc(t('col.net'))}">${esc(fmtEur(d.net))}</td><td class="num" data-label="${esc(t('col.topup'))}">${esc(fmtEur(d.topup))}</td></tr>`).join('')
      }</tbody></table></div>`
      : `<p class="muted small">${esc(t('div.empty'))}</p>`;
    const divTot = f.dividends.reduce((a, d) => ({ gross: a.gross + d.gross, tax: a.tax + d.tax, topup: a.topup + d.topup }), { gross: 0, tax: 0, topup: 0 });
    $('#filingBody').innerHTML = `
      <div class="filing">
        <section class="fl-sec">
          <h4>${esc(t('file.secTitle'))}</h4>
          <p class="help">${esc(t('file.secWhere'))}</p>
          ${cfdSold ? `<p class="alert">${esc(t('file.cfd', { list: cfdSold }))}</p>` : ''}
          ${line(t('file.proceeds'), fmtEur(s.proceeds), '', plural('file.count', s.count))}
          ${line(t('file.cost'), fmtEur(s.cost))}
          ${line(t('file.result'), fmtSignedEur(s.result), plClass(s.result))}
          ${line(t('file.exemption'), fmtEur(s.exemptionUsed), '', t('file.exemptionNote'))}
          ${line(t('file.base'), fmtEur(s.base), 'fl-strong')}
          ${line(t('file.tax19'), fmtEur(s.tax), 'fl-strong', E.taxBand19(f.year) ? t('file.band', { v: fmtEur(E.taxBand19(f.year)) }) : t('file.bandUnknown'))}
          ${line(t('file.health', { r: localNum(s.healthRatePct) }), fmtEur(s.health), 'fl-muted', healthNote)}
          ${line(t('file.exemptSales'), `${fmtEur(s.exemptProceeds)} · ${fmtSignedEur(s.exemptResult)}`, 'fl-muted', t('file.exemptSalesNote'))}
        </section>
        <section class="fl-sec">
          <h4>${esc(t('file.divTitle'))}</h4>
          <p class="help">${esc(t('file.divWhere', { r: localNum(data.settings.divTaxRate) }))}</p>
          ${divRows}
          ${line(t('file.divTotal'), `${fmtEur(divTot.gross)} · ${t('col.withheld').toLowerCase()} ${fmtEur(divTot.tax)}`)}
          ${line(t('file.divTopup'), fmtEur(divTot.topup), 'fl-strong')}
        </section>
        <section class="fl-sec">
          <h4>${esc(t('file.intTitle'))}</h4>
          <p class="help">${esc(t('file.intWhere'))}</p>
          ${line(t('file.intGross'), fmtEur(f.interest.gross), '', plural('div.entries', f.interest.count))}
          ${line(t('file.intWithheld'), fmtEur(f.interest.withheld))}
          ${line(t('file.intTax'), fmtEur(f.interest.skTax), 'fl-strong')}
        </section>
        <p class="note">${esc(t('file.disclaimer'))}</p>
      </div>`;
  }

  function exportFilingCsv() {
    const f = currentFiling();
    const s = f.securities;
    const rows = [
      [t('file.secTitle'), t('file.proceeds'), s.proceeds],
      [t('file.secTitle'), t('file.cost'), s.cost],
      [t('file.secTitle'), t('file.result'), s.result],
      [t('file.secTitle'), t('file.exemption'), s.exemptionUsed],
      [t('file.secTitle'), t('file.base'), s.base],
      [t('file.secTitle'), t('file.tax19'), s.tax],
      ...f.dividends.flatMap((d) => [
        [`${t('file.divTitle')} ${d.country}`, t('col.gross'), d.gross],
        [`${t('file.divTitle')} ${d.country}`, t('col.withheld'), d.tax],
        [`${t('file.divTitle')} ${d.country}`, t('col.topup'), d.topup],
      ]),
      [t('file.intTitle'), t('file.intGross'), f.interest.gross],
      [t('file.intTitle'), t('file.intWithheld'), f.interest.withheld],
      [t('file.intTitle'), t('file.intTax'), f.interest.skTax],
    ];
    csvExport(`danovy-podklad-${f.year}.csv`, [t('file.section'), t('file.item'), 'EUR'], rows);
  }

  // ---------------------------------------------------------------------------
  // Sale simulation & tax tips
  // ---------------------------------------------------------------------------

  // Options are broker|ticker, because FIFO runs per broker.
  function simOptions() {
    const groups = {};
    calc.rawLots.forEach((l) => {
      const k = `${l.broker}|${l.ticker}`;
      groups[k] = groups[k] || { key: k, broker: l.broker, ticker: l.ticker, qty: 0 };
      groups[k].qty += l.remaining;
    });
    return Object.values(groups).sort((a, b) => a.ticker.localeCompare(b.ticker) || a.broker.localeCompare(b.broker));
  }

  function simPosition() {
    return simOptions().find((o) => o.key === ui.simPos) || null;
  }

  function ytdTaxable() {
    const y = calc.today.slice(0, 4);
    return calc.realized.filter((r) => r.year === y && !r.taxFree).reduce((s, r) => s + r.pl, 0);
  }

  function renderSimulation() {
    const opts = simOptions();
    const sel = $('#simPos');
    if (!opts.some((o) => o.key === ui.simPos)) ui.simPos = opts.length ? opts[0].key : '';
    sel.innerHTML = opts.map((o) => `<option value="${esc(o.key)}">${esc(`${o.ticker} · ${BROKER_NAMES[o.broker] || o.broker} · ${fmtQty(o.qty)} ${t('sh')}`)}</option>`).join('');
    sel.value = ui.simPos;
    const pos = simPosition();
    const box = $('#simResult');
    if (!pos) {
      box.innerHTML = `<p class="muted small">${esc(t('lots.empty'))}</p>`;
      return;
    }
    const current = (calc.positions.find((p) => p.ticker === pos.ticker) || {}).currentPrice;
    const priceInput = $('#simPrice');
    if (document.activeElement !== priceInput && !ui.simPrice) priceInput.value = localNum(E.round(current || 0, 4));
    const qty = E.parseNum(ui.simQty || $('#simQty').value);
    const price = E.parseNum(ui.simPrice || priceInput.value) || current;
    if (!(qty > 0) || !(price > 0)) {
      box.innerHTML = `<p class="muted small">${esc(t('sim.enter'))}</p>`;
      return;
    }
    const sim = E.simulateSale(calc.rawLots, pos.broker, pos.ticker, qty, price, calc.today, ytdTaxable());
    const healthPct = healthPctFor(calc.today.slice(0, 4));
    const health = sim.healthBase * (healthPct / 100);
    const partsHtml = sim.parts.map((p) => `
      <div class="sim-part">
        <span>${esc(fmtDate(p.date))} · ${esc(fmtQty(p.qty))} ${esc(t('sh'))} · ${esc(t('days', { n: p.daysHeld }))}</span>
        <span class="${plClass(p.pl)} strong">${esc(fmtSignedEur(p.pl))}</span>
        ${p.free ? `<span class="status s-free">${esc(t('status.free'))}</span>` : `<span class="status s-wait">${esc(t('status.from', { date: fmtDate(p.taxFreeFrom) }))}</span>`}
      </div>`).join('');
    box.innerHTML = `
      ${qty > sim.available + 1e-9 ? `<p class="alert">${esc(t('sim.tooMany', { n: fmtQty(sim.available) }))}</p>` : ''}
      <div class="sim-parts">${partsHtml}</div>
      <div class="sim-sum">
        <div><span>${esc(t('sim.proceeds'))}</span><strong>${esc(fmtEur(sim.proceeds))}</strong></div>
        <div><span>${esc(t('sim.exemptPl'))}</span><strong class="${plClass(sim.exemptPl)}">${esc(fmtSignedEur(sim.exemptPl))}</strong></div>
        <div><span>${esc(t('sim.taxablePl'))}</span><strong class="${plClass(sim.taxablePl)}">${esc(fmtSignedEur(sim.taxablePl))}</strong></div>
        <div><span>${esc(t('sim.extraTax'))}</span><strong>${esc(fmtEur(sim.extraTax))}</strong></div>
        <div><span>${esc(t('sim.health', { r: localNum(healthPct) }))}</span><strong class="muted">${esc(fmtEur(health))}</strong></div>
      </div>
      <p class="help">${esc(t('sim.ytd', { v: fmtSignedEur(ytdTaxable()) }))}</p>
      ${sim.waitHint ? `<p class="alert">${esc(t('sim.wait', { date: fmtDate(sim.waitHint.date), v: fmtEur(sim.waitHint.pl) }))}</p>` : ''}`;
  }

  function renderTips() {
    const tips = E.taxTips(calc, calc.today, { waitDays: 60 });
    const items = [];
    tips.wait.slice(0, 6).forEach((w) => items.push(`
      <li class="tip tip-wait"><strong>${esc(t(pluralKey('tips.waitTitle', w.daysLeft), { tk: w.ticker, d: w.daysLeft }))}</strong>
      <span>${esc(t('tips.wait', { qty: fmtQty(w.qty), b: BROKER_NAMES[w.broker] || w.broker, date: fmtDate(w.taxFreeFrom), v: fmtEur(w.pl) }))}</span></li>`));
    if (tips.ytdTaxable > 0) {
      tips.harvest.slice(0, 5).forEach((h) => items.push(`
        <li class="tip tip-harvest"><strong>${esc(t('tips.harvestTitle', { tk: h.ticker, v: fmtEur(-h.pl) }))}</strong>
        <span>${esc(t(h.all ? 'tips.harvestAll' : 'tips.harvestPart', { qty: fmtQty(h.qty), b: BROKER_NAMES[h.broker] || h.broker }))}</span></li>`));
    }
    items.push(`<li class="tip"><strong>${esc(t('tips.headroomTitle', { y: tips.year }))}</strong><span>${esc(
      tips.ytdTaxable <= 0
        ? t('tips.headroomNeg', { v: fmtSignedEur(tips.ytdTaxable) })
        : tips.headroom > 0 ? t('tips.headroom', { v: fmtSignedEur(tips.ytdTaxable), h: fmtEur(tips.headroom) }) : t('tips.over', { v: fmtSignedEur(tips.ytdTaxable) })
    )}</span></li>`);
    $('#tipsBody').innerHTML = `<ul class="tips">${items.join('')}</ul><p class="help">${esc(t('tips.note'))}</p>`;
  }

  // ---------------------------------------------------------------------------
  // Dividend forecast (next 12 months)
  // ---------------------------------------------------------------------------

  function renderForecast() {
    const fc = E.dividendForecast(data.transactions, data.dividends, calc.positions, calc.today);
    $('#fcTotal').textContent = t('fc.total', { v: fmtEur(fc.total) });
    const months = [];
    let [y, m] = calc.today.split('-').map(Number);
    for (let i = 0; i < 12; i++) {
      m += 1;
      if (m > 12) { m = 1; y += 1; }
      months.push(`${y}-${String(m).padStart(2, '0')}`);
    }
    makeChart('chartForecast', {
      type: 'bar',
      data: {
        labels: months.map(fmtMonth),
        datasets: [{
          data: months.map((ym) => E.round(fc.byMonth[ym] || 0, 2)),
          backgroundColor: cssVar('--series-1'),
          hoverBackgroundColor: cssVar('--series-1-hover'),
          borderRadius: 4,
          borderSkipped: 'start',
          maxBarThickness: 22,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        plugins: { legend: { display: false }, tooltip: { ...tooltipBase(), callbacks: { label: (c) => ` ${fmtEur(c.parsed.y)}` } } },
        scales: {
          x: { grid: { display: false }, border: { color: cssVar('--axis') }, ticks: { maxRotation: 0, autoSkipPadding: 8 } },
          y: { beginAtZero: true, grid: { color: cssVar('--grid') }, border: { display: false }, ticks: { callback: (v) => fmtEur0(v), maxTicksLimit: 5 } },
        },
      },
    });
    const next = fc.payments.filter((p) => p.date > calc.today).slice(0, 12);
    $('#fcList').innerHTML = next.length
      ? next.map((p) => `<li><span class="ticker">${esc(p.ticker)}</span><span class="muted">${esc(fmtDate(p.date))}</span><strong>${esc(fmtEur(p.net))}</strong></li>`).join('')
      : `<li class="up-empty">${esc(t('fc.empty'))}</li>`;
  }

  // ---------------------------------------------------------------------------
  // Tab: Lots
  // ---------------------------------------------------------------------------

  function renderLots() {
    const search = ui.lotsSearch.trim().toUpperCase();
    const rows = calc.openLots.filter((l) =>
      (!search || l.ticker.includes(search)) && (ui.lotsBroker === 'ALL' || l.broker === ui.lotsBroker) && typeMatches(l.ticker, ui.lotsType));
    renderLotStats(rows);
    const L = (k) => esc(t(k));
    $('#lotsBody').innerHTML = rows.length
      ? rows
        .map((l) => {
          const progress = Math.min(100, Math.round((l.daysHeld / 366) * 100));
          return `
            <tr>
              <td class="cell-head" data-label="${L('col.bought')}"><span class="ticker mobile-only">${esc(l.ticker)}</span><span class="date-tag">${esc(fmtDate(l.date))}</span></td>
              <td data-label="${L('col.broker')}">${brokerBadge(l.broker)}</td>
              <td class="hide-mobile" data-label="${L('col.ticker')}"><span class="ticker">${esc(l.ticker)}</span></td>
              <td class="num" data-label="${L('col.qty')}">${esc(fmtQty(l.remaining))}</td>
              <td class="num" data-label="${L('col.costShare')}">${esc(fmtEur(l.priceEur))}</td>
              <td class="num strong" data-label="${L('col.value')}">${esc(fmtEur(l.marketValue))}</td>
              ${plCell(t('col.pl'), l.unrealized, l.unrealizedPct)}
              <td data-label="${L('col.held')}">
                <div class="held">
                  <span>${esc(t('days', { n: l.daysHeld }))}</span>
                  <div class="progress ${l.isFree ? 'done' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><span style="width:${progress}%"></span></div>
                </div>
              </td>
              <td class="num" data-label="${L('col.status')}">${l.isFree ? statusFree(l.taxFreeFrom) : statusWaiting(l.daysLeft, l.taxFreeFrom)}</td>
            </tr>`;
        })
        .join('')
      : emptyRow(9, 'lots.empty');
  }

  // Lots tab summary: what is already exempt, what still waits, and what selling the waiting
  // lots today would cost (on top of this year's taxable result so far).
  function renderLotStats(rows) {
    const free = rows.filter((l) => l.isFree);
    const wait = rows.filter((l) => !l.isFree);
    const v = (list, f) => sum(list, f);
    const year = calc.today.slice(0, 4);
    const ytd = ytdTaxable();
    const waitPl = v(wait, (l) => l.unrealized);
    const before = E.securitiesTax(ytd);
    const after = E.securitiesTax(ytd + waitPl);
    const healthPct = healthPctFor(year);
    // Selling the waiting lots at a net loss lowers this year's tax; the card shows only extra cost.
    const extra = Math.max(0, (after.tax - before.tax) + (after.base - before.base) * (healthPct / 100));
    const next = wait.slice().sort((a, b) => a.daysLeft - b.daysLeft)[0];
    const card = (label, value, sub, cls, valueCls) => `
      <article class="stat ${cls || ''}">
        <span class="kpi-label">${esc(label)}</span>
        <strong class="${valueCls || ''}">${esc(value)}</strong>
        <span class="kpi-sub">${esc(sub)}</span>
      </article>`;
    $('#lotStats').innerHTML = [
      card(`${t('lotsum.free')} · ${plural('n.lot', free.length)}`, fmtEur(v(free, (l) => l.marketValue)), t('lotsum.flow', { v: fmtEur(v(free, (l) => l.marketValue)), p: fmtSignedEur(v(free, (l) => l.unrealized)) }), 'accent-good'),
      card(`${t('lotsum.wait')} · ${plural('n.lot', wait.length)}`, fmtEur(v(wait, (l) => l.marketValue)), t('lotsum.flow', { v: fmtEur(v(wait, (l) => l.marketValue)), p: fmtSignedEur(waitPl) }), 'accent-warn'),
      card(t('lotsum.taxNow'), fmtEur(extra), t('lotsum.taxNowSub', { r: localNum(19), h: localNum(healthPct) })),
      next
        ? card(t('lotsum.next'), fmtDate(next.taxFreeFrom), t('lotsum.nextSub', { tk: next.ticker, v: fmtSignedEur(next.unrealized) }))
        : card(t('lotsum.next'), '–', t('lotsum.none')),
    ].join('');
  }

  // ---------------------------------------------------------------------------
  // Tab: Sales & tax
  // ---------------------------------------------------------------------------

  // Every year with a sale, dividend or interest, plus the running year.
  function overviewYears() {
    const ys = new Set(filingYears());
    ys.add(calc.today.slice(0, 4));
    return Array.from(ys).sort().reverse();
  }

  function filingFor(year) {
    return E.taxFiling(calc, data.dividends, data.income, year, { divRatePct: data.settings.divTaxRate, healthRatePct: data.settings.healthPct, meta: data.meta });
  }

  function renderYears() {
    const running = calc.today.slice(0, 4);
    $('#yearsBody').innerHTML = overviewYears().map((y) => {
      const f = filingFor(y);
      const s = f.securities;
      const other = sum(f.dividends, (d) => d.topup) + f.interest.skTax;
      const pay = s.tax + s.health + other;
      const active = y === ui.filingYear;
      return `
        <tr class="year-row${active ? ' active' : ''}" data-action="pick-year" data-year="${esc(y)}" tabindex="0" aria-current="${active}">
          <td class="cell-head" data-label="${esc(t('years.year'))}"><strong>${esc(y)}</strong>${y === running ? `<span class="sub">${esc(t('years.running'))}</span>` : ''}</td>
          ${plCell(t('years.taxable'), s.result)}
          ${plCell(t('years.exempt'), s.exemptResult)}
          <td class="num" data-label="${esc(t('years.base'))}">${esc(fmtEur(s.base))}</td>
          <td class="num" data-label="${esc(t('years.tax'))}">${esc(fmtEur(s.tax))}</td>
          <td class="num" data-label="${esc(t('years.health'))}">${esc(fmtEur(s.health))}<span class="sub">${esc(localNum(s.healthRatePct))} %</span></td>
          <td class="num" data-label="${esc(t('years.other'))}">${esc(fmtEur(other))}</td>
          <td class="num strong" data-label="${esc(t('years.pay'))}">${esc(fmtEur(pay))}</td>
        </tr>`;
    }).join('');
  }

  // Sales grouped per broker + ticker + day; each group lists the lots FIFO matched.
  function saleGroups(rows) {
    const map = new Map();
    for (const r of rows) {
      const k = `${r.broker}|${r.ticker}|${r.sellDate}`;
      if (!map.has(k)) map.set(k, { key: k, broker: r.broker, ticker: r.ticker, sellDate: r.sellDate, parts: [] });
      map.get(k).parts.push(r);
    }
    return Array.from(map.values()).map((g) => {
      g.parts.sort((a, b) => a.buyDate.localeCompare(b.buyDate));
      g.qty = sum(g.parts, (p) => p.qty);
      g.cost = sum(g.parts, (p) => p.buyValue);
      g.proceeds = sum(g.parts, (p) => p.sellValue);
      g.pl = g.proceeds - g.cost;
      const free = g.parts.filter((p) => p.taxFree).length;
      g.status = free === g.parts.length ? 'free' : free === 0 ? 'tax' : 'mixed';
      g.firstBuy = g.parts[0].buyDate;
      g.lastBuy = g.parts[g.parts.length - 1].buyDate;
      g.minDays = Math.min(...g.parts.map((p) => p.daysHeld));
      g.maxDays = Math.max(...g.parts.map((p) => p.daysHeld));
      return g;
    }).sort((a, b) => b.sellDate.localeCompare(a.sellDate) || a.ticker.localeCompare(b.ticker));
  }

  function saleStatus(status) {
    if (status === 'free') return `<span class="status s-free">${esc(t('status.free'))}</span>`;
    if (status === 'tax') return `<span class="status s-tax">${esc(t('status.taxable'))}</span>`;
    return `<span class="status s-wait">${esc(t('sales.mixed'))}</span>`;
  }

  function saleDetailRow(g) {
    const L = (k) => esc(t(k));
    const rows = g.parts.map((p) => `
      <div class="lot sale-lot">
        <div class="lot-date"><strong>${esc(fmtDate(p.buyDate))}</strong></div>
        <div class="lot-cell" data-label="${L('col.qty')}">${esc(fmtQty(p.qty))} ${esc(t('sh'))}</div>
        <div class="lot-cell" data-label="${L('sales.buyPrice')}">${esc(fmtEur(p.buyPriceEur))}</div>
        <div class="lot-cell" data-label="${L('sales.sellPrice')}">${esc(fmtEur(p.sellPriceEur))}</div>
        <div class="lot-cell" data-label="${L('col.cost')}">${esc(fmtEur(p.buyValue))}</div>
        <div class="lot-cell" data-label="${L('col.proceeds')}">${esc(fmtEur(p.sellValue))}</div>
        <div class="lot-cell" data-label="${L('col.pl')}"><span class="${plClass(p.pl)} strong">${esc(fmtSignedEur(p.pl))}</span></div>
        <div class="lot-cell" data-label="${L('col.held')}">${esc(t('days', { n: p.daysHeld }))}</div>
        <div class="lot-cell lot-status">${p.taxFree ? `<span class="status s-free">${esc(t('status.free'))}</span>` : `<span class="status s-tax">${esc(t('status.taxable'))}</span>`}<span class="sub">${esc(t('status.from', { date: fmtDate(p.taxFreeFrom) }))}</span></div>
      </div>`).join('');
    return `<tr class="lot-detail"><td colspan="10"><div class="lots-grid sales-grid"><div class="lot sale-lot lot-head" aria-hidden="true">
      <div>${L('col.bought')}</div><div>${L('col.qty')}</div><div>${L('sales.buyPrice')}</div><div>${L('sales.sellPrice')}</div><div>${L('col.cost')}</div><div>${L('col.proceeds')}</div><div>${L('col.pl')}</div><div>${L('col.held')}</div><div>${L('col.status')}</div>
      </div>${rows}</div></td></tr>`;
  }

  function renderTax() {
    const years = Array.from(new Set(calc.realized.map((r) => r.year))).sort().reverse();
    ui.taxYear = fillYearSelect($('#taxYear'), years, ui.taxYear, 'tax.allYears');
    const rep = E.taxReport(calc.realized, ui.taxYear);

    const warn = $('#unmatchedWarn');
    if (calc.unmatchedSells.length) {
      const list = calc.unmatchedSells
        .slice(0, 6)
        .map((u) => `${u.ticker} (${u.broker}, ${fmtQty(u.qty)} ${t('sh')}, ${fmtDate(u.date)})`)
        .join(', ');
      warn.textContent = t('tax.unmatched', { n: calc.unmatchedSells.length, list });
      warn.hidden = false;
    } else {
      warn.hidden = true;
    }
    const cfdWarn = $('#cfdWarn');
    const cfdAll = cfdList(data.transactions);
    cfdWarn.textContent = cfdAll ? t('tax.cfd', { list: cfdAll }) : '';
    cfdWarn.hidden = !cfdAll;

    const stat = (label, value, sub, cls) => `
      <article class="stat ${cls || ''}">
        <span class="kpi-label">${esc(label)}</span>
        <strong class="${plClass(value)}">${esc(fmtSignedEur(value))}</strong>
        <span class="kpi-sub">${esc(sub)}</span>
      </article>`;
    $('#taxStats').innerHTML = [
      stat(t('tax.exempt'), rep.exempt.pl, t('tax.flow', { p: fmtEur(rep.exempt.proceeds), c: fmtEur(rep.exempt.cost) }), 'accent-good'),
      stat(t('tax.taxable'), rep.taxable.pl, t('tax.flow', { p: fmtEur(rep.taxable.proceeds), c: fmtEur(rep.taxable.cost) }), 'accent-warn'),
      stat(t('tax.base'), rep.taxableBase, t('tax.baseSub')),
      stat(t('tax.total'), rep.totalPL, plural('tax.totalSub', rep.rows.length)),
    ].join('');

    const L = (k) => esc(t(k));
    const groups = saleGroups(rep.rows);
    $('#salesCount').textContent = `${plural('n.sale', groups.length)} · ${plural('n.lot', rep.rows.length)}`;
    const allOpen = groups.length > 0 && groups.every((g) => ui.saleOpen.has(g.key));
    $('#salesExpandAll').textContent = t(allOpen ? 'pos.collapseAll' : 'pos.expandAll');
    $('#salesExpandAll').hidden = !groups.length;
    const chev = '<span class="chev" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg></span>';
    $('#taxBody').innerHTML = groups.length
      ? groups
        .map((g) => {
          const open = ui.saleOpen.has(g.key);
          const cfd = g.broker === 'XTB' && isCfd(g.ticker) ? cfdBadge() : '';
          const bought = g.firstBuy === g.lastBuy ? fmtDate(g.firstBuy) : `${fmtDate(g.firstBuy)} – ${fmtDate(g.lastBuy)}`;
          const held = g.minDays === g.maxDays ? t('days', { n: g.minDays }) : `${g.minDays}–${t('days', { n: g.maxDays })}`;
          return `
          <tr class="pos-row${open ? ' open' : ''}" data-action="toggle-sale" data-key="${esc(g.key)}" aria-expanded="${open}" tabindex="0">
            <td class="cell-head" data-label="${L('col.sold')}">${chev}<span class="ticker mobile-only">${esc(g.ticker)}</span>${cfd ? `<span class="mobile-only">${cfd}</span>` : ''}<span class="date-tag">${esc(fmtDate(g.sellDate))}</span></td>
            <td data-label="${L('col.bought')}">${esc(bought)}${g.parts.length > 1 ? `<span class="sub">${esc(plural('n.lot', g.parts.length))}</span>` : ''}</td>
            <td data-label="${L('col.broker')}">${brokerBadge(g.broker)}</td>
            <td class="hide-mobile" data-label="${L('col.ticker')}"><span class="ticker">${esc(g.ticker)}</span>${cfd}</td>
            <td class="num" data-label="${L('col.qty')}">${esc(fmtQty(g.qty))}</td>
            <td class="num" data-label="${L('col.cost')}">${esc(fmtEur(g.cost))}</td>
            <td class="num" data-label="${L('col.proceeds')}">${esc(fmtEur(g.proceeds))}</td>
            ${plCell(t('col.pl'), g.pl)}
            <td class="num" data-label="${L('col.held')}">${esc(held)}</td>
            <td class="num" data-label="${L('col.status')}">${saleStatus(g.status)}</td>
          </tr>${open ? saleDetailRow(g) : ''}`;
        })
        .join('')
      : emptyRow(10, 'tax.empty');
    renderFiling();
    renderYears();
    renderSimulation();
    renderTips();
  }

  // ---------------------------------------------------------------------------
  // Tab: Dividends
  // ---------------------------------------------------------------------------

  function renderDividends() {
    const years = Array.from(new Set(data.dividends.map((d) => d.date.slice(0, 4)))).sort().reverse();
    ui.divYear = fillYearSelect($('#divYear'), years, ui.divYear, 'tax.allYears');
    const rateInput = $('#divRate');
    if (document.activeElement !== rateInput) rateInput.value = localNum(data.settings.divTaxRate);
    const rep = E.dividendReport(data.dividends, ui.divYear, data.settings.divTaxRate);

    const stat = (label, value, sub, cls) => `
      <article class="stat ${cls || ''}">
        <span class="kpi-label">${esc(label)}</span>
        <strong>${esc(fmtEur(value))}</strong>
        <span class="kpi-sub">${esc(sub)}</span>
      </article>`;
    $('#divStats').innerHTML = [
      stat(t('div.gross'), rep.sum.gross, plural('div.entries', rep.rows.length)),
      stat(t('div.withheld'), rep.sum.tax, t('div.avgRate', { pct: fmtPct(rep.avgRatePct) })),
      stat(t('div.net'), rep.sum.net, t('div.netSub'), 'accent-good'),
      stat(t('div.topup'), rep.sum.topup, t('div.topupSub'), 'accent-warn'),
      (() => {
        const inc = data.income.filter((x) => ui.divYear === 'ALL' || x.date.startsWith(ui.divYear));
        return stat(t('inc.title'), sum(inc, (x) => x.netEur), plural('inc.sub', inc.length, { tax: fmtEur(sum(inc, (x) => x.taxEur)) }));
      })(),
    ].join('');

    // Monthly bars with every month present, so gaps read as gaps.
    const months = Object.keys(rep.byMonth).sort();
    const axis = [];
    if (months.length) {
      let [y, m] = months[0].split('-').map(Number);
      const last = months[months.length - 1];
      for (let guard = 0; guard < 600; guard++) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        axis.push(ym);
        if (ym >= last) break;
        m += 1;
        if (m > 12) { m = 1; y += 1; }
      }
    }
    makeChart('chartDivMonthly', {
      type: 'bar',
      data: {
        labels: axis.length ? axis.map(fmtMonth) : [t('noData')],
        datasets: [{
          data: axis.length ? axis.map((ym) => E.round(rep.byMonth[ym] || 0, 2)) : [0],
          backgroundColor: cssVar('--series-1'),
          hoverBackgroundColor: cssVar('--series-1-hover'),
          borderRadius: 4,
          borderSkipped: 'start',
          maxBarThickness: 22,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltipBase(), callbacks: { label: (c) => ` ${fmtEur(c.parsed.y)}` } },
        },
        scales: {
          x: { grid: { display: false }, border: { color: cssVar('--axis') }, ticks: { maxRotation: 0, autoSkipPadding: 10 } },
          y: { beginAtZero: true, grid: { color: cssVar('--grid') }, border: { display: false }, ticks: { callback: (v) => fmtEur0(v), maxTicksLimit: 5 } },
        },
      },
    });

    const tickers = Object.entries(rep.byTicker).sort((a, b) => b[1] - a[1]);
    const topT = tickers.slice(0, 8);
    if (tickers.length > 8) topT.push([t('ov.other'), sum(tickers.slice(8), (x) => x[1])]);
    horizontalBars(
      'chartDivTicker',
      topT.length ? topT.map((x) => x[0]) : [t('noData')],
      topT.length ? topT.map((x) => E.round(x[1], 2)) : [0],
      (c) => ` ${fmtEur(c.parsed.x)}`,
      (v) => fmtEur0(v)
    );

    const L = (k) => esc(t(k));
    $('#divBody').innerHTML = rep.rows.length
      ? rep.rows
        .map((d) => `
          <tr>
            <td class="cell-head" data-label="${L('col.date')}"><span class="ticker mobile-only">${esc(d.ticker)}</span><span class="date-tag">${esc(fmtDate(d.date))}</span></td>
            <td data-label="${L('col.broker')}">${brokerBadge(d.broker)}</td>
            <td class="hide-mobile" data-label="${L('col.ticker')}"><span class="ticker">${esc(d.ticker)}</span></td>
            <td class="num" data-label="${L('col.gross')}">${esc(fmtEur(d.gross))}</td>
            <td class="num" data-label="${L('col.withheld')}">${esc(fmtEur(d.tax))}</td>
            <td class="num" data-label="${L('col.rate')}">${esc(fmtPct(d.ratePct))}</td>
            <td class="num strong" data-label="${L('col.net')}">${esc(fmtEur(d.net))}</td>
            <td class="num" data-label="${L('col.topup')}">${esc(fmtEur(d.topup))}</td>
            <td class="num" data-label="${L('col.action')}"><button type="button" class="btn btn-ghost btn-xs" data-action="delete-div" data-id="${esc(d.id)}">${esc(t('data.delete'))}</button></td>
          </tr>`)
        .join('')
      : emptyRow(9, 'div.empty');

    renderForecast();
    updateDivPreview();
  }

  function updateDivTaxModeUi() {
    $$('[data-action="div-mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === ui.divTaxMode)));
    $('#divTaxLabel').textContent = t(ui.divTaxMode === 'PCT' ? 'div.taxPct' : 'div.taxEur');
    updateDivPreview();
  }

  function divFormValues() {
    const gross = E.parseNum($('#divGross').value);
    const rawTax = E.parseNum($('#divTax').value) || 0;
    const tax = ui.divTaxMode === 'PCT' ? (gross || 0) * (rawTax / 100) : rawTax;
    const safeTax = Math.max(0, Math.min(gross || 0, tax));
    return { gross, tax: safeTax, net: Math.max(0, (gross || 0) - safeTax) };
  }

  function updateDivPreview() {
    $('#divSubmit').textContent = t('div.submit', { net: fmtEur(divFormValues().net) });
  }

  // ---------------------------------------------------------------------------
  // Tab: Import & trades
  // ---------------------------------------------------------------------------

  function renderData() {
    renderRemoved();
    if (mode === 'full') {
      renderProfiles();
      renderInstallCard();
    }
    const search = ui.txSearch.trim().toUpperCase();
    const rows = data.transactions
      .filter((tx) => !search || tx.ticker.includes(search) || tx.broker.toUpperCase().includes(search))
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
    $('#txCount').textContent = plural('data.txCount', data.transactions.length);
    const L = (k) => esc(t(k));
    // USD amount with the ECB rate, broker fee: under the amount on a computer, on their own line on a phone
    const fxLine = (tx) => (tx.ccy ? `${tx.amountCcy} ${tx.ccy} · ECB ${formatter('qty').format(tx.fxRate)}` : '');
    const feeLine = (tx) => (tx.feeEur ? t('fee', { v: fmtEur(tx.feeEur) }) : '');
    const shown = rows.slice(0, 500);
    $('#txBody').innerHTML = shown.length
      ? shown
        .map((tx) => `
          <tr${tx.type === 'SPLIT' ? ' class="is-split"' : ''}>
            <td class="cell-head" data-label="${L('col.date')}"><span class="ticker mobile-only">${esc(tx.ticker)}</span><span class="date-tag">${esc(fmtDate(tx.date))}</span></td>
            <td data-label="${L('col.broker')}">${brokerBadge(tx.broker)}</td>
            <td data-label="${L('col.type')}">${tx.type === 'SPLIT'
              ? `<span class="type">${esc(t('split', { r: formatter('qty').format(tx.ratio) }))}</span>`
              : `<span class="type ${tx.type === 'BUY' ? 't-buy' : 't-sell'}">${esc(t(tx.type === 'BUY' ? 'buy' : 'sell'))}</span>`}</td>
            <td class="hide-mobile" data-label="${L('col.ticker')}"><span class="ticker">${esc(tx.ticker)}</span></td>
            <td class="num" data-label="${L('col.qty')}">${esc(fmtQty(tx.qty))}</td>
            <td class="num" data-label="${L('col.priceShare')}">${tx.type === 'SPLIT' ? '—' : esc(fmtEur(tx.priceEur))}</td>
            <td class="num strong" data-label="${L('col.amount')}">${tx.type === 'SPLIT' ? '—' : esc(fmtEur(tx.qty * tx.priceEur))}${fxLine(tx) ? `<span class="sub hide-mobile" title="${esc(t('fx.title'))}">${esc(fxLine(tx))}</span>` : ''}${feeLine(tx) ? `<span class="sub hide-mobile">${esc(feeLine(tx))}</span>` : ''}</td>
            <td class="num" data-label="${L('col.action')}"><button type="button" class="btn btn-ghost btn-xs" data-action="delete-tx" data-id="${esc(tx.id)}">${esc(t('data.delete'))}</button></td>
            ${fxLine(tx) || feeLine(tx) ? `<td class="mobile-only tx-extra">${esc([fxLine(tx), feeLine(tx)].filter(Boolean).join(' · '))}</td>` : ''}
          </tr>`)
        .join('')
      : emptyRow(8, 'data.empty');
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (mode !== 'full' || isReadonly()) {
      toast(t(mode !== 'full' ? 'imp.demoOnly' : 'imp.readonly'), 'warning');
      return;
    }
    if (data.demo) {
      data = { ...emptyData(), ...keptSettings() };
    }
    const results = [];
    const profileAtStart = profiles.active;
    for (const file of files) {
      if (profiles.active !== profileAtStart) break; // user switched portfolio meanwhile
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      try {
        // XTB file names carry the account number (e.g. EUR_12345678_2006-01-01_...).
        // XTB file names: <CURRENCY>_<account>_<from>_<to>.xlsx, e.g. EUR_12345678_2006-01-01_2026-12-01.xlsx
        const accountMatch = file.name.match(/(\d{6,})/);
        const curMatch = file.name.match(/^([A-Z]{3})_\d/);
        const rangeMatch = file.name.match(/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})/);
        const xtbOpts = {
          account: accountMatch ? accountMatch[1] : 'XTB',
          currency: curMatch ? curMatch[1] : 'EUR',
          dateTo: rangeMatch ? rangeMatch[2] : '',
          eurPer,
        };
        if (xtbOpts.currency !== 'EUR') {
          await loadEcb(xtbOpts.currency, rangeMatch && rangeMatch[1] > '2010-01-01' ? rangeMatch[1] : '2010-01-01', E.localTodayIso());
        }
        if (ext === 'csv') {
          const [Papa, text] = await Promise.all([loadLib('papa'), file.text()]);
          const clean = text.replace(/^﻿/, '');
          const parsed = Papa.parse(clean, { header: true, skipEmptyLines: true });
          const rows = parsed.data || [];
          const fields = (parsed.meta && parsed.meta.fields) || [];
          await prepareFx(rows, fields);
          let res = E.parseT212(rows, fields, { eurPer });
          if (!res) {
            const XLSX = await loadLib('xlsx');
            // raw: keep CSV text as text, so dates are parsed by the engine (as UTC), not by SheetJS.
            res = E.parseXtbWorkbook(XLSX.read(clean, { type: 'string', raw: true }), XLSX, xtbOpts);
          }
          results.push(commitImport(res, file.name));
        } else if (ext === 'xlsx' || ext === 'xls') {
          const XLSX = await loadLib('xlsx');
          const buf = await file.arrayBuffer();
          // No cellDates: SheetJS would build Dates in local time and shift early-morning times a day back.
          // Excel serial numbers are converted as UTC in the engine instead.
          const wb = XLSX.read(new Uint8Array(buf), { type: 'array' });
          results.push(commitImport(E.parseXtbWorkbook(wb, XLSX, xtbOpts), file.name));
        } else {
          results.push({ fileName: file.name, error: t('imp.unsupported', { file: file.name }) });
        }
      } catch (err) {
        console.error(err);
        results.push({ fileName: file.name, error: t('imp.error', { file: file.name, msg: err.message }) });
      }
    }
    if (profiles.active !== profileAtStart) return;
    save();
    refresh();
    renderImportResults(results);
    const added = results.filter((r) => r.added);
    const tx = sum(added, (r) => r.added.tx);
    const div = sum(added, (r) => r.added.div);
    const failed = results.find((r) => r.error || r.unknown);
    if (tx || div) toast(t('imp.toast', { tx, div }), 'success');
    else if (failed) toast(failed.error || t('imp.unknown', { file: failed.fileName }), 'error');
    else toast(t('imp.toastNone'), 'info');
  }

  // ---- ECB reference rates (official daily EUR rates; used for USD-wallet trades) ----
  const fxRates = {}; // currency -> { dates: [...], eurPer: [...] }

  async function loadEcb(currency, fromIso, toIso, force = false) {
    const have = fxRates[currency];
    // Covered when an earlier request asked for this range (today's rate may simply not exist yet).
    if (!force && have && have.dates.length && have.from <= fromIso && have.to >= toIso) return;
    const Papa = await loadLib('papa');
    const start = E.addDays(fromIso, -14);
    const url = `https://data-api.ecb.europa.eu/service/data/EXR/D.${encodeURIComponent(currency)}.EUR.SP00.A?startPeriod=${start}&endPeriod=${toIso}&format=csvdata&detail=dataonly`;
    // The ECB service can take 10-40 s; a request that hangs is given up after 60 s.
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 60000) : 0;
    let text;
    try {
      let res;
      try {
        res = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
      } catch (e) {
        // Offline or the ECB service did not answer: say so instead of a bare "Failed to fetch".
        throw new Error(t('fx.error', { cur: currency, msg: t('fx.offline') }));
      }
      if (!res.ok) throw new Error(t('fx.error', { cur: currency, msg: `HTTP ${res.status}` }));
      try {
        text = await res.text();
      } catch (e) {
        throw new Error(t('fx.error', { cur: currency, msg: t('fx.offline') }));
      }
    } finally {
      clearTimeout(timer);
    }
    const parsed = Papa.parse(text, { header: true, skipEmptyLines: true });
    const pts = (parsed.data || [])
      .map((r) => ({ d: String(r.TIME_PERIOD || ''), v: Number(r.OBS_VALUE) }))
      .filter((p) => isIsoDate(p.d) && p.v > 0)
      .sort((a, b) => a.d.localeCompare(b.d));
    // ECB quotes units of the currency per 1 EUR; we need EUR per unit.
    fxRates[currency] = { dates: pts.map((p) => p.d), eurPer: pts.map((p) => 1 / p.v), from: fromIso, to: toIso };
  }

  // EUR value of 1 unit of `currency` on `date`: that day's ECB rate, or the last one before it
  // (weekends and holidays), at most 10 days back.
  function eurPer(currency, date) {
    const fx = fxRates[currency];
    if (!fx || !fx.dates.length) return NaN;
    let lo = 0;
    let hi = fx.dates.length - 1;
    if (fx.dates[0] > date) return NaN;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (fx.dates[mid] <= date) lo = mid;
      else hi = mid - 1;
    }
    return E.daysBetween(fx.dates[lo], date) <= 10 ? fx.eurPer[lo] : NaN;
  }

  // Looks at a CSV for non-EUR amounts and loads the ECB rates they need.
  async function prepareFx(rows, fields) {
    const curCols = fields.filter((f) => /^currency \((total|withholding tax)\)$/i.test(String(f).trim()));
    const timeCol = fields.find((f) => /^time( \(utc\))?$/i.test(String(f).trim()));
    const actionCol = fields.find((f) => /^action$/i.test(String(f).trim()));
    if (!curCols.length || !timeCol) return;
    const need = {};
    for (const r of rows) {
      // Only rows the parser actually books (trades, dividends, interest) need a rate.
      if (actionCol && !/buy|sell|dividend|interest/i.test(String(r[actionCol] || ''))) continue;
      for (const col of curCols) {
        const cur = String(r[col] || '').trim().toUpperCase();
        if (!cur || cur === 'EUR' || !/^[A-Z]{3}$/.test(cur)) continue;
        const dt = E.parseDateTime(r[timeCol]);
        if (!dt) continue;
        const n = need[cur] || (need[cur] = { from: dt.date, to: dt.date });
        if (dt.date < n.from) n.from = dt.date;
        if (dt.date > n.to) n.to = dt.date;
      }
    }
    for (const [cur, range] of Object.entries(need)) {
      await loadEcb(cur, range.from, range.to);
    }
  }

  function commitImport(res, fileName) {
    if (!res || !res.recognized || (!res.txs.length && !res.divs.length && !(res.income || []).length && !Object.keys(res.prices).length)) {
      return { fileName, unknown: true };
    }
    const today = E.localTodayIso();
    // Positions removed by hand stay removed when the same export is imported again.
    const isRemoved = (tk) => Boolean(data.removed[E.cleanTicker(tk)]);
    const skippedTxs = res.txs.filter((tx) => isRemoved(tx.ticker));
    const skippedDivs = res.divs.filter((d) => isRemoved(d.ticker));
    res.txs = res.txs.filter((tx) => !isRemoved(tx.ticker));
    res.divs = res.divs.filter((d) => !isRemoved(d.ticker));
    let replaced = 0;
    let staleSnapshot = false;
    if (res.broker === 'XTB') {
      const acct = res.account;
      const hasClosedRows = data.transactions.some((tx) => tx.src === 'xtb-closed' && (tx.account || 'XTB') === acct);
      if (res.stats.mode === 'xtbCash' && hasClosedRows) {
        // A Cash Operations-only file must not add trades next to a full export's positions.
        res.txs = res.txs.filter((tx) => tx.src !== 'xtb-cash');
      }
      if (res.stats.mode === 'xtbFull') {
        // An older export must not replace the open lots of a newer one.
        const known = data.xtbSnapshots[acct] || '';
        staleSnapshot = Boolean(res.replaceOpenSnapshot && known && res.dateTo && res.dateTo < known);
        if (staleSnapshot) res.txs = res.txs.filter((tx) => tx.src !== 'xtb-open');
        const before = data.transactions.length;
        data.transactions = data.transactions.filter((tx) => !(
          tx.broker === 'XTB' && (tx.account || 'XTB') === acct && (
            (res.replaceOpenSnapshot && !staleSnapshot && tx.src === 'xtb-open')
            || tx.src === 'xtb-cash'
            || (!tx.src && E.isLegacyXtbKey(tx.dedupKey))
          )
        ) && !(tx.broker === 'XTB' && !tx.src && E.isLegacyXtbKey(tx.dedupKey)));
        replaced = before - data.transactions.length;
        if (res.replaceOpenSnapshot && !staleSnapshot) {
          data.xtbSnapshots[acct] = res.dateTo || today;
          // Removed positions keep the newest snapshot too, so a restore is up to date.
          Object.values(data.removed).forEach((r) => {
            r.txs = r.txs.filter((tx) => !(tx.broker === 'XTB' && (tx.account || 'XTB') === acct && tx.src === 'xtb-open'));
          });
        }
      }
    }
    // Rows of removed positions are kept with them (restoring brings back everything).
    skippedTxs.filter((tx) => !(staleSnapshot && tx.src === 'xtb-open')).forEach((tx) => {
      const r = data.removed[E.cleanTicker(tx.ticker)];
      if (!tx.dedupKey || !r.txs.some((x) => x.dedupKey === tx.dedupKey)) r.txs.push({ ...tx, id: uid('tx') });
    });
    skippedDivs.forEach((d) => {
      const r = data.removed[E.cleanTicker(d.ticker)];
      if (!d.dedupKey || !r.divs.some((x) => x.dedupKey === d.dedupKey)) r.divs.push({ ...d, id: uid('div') });
    });
    const txKeys = new Set(data.transactions.map((x) => x.dedupKey).filter(Boolean));
    const divKeys = new Set(data.dividends.map((x) => x.dedupKey).filter(Boolean));
    const incKeys = new Set(data.income.map((x) => x.dedupKey).filter(Boolean));
    let addedTx = 0;
    let addedDiv = 0;
    let addedInc = 0;
    let skipped = 0;

    for (const x of res.income || []) {
      if (x.dedupKey && incKeys.has(x.dedupKey)) continue;
      incKeys.add(x.dedupKey);
      data.income.push({ ...x, id: uid('inc') });
      addedInc++;
    }

    for (const tx of res.txs) {
      if (tx.dedupKey && txKeys.has(tx.dedupKey)) { skipped++; continue; }
      txKeys.add(tx.dedupKey);
      data.transactions.push({ ...tx, id: uid('tx') });
      addedTx++;
    }
    for (const d of res.divs) {
      if (d.dedupKey && divKeys.has(d.dedupKey)) { skipped++; continue; }
      divKeys.add(d.dedupKey);
      data.dividends.push({ ...d, id: uid('div') });
      addedDiv++;
    }
    for (const [ticker, m] of Object.entries(res.meta)) {
      const cur = data.meta[ticker] || {};
      const next = { ...cur };
      if (m.category && (m.fromOpen || !cur.category)) next.category = m.category;
      if (m.currency) next.currency = m.currency;
      if (m.isin) next.isin = m.isin;
      if (m.name) next.name = m.name;
      data.meta[ticker] = next;
    }
    for (const [ticker, eur] of Object.entries(staleSnapshot ? {} : res.prices)) {
      if (isRemoved(ticker)) continue;
      // An XTB price is as old as the export (its end date), not the day it was imported.
      const at = res.dateTo && res.dateTo <= today ? res.dateTo : today;
      const cur = data.prices[ticker];
      if (cur && cur.at && cur.at > at) continue; // keep any newer price (Google, manual or newer XTB)
      data.prices[ticker] = { eur, src: 'xtb', at };
    }
    data.demo = false;

    // Reconcile: open XTB quantities after FIFO vs the Open Positions sheet.
    let mismatch = [];
    if (res.openQty) {
      const ours = {};
      const acctTxs = data.transactions.filter((tx) => tx.broker === 'XTB' && (tx.account || 'XTB') === res.account);
      E.runFifo(acctTxs, data.prices, today).rawLots.forEach((l) => {
        ours[l.ticker] = (ours[l.ticker] || 0) + l.remaining;
      });
      const tickers = new Set([...Object.keys(ours), ...Object.keys(res.openQty)]);
      mismatch = Array.from(tickers).filter((tk) => !isRemoved(tk) && Math.abs((ours[tk] || 0) - (res.openQty[tk] || 0)) > 1e-4);
    }

    return {
      fileName,
      mode: res.stats.mode,
      added: { tx: Math.max(0, addedTx - replaced), div: addedDiv, inc: addedInc },
      skipped,
      prices: Object.keys(res.prices).length,
      ignored: res.stats.ignored || 0,
      fxConverted: res.stats.fxConverted || 0,
      fxMissing: res.stats.fxMissing || 0,
      stale: staleSnapshot,
      splits: res.stats.splits || 0,
      fees: res.stats.fees || 0,
      mismatch,
    };
  }

  function renderImportResults(results) {
    lastImportResults = results;
    const box = $('#importResult');
    box.innerHTML = `<h3 class="mini-title">${esc(t('imp.title'))}</h3>` + results
      .map((r) => {
        if (r.error) return `<div class="imp-item imp-error"><strong>${esc(r.fileName)}</strong><span>${esc(r.error)}</span></div>`;
        if (r.unknown) return `<div class="imp-item imp-error"><strong>${esc(r.fileName)}</strong><span>${esc(t('imp.unknown', { file: r.fileName }))}</span></div>`;
        const lines = [
          t(`imp.mode.${r.mode}`),
          t('imp.added', { tx: r.added.tx, div: r.added.div }),
          r.skipped ? t('imp.skipped', { n: r.skipped }) : '',
          r.prices ? t('imp.prices', { n: r.prices }) : '',
          r.added.inc ? t('imp.income', { n: r.added.inc }) : '',
          r.fxConverted ? t('imp.fx', { n: r.fxConverted }) : '',
          r.splits ? t('imp.splits', { n: r.splits }) : '',
          r.fees ? t('imp.fees', { v: fmtEur(r.fees) }) : '',
          r.ignored ? t('imp.ignored', { n: r.ignored }) : '',
        ].filter(Boolean);
        const warns = [];
        if (r.mismatch && r.mismatch.length) warns.push(t('imp.mismatch', { list: r.mismatch.slice(0, 8).join(', ') }));
        if (r.fxMissing) warns.push(t('imp.fxMissing', { n: r.fxMissing }));
        if (r.stale) warns.push(t('imp.stale'));
        const warn = warns.map((w) => `<span class="imp-warn">${esc(w)}</span>`).join('');
        return `<div class="imp-item"><strong>${esc(r.fileName)}</strong>${lines.map((l) => `<span>${esc(l)}</span>`).join('')}${warn}</div>`;
      })
      .join('');
    box.hidden = false;
  }

  function addManualTx(e) {
    e.preventDefault();
    const date = $('#txDate').value;
    const broker = $('#txBroker').value;
    const type = $('#txType').value;
    const ticker = E.cleanTicker($('#txTicker').value);
    const qty = E.parseNum($('#txQty').value);
    const price = E.parseNum($('#txPrice').value);
    if (!date || !ticker || !(qty > E.EPS) || !(price > 0)) {
      toast(t('toast.txInvalid'), 'warning');
      return;
    }
    const dt = E.parseDateTime(`${date} 12:00:00`);
    if (data.demo) data = { ...emptyData(), ...keptSettings() };
    data.transactions.push({
      id: uid('man'),
      date: dt.date,
      datetime: dt.datetime,
      ts: dt.ts,
      broker,
      type,
      ticker,
      qty: E.round(qty, 6),
      priceEur: E.round(price, 4),
      dedupKey: uid('MAN'),
    });
    showAppWhenEmpty = false;
    save();
    refresh();
    $('#txTicker').value = '';
    $('#txQty').value = '';
    $('#txPrice').value = '';
    toast(t('toast.txAdded', { type: t(type === 'BUY' ? 'buy' : 'sell'), qty: fmtQty(qty), ticker }), 'success');
  }

  function addManualDividend(e) {
    e.preventDefault();
    const date = $('#divDate').value;
    const broker = $('#divBroker').value;
    const ticker = E.cleanTicker($('#divTicker').value);
    const v = divFormValues();
    if (!date || !ticker || !(v.gross > 0)) {
      toast(t('toast.divInvalid'), 'warning');
      return;
    }
    if (data.demo) data = { ...emptyData(), ...keptSettings() };
    data.dividends.push({
      id: uid('div'),
      date,
      broker,
      ticker,
      grossEur: E.round(v.gross, 4),
      taxEur: E.round(v.tax, 4),
      netEur: E.round(v.net, 4),
      dedupKey: uid('MAN_DIV'),
    });
    save();
    refresh();
    $('#divTicker').value = '';
    $('#divGross').value = '';
    $('#divTax').value = '0';
    updateDivPreview();
    toast(t('toast.divAdded', { ticker }), 'success');
  }

  // ---------------------------------------------------------------------------
  // Tab: Prices (Google Sheets bridge)
  // ---------------------------------------------------------------------------

  const CURRENCIES = E.GOOGLE_CURRENCIES;

  function mappingTickers() {
    return calc.positions.map((p) => p.ticker).sort();
  }

  function renderPrices() {
    renderAv();
    const tickers = mappingTickers();
    $('#gmapBody').innerHTML = tickers.length
      ? tickers
        .map((ticker, i) => {
          const cfg = E.inferGoogleMapping(ticker, data.googleMap, data.meta);
          const T = esc(ticker);
          return `
            <tr>
              <td class="cell-head" data-label="${esc(t('col.ticker'))}"><span class="ticker">${T}</span></td>
              <td data-label="${esc(t('prices.colSymbol'))}"><input class="input input-sm mono" type="text" value="${esc(cfg.symbol)}" data-change="gmap" data-field="symbol" data-ticker="${T}" aria-label="${esc(`${t('prices.colSymbol')} ${ticker}`)}" /></td>
              <td data-label="${esc(t('prices.colCurrency'))}"><select class="input input-sm" data-change="gmap" data-field="currency" data-ticker="${T}" aria-label="${esc(`${t('prices.colCurrency')} ${ticker}`)}">${CURRENCIES.map((c) => `<option value="${c}"${cfg.currency === c ? ' selected' : ''}>${c}</option>`).join('')}</select></td>
              <td data-label="${esc(t('prices.colDivider'))}"><select class="input input-sm" data-change="gmap" data-field="divider" data-ticker="${T}" aria-label="${esc(`${t('prices.colDivider')} ${ticker}`)}"><option value="1"${cfg.divider === 1 ? ' selected' : ''}>1</option><option value="100"${cfg.divider === 100 ? ' selected' : ''}>100 (GBX)</option></select></td>
              <td data-label="${esc(t('prices.colFormula'))}"><code class="formula">${esc(E.googleFormula(i + 2, cfg.currency, cfg.divider))}</code></td>
              <td data-label="${esc(t('prices.colType'))}"><select class="input input-sm" data-change="assettype" data-ticker="${T}" aria-label="${esc(`${t('prices.colType')} ${ticker}`)}">${['', 'stock', 'etf', 'crypto'].map((k) => `<option value="${k}"${((data.meta[ticker] && data.meta[ticker].assetType) || '') === k ? ' selected' : ''}>${esc(k ? t(`type.${k}`) : t('type.auto', { t: t(`type.${E.assetTypeOf(ticker, { [ticker]: { ...(data.meta[ticker] || {}), assetType: '' } })}`) }))}</option>`).join('')}</select></td>
              <td data-label="${esc(t('prices.colSector'))}"><select class="input input-sm" data-change="sector" data-ticker="${T}" aria-label="${esc(`${t('prices.colSector')} ${ticker}`)}">${SECTORS.map((k) => `<option value="${k}"${((data.meta[ticker] && data.meta[ticker].sector) || '') === k ? ' selected' : ''}>${esc(k ? t(`sec.${k}`) : autoSectorLabel(ticker))}</option>`).join('')}</select></td>
            </tr>`;
        })
        .join('')
      : emptyRow(5, 'prices.empty');

    const urlInput = $('#gsheetUrl');
    if (document.activeElement !== urlInput) urlInput.value = data.googleSheetUrl || '';
    const status = $('#gsheetStatus');
    status.className = `status-line ${data.googleSheetUrl ? 'on' : ''}`;
    status.textContent = data.googleSheetUrl
      ? (data.lastSync ? t('prices.connected', { when: data.lastSync }) : t('prices.connectedNever'))
      : t('prices.none');

    // Step 3: price history for TWR
    const histInput = $('#historyUrl');
    if (document.activeElement !== histInput) histInput.value = data.settings.historyUrl || '';
    const benchInput = $('#benchSymbol');
    if (document.activeElement !== benchInput) benchInput.value = data.settings.benchSymbol;
    const hs = $('#historyStatus');
    const h = data.history;
    hs.className = `status-line ${h && h.source !== 'demo' ? 'on' : ''}`;
    hs.textContent = h && h.source !== 'demo'
      ? t('hist.status', { from: fmtDate(h.dates[0]), to: fmtDate(h.dates[h.dates.length - 1]), k: Object.keys(h.series).length, when: data.historySync ? fmtDate(data.historySync) : '—' })
      : t('hist.none');
  }

  function updateMapping(ticker, field, value) {
    const current = { ...E.inferGoogleMapping(ticker, data.googleMap, data.meta) };
    if (field === 'symbol') current.symbol = E.cleanMapping({ symbol: value }).symbol;
    if (field === 'currency') {
      current.currency = value;
      if (value === 'GBX') current.divider = 100;
      else if (current.divider === 100) current.divider = 1;
    }
    if (field === 'divider') current.divider = Number(value) === 100 ? 100 : 1;
    data.googleMap[ticker] = current;
    save();
    renderPrices();
  }

  async function copyMapping() {
    const tickers = mappingTickers();
    if (!tickers.length) {
      toast(t('prices.empty'), 'warning');
      return;
    }
    const lines = ['Ticker\tGoogleSymbol\tCurrency\tPriceEUR'];
    tickers.forEach((ticker, i) => {
      const cfg = E.inferGoogleMapping(ticker, data.googleMap, data.meta);
      lines.push(`${ticker}\t${cfg.symbol}\t${cfg.currency}\t${E.googleFormula(i + 2, cfg.currency, cfg.divider)}`);
    });
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast(t('prices.copied'), 'success');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        toast(t('prices.copied'), 'success');
      } catch (err) {
        toast(t('prices.copyFail'), 'error');
      }
      ta.remove();
    }
  }

  function saveSheetUrl() {
    const url = $('#gsheetUrl').value.trim();
    if (!url) {
      toast(t('prices.enterUrl'), 'warning');
      return;
    }
    if (!/^https:\/\//i.test(url)) {
      toast(t('prices.invalidUrl'), 'warning');
      return;
    }
    data.googleSheetUrl = url;
    save();
    renderShell();
    fetchSheetPrices();
  }

  async function fetchSheetPrices(silent) {
    const profileAtStart = profiles.active;
    if (!data.googleSheetUrl) {
      switchTab('prices');
      toast(t('prices.enterUrl'), 'info');
      return;
    }
    const icon = $('#refreshIcon');
    icon.classList.add('spin');
    try {
      const Papa = await loadLib('papa');
      const sep = data.googleSheetUrl.includes('?') ? '&' : '?';
      const res = await fetch(`${data.googleSheetUrl}${sep}_ts=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = Papa.parse((await res.text()).replace(/^﻿/, ''), { header: true, skipEmptyLines: true });
      if (profiles.active !== profileAtStart) return; // user switched portfolio meanwhile
      const today = E.localTodayIso();
      let updated = 0;
      (parsed.data || []).forEach((row) => {
        const keys = Object.keys(row);
        const tickerKey = keys.find((k) => k.toLowerCase().includes('ticker')) || keys[0];
        const priceKey = keys.find((k) => k.toLowerCase().includes('price')) || keys[keys.length - 1];
        const ticker = E.cleanTicker(row[tickerKey]);
        const price = E.parseNum(row[priceKey]);
        if (ticker && price > 0) {
          data.prices[ticker] = { eur: price, src: 'google', at: today };
          updated++;
        }
      });
      if (!updated) throw new Error(t('prices.noRows'));
      const now = new Date();
      data.lastSync = `${fmtDate(today)} ${now.toLocaleTimeString(ui.lang === 'sk' ? 'sk-SK' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}`;
      save();
      refresh();
      if (!silent) toast(t('prices.updated', { n: updated }), 'success');
    } catch (err) {
      console.error(err);
      toast(t('prices.fetchError', { msg: err.message }), 'error');
    } finally {
      icon.classList.remove('spin');
    }
  }

  // ---------------------------------------------------------------------------
  // Backup, restore, reset, CSV export
  // ---------------------------------------------------------------------------

  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportBackup() {
    const payload = { ...data, exportedAt: new Date().toISOString(), app: 'fifo-tracker' };
    download(`fifo-portfolio-backup-${E.localTodayIso()}.json`, JSON.stringify(payload, null, 2), 'application/json');
    toast(t('toast.backup'), 'success');
  }

  function restoreBackup(file) {
    if (!file) return;
    file.text()
      .then((text) => {
        const parsed = JSON.parse(text);
        if (!parsed || !Array.isArray(parsed.transactions)) throw new Error(t('toast.invalidBackup'));
        data = normalizeData(parsed);
        data.demo = false;
        showAppWhenEmpty = false;
        save();
        refresh();
        toast(t('toast.restored', { tx: data.transactions.length, div: data.dividends.length }), 'success');
      })
      .catch((err) => toast(t('toast.restoreError', { msg: err.message }), 'error'));
  }

  function resetAll() {
    const settings = data.settings;
    data = { ...emptyData(), settings };
    Object.values(V2_KEYS).forEach(safeRemove);
    save();
    showAppWhenEmpty = false;
    $('#importResult').hidden = true;
    lastImportResults = null;
    refresh();
    toast(t('toast.reset'), 'info');
  }

  function removePosition(tk) {
    const txs = data.transactions.filter((tx) => E.cleanTicker(tx.ticker) === tk);
    const divs = data.dividends.filter((d) => E.cleanTicker(d.ticker) === tk);
    if (!txs.length && !divs.length) return;
    const prev = data.removed[tk] || { txs: [], divs: [], price: null };
    data.removed[tk] = { at: E.localTodayIso(), txs: prev.txs.concat(txs), divs: prev.divs.concat(divs), price: data.prices[tk] || prev.price || null };
    data.transactions = data.transactions.filter((tx) => E.cleanTicker(tx.ticker) !== tk);
    data.dividends = data.dividends.filter((d) => E.cleanTicker(d.ticker) !== tk);
    delete data.prices[tk];
    ui.expanded.delete(tk);
    save();
    refresh();
    toast(t('pos.removed', { tk }), 'info');
  }

  function restorePosition(tk) {
    const r = data.removed[tk];
    if (!r) return;
    const txKeys = new Set(data.transactions.map((tx) => tx.dedupKey).filter(Boolean));
    const divKeys = new Set(data.dividends.map((d) => d.dedupKey).filter(Boolean));
    r.txs.forEach((tx) => { if (!tx.dedupKey || !txKeys.has(tx.dedupKey)) data.transactions.push(tx); });
    r.divs.forEach((d) => { if (!d.dedupKey || !divKeys.has(d.dedupKey)) data.dividends.push(d); });
    if (r.price && !data.prices[tk]) data.prices[tk] = r.price;
    delete data.removed[tk];
    save();
    refresh();
    toast(t('pos.restored', { tk }), 'success');
  }

  function renderRemoved() {
    const box = $('#removedBox');
    if (!box) return;
    const list = Object.entries(data.removed).sort((a, b) => a[0].localeCompare(b[0]));
    box.hidden = !list.length;
    $('#removedList').innerHTML = list.map(([tk, r]) => `
      <li>
        <span><span class="ticker">${esc(tk)}</span><span class="sub">${esc(t('pos.removedInfo', { n: r.txs.length, d: r.divs.length, date: r.at ? fmtDate(r.at) : '—' }))}</span></span>
        <button type="button" class="btn btn-secondary btn-xs" data-action="restore-pos" data-ticker="${esc(tk)}">${esc(t('pos.restore'))}</button>
      </li>`).join('');
  }

  function deleteBroker(broker) {
    data.transactions = data.transactions.filter((tx) => tx.broker !== broker);
    data.dividends = data.dividends.filter((d) => d.broker !== broker);
    data.income = data.income.filter((x) => x.broker !== broker);
    save();
    refresh();
    toast(t('toast.brokerDeleted', { b: BROKER_NAMES[broker] || broker }), 'info');
  }

  function csvExport(filename, header, rows) {
    const sep = ui.lang === 'sk' ? ';' : ',';
    const num = (v, d = 2) => {
      const s = (Number(v) || 0).toFixed(d);
      return ui.lang === 'sk' ? s.replace('.', ',') : s;
    };
    const cellOut = (v) => {
      const s = typeof v === 'number' ? num(v) : String(v === null || v === undefined ? '' : v);
      // Neutralise spreadsheet formulas and quote when needed.
      const safe = /^[=+\-@\t\r]/.test(s) && typeof v !== 'number' ? `'${s}` : s;
      return safe.includes(sep) || /["\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = [header, ...rows].map((r) => r.map(cellOut).join(sep));
    download(filename, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function exportTaxCsv() {
    const rep = E.taxReport(calc.realized, ui.taxYear);
    csvExport(
      `fifo-sales-${ui.taxYear === 'ALL' ? 'all' : ui.taxYear}.csv`,
      [t('col.sold'), t('col.bought'), t('col.broker'), t('col.ticker'), t('col.qty'), `${t('sales.buyPrice')} (EUR)`, `${t('sales.sellPrice')} (EUR)`, `${t('col.cost')} (EUR)`, `${t('col.proceeds')} (EUR)`, `${t('col.pl')} (EUR)`, t('col.held'), t('sales.freeFrom'), t('col.status')],
      rep.rows.map((r) => [r.sellDate, r.buyDate, r.broker, r.ticker, localNum(r.qty), r.buyPriceEur, r.sellPriceEur, r.buyValue, r.sellValue, r.pl, String(r.daysHeld), r.taxFreeFrom, t(r.taxFree ? 'status.free' : 'status.taxable')])
    );
  }

  function exportDivCsv() {
    const rep = E.dividendReport(data.dividends, ui.divYear, data.settings.divTaxRate);
    csvExport(
      `dividends-${ui.divYear === 'ALL' ? 'all' : ui.divYear}.csv`,
      [t('col.date'), t('col.broker'), t('col.ticker'), `${t('col.gross')} (EUR)`, `${t('col.withheld')} (EUR)`, `${t('col.rate')} (%)`, `${t('col.net')} (EUR)`, `${t('col.topup')} (EUR)`],
      rep.rows.map((d) => [d.date, d.broker, d.ticker, d.gross, d.tax, d.ratePct, d.net, d.topup])
    );
  }

  // Settings that survive switching between demo and real data (no trades are involved).
  function keptSettings() {
    const realHistory = data.history && data.history.source !== 'demo';
    return {
      settings: data.settings,
      googleSheetUrl: data.googleSheetUrl,
      googleMap: data.googleMap,
      lastSync: data.lastSync,
      history: realHistory ? data.history : null,
      historySync: realHistory ? data.historySync : '',
      av: data.av,
    };
  }

  function loadDemo() {
    const demo = window.FT.demo.build(E.localTodayIso(), E.addDays);
    data = normalizeData({ ...keptSettings(), ...demo });
    data.demo = true;
    save();
    refresh();
    switchTab('overview');
    toast(t('toast.demoLoaded'), 'success');
  }

  function clearDemo() {
    data = { ...emptyData(), ...keptSettings() };
    save();
    refresh();
  }


  // ---------------------------------------------------------------------------
  // Mode (public demo vs. full app), profiles, installation
  // ---------------------------------------------------------------------------

  function decideMode(params) {
    if (params.get('mode') === 'demo') return 'demo'; // preview the public showcase
    if (params.has('app')) {
      safeSet(MODE_KEY, 'full');
      return 'full';
    }
    if (window.location.protocol === 'file:') return 'full';
    if (safeGet(MODE_KEY) === 'full') return 'full';
    // A device that already keeps real data stays on the full app.
    try {
      const d = JSON.parse(safeGet(STORAGE_KEY) || 'null');
      if (d && !d.demo && ((d.transactions || []).length || (d.dividends || []).length)) {
        safeSet(MODE_KEY, 'full');
        return 'full';
      }
    } catch (e) {
      /* ignore */
    }
    if (/^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) return 'full';
    return 'demo';
  }

  function loadProfiles() {
    try {
      const p = JSON.parse(safeGet(PROFILES_KEY) || 'null');
      if (p && Array.isArray(p.list)) {
        profiles = {
          active: typeof p.active === 'string' ? p.active : 'me',
          list: p.list
            .filter((x) => x && typeof x.id === 'string' && /^(me|p_[a-z0-9]+)$/.test(x.id))
            .map((x) => ({ id: x.id, name: String(x.name || '').slice(0, 40), readonly: x.id !== 'me' && Boolean(x.readonly), updatedAt: isIsoDate(x.updatedAt) ? x.updatedAt.slice(0, 10) : '' })),
        };
      }
    } catch (e) {
      /* ignore */
    }
    if (!profiles.list.some((p) => p.id === 'me')) profiles.list.unshift({ id: 'me', name: '' });
    if (!profiles.list.some((p) => p.id === profiles.active)) profiles.active = 'me';
  }

  function saveProfiles() {
    safeSet(PROFILES_KEY, JSON.stringify(profiles));
  }

  function switchProfile(id) {
    if (!profiles.list.some((p) => p.id === id) || id === profiles.active) return;
    profiles.active = id;
    saveProfiles();
    load();
    ui.expanded = new Set();
    ui.allocOpen = '';
    ui.posSearch = '';
    ui.saleOpen = new Set();
    ui.simPos = '';
    ui.simQty = '';
    ui.simPrice = '';
    lastImportResults = null;
    $('#importResult').hidden = true;
    showAppWhenEmpty = false;
    refresh();
    toast(t('prof.switched', { name: profileLabel(activeProfile()) }), 'info');
  }

  function renderProfiles() {
    const me = profiles.list.find((p) => p.id === 'me');
    const nameInput = $('#myName');
    if (document.activeElement !== nameInput) nameInput.value = me.name || '';
    $('#profList').innerHTML = profiles.list.map((p) => {
      const active = p.id === profiles.active;
      const status = p.id === 'me' ? t('prof.ownStatus') : t('prof.friendStatus', { date: p.updatedAt ? fmtDate(p.updatedAt) : '—' });
      return `
        <li>
          <span class="prof-name">${esc(profileLabel(p))}<span class="sub">${esc(status)}</span></span>
          ${active ? `<span class="pill">${esc(t('prof.active'))}</span>` : `<button type="button" class="btn btn-secondary btn-xs" data-action="profile-open" data-id="${esc(p.id)}">${esc(t('prof.open'))}</button>`}
          ${p.id === 'me' ? '' : `<button type="button" class="btn btn-ghost btn-xs" data-action="profile-update" data-id="${esc(p.id)}">${esc(t('prof.update'))}</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="profile-remove" data-id="${esc(p.id)}">${esc(t('prof.remove'))}</button>`}
        </li>`;
    }).join('');
  }

  const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'portfolio';

  // A backup of MY portfolio with my name on it, for a friend to load as a profile.
  function shareMine() {
    const me = profiles.list.find((p) => p.id === 'me');
    if (!me.name) {
      toast(t('prof.needName'), 'warning');
      $('#myName').focus();
      return;
    }
    const own = profiles.active === 'me' ? data : normalizeData(JSON.parse(safeGet(dataKey('me')) || '{}'));
    // The buying plan (target weights, deposit) stays private.
    const settings = { ...own.settings, targets: emptyData().settings.targets };
    const payload = { ...own, settings, owner: me.name, exportedAt: new Date().toISOString(), app: 'fifo-tracker', shared: true };
    download(`portfolio-${slug(me.name)}-${E.localTodayIso()}.json`, JSON.stringify(payload), 'application/json');
    toast(t('prof.shared'), 'success');
  }

  function importFriend(file) {
    if (!file) return;
    file.text()
      .then((text) => {
        const parsed = JSON.parse(text);
        if (!parsed || !Array.isArray(parsed.transactions)) throw new Error(t('toast.invalidBackup'));
        const friendData = normalizeData(parsed);
        friendData.demo = false;
        const name = String(parsed.owner || '').trim().slice(0, 40) || t('prof.friendDefault');
        const updatedAt = isIsoDate(parsed.exportedAt) ? parsed.exportedAt.slice(0, 10) : E.localTodayIso();
        let prof = friendTarget ? profiles.list.find((p) => p.id === friendTarget) : null;
        if (!prof) prof = profiles.list.find((p) => p.id !== 'me' && p.name === name);
        if (!prof) {
          prof = { id: `p_${Math.random().toString(36).slice(2, 10)}`, name, readonly: true, updatedAt };
          profiles.list.push(prof);
        }
        prof.name = name;
        prof.updatedAt = updatedAt;
        prof.readonly = true;
        if (!safeSet(dataKey(prof.id), JSON.stringify(friendData))) throw new Error(t('toast.storageFail'));
        saveProfiles();
        if (prof.id === profiles.active) load();
        refresh();
        toast(t('prof.added', { name, tx: friendData.transactions.length }), 'success');
      })
      .catch((err) => toast(t('toast.restoreError', { msg: err.message }), 'error'))
      .finally(() => { friendTarget = null; });
  }

  function removeProfile(id) {
    if (id === 'me') return;
    safeRemove(dataKey(id));
    profiles.list = profiles.list.filter((p) => p.id !== id);
    if (profiles.active === id) {
      profiles.active = 'me';
      load();
    }
    saveProfiles();
    refresh();
    toast(t('toast.deleted'), 'info');
  }

  function appLink() {
    return window.location.protocol === 'https:' ? `${window.location.origin}${window.location.pathname}?app=1` : APP_URL;
  }

  let qrDone = false;
  function renderInstallCard() {
    const link = appLink();
    $('#appLink').textContent = link;
    if (qrDone) return;
    qrDone = true;
    const script = document.createElement('script');
    script.src = QR_LIB;
    script.integrity = QR_SRI;
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.onload = () => {
      try {
        // eslint-disable-next-line no-new
        new window.QRCode($('#qrBox'), { text: link, width: 296, height: 296, colorDark: '#000000', colorLight: '#ffffff' });
      } catch (e) {
        /* the link above is enough */
      }
    };
    document.head.appendChild(script);
  }

  // Installable app (PWA): only on own devices, never offered to demo visitors.
  function setupPwa() {
    if (mode !== 'full') return;
    // Installable only from the real site; local development never caches anything.
    if (window.location.protocol !== 'https:') return;
    if (!document.querySelector('link[rel="manifest"]')) {
      const link = document.createElement('link');
      link.rel = 'manifest';
      link.href = 'manifest.webmanifest';
      document.head.appendChild(link);
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service worker not registered', e));
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    if (mode !== 'full') return;
    e.preventDefault();
    deferredInstall = e;
    renderShell();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    renderShell();
    toast(t('inst.done'), 'success');
  });

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  // Redraw after an edited field in a rebuilt list: waits until the click or Tab that ended the
  // edit has moved the focus, then puts the focus back on the same field of the new list.
  let pointerDown = false;
  function redrawKeepingFocus(draw) {
    const run = () => {
      const el = document.activeElement;
      const { change, k } = (el && el.dataset) || {};
      const box = el && el.closest ? el.closest('#concBody, #tgtBody') : null;
      const controls = () => $$('button, input').filter((x) => box.contains(x));
      const at = box ? controls().indexOf(el) : -1;
      draw();
      if (!box || document.contains(el)) return;
      const again = (change && k && controls().find((x) => x.dataset.change === change && x.dataset.k === k)) || controls()[at];
      if (again) { again.focus({ preventScroll: true }); if (again.select) again.select(); }
    };
    if (pointerDown) document.addEventListener('pointerup', () => setTimeout(run, 0), { once: true });
    else setTimeout(run, 0);
  }

  function setTarget(by, key, val) {
    const next = { ...data.settings.targets[by] };
    if (val > 0) next[key] = val;
    else delete next[key];
    data.settings.targets = { ...data.settings.targets, [by]: next };
    save();
  }

  const actions = {
    import: () => $('#fileInput').click(),
    restore: () => $('#restoreInput').click(),
    demo: loadDemo,
    'clear-demo': clearDemo,
    manual: () => {
      showAppWhenEmpty = true;
      renderShell();
      switchTab('data');
      $('#txTicker').focus();
    },
    backup: exportBackup,
    reset: () => confirmAction(t('confirm.reset'), resetAll),
    'delete-broker': (el) => {
      const b = el.dataset.broker;
      confirmAction(t('confirm.deleteBroker', { b: BROKER_NAMES[b] || b }), () => deleteBroker(b));
    },
    'delete-pos': (el) => {
      const tk = el.dataset.ticker;
      const txs = data.transactions.filter((tx) => E.cleanTicker(tx.ticker) === tk);
      const divs = data.dividends.filter((d) => E.cleanTicker(d.ticker) === tk);
      const brokers = Array.from(new Set(txs.map((tx) => BROKER_NAMES[tx.broker] || tx.broker))).join(', ');
      confirmAction(t('confirm.removePos', { tk, n: txs.length, d: divs.length, b: brokers || '—' }), () => removePosition(tk));
    },
    'restore-pos': (el) => restorePosition(el.dataset.ticker),
    'delete-tx': (el) => {
      data.transactions = data.transactions.filter((tx) => tx.id !== el.dataset.id);
      save();
      refresh();
      toast(t('toast.deleted'), 'info');
    },
    'delete-div': (el) => {
      data.dividends = data.dividends.filter((d) => d.id !== el.dataset.id);
      save();
      refresh();
      toast(t('toast.deleted'), 'info');
    },
    lang: () => {
      ui.lang = ui.lang === 'sk' ? 'en' : 'sk';
      safeSet(LANG_KEY, ui.lang);
      applyStaticI18n();
      refresh();
      if (lastImportResults) renderImportResults(lastImportResults);
    },
    'toggle-pos': (el, e) => {
      if (e.target.closest('input, button, a')) return;
      const tk = el.dataset.ticker;
      if (ui.expanded.has(tk)) ui.expanded.delete(tk);
      else ui.expanded.add(tk);
      const focused = document.activeElement === el;
      renderPositionsTable();
      const row = focused && $$('#positionsBody .pos-row').find((r) => r.dataset.ticker === tk);
      if (row) row.focus({ preventScroll: true });
    },
    'toggle-sale': (el, e) => {
      if (e.target.closest('input, button, a')) return;
      const k = el.dataset.key;
      if (ui.saleOpen.has(k)) ui.saleOpen.delete(k);
      else ui.saleOpen.add(k);
      renderTax();
      const again = [...document.querySelectorAll('[data-action="toggle-sale"]')].find((r) => r.dataset.key === k);
      if (again) again.focus();
    },
    'sales-expand-all': () => {
      const keys = saleGroups(E.taxReport(calc.realized, ui.taxYear).rows).map((g) => g.key);
      const allOpen = keys.every((k) => ui.saleOpen.has(k));
      ui.saleOpen = allOpen ? new Set() : new Set(keys);
      renderTax();
    },
    'pick-year': (el) => {
      const y = el.dataset.year;
      ui.filingYear = y;
      ui.taxYear = calc.realized.some((r) => r.year === y) ? y : ui.taxYear;
      renderTax();
      const again = [...document.querySelectorAll('[data-action="pick-year"]')].find((r) => r.dataset.year === y);
      if (again) again.focus({ preventScroll: true });
      const card = $('#filingCard');
      if (card) card.scrollIntoView({ behavior: smooth(), block: 'start' });
    },
    'alloc-dim': (el) => {
      ui.allocDim = el.dataset.d;
      renderAllocation();
    },
    'alloc-look': (el) => {
      ui.allocLook = el.dataset.x === '1';
      ui.allocOpen = '';
      renderAllocation();
    },
    // From a limit to the matching X-ray view, with the group opened.
    'conc-open': (el) => {
      ui.allocDim = el.dataset.d;
      ui.allocLook = true;
      ui.allocBasis = 'value';
      ui.allocOpen = `${el.dataset.d}:${el.dataset.key}`;
      renderAllocation();
      $('.alloc-card').scrollIntoView({ behavior: smooth(), block: 'start' });
    },
    'conc-show': () => $('#concCard').scrollIntoView({ behavior: smooth(), block: 'center' }),
    'tgt-by': (el) => {
      ui.tgtBy = el.dataset.b === 'type' ? 'type' : 'ticker';
      renderTargets();
    },
    // A new target starts at today's weight, rounded, ready to be changed.
    'tgt-add': () => {
      const k = $('#tgtAdd').value;
      const p = view.calc.positions.find((x) => x.ticker === k);
      if (!p) return;
      ui.tgtBy = 'ticker';
      setTarget('ticker', k, Math.min(100, Math.max(1, Math.round(p.weightPct))));
      renderTargets();
      const input = $$('#tgtBody .tgt-input').find((x) => x.dataset.k === k);
      if (input) { input.focus({ preventScroll: true }); input.select(); }
    },
    'alloc-basis': (el) => {
      ui.allocBasis = el.dataset.b === 'cost' ? 'cost' : 'value';
      renderAllocation();
    },
    'alloc-pick': (el) => {
      const i = Number(el.dataset.i);
      allocPick(i);
      const again = $$('#allocLegend .al-item').find((b) => Number(b.dataset.i) === i);
      if (again) again.focus({ preventScroll: true });
    },
    'split-pos': (el) => openPosition(el.dataset.ticker),
    'expand-all': () => {
      // Acts on the rows shown (type filter + search), like the button's label.
      const tickers = shownPositions().map((p) => p.ticker);
      const allOpen = tickers.length > 0 && tickers.every((tk) => ui.expanded.has(tk));
      tickers.forEach((tk) => (allOpen ? ui.expanded.delete(tk) : ui.expanded.add(tk)));
      renderPositionsTable();
    },
    'perf-range': (el) => {
      if (el.disabled) return;
      ui.perfRange = el.dataset.r;
      safeSet('fifo-tracker:range', ui.perfRange);
      renderTab(ui.tab);
    },
    ccy: (el) => {
      // Shown and chosen can differ while USD rates load: a click on the shown one still counts.
      if (el.disabled || (el.dataset.c === viewCcy() && el.dataset.c === ui.ccy && !ccyPending)) return;
      setCcy(el.dataset.c);
    },
    'ov-mode': (el) => {
      ui.ovMode = el.dataset.m === 'value' ? 'value' : 'twr';
      renderOverview();
    },
    'tick-more': () => {
      ui.tickAll = true;
      renderTickers();
      const row = $$('#tickBody tr')[TICK_ROWS];
      if (row) { row.tabIndex = -1; row.focus({ preventScroll: true }); }
    },
    'ov-jump': (el) => {
      const s = el.dataset.s;
      jumpedTo = `sec-${s}`;
      $(`#secT-${s}`).focus({ preventScroll: true });
      $(`#sec-${s}`).scrollIntoView({ behavior: smooth(), block: 'start' });
      spySections();
    },
    'tick-filter': (el) => {
      ui.tickFilter = el.dataset.f;
      renderTickers();
    },
    'sim-all': () => {
      const pos = simPosition();
      if (!pos) return;
      ui.simQty = localNum(E.round(pos.qty, 6));
      $('#simQty').value = ui.simQty;
      renderSimulation();
    },
    'print-filing': () => {
      document.body.classList.add('printing-filing');
      window.print();
      setTimeout(() => document.body.classList.remove('printing-filing'), 500);
    },
    'export-filing': exportFilingCsv,
    'refresh-prices': refreshAll,
    'profile-me': () => switchProfile('me'),
    'profile-open': (el) => switchProfile(el.dataset.id),
    'profile-update': (el) => {
      friendTarget = el.dataset.id;
      $('#friendInput').click();
    },
    'profile-remove': (el) => {
      const p = profiles.list.find((x) => x.id === el.dataset.id);
      if (p) confirmAction(t('prof.confirmRemove', { name: profileLabel(p) }), () => removeProfile(p.id));
    },
    'add-friend': () => {
      friendTarget = null;
      $('#friendInput').click();
    },
    'share-mine': shareMine,
    'copy-link': async () => {
      try {
        await navigator.clipboard.writeText(appLink());
        toast(t('inst.copied'), 'success');
      } catch (e) {
        toast(t('prices.copyFail'), 'error');
      }
    },
    'install-app': async () => {
      if (!deferredInstall) {
        switchTab('data');
        $('#installCard').scrollIntoView({ block: 'start' });
        return;
      }
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) { /* dismissed */ }
      deferredInstall = null;
      renderShell();
    },
    'av-save': avSaveKey,
    'av-sync': () => avSync(true),
    'av-clear': avClearKey,
    'load-history': saveHistoryUrl,
    'copy-history': copyHistorySheet,
    'goto-prices': () => {
      switchTab('prices');
      const el = $('#avCard');
      if (el) el.scrollIntoView({ block: 'start' });
    },
    'load-gsheet': saveSheetUrl,
    'copy-gsheet': copyMapping,
    'export-tax': exportTaxCsv,
    'export-div': exportDivCsv,
    'div-mode': (el) => {
      ui.divTaxMode = el.dataset.mode === 'PCT' ? 'PCT' : 'EUR';
      updateDivTaxModeUi();
    },
  };

  function bindEvents() {
    let spying = false;
    ['wheel', 'touchmove', 'keydown'].forEach((ev) => window.addEventListener(ev, () => { jumpedTo = ''; }, { passive: true, capture: true }));
    window.addEventListener('scroll', () => {
      if (spying) return;
      spying = true;
      requestAnimationFrame(() => { spying = false; spySections(); });
    }, { passive: true });
    document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
    ['pointerup', 'pointercancel'].forEach((k) => document.addEventListener(k, () => { pointerDown = false; }, true));
    document.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-tab]');
      if (tabBtn) {
        switchTab(tabBtn.dataset.tab);
        return;
      }
      const el = e.target.closest('[data-action]');
      if (el && actions[el.dataset.action]) {
        e.preventDefault();
        actions[el.dataset.action](el, e);
      }
    });

    // Table rows that open or pick something also work with Enter / Space.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest && e.target.closest('tr[tabindex][data-action]');
      if (!row || e.target !== row || !actions[row.dataset.action]) return;
      e.preventDefault();
      actions[row.dataset.action](row, e);
    });

    // Arrow-key navigation between tabs.
    $('.tabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const idx = TABS.indexOf(ui.tab);
      const next = TABS[(idx + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length];
      switchTab(next, true);
      e.preventDefault();
    });

    document.addEventListener('input', (e) => {
      const key = e.target.dataset.input;
      if (key) {
        ui[key] = e.target.value;
        // Typing in the positions search redraws only that table (not the charts above it).
        if (key === 'posSearch') {
          renderPositionsTable();
          return;
        }
        if (key === 'simPos') {
          ui.simQty = '';
          ui.simPrice = '';
          $('#simQty').value = '';
          $('#simPrice').value = '';
        }
        renderTab(ui.tab);
        return;
      }
      if (e.target.id === 'divGross' || e.target.id === 'divTax') updateDivPreview();
    });

    document.addEventListener('change', (e) => {
      const el = e.target;
      const kind = el.dataset.change;
      if (kind === 'price') {
        const val = E.parseNum(el.value);
        if (!(val > 0)) {
          toast(t('price.invalid'), 'warning');
          renderTab(ui.tab);
          return;
        }
        data.prices[el.dataset.ticker] = { eur: val, src: 'manual', at: E.localTodayIso() };
        save();
        refresh();
        toast(t('price.set', { ticker: el.dataset.ticker, price: fmtEur(val) }), 'success');
      } else if (kind === 'gmap') {
        updateMapping(el.dataset.ticker, el.dataset.field, el.value);
      } else if (kind === 'health-rate') {
        // Empty field or the rate of the shown year = follow the tax year; anything else is kept for all years.
        const raw = el.value.trim();
        const val = E.parseNum(raw);
        const year = ui.filingYear || calc.today.slice(0, 4);
        let next = data.settings.healthPct;
        if (!raw) next = null;
        else if (Number.isFinite(val) && val >= 0 && val <= 100) next = val === E.healthRatePct(year) ? null : val;
        if (next !== data.settings.healthPct) {
          data.settings.healthPct = next;
          save();
        }
        renderTax();
      } else if (kind === 'profile') {
        switchProfile(el.value);
      } else if (kind === 'my-name') {
        const me = profiles.list.find((p) => p.id === 'me');
        me.name = el.value.trim().slice(0, 40);
        saveProfiles();
        renderShell();
        renderProfiles();
      } else if (kind === 'assettype') {
        const tk = el.dataset.ticker;
        data.meta[tk] = { ...(data.meta[tk] || {}), assetType: ['stock', 'etf', 'crypto'].includes(el.value) ? el.value : '' };
        save();
        refresh();
      } else if (kind === 'sector') {
        const tk = el.dataset.ticker;
        data.meta[tk] = { ...(data.meta[tk] || {}), sector: SECTORS.includes(el.value) ? el.value : '' };
        save();
      } else if (kind === 'av-sym' || kind === 'av-cur') {
        avSetSymbol(el.dataset.ticker, kind === 'av-sym' ? 'sym' : 'cur', el.value);
      } else if (kind === 'av-sold') {
        data.av.sold = el.checked;
        save();
        refresh();
        if (el.checked) avSync(true);
      } else if (kind === 'av-bench') {
        avSetBench(el.value);
      } else if (kind === 'bench') {
        data.settings.benchSymbol = E.cleanMapping({ symbol: el.value }).symbol || 'ETR:VWCE';
        save();
        renderPrices();
      } else if (kind === 'tgt') {
        // Empty or 0 removes the target; anything that is not 0–100 is ignored.
        const val = el.value.trim() === '' ? 0 : E.parseNum(el.value);
        ui.tgtBy = targetsBy(); // stay on this list even when its last target is cleared
        if (Number.isFinite(val) && val >= 0 && val <= 100) setTarget(ui.tgtBy, el.dataset.k, E.round(val, 2));
        redrawKeepingFocus(renderTargets);
      } else if (kind === 'tgt-deposit') {
        const val = el.value.trim() === '' ? 0 : E.parseNum(el.value) / depositRate();
        if (Number.isFinite(val) && val >= 0 && val <= MAX_DEPOSIT) {
          data.settings.targets = { ...data.settings.targets, deposit: val };
          save();
        }
        redrawKeepingFocus(renderTargets);
      } else if (kind === 'conc-limit') {
        const val = E.parseNum(el.value);
        const k = el.dataset.k;
        if (Number.isFinite(val) && val >= 1 && val <= 100 && k in E.LIMITS) {
          data.settings.limits = { ...data.settings.limits, [k]: val };
          save();
        }
        redrawKeepingFocus(renderConcentration);
      } else if (kind === 'div-rate') {
        const val = E.parseNum(el.value);
        if (Number.isFinite(val) && val >= 0 && val <= 100) {
          data.settings.divTaxRate = val;
          save();
          renderDividends();
          toast(t('toast.rateSaved', { pct: fmtPct(val) }), 'success');
        } else {
          renderDividends();
        }
      }
    });

    $('#fileInput').addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });
    $('#friendInput').addEventListener('change', (e) => {
      importFriend(e.target.files[0]);
      e.target.value = '';
    });
    $('#restoreInput').addEventListener('change', (e) => {
      restoreBackup(e.target.files[0]);
      e.target.value = '';
    });

    // Another window (tab or installed app) saved this portfolio: a running price sync stops
    // instead of overwriting the newer data with its own copy.
    window.addEventListener('storage', (e) => {
      if (e.key === dataKey(profiles.active) && avState.busy) {
        avState.stop = true;
        avState.external = true;
      }
    });

    $('#txForm').addEventListener('submit', addManualTx);
    $('#divForm').addEventListener('submit', addManualDividend);

    // Drag & drop on any [data-dropzone]; also stop the browser from opening dropped files elsewhere.
    ['dragenter', 'dragover'].forEach((type) => {
      document.addEventListener(type, (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        const zone = e.target.closest && e.target.closest('[data-dropzone]');
        $$('[data-dropzone]').forEach((z) => z.classList.toggle('dragging', z === zone));
      });
    });
    document.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) $$('[data-dropzone]').forEach((z) => z.classList.remove('dragging'));
    });
    document.addEventListener('drop', (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      $$('[data-dropzone]').forEach((z) => z.classList.remove('dragging'));
      if (e.target.closest && e.target.closest('[data-dropzone]')) handleFiles(e.dataTransfer.files);
    });
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  function init() {
    const params = new URLSearchParams(window.location.search);
    const paramLang = params.get('lang');
    const storedLang = safeGet(LANG_KEY);
    // Slovak by default; English only when chosen with the toggle (or ?lang=en).
    if (paramLang === 'sk' || paramLang === 'en') ui.lang = paramLang;
    else ui.lang = storedLang === 'en' ? 'en' : 'sk';
    const storedTab = safeGet(TAB_KEY);
    if (TABS.includes(storedTab)) ui.tab = storedTab;

    mode = decideMode(params);
    if (mode === 'demo') {
      // Public showcase: always the generated sample portfolio, nothing read or stored.
      data = normalizeData({ ...window.FT.demo.build(E.localTodayIso(), E.addDays), settings: { targets: window.FT.demo.targets } });
      data.demo = true;
    } else {
      loadProfiles();
      load();
    }
    // ?demo=1 (used by the portfolio link) shows sample data, but never over real data.
    if (mode === 'full' && params.has('demo') && !hasData()) {
      const demo = window.FT.demo.build(E.localTodayIso(), E.addDays);
      data = normalizeData({ ...keptSettings(), ...demo });
      data.demo = true;
      ui.tab = 'overview';
      save();
    }
    if (params.has('demo') || paramLang || params.has('app') || params.has('mode')) {
      params.delete('demo');
      params.delete('lang');
      params.delete('app');
      params.delete('mode');
      const qs = params.toString();
      try {
        history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
      } catch (e) {
        /* file:// may refuse replaceState */
      }
    }
    // Deep link to a tab, e.g. fifo-tracker/#performance
    const hashTab = window.location.hash.replace('#', '');
    if (TABS.includes(hashTab)) ui.tab = hashTab;
    const today = E.localTodayIso();
    $('#txDate').value = today;
    $('#divDate').value = today;

    applyStaticI18n();
    bindEvents();
    loadUsdCache();
    calc = compute();
    buildView();
    renderShell();
    renderPriceWarning();
    switchTab(ui.tab);
    keepUsdFresh();
    // An app left open in the background (phone): check the rate again when it comes back.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') keepUsdFresh();
    });
    // Charts measure their labels; re-render once the web font is in so nothing is clipped.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => renderTab(ui.tab));

    setupPwa();

    // Keep prices and history fresh without a click: once per page load / once a day.
    if (mode === 'full' && !isReadonly() && !data.demo && hasData()) {
      if (data.googleSheetUrl) fetchSheetPrices(true);
      if (data.settings.historyUrl && data.historySync !== E.localTodayIso() && !avKey()) fetchHistory(true);
      if (avKey()) avSync(false);
    }
  }

  // Expose a tiny surface for debugging in the console.
  window.FT.app = { get data() { return data; }, get calc() { return calc; }, get view() { return view; }, get usdFx() { return usdFx; }, refresh };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
