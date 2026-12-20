/* Suhaib Harmonic — scanner worker.
 * Fetches real Binance Spot candles for the permitted coins, keeps them in IndexedDB on this device
 * (so history accumulates visit after visit), runs the V26 engine exactly like the Telegram bot,
 * and replays the bot's decisions to measure real outcomes. Nothing here is simulated. */
importScripts('engine.js?v=19', 'learner.js?v=10');
const H = self.HSI;
const API = 'https://data-api.binance.vision/api/v3';
const TF_MS = { '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '1d': 864e5 };
let TF = '1h', STEP = 36e5, OFFSET = 0, CFG = {}, COINS = [], ticks = {}, quoteVol = {};
const store = new Map();                  // sym -> [[openTime, o, h, l, c, v], ...] closed candles only
let MAX_KEEP = 4000;                       // up to ~166 days of 1h history per coin on this device
const REPLAY_MAX = 1440;                  // replay at most the last 60 days (keeps phones fast)
let busy = false, deepenRequested = 0, btcRet = new Map(), learnDeepened = false;
let SKIP_REPLAY = false, PAPER_FROM = null;                   // the paper results come ready from GitHub (data branch): no replay on this device
let derivData = null, derivAt = 0;
async function getDeriv() {                 // futures positioning, rebuilt daily on GitHub from Binance's public archive
  if (derivData && Date.now() - derivAt < 6 * 36e5) return derivData;
  try { const r = await fetch('../data/deriv.json?d=' + new Date().toISOString().slice(0, 13)); if (r.ok) { derivData = await r.json(); derivAt = Date.now(); } } catch (e) {}
  return derivData;
}
async function runLearner(recs) {
  post('phase', { phase: 'learn' });
  const deriv = await getDeriv();
  try {
    const t0 = performance.now(), res = self.HSLEARN.learn(store, recs, { deriv });
    if (res.ok) log('sys', `learner: ${res.cands} opportunities studied · ${res.nTrades} trades · balance $${res.eq} · ${((performance.now() - t0) / 1000).toFixed(1)}s`);
    post('learn', res);
  } catch (e) { log('err', 'learner failed: ' + e.message); post('learn', { ok: false, why: e.message }); }
}
const post = (type, data) => self.postMessage(Object.assign({ type }, data));
const log = (level, text) => post('log', { level, text });
const now = () => Date.now() + OFFSET;
const lastClosedOpen = () => Math.floor(now() / STEP) * STEP - STEP;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, tries = 4) {
  for (let k = 0; k < tries; k++) {
    try {
      const t0 = performance.now();
      const r = await fetch(url);
      if (r.status === 429 || r.status === 418) { const w = +(r.headers.get('Retry-After') || 30); log('warn', `Binance rate limit — waiting ${w}s`); await sleep(w * 1000); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      post('net', { ms: Math.round(performance.now() - t0), weight: r.headers.get('x-mbx-used-weight-1m') });
      return j;
    } catch (e) { if (k === tries - 1) throw e; await sleep(800 * (k + 1)); }
  }
}

/* ---------- IndexedDB cache (per device; wrapped so a blocked storage never breaks the scan) ---------- */
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise(res => {
    try {
      const rq = indexedDB.open('hsi-candles', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('k');
      rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null);
    } catch (e) { res(null); }
  });
  return dbp;
}
async function idbGet(key) {
  const d = await db(); if (!d) return null;
  return new Promise(res => { try { const q = d.transaction('k').objectStore('k').get(key); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } });
}
async function idbPut(key, val) {
  const d = await db(); if (!d) return;
  try { d.transaction('k', 'readwrite').objectStore('k').put(val, key); } catch (e) {}
}

