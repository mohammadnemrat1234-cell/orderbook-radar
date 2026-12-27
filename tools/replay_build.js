/* Paper trading, computed on GitHub every hour so the website shows it instantly (no waiting on the phone).
 * Runs the SAME worker.js / engine.js / learner.js the site uses (Node, no browser), from a fixed start date,
 * on real Binance Spot candles (data-api.binance.vision), and writes one JSON per timeframe to out/.
 * The workflow publishes out/ to the 'data' branch (one commit, force-pushed — no history growth). */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..'), A = path.join(ROOT, 'docs', 'assets');
const OUT = path.join(ROOT, 'out'), RAW = path.join(ROOT, '.replay_raw');
const PAPER_START = Date.parse('2026-12-01T00:00:00+03:00');      // Mohammad: paper trading starts 1/12/2026
const BT_DAYS = +process.env.BT_DAYS || 92;                        // ready-made backtest: the last ~3 months, all settings
const DAY0 = t => Math.floor((t + 3 * 36e5) / 864e5) * 864e5 - 3 * 36e5;   // start of the day, GMT+3
const BT_FROM = DAY0(Date.now() - BT_DAYS * 864e5);
const TFS = (process.env.TFS || '1h,30m,2h,4h').split(',');
const API = 'https://data-api.binance.vision/api/v3';
const TF_MS = { '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5 };
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(RAW, { recursive: true });

// ---- load the site's own code ----
const msgs = [];
globalThis.self = globalThis;
globalThis.postMessage = m => msgs.push(m);
const realFetch = globalThis.fetch;
globalThis.fetch = (url, o) => String(url).startsWith('../data/deriv.json')        // the learner's futures data, from the repo
  ? Promise.resolve({ ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'data', 'deriv.json'), 'utf8')) })
  : realFetch(url, o);
globalThis.importScripts = (...files) => { for (const f of files) vm.runInThisContext(fs.readFileSync(path.join(A, f.split('?')[0]), 'utf8'), { filename: f }); };
const wsrc = fs.readFileSync(path.join(A, 'worker.js'), 'utf8') + `
;globalThis.__W = { store, ticks, replayCoin, runLearner, buildBtc,
  names: () => H.NAMES.slice(),
  set(o) { TF = o.tf; STEP = TF_MS[TF]; CFG = o.cfg; COINS = o.coins.slice(); MAX_KEEP = 100000; } };`;
vm.runInThisContext(wsrc, { filename: 'worker.js' });
const W = globalThis.__W;

// ---- settings exactly as the site applies them (core.js BOT + docs/settings.json) ----
const core = fs.readFileSync(path.join(A, 'core.js'), 'utf8');
const COINS = core.match(/const COINS = \('([^']+)'\)/)[1].split(/\s+/).map(c => c + 'USDT');
const BOT = Function('return ' + core.match(/const BOT = (\{[^}]+\})/)[1])();
const set = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'settings.json'), 'utf8'));
for (const k of ['prospective_threshold', 'min_strength', 'min_stop_loss', 'max_stop_loss', 'minimum_rrr', 'prospective_invalidation']) if (set[k] != null) BOT[k] = set[k];
if (Array.isArray(set.patterns) && set.patterns.length) BOT.visible = set.patterns.slice();

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(url) {
  for (let k = 0; k < 6; k++) {
    try { const r = await fetch(url); if (r.status === 429 || r.status === 418) { await sleep(30000); continue; } if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { if (k === 5) throw e; await sleep(1500 * (k + 1)); }
  }
}
async function candles(sym, tf, fromMs) {
  const step = TF_MS[tf], file = path.join(RAW, `${sym}_${tf}.json`), lc = Math.floor(Date.now() / step) * step - step;
  let rows = []; try { rows = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  if (rows.length && rows[0][0] > fromMs) rows = [];                       // cache does not reach back far enough
  let start = rows.length ? rows[rows.length - 1][0] + step : fromMs;
  while (start <= lc) {
    const d = await getJSON(`${API}/klines?symbol=${sym}&interval=${tf}&startTime=${start}&limit=1000`);
    if (!d.length) break;
    for (const k of d) if (k[0] <= lc && (!rows.length || k[0] > rows[rows.length - 1][0])) rows.push([k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]);
    start = d[d.length - 1][0] + step; if (d.length < 1000) break;
  }
  fs.writeFileSync(file, JSON.stringify(rows));
  return rows;
}
async function pool(items, n, fn) { let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) await fn(items[k++]); })); }