/* ---------- candles ---------- */
function mergeRows(rows, data) {
  const lc = lastClosedOpen(), m = new Map(rows.map(r => [r[0], r]));
  for (const k of data) if (k[0] <= lc) m.set(k[0], [k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]);
  return [...m.values()].sort((a, b) => a[0] - b[0]).slice(-MAX_KEEP);
}
async function refresh(sym) {
  const key = sym + '_' + TF;
  let rows = store.get(sym) || (await idbGet(key)) || [];
  const lc = lastClosedOpen();
  if (!rows.length || lc - rows[rows.length - 1][0] > 999 * STEP) {
    rows = mergeRows([], await getJSON(`${API}/klines?symbol=${sym}&interval=${TF}&limit=1000`));
  } else {
    let start = rows[rows.length - 1][0] + STEP;
    while (start <= lc) {
      const data = await getJSON(`${API}/klines?symbol=${sym}&interval=${TF}&startTime=${start}&limit=1000`);
      if (!data.length) break;
      rows = mergeRows(rows, data);
      if (data.length < 1000) break;
      start = data[data.length - 1][0] + STEP;
    }
  }
  store.set(sym, rows); idbPut(key, rows);
  return rows;
}
async function deepen(sym, noCap) {                  // one more page of older history
  const key = sym + '_' + TF, rows = store.get(sym) || [];
  if (!rows.length || (!noCap && rows.length >= MAX_KEEP)) return;
  const data = await getJSON(`${API}/klines?symbol=${sym}&interval=${TF}&endTime=${rows[0][0] - 1}&limit=1000`);
  const merged = mergeRows(rows, data);
  store.set(sym, merged); idbPut(key, merged);
}
function toCandles(rows) {
  const out = [];
  for (const r of rows) {
    const c = { timestamp: String(r[0]), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], closed: true };
    if (H.validCandle(c)) out.push(c);             // the bot skips invalid candles the same way
  }
  return out;
}

/* ---------- live scan (identical to the bot's hourly scan) ---------- */
function scanCoin(sym) {
  const cs = toCandles(store.get(sym) || []).slice(-1000);
  if (cs.length < 100) return null;
  const cfg = H.Settings(Object.assign({ tick_size: ticks[sym] }, CFG));
  const t0 = performance.now();
  const res = H.scan(cs, cfg);
  const disp = res.displayed, shown = new Set(disp), last = res.candles.length - 1, cand = res.candles;
  const pats = [];
  for (const p of res.active) {
    if (!p.ready || !H.status_visible(p, cfg)) continue;
    const geo = H.zone_reason(p.e1, p.e2, p.sl, p.targets[0], cfg, p.single);
    if (geo === 'levels') continue;
    let reason = '';
    if (p.score < cfg.min_strength) reason = 'strength';
    else if (geo === 'sl') reason = 'sl';
    else if (geo === 'rrr') reason = 'rrr';
    else if (!shown.has(p)) reason = 'overlap';
    pats.push([p, reason]);
  }
  const recs = res.records(pats.map(x => x[0])).map((r, k) => {
    const reason = pats[k][1];
    let mh = -Infinity;
    if (r.formed_bar != null) for (let q = r.formed_bar + 1; q <= last; q++) mh = Math.max(mh, cand[q].high);
    const fb = r.formed_bar, fc = fb != null ? cand[fb] : null;
    return Object.assign(r, { sym, reason, qualified: reason === '', fresh: reason === '' && r.category === 'Prospective' && r.formed_bar === last,
      maxHighSince: mh === -Infinity ? null : mh, tick: ticks[sym], bars: last + 1,
      dist_pct: fc ? 100 * (fc.close - r.e1) / Math.abs(r.e1) : null, atr_pct: fc ? H.atrPct(cand, fb, 14) : null, vol_ratio: fc ? H.volRatio(cand, fb, 20) : null,
      hour: fc ? new Date(Number(fc.timestamp)).getUTCHours() : null, btc24: fc && btcRet.has(fc.timestamp) ? btcRet.get(fc.timestamp) : null });
  });
  return { sym, recs, ms: Math.round(performance.now() - t0), lastTime: Number(cand[last].timestamp), lastClose: cand[last].close };
}


/* ---------- paper bot 2: Suhaib's trade management (same rules as the Telegram bot) ----------
 * 50% sold at TP1, 25% at TP3, 25% at TP5. Original SL needs a candle CLOSE below it; moved stops a touch.
 * TP1/TP2 -> stop E1, TP k>=3 -> stop T(k-2). Both entries: Entry 1 Target -> stop E2 (back to E2 = even). */