(async () => {
  const info = await getJSON(`${API}/exchangeInfo?permissions=SPOT`);
  const ticks = {}, ok = new Set();
  for (const s of info.symbols) if (s.status === 'TRADING' && s.quoteAsset === 'USDT') { ticks[s.symbol] = parseFloat(s.filters.find(x => x.filterType === 'PRICE_FILTER').tickSize); ok.add(s.symbol); }
  const coins = COINS.filter(s => ok.has(s)).slice(0, +process.env.LIMIT || 9999);
  Object.assign(W.ticks, ticks);
  for (const tf of TFS) {
    const t0 = Date.now(), step = TF_MS[tf];
    // warm-up: 800 candles before the start; the learner (1h only) studies ~2700 hours of history like the site does
    const fromMs = Math.min(tf === '1h' ? Math.min(PAPER_START - 800 * step, Date.now() - 2700 * step) : PAPER_START - 800 * step, BT_FROM - 800 * step);
    W.store.clear(); W.set({ tf, cfg: BOT, coins });
    await pool(coins, 6, async s => { try { W.store.set(s, await candles(s, tf, fromMs)); } catch (e) { console.log(s, tf, 'candles failed', e.message); } });
    W.buildBtc();
    const replay = [], all = [];
    for (const s of coins) {
      const r = W.replayCoin(s, PAPER_START);
      if (r) { replay.push(r); for (const x of r.recs) all.push(x); }
    }
    // keep every field of the signals the bot would send (paper trading); the other candidates (learning lab only)
    // keep just what the lab reads — this cuts the file to a size a phone loads quickly
    const LAB = ['t', 'sym', 'kind', 'name', 'dir', 'strength', 'alert', 'entered', 'result', 'win', 'gain', 'real_gain', 'best_tp',
      'sl_pct', 'rrr', 'dist_pct', 'prz_pct', 'atr_pct', 'vol_ratio', 'hour', 'btc24', 'tp1_t', 'entry_t', 'exit_t', 'e1',
      'trend', 'support', 'divergence', 'mac', 'fib', 'fvg', 'tlb', 'rev'];
    const lab = [];
    for (const v of replay) {
      const c = v.recs.filter(r => !r.alert).map(r => { const o = {}; for (const k of LAB) if (r[k] !== undefined) o[k] = r[k]; return o; });
      if (c.length) lab.push({ sym: v.sym, recs: c });
      v.recs = v.recs.filter(r => r.alert).map(r => { delete r.key; return r; });
    }
    // ready-made backtest for the website: every strength / RRR / stop 0–30% / pattern (the page filters by what the user picks),
    // only the fields the backtest card reads — so "run backtest" shows the result at once instead of replaying on the phone
    const tb = Date.now(), bt = [], RELAX = { min_strength: 0, minimum_rrr: 'All Ratios', min_stop_loss: 0, max_stop_loss: 30, visible: W.names() };
    const BTK = ['t', 'name', 'strength', 'rrr', 'sl_pct', 'result', 'entered', 'both', 'gain', 'real_gain', 'e1', 'e2'];
    for (const s of coins) {
      const r = W.replayCoin(s, BT_FROM, RELAX); if (!r) continue;
      const recs = r.recs.filter(x => x.alert && x.dir === 'Bullish' && x.t >= BT_FROM).map(x => {
        const o = {}; for (const k of BTK) if (x[k] !== undefined && x[k] !== null) o[k] = x[k];
        if (x.result !== 'open') { delete o.e1; delete o.e2; }            // live value is needed only for open trades
        if (x.m2) o.m2 = { cls: x.m2.cls, usd: x.m2.usd };
        return o;
      });
      if (recs.length) bt.push({ sym: s, recs });
    }
    const at = Date.now(), round = (k, v) => typeof v === 'number' && !Number.isInteger(v) ? +v.toPrecision(7) : v;
    fs.writeFileSync(path.join(OUT, `lab_${tf}.json`), JSON.stringify({ tf, at, lab }, round));
    const out = { tf, at, start: PAPER_START, coins: replay.length, cfg: BOT, replay };
    if (tf === '1h') {
      msgs.length = 0; await W.runLearner(all);
      const L = msgs.find(m => m.type === 'learn'); if (L) out.learn = L;
      if (L) fs.writeFileSync(path.join(OUT, 'learn.json'), JSON.stringify({ at: Date.now(), learn: L }));   // bot 3 on every timeframe page
    }
    fs.writeFileSync(path.join(OUT, `paper_${tf}.json`), JSON.stringify(out, round));
    fs.writeFileSync(path.join(OUT, `bt_${tf}.json`), JSON.stringify({ tf, at, from: BT_FROM, bt }, round));
    console.log(`${tf}: backtest ${BT_DAYS}d ${bt.reduce((a, v) => a + v.recs.length, 0)} signals, ${((at - tb) / 1000).toFixed(0)}s, ${(fs.statSync(path.join(OUT, `bt_${tf}.json`)).size / 1e6).toFixed(1)} MB`);
    console.log(`${tf}: ${replay.length} coins, ${all.length} records, ${((Date.now() - t0) / 1000).toFixed(0)}s, paper ${(fs.statSync(path.join(OUT, `paper_${tf}.json`)).size / 1e6).toFixed(1)} MB, lab ${(fs.statSync(path.join(OUT, `lab_${tf}.json`)).size / 1e6).toFixed(1)} MB`);
  }
})().catch(e => { console.error(e); process.exit(1); });