const PM_USDT = 100, PM_FEE = 0.1, PM_SELL = { 1: 0.5, 3: 0.25, 5: 0.25 };
function pmSim(cs, r) {
  if (r.entry_bar == null) return null;
  const T = r.targets, m = { e2: false, e1t: false, best: 0, qty: PM_USDT / 2 / r.e1, cost: PM_USDT / 2 * (1 + PM_FEE / 100), proceeds: 0 };
  m.left = m.qty;
  const sell = (f, px) => { const q = Math.min(m.qty * f, m.left); m.left -= q; m.proceeds += q * px * (1 - PM_FEE / 100); };
  const close = (px, cls, k) => { if (m.left > 1e-12) sell(1, px); m.left = 0; m.cls = cls; m.exit_t = Number(cs[k].timestamp); };
  const stop = () => m.best >= 3 ? [T[m.best - 3], true] : m.best >= 1 ? [r.e1, true] : (m.e2 && m.e1t) ? [r.e2, true] : [r.sl, false];
  for (let k = r.entry_bar; k < cs.length && !m.cls; k++) {
    const c = cs[k]; let hi = c.high; const lo = c.low;
    if (k === r.entry_bar) hi = Math.min(hi, r.e1);            // entry bar: no targets
    if (!m.e2 && m.best === 0 && lo <= r.e2) { m.e2 = true; const q2 = PM_USDT / 2 / r.e2; m.qty += q2; m.left += q2; m.cost += PM_USDT / 2 * (1 + PM_FEE / 100); }
    const [sp, touch] = stop();
    if (touch && lo <= sp) { close(sp, m.best >= 1 ? 'win' : 'even', k); break; }
    if (!touch && c.close <= sp) { close(c.close, 'loss', k); break; }
    if (m.e2 && !m.e1t && m.best === 0 && hi >= r.e1) m.e1t = true;
    while (m.best < 7 && hi >= T[m.best]) {
      m.best++; if (PM_SELL[m.best]) sell(PM_SELL[m.best], T[m.best - 1]);
      if (m.left <= 1e-9 * m.qty || m.best === 7) { close(T[m.best - 1], 'win', k); break; }
    }
  }
  const last = cs[cs.length - 1].close;
  const value = m.proceeds + (m.cls ? 0 : m.left * last * (1 - PM_FEE / 100));
  return { cls: m.cls || 'open', best: m.best, both: m.e2, net: 100 * (value - m.cost) / m.cost, usd: value - m.cost, exit_t: m.exit_t || null };
}

/* ---------- replay: the bot's past alerts on this coin and how they ended ---------- */
function buildBtc() {
  const rows = store.get('BTCUSDT'); btcRet = new Map();
  if (!rows) return;
  for (let k = 24; k < rows.length; k++) btcRet.set(String(rows[k][0]), 100 * (rows[k][4] / rows[k - 24][4] - 1));
}
function replayCoin(sym, fromMs, cfgOver) {
  let cs = toCandles(store.get(sym) || []);
  if (cs.length < 900) return null;
  if (fromMs != null) {                      // replay from a chosen date (paper start / backtest), 799 warm-up candles before it
    let k = cs.findIndex(c => Number(c.timestamp) >= fromMs); if (k < 0) return null;
    cs = cs.slice(Math.max(0, k - 799));
    if (cs.length < 900) return null;
  } else cs = cs.slice(-(799 + REPLAY_MAX));
  const cfg = H.Settings(Object.assign({ tick_size: ticks[sym] }, CFG, cfgOver || {}));
  const t0 = performance.now();
  const recs = H.replay(cs, cfg, { candidates: true });
  for (const r of recs) {
    r.sym = sym; r.t = Number(r.time); r.btc24 = btcRet.has(r.time) ? btcRet.get(r.time) : null;
    r.entry_t = r.entry_bar != null ? Number(cs[r.entry_bar].timestamp) : null;
    r.tp1_t = r.tp1_bar != null ? Number(cs[r.tp1_bar].timestamp) : null;
    r.exit_t = r.exit_bar != null ? Number(cs[r.exit_bar].timestamp) : null;
    r.x_t = r.xi != null ? Number(cs[r.xi].timestamp) : null; r.a_t = Number(cs[r.ai].timestamp);
    r.b_t = Number(cs[r.bi].timestamp); r.c_t = Number(cs[r.ci].timestamp);
    if (r.alert) r.m2 = pmSim(cs, r);
  }
  return { sym, recs, ms: Math.round(performance.now() - t0), from: Number(cs[799].timestamp), to: Number(cs[cs.length - 1].timestamp), bars: cs.length - 799 };
}

/* ---------- correlations (real 1h returns, last 72 hours) ---------- */
function correlations() {
  const L = 72, ser = [];
  for (const s of COINS) {
    const r = store.get(s); if (!r || r.length < L + 1) continue;
    const x = []; for (let k = r.length - L; k < r.length; k++) x.push(Math.log(r[k][4] / r[k - 1][4]));
    const m = x.reduce((a, b) => a + b, 0) / L; const d = x.map(v => v - m); const sd = Math.sqrt(d.reduce((a, b) => a + b * b, 0));
    if (sd > 0) ser.push([s, d, sd]);
  }
  const links = [];
  for (let i = 0; i < ser.length; i++) {
    let best = -2, bj = -1;
    for (let j = 0; j < ser.length; j++) {
      if (i === j) continue;
      let dot = 0; const a = ser[i][1], b = ser[j][1]; for (let k = 0; k < L; k++) dot += a[k] * b[k];
      const c = dot / (ser[i][2] * ser[j][2]); if (c > best) { best = c; bj = j; }
    }
    if (bj >= 0) links.push([ser[i][0], ser[bj][0], +best.toFixed(3)]);
  }
  return links;
}

/* ---------- main cycle ---------- */
async function pool(items, n, fn) {
  let k = 0; const run = async () => { while (k < items.length) { const it = items[k++]; await fn(it); } };
  await Promise.all(Array.from({ length: n }, run));
}
async function cycle(reason) {
  if (busy) return; busy = true;
  const t0 = performance.now();
  try {
    post('phase', { phase: 'fetch', reason });
    let done = 0;
    await pool(COINS, 4, async s => {
      try { await refresh(s); } catch (e) { log('err', `${s}: candles unavailable (${e.message})`); }
      done++; post('progress', { phase: 'fetch', done, total: COINS.length, sym: s });
    });
    if (deepenRequested > 0) {
      log('sys', `deepening history: +1000 hours for ${COINS.length} coins`);
      let dd = 0;
      await pool(COINS, 4, async s => { try { await deepen(s); } catch (e) {} dd++; post('progress', { phase: 'deepen', done: dd, total: COINS.length, sym: s }); });
      deepenRequested--;
    }
    post('phase', { phase: 'scan' });
    buildBtc();
    let n = 0;
    for (const s of COINS) {
      const r = scanCoin(s);
      n++;
      if (r) post('scan', r);
      post('progress', { phase: 'scan', done: n, total: COINS.length, sym: s });
      if (n % 8 === 0) await sleep(0);
    }
    post('scanDone', { ms: Math.round(performance.now() - t0), at: now() });
    post('corr', { links: correlations() });
    if (TF === '1h' && self.HSLEARN && !learnDeepened && (store.get('BTCUSDT') || []).length < 2600) {
      learnDeepened = true; log('sys', 'learner: fetching older history (one time on this device)');
      for (let p = 0; p < 2; p++) { let dd = 0; await pool(COINS, 4, async s => { try { await deepen(s); } catch (e) {} dd++; post('progress', { phase: 'deepen', done: dd, total: COINS.length, sym: s }); }); }
    }
    if (SKIP_REPLAY) { post('phase', { phase: 'idle' }); busy = false; return; }
    post('phase', { phase: 'replay' });
    buildBtc();
    n = 0; const allRecs = [];
    for (const s of COINS) {
      const r = replayCoin(s, PAPER_FROM);
      n++;
      if (r) { post('replay', r); for (const x of r.recs) allRecs.push(x); }
      post('progress', { phase: 'replay', done: n, total: COINS.length, sym: s });
      if (n % 4 === 0) await sleep(0);
    }
    post('replayDone', { ms: Math.round(performance.now() - t0), at: now() });
    if (TF === '1h' && self.HSLEARN) { await runLearner(allRecs); post('phase', { phase: 'idle' }); }
  } catch (e) { log('err', 'cycle failed: ' + e.message); }
  busy = false;
}

/* ---------- on-demand backtest: the user picks the dates; older history is fetched only for this ---------- */
async function backtest(from, to) {            // all strengths: the page filters by the strength the user picks
  while (busy) await sleep(500);
  busy = true;
  try {
    const need = from - 800 * STEP;
    MAX_KEEP = Math.max(MAX_KEEP, Math.ceil((lastClosedOpen() - need) / STEP) + 50);
    let pass = 0;
    while (pass < 12) {
      const btc = store.get('BTCUSDT') || [];
      if (btc.length && btc[0][0] <= need) break;
      pass++; let dd = 0;
      await pool(COINS, 4, async s => { try { if (!store.get(s)) await refresh(s); await deepen(s, true); } catch (e) {} dd++; post('btProgress', { stage: 'fetch', pass, done: dd, total: COINS.length }); });
    }
    buildBtc();
    let n = 0;
    for (const s of COINS) {
      const r = replayCoin(s, from, { min_strength: 0, minimum_rrr: 'All Ratios', min_stop_loss: 0, max_stop_loss: 30, visible: H.NAMES.slice() });
      n++;
      if (r) { r.recs = r.recs.filter(x => x.t >= from && x.t <= to && x.alert); post('bt', r); }
      post('btProgress', { stage: 'replay', done: n, total: COINS.length });
      if (n % 4 === 0) await sleep(0);
    }
    post('btDone', { from, to });
  } catch (e) { post('btDone', { from, to, err: e.message }); }
  busy = false;
}

self.onmessage = async ev => {
  const m = ev.data;
  if (m.cmd === 'init') {
    TF = m.tf || '1h'; STEP = TF_MS[TF] || 36e5; OFFSET = m.offset || 0; CFG = m.cfg; COINS = m.coins.slice(); SKIP_REPLAY = !!m.skipReplay; PAPER_FROM = m.paperFrom || null;
    try {
      const info = await getJSON(`${API}/exchangeInfo?symbols=${encodeURIComponent(JSON.stringify(COINS))}`);
      const ok = [];
      for (const s of info.symbols) {
        if (s.status !== 'TRADING' || s.quoteAsset !== 'USDT') continue;
        const f = s.filters.find(x => x.filterType === 'PRICE_FILTER'); ticks[s.symbol] = parseFloat(f.tickSize); ok.push(s.symbol);
      }
      const missing = COINS.filter(s => !ok.includes(s));
      COINS = COINS.filter(s => ok.includes(s));
      if (m.order) COINS.sort((a, b) => (m.order[b] || 0) - (m.order[a] || 0));
      if (m.focus && COINS.includes(m.focus)) COINS = [m.focus].concat(COINS.filter(s => s !== m.focus));
      post('universe', { coins: COINS, ticks, missing });
    } catch (e) {
      // exchangeInfo with many symbols can fail on some networks: fall back to the full list
      log('warn', 'exchangeInfo failed, retrying with the full list');
      const info = await getJSON(`${API}/exchangeInfo?permissions=SPOT`);
      const set = new Set(COINS); const ok = [];
      for (const s of info.symbols) if (set.has(s.symbol) && s.status === 'TRADING' && s.quoteAsset === 'USDT') {
        ticks[s.symbol] = parseFloat(s.filters.find(x => x.filterType === 'PRICE_FILTER').tickSize); ok.push(s.symbol);
      }
      const missing = COINS.filter(s => !ok.includes(s)); COINS = COINS.filter(s => ok.includes(s));
      post('universe', { coins: COINS, ticks, missing });
    }
    cycle('start');
  } else if (m.cmd === 'rescan') {
    cycle('candle close');
  } else if (m.cmd === 'skipReplay') {
    SKIP_REPLAY = !!m.on;
  } else if (m.cmd === 'backtest') {
    backtest(m.from, m.to);
  } else if (m.cmd === 'deepen') {
    deepenRequested++; if (!busy) cycle('deepen');
  } else if (m.cmd === 'candles') {
    let rows = store.get(m.sym);
    if (!rows) { try { rows = await refresh(m.sym); } catch (e) { rows = []; } }
    post('candles', { sym: m.sym, rows: rows.slice(-(m.n || 200)), req: m.req });
  }
};
