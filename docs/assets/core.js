/* Suhaib Harmonic — core: live data, routing, shared drawing.
 * Data sources (all public, all real): Binance Spot REST  https://data-api.binance.vision/api/v3
 *                                     Binance Spot stream wss://data-stream.binance.vision/stream
 * No server of ours, no simulated or random numbers. */
(function () {
'use strict';
const HS = window.HS = {};
const API = 'https://data-api.binance.vision/api/v3';
const WSS = 'wss://data-stream.binance.vision/stream';
const CHANNEL = 'https://t.me/Suhaib_HSI_Signals_bot';
const LAYOUT = 'l_73991f5a-8616-4896-a6bf-72edab07eeeb';
// The bot's filters (Telegram channel) — the site uses exactly the same ones.
const BOT = { patterns_type: 'Bullish Patterns', prospective_threshold: 1, min_strength: 0, min_stop_loss: 1, max_stop_loss: 4, minimum_rrr: '1.5:1' };
// Settings page (docs/settings.json) — the bot and the site both read this file.
const SET = { apex_near_pct: 0.6, apex_stop_target: 4 };
function applySettings(j) {
  if (!j) return;
  Object.assign(SET, j);
  for (const k of ['prospective_threshold', 'min_strength', 'min_stop_loss', 'max_stop_loss', 'minimum_rrr', 'prospective_invalidation']) if (j[k] != null) BOT[k] = j[k];
  if (Array.isArray(j.patterns) && j.patterns.length) BOT.visible = j.patterns.slice();
}
async function loadSettings() {
  try { const r = await fetch('settings.json?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) applySettings(await r.json()); } catch (e) {}
}
const apexMul = () => 1 + (+SET.apex_near_pct || 0.6) / 100;
const rrNum = () => BOT.minimum_rrr === 'All Ratios' ? 0 : parseFloat(BOT.minimum_rrr);
const rulesAr = () => `القوة ${BOT.min_strength}+، الستوب ${BOT.min_stop_loss}–${BOT.max_stop_loss}%، العائد/المخاطرة ${BOT.minimum_rrr === 'All Ratios' ? 'أي نسبة' : rrNum() + '+'}`;
const rulesEn = () => `strength ≥${BOT.min_strength} · stop ${BOT.min_stop_loss}–${BOT.max_stop_loss}% · R:R ≥${rrNum()}`;
// Permitted (halal) list dated 13/11/2026, limited to the 211 pairs trading against USDT on Binance Spot.
const COINS = ('0G 2Z ACH ACT ADA AGLD AIXBT ALGO ALPINE ALT AMP ANKR APE API3 APT ARB ARKM ARK ARPA AR ASTR ATOM AT AVA AVAX AWE AXL BANANA BAND BAT BCH BEAMX BICO BIO BMT BREV BTC BTTC CELO CELR CFX CGPT CHR CHZ CKB COOKIE CTK CTSI C CVC CYBER DASH DCR DEXE DGB DIA DOGE DOT DUSK EDU EGLD EIGEN ENJ ENSO ENS ERA ESP ETC ETH FET FIDA FIL FLUX GALA GAS GLMR GLM GMT GPS GRAM GRT GTC G HBAR HIVE HOLO HOT HYPER ICP ID IMX INIT IOST IOTA IOTX IO IQ JASMY KAIA KAITO KGST KITE KSM LA LINEA LINK LPT LSK LTC LUMIA LUNA MAGIC MANA MANTA MASK MEGA METIS ME MINA MIRA MOVE MOVR MTL NEAR NEWT NIGHT NIL ONE ONG OPEN OP PARTI PHA POL POLYX PORTAL POWR PROM PROVE PUNDIX PYTH QKC QNT QTUM RAD RARE RENDER REQ RLC RONIN ROSE RSR RVN SAGA SAHARA SAND SAPIEN SCR SC SEI SENT SFP SHELL SIGN SKL SOL SOMI SOPH SSV STEEM STRAX STX SUI S SXT TAO TFUEL THETA TIA TNSR TOWNS TRB TRX TWT VANA VET VIRTUAL VTHO WAL WAXP WCT WLD W XAI XEC XLM XNO XPL XRP XTZ XVG ZAMA ZEC ZEN ZIL ZKC ZKP ZK ZRO')
  .split(' ').map(c => c + 'USDT');
const TVI = { '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '1d': 'D' };
const TF_MS = { '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '1d': 864e5 };
const Q = new URLSearchParams(location.search);
const TF_OK = ['5m', '15m', '30m', '1h', '2h', '4h'];
let _tfSaved = null; try { _tfSaved = localStorage.getItem('hs_tf'); } catch (e) {}
const TF = TVI[Q.get('tf')] ? Q.get('tf') : (TF_OK.includes(_tfSaved) ? _tfSaved : '1h');   // link > last choice > 1h
// timeframe switch in the header: remembers the choice and reloads the page on that frame (same page/hash)
function setTF(tf) {
  if (!TF_OK.includes(tf)) return;
  try { localStorage.setItem('hs_tf', tf); } catch (e) {}
  const q = new URLSearchParams(location.search); q.set('tf', tf);
  location.href = location.pathname + '?' + q.toString() + location.hash;
}
document.addEventListener('DOMContentLoaded', () => {
  const sel = document.getElementById('tfSel'); if (!sel) return;
  sel.value = TF; sel.addEventListener('change', () => setTF(sel.value));
});
Object.assign(HS, { setTF, API, WSS, CHANNEL, LAYOUT, BOT, SET, COINS, TVI, TF_MS, TF, Q, apexMul, rulesAr, rulesEn, rrNum, applySettings, loadSettings });

/* ---------- helpers ---------- */
const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const decOf = tick => tick ? Math.max(0, Math.round(-Math.log10(tick))) : 6;
function fp(v, sym, strip) {                                  // price with the coin's tick precision
  if (v == null || !isFinite(v)) return '—';
  const t = S.ticks[sym];
  let d = t ? decOf(t) : (v >= 1000 ? 2 : v >= 1 ? 4 : v >= 0.01 ? 6 : 8);
  const s = Number(v).toFixed(d);
  return strip && s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}
const pc = (v, d = 2) => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + v.toFixed(d) + '%';
const big = v => !isFinite(v) ? '—' : v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v.toFixed(0);
const base = s => s.replace(/USDT$/, '');
const tz = { jo: 'Asia/Amman', eg: 'Africa/Cairo', iq: 'Asia/Baghdad' };
const fmtT = (ms, zone, o) => new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: zone || tz.jo, hour: '2-digit', minute: '2-digit', hour12: false }, o || {})).format(new Date(ms));
const fmtD = (ms, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone || tz.jo }).format(new Date(ms));
const ago = ms => { const m = Math.round((Date.now() - ms) / 6e4); return m < 60 ? `${m}د` : m < 1440 ? `${Math.floor(m / 60)}س ${m % 60}د` : `${Math.floor(m / 1440)}ي`; };
Object.assign(HS, { $, esc, fp, pc, big, base, tz, fmtT, fmtD, ago, decOf });

/* ---------- state ---------- */
const S = HS.S = {
  coins: COINS.slice(), ticks: {}, missing: [], offset: 0,
  px: {}, dir: {}, pulse: {}, chg: {}, qv: {}, open24: {},
  scans: new Map(), replay: new Map(), links: [], hi24: {}, lo24: {}, vol24: {},
  phase: 'init', prog: { phase: '', done: 0, total: 0 }, cycle: 0, lastScanAt: 0, scanMs: 0, replayAt: 0, replayMs: 0,
  logs: [], events: [], pipe: null,
  ws: null, wsState: 'off', subs: new Set(), msgs: 0, msgSec: [], lat: [], rtt: null, weight: null, raw: '',
  focus: 'BTCUSDT', book: null, trades: [], kline: {}, candleCache: new Map(),
  view: null,
};
function resetPipe() { S.pipe = { coins: 0, found: 0, strength: 0, sl: 0, rrr: 0, signals: 0, rej: { strength: 0, sl: 0, rrr: 0, overlap: 0 } }; }
resetPipe();

/* ---------- log (real events only) ---------- */
HS.log = function (tag, text) {
  S.logs.unshift({ t: Date.now(), tag, text });
  if (S.logs.length > 400) S.logs.length = 400;
};

/* ---------- deep links to the apps ---------- */
const ua = navigator.userAgent;
const isAndroid = /Android/i.test(ua);
const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function intent(url, pkg) {
  const u = new URL(url);
  return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=${pkg};S.browser_fallback_url=${encodeURIComponent(url)};end`;
}
HS.links = function (sym, tf) {
  tf = tf || TF;
  const tvWeb = `https://www.tradingview.com/chart/?symbol=BINANCE:${sym}&interval=${TVI[tf] || '60'}`;
  const bnWeb = `https://app.binance.com/en/trade/${base(sym)}_USDT?type=spot`;
  const tfWeb = `https://thefreechart.com/chart?symbol=BINANCE:${sym}&layout=${LAYOUT}`;
  return {
    tv: { web: tvWeb, app: isAndroid ? intent(tvWeb, 'com.tradingview.tradingviewapp') : isIOS ? `https://www.tradingview.com/symbols/BINANCE-${sym}/` : tvWeb },
    bn: { web: bnWeb, app: isAndroid ? intent(bnWeb, 'com.binance.dev') : bnWeb },
    tf: { web: tfWeb, app: tfWeb },
    cv: { web: `https://chartavia.com/chart?symbol=${sym}`, app: `https://chartavia.com/chart?symbol=${sym}` },
    tfHide: (SET.freechart_hide || ['XPL']).includes(base(sym)),   // no spot pair on The Free Chart: hide, never a futures link
  };
};
HS.mobile = isAndroid || isIOS;

/* ---------- Binance REST (main thread: prices, 24h stats, time) ---------- */
async function getJSON(url) {
  const t0 = performance.now();
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const w = r.headers.get('x-mbx-used-weight-1m'); if (w) S.weight = +w;
  const j = await r.json();
  S.lat.push(Math.round(performance.now() - t0)); if (S.lat.length > 60) S.lat.shift();
  return j;
}
HS.getJSON = getJSON;
async function syncTime() {
  try {
    const t0 = Date.now(); const j = await getJSON(`${API}/time`); const t1 = Date.now();
    S.rtt = t1 - t0; S.offset = j.serverTime - (t0 + t1) / 2;
  } catch (e) {}
}
const symParam = () => encodeURIComponent(JSON.stringify(S.coins));
async function pollPrices() {
  try {
    const j = await getJSON(`${API}/ticker/price?symbols=${symParam()}`);
    const t = performance.now();
    for (const { symbol, price } of j) {
      const p = +price, o = S.px[symbol];
      if (o !== undefined && p !== o) { S.pulse[symbol] = t; S.dir[symbol] = p > o ? 1 : -1; }
      S.px[symbol] = p;
      if (S.open24[symbol]) S.chg[symbol] = 100 * (p / S.open24[symbol] - 1);
    }
    S.pxAt = Date.now();
  } catch (e) { HS.log('err', 'price poll failed: ' + e.message); }
}
async function poll24() {
  try {
    const j = await getJSON(`${API}/ticker/24hr?type=MINI&symbols=${symParam()}`);
    for (const r of j) { S.open24[r.symbol] = +r.openPrice; S.qv[r.symbol] = +r.quoteVolume; S.hi24[r.symbol] = +r.highPrice; S.lo24[r.symbol] = +r.lowPrice; S.vol24[r.symbol] = +r.volume; if (S.px[r.symbol] === undefined) S.px[r.symbol] = +r.lastPrice; S.chg[r.symbol] = 100 * (+r.lastPrice / +r.openPrice - 1); }
    S.t24At = Date.now();
  } catch (e) { HS.log('err', '24h stats failed: ' + e.message); }
}

/* ---------- WebSocket (focus coin: trades, order book, live candle) ---------- */
function wsOpen() {
  if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
  let want = [...S.want || []];
  if (!want.length) want = ['btcusdt@miniTicker'];
  const url = WSS + '?streams=' + want.join('/');
  let ws;
  try { ws = new WebSocket(url); } catch (e) { return; }
  S.ws = ws; S.wsState = 'connecting'; S.subs = new Set(want);
  ws.onopen = () => { S.wsState = 'live'; HS.log('ws', `stream connected · ${want.length} streams · data-stream.binance.vision`);
    const cur = [...S.want || []]; if (cur.length && (cur.length !== want.length || cur.some(x => !S.subs.has(x)))) HS.want(cur); };
  ws.onmessage = ev => {
    S.msgs++; S.raw = ev.data.length > 220 ? ev.data.slice(0, 220) + '…' : ev.data;
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m.stream) return;
    const [sym, kind] = [m.stream.split('@')[0].toUpperCase(), m.stream.split('@')[1]];
    const d = m.data;
    if (kind === 'aggTrade') {
      S.trades.unshift({ t: d.T, p: +d.p, q: +d.q, sell: d.m, sym });
      if (S.trades.length > 400) S.trades.length = 400;
      S.px[sym] = +d.p;
    } else if (kind === 'depth20') {
      S.book = { sym, bids: d.bids.map(x => [+x[0], +x[1]]), asks: d.asks.map(x => [+x[0], +x[1]]), t: Date.now() };
    } else if (kind.startsWith('kline')) {
      const k = d.k; S.kline[sym] = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, x: k.x };
      if (k.x) { HS.log('ws', `${sym} ${k.i} candle closed at ${k.c}`); }
    }
  };
  ws.onclose = () => { S.wsState = 'off'; S.ws = null; setTimeout(wsOpen, 2500); };
  ws.onerror = () => {};
}
HS.want = function (streams) {                      // desired stream set for the current view
  if (!streams.length) streams = ['btcusdt@miniTicker'];
  S.want = new Set(streams);
  const ws = S.ws;
  if (!ws || ws.readyState !== 1) { if (!ws) wsOpen(); return; }
  const add = [...S.want].filter(s => !S.subs.has(s)), del = [...S.subs].filter(s => !S.want.has(s));
  if (del.length) ws.send(JSON.stringify({ method: 'UNSUBSCRIBE', params: del, id: Date.now() % 1e6 }));
  if (add.length) ws.send(JSON.stringify({ method: 'SUBSCRIBE', params: add, id: (Date.now() + 1) % 1e6 }));
  S.subs = new Set(S.want);
};
HS.focusStreams = sym => { const s = sym.toLowerCase(); return [`${s}@aggTrade`, `${s}@depth20@100ms`, `${s}@kline_${TF}`]; };
HS.setFocus = function (sym, rec, auto) {
  if (!S.coins.includes(sym) && !COINS.includes(sym)) return;
  if (!auto) S.userFocus = true;
  if (sym !== S.focus) { S.focus = sym; S.book = null; S.trades = S.trades.filter(t => t.sym === sym); HS.log('sys', `focus → ${sym}`); }
  S.focusRec = rec || null;
  HS.candles(sym);
  if (S.view && S.view.onFocus) S.view.onFocus(sym);
};

/* ---------- worker (the V26 scanner) ---------- */
let W = null; const pending = new Map();
HS.candles = function (sym, n) {                      // closed candles for charts (from the worker's cache)
  if (S.candleCache.has(sym) && Date.now() - S.candleCache.get(sym).at < 6e4) return Promise.resolve(S.candleCache.get(sym).rows);
  if (pending.has(sym)) return pending.get(sym).p;
  let res; const p = new Promise(r => (res = r));
  pending.set(sym, { p, res });
  W.postMessage({ cmd: 'candles', sym, n: n || 1000 });
  return p;
};
function onWorker(m) {
  switch (m.type) {
    case 'universe':
      S.coins = m.coins; S.ticks = m.ticks; S.missing = m.missing;
      HS.log('sys', `universe: ${m.coins.length} permitted pairs on Binance Spot · tick sizes loaded`);
      break;
    case 'phase':
      S.phase = m.phase;
      if (m.phase === 'fetch') { S.cycle++; S.cycleStart = Date.now(); HS.log('sys', `cycle #${S.cycle} · ${m.reason} · syncing candles`); }
      if (m.phase === 'scan') { resetPipe(); HS.log('scan', `V55 engine · scanning ${S.coins.length} coins · filters: ${rulesEn()}`); }
      if (m.phase === 'replay') HS.log('sys', 'replaying the bot hour by hour for paper trading & learning lab');
      break;
    case 'progress': S.prog = m; break;
    case 'net': if (m.weight) S.weight = +m.weight; S.lat.push(m.ms); if (S.lat.length > 60) S.lat.shift(); break;
    case 'scan': {
      S.scans.set(m.sym, m);
      const P = S.pipe; P.coins++;
      const q = m.recs.filter(r => r.qualified);
      HS.log('scan', `${m.sym.padEnd(11)} 800 bars · ${m.recs.length} live pattern${m.recs.length === 1 ? '' : 's'} · ${q.length} qualified · ${m.ms}ms`);
      for (const r of m.recs) {
        P.found++;
        const ev = { sym: m.sym, r, stage: 0 };
        if (r.reason === 'strength') { P.rej.strength++; ev.stop = 2; HS.log('rej', `${base(m.sym)} ${r.name} · strength ${r.strength}/8 < ${BOT.min_strength}`); }
        else {
          P.strength++;
          const avg = (r.e1 + r.e2) / 2, slp = 100 * (avg - r.sl) / avg, rr = (r.targets[0] - avg) / (avg - r.sl);
          if (r.reason === 'sl') { P.rej.sl++; ev.stop = 3; HS.log('rej', `${base(m.sym)} ${r.name} · stop ${slp.toFixed(2)}% outside ${BOT.min_stop_loss}–${BOT.max_stop_loss}%`); }
          else {
            P.sl++;
            if (r.reason === 'rrr') { P.rej.rrr++; ev.stop = 4; HS.log('rej', `${base(m.sym)} ${r.name} · R:R ${rr.toFixed(2)} < 1.5`); }
            else {
              P.rrr++;
              if (r.reason === 'overlap') { P.rej.overlap++; ev.stop = 5; HS.log('rej', `${base(m.sym)} ${r.name} · same X point, weaker fit than another pattern`); }
              else { P.signals++; ev.stop = 6; HS.log('pass', `${base(m.sym)} ${r.name} · strength ${r.strength}/8 · E1 ${fp(r.e1, m.sym)} · stop ${slp.toFixed(2)}% · R:R ${rr.toFixed(2)}${r.fresh ? ' · NEW THIS HOUR' : ''}`); }
            }
          }
        }
        S.events.push(ev);
      }
      if (S.events.length > 600) S.events.splice(0, S.events.length - 600);
      break;
    }
    case 'scanDone':
      S.lastScanAt = Date.now(); S.scanMs = m.ms;
      if (!S.userFocus) {                              // focus the live signal closest to its entry
        const q = HS.qualified().filter(r => HS.liveState(r).k !== 'off').sort((a, b) => (HS.dist(a) ?? 99) - (HS.dist(b) ?? 99));
        if (q.length) HS.setFocus(q[0].sym, q[0], true);
      }
      HS.log('sys', `scan complete · ${S.pipe.coins} coins · ${S.pipe.found} patterns · ${S.pipe.signals} qualified · ${(m.ms / 1000).toFixed(1)}s`);
      break;
    case 'replay': S.replay.set(m.sym, m); break;
    case 'replayDone':
      S.replayAt = Date.now(); S.replayMs = m.ms; S.phase = 'idle';
      HS.log('sys', `replay complete · ${[...S.replay.values()].reduce((a, r) => a + r.recs.length, 0)} historical patterns with outcomes`);
      if (HS.onReplayDone) HS.onReplayDone();
      break;
    case 'corr': S.links = m.links; break;
    case 'learn': if (m.ok) { S.learn = m; S.learnErr = null; } else S.learnErr = m.why; break;
    case 'bt': S.bt.recs.set(m.sym, m); break;
    case 'btProgress': S.bt.prog = m; if (HS.onBt) HS.onBt(); break;
    case 'btDone': S.bt.running = false; S.bt.done = m; if (HS.onBt) HS.onBt(); break;
    case 'candles': {
      S.candleCache.set(m.sym, { rows: m.rows, at: Date.now() });
      const pnd = pending.get(m.sym); if (pnd) { pending.delete(m.sym); pnd.res(m.rows); }
      break;
    }
    case 'log': HS.log(m.level === 'err' ? 'err' : 'sys', m.text); break;
  }
  if (S.view && S.view.onData) S.view.onData(m.type, m);
}
HS.deepen = () => { W.postMessage({ cmd: 'deepen' }); HS.log('sys', 'deepen history requested'); };

/* ---------- derived helpers ---------- */
HS.allRecs = () => { const a = []; for (const s of S.scans.values()) for (const r of s.recs) a.push(r); return a; };
HS.qualified = () => HS.allRecs().filter(r => r.qualified);
HS.livePx = sym => S.px[sym];
// live status of a signal: facts only (engine state + live price + highs since formation)
HS.liveState = function (r) {
  const p = S.px[r.sym];
  if (r.category === 'Active (Targets Hit)') return { k: 'tp', t: 'TARGET HIT', ar: 'تحقق هدف' };
  if (r.category === 'Active (Entry Valid)') return { k: 'in', t: 'IN TRADE', ar: 'تم الدخول' };
  if (p != null && p <= r.e1) return { k: 'in', t: 'AT ENTRY', ar: 'عند الدخول' };
  const t4 = r.targets[3];
  if ((r.maxHighSince != null && r.maxHighSince >= t4) || (p != null && p >= t4)) return { k: 'off', t: 'T4 RUN', ar: 'وصل الهدف 4 قبل الدخول' };
  if (p != null && p <= r.e1 * apexMul()) return { k: 'apex', t: 'APEX ZONE', ar: 'منطقة APEX' };
  if (r.fresh) return { k: 'fresh', t: 'NEW', ar: 'جديدة' };
  return { k: 'wait', t: 'WAITING', ar: 'بانتظار الدخول' };
};
HS.dist = r => { const p = S.px[r.sym]; return p == null ? null : 100 * (p / r.e1 - 1); };

/* ---------- shared chart: candles + harmonic pattern + targets drawn on the candles ---------- */
HS.drawChart = function (cv, o) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.direction = 'ltr'; g.textAlign = 'left';
  cv._o = o; if (!cv._bound) HS.chartInteract(cv);
  let vw = cv._vw; if (!vw || vw.sym !== o.sym) vw = cv._vw = { sym: o.sym, n: null, off: 0, ys: 1, yo: 0, cx: null };
  const A = (o.candles || []).slice();
  const live = o.live;
  if (live && A.length && live.t > A[A.length - 1].t) A.push(live);
  else if (live && A.length && live.t === A[A.length - 1].t) A[A.length - 1] = live;
  // default view: enough history for the whole X-A-B-C leg (between 60 and 220 candles)
  let nd = o.minBars || 90;
  if (o.levels && o.levels.pts && o.levels.pts.length && A.length) {
    const t0 = Math.min(...o.levels.pts.map(p => p.t));
    let i0 = A.findIndex(k => k.t >= t0); if (i0 < 0) i0 = 0;
    nd = Math.min(220, Math.max(o.minBars || 60, A.length - i0 + 4));
  }
  if (!A.length) { g.fillStyle = '#5a6480'; g.font = '12px JetBrains Mono'; g.fillText('loading candles…', 14, 24); return; }
  // user view (zoom / pan) — like TradingView
  const n = Math.max(8, Math.min(A.length, Math.round(vw.n || nd)));
  vw.off = Math.max(-Math.floor(n * 0.7), Math.min(A.length - n, vw.off));
  const offI = Math.round(vw.off), s0 = A.length - n - Math.max(0, offI);
  const K = A.slice(s0, s0 + n), spare = Math.max(0, -offI);
  const lv = o.levels; const sym = o.sym;
  const narrow = W < 560;
  g.font = '600 10px JetBrains Mono';
  const labW = lv ? Math.max(...lv.targets.map((t, i) => g.measureText(`T${i + 1} ${fp(t, sym, true)}${narrow ? '' : '  +00.00%'}`).width)) + 14 : 70;
  const padR = Math.min(W * 0.42, Math.max(70, labW)), padT = 14, padB = 22, cw = W - padR;
  const step = cw / (n + (lv ? 6 : 1) + spare), bw = Math.max(1.2, step * 0.62);
  let lo = Math.min(...K.map(k => k.l)), hi = Math.max(...K.map(k => k.h));
  const clipped = [];
  if (lv && vw.n == null) {
    lo = Math.min(lo, lv.sl, lv.e2); hi = Math.max(hi, lv.targets[3]);
    for (let i = 4; i < lv.targets.length; i++) { if (lv.targets[i] <= hi + (hi - lo) * 0.25) hi = Math.max(hi, lv.targets[i]); else clipped.push(i); }
    if (lv.pts) for (const p of lv.pts) if (p && p.v != null) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
  }
  { const pad = (hi - lo) * 0.05 || hi * 0.01; lo -= pad; hi += pad; }
  { const mid = (lo + hi) / 2 + vw.yo * (hi - lo), half = (hi - lo) / 2 / vw.ys; lo = mid - half; hi = mid + half; }
  if (lv && vw.n != null) for (let i = 0; i < lv.targets.length; i++) if (lv.targets[i] > hi) clipped.push(i);
  const y = v => padT + (hi - v) / (hi - lo) * (H - padT - padB);
  const xAt = i => i * step + step / 2;
  const idxOf = t => { if (t == null) return -1e9; let a = 0, b = A.length - 1; if (t < A[0].t) return -1e9; while (a < b) { const m = (a + b + 1) >> 1; if (A[m].t <= t) a = m; else b = m - 1; } return a - s0; };
  cv._geo = { cw, step, padT, padB, H, lo, hi, n, K, sym };
  g.save(); g.beginPath(); g.rect(0, 0, cw, H); g.clip();
  // grid
  g.strokeStyle = 'rgba(130,150,200,.07)'; g.lineWidth = 1;
  for (let k = 1; k < 5; k++) { const yy = padT + k * (H - padT - padB) / 5; g.beginPath(); g.moveTo(0, yy); g.lineTo(cw, yy); g.stroke(); }
  // time axis (Amman)
  g.fillStyle = '#5a6480'; g.font = '10px JetBrains Mono';
  const every = Math.max(1, Math.round(n / 5));
  for (let i = 0; i < n; i += every) g.fillText(fmtT(K[i].t), Math.min(cw - 34, xAt(i) - 14), H - 6);
  let xStart = 0;
  if (lv) {
    const fi = idxOf(lv.formedT);
    xStart = fi > -1e8 ? Math.max(0, Math.min(cw, xAt(fi))) : cw * 0.55;
    // reward zone E1→T4 and risk zone E2→SL, drawn from the signal candle to the right edge
    const rg = g.createLinearGradient(0, y(lv.targets[3]), 0, y(lv.e1));
    rg.addColorStop(0, 'rgba(34,197,94,.16)'); rg.addColorStop(1, 'rgba(34,197,94,.03)');
    g.fillStyle = rg; g.fillRect(xStart, y(lv.targets[3]), cw - xStart, y(lv.e1) - y(lv.targets[3]));
    g.fillStyle = 'rgba(244,63,94,.10)'; g.fillRect(xStart, y(lv.e2), cw - xStart, y(lv.sl) - y(lv.e2));
    g.fillStyle = 'rgba(245,185,66,.16)'; g.fillRect(xStart, y(lv.e1), cw - xStart, y(lv.e2) - y(lv.e1));
    if (fi >= 0) { g.fillStyle = 'rgba(96,165,250,.10)'; g.fillRect(xAt(fi) - step / 2, 0, step, H - padB); }
  }
  // candles
  for (let i = 0; i < n; i++) {
    const k = K[i], x = xAt(i), upc = k.c >= k.o;
    g.strokeStyle = g.fillStyle = upc ? '#22c55e' : '#f43f5e';
    g.globalAlpha = i === n - 1 && live ? 1 : 0.92;
    g.beginPath(); g.moveTo(x, y(k.h)); g.lineTo(x, y(k.l)); g.stroke();
    g.fillRect(x - bw / 2, y(Math.max(k.o, k.c)), bw, Math.max(1, Math.abs(y(k.o) - y(k.c))));
  }
  g.globalAlpha = 1;
  if (lv) {
    // harmonic legs X-A-B-C-D (D = entry zone)
    if (lv.pts && lv.pts.length) {
      const P = lv.pts.map(p => p && p.t != null ? { x: xAt(idxOf(p.t)), y: y(p.v), l: p.l, ok: idxOf(p.t) > -1e8 } : null).filter(p => p && p.ok);
      if (P.length >= 2) {
        const dX = Math.min(cw - 4, xStart + step * 3), dY = y((lv.e1 + lv.e2) / 2);
        g.strokeStyle = 'rgba(96,165,250,.95)'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(P[0].x, P[0].y);
        for (const p of P.slice(1)) g.lineTo(p.x, p.y);
        g.stroke(); g.setLineDash([4, 4]); g.beginPath(); g.moveTo(P[P.length - 1].x, P[P.length - 1].y); g.lineTo(dX, dY); g.stroke(); g.setLineDash([]);
        g.fillStyle = 'rgba(96,165,250,.07)'; g.beginPath(); g.moveTo(P[0].x, P[0].y); for (const p of P.slice(1)) g.lineTo(p.x, p.y); g.lineTo(dX, dY); g.closePath(); g.fill();
        g.font = '700 11px JetBrains Mono';
        for (const p of P.concat([{ x: dX, y: dY, l: 'D' }])) {
          g.fillStyle = '#0b1222'; g.beginPath(); g.arc(p.x, p.y, 8, 0, 7); g.fill();
          g.strokeStyle = p.l === 'D' ? '#f5b942' : '#60a5fa'; g.lineWidth = 1.2; g.stroke();
          g.fillStyle = p.l === 'D' ? '#f5b942' : '#dbeafe'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(p.l, p.x, p.y + 0.5);
        }
        g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      }
    }
    g.restore(); g.save();
    // level lines + labels on the right
    const labels = [];
    const line = (v, color, dash, txt, tcol, w) => {
      if (v < lo || v > hi) return;
      g.strokeStyle = color; g.lineWidth = w || 1; g.setLineDash(dash || []);
      g.beginPath(); g.moveTo(xStart, y(v)); g.lineTo(cw, y(v)); g.stroke(); g.setLineDash([]);
      labels.push({ y: y(v), txt, col: tcol || color });
    };
    lv.targets.forEach((t, i) => line(t, i < 4 ? 'rgba(74,222,128,.75)' : 'rgba(74,222,128,.4)', [5, 4], `T${i + 1} ${fp(t, sym, true)}${narrow ? '' : '  ' + pc(100 * (t / lv.e1 - 1))}`, i < 4 ? '#4ade80' : 'rgba(74,222,128,.7)'));
    line(lv.e1, '#f5b942', [], `E1 ${fp(lv.e1, sym, true)}`, '#f5b942', 1.4);
    line(lv.e2, '#f5b942', [], `E2 ${fp(lv.e2, sym, true)}`, '#f5b942', 1.4);
    line(lv.sl, '#fb7185', [6, 4], `SL ${fp(lv.sl, sym, true)}${narrow ? '' : '  ' + pc(100 * (lv.sl / ((lv.e1 + lv.e2) / 2) - 1))}`, '#fb7185', 1.3);
    // de-overlap labels
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 13) labels[i].y = labels[i - 1].y + 13;
    g.font = '600 10px JetBrains Mono'; g.textBaseline = 'middle';
    for (const L of labels) {
      const tw = g.measureText(L.txt).width;
      g.fillStyle = 'rgba(8,12,24,.88)'; g.fillRect(cw + 2, L.y - 7, Math.min(padR - 2, tw + 8), 14);
      g.fillStyle = L.col; g.fillText(L.txt, cw + 6, L.y);
    }
    if (clipped.length) { g.fillStyle = 'rgba(74,222,128,.7)'; g.fillText(`T${clipped[0] + 1}+ ↑ ${fp(lv.targets[clipped[clipped.length - 1]], sym, true)}`, cw + 7, padT + 4); }
    g.textBaseline = 'alphabetic';
  }
  g.restore();
  // live price tag
  const lp = o.price != null ? o.price : K[n - 1].c;
  if (lp >= lo && lp <= hi) {
    const py = y(lp);
    g.strokeStyle = 'rgba(59,130,246,.7)'; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, py); g.lineTo(cw, py); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#3b82f6'; const tx = fp(lp, sym); g.font = '700 10.5px JetBrains Mono';
    const tw = g.measureText(tx).width + 10;
    g.fillRect(cw - tw - 2, py - 8, tw, 16); g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(tx, cw - tw + 3, py); g.textBaseline = 'alphabetic';
  }
  // crosshair (tap / mouse) with price, time and OHLC
  const c = vw.cx;
  if (c && c.x < cw && c.y > padT && c.y < H - padB) {
    const i = Math.max(0, Math.min(n - 1, Math.floor(c.x / step))), k = K[i], xx = xAt(i), pv = hi - (c.y - padT) / (H - padT - padB) * (hi - lo);
    g.strokeStyle = 'rgba(200,210,235,.55)'; g.lineWidth = 1; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(xx, 0); g.lineTo(xx, H - padB); g.moveTo(0, c.y); g.lineTo(W, c.y); g.stroke(); g.setLineDash([]);
    g.font = '700 10px JetBrains Mono'; g.textBaseline = 'middle';
    const pt = fp(pv, sym), pw = g.measureText(pt).width + 10;
    g.fillStyle = '#334155'; g.fillRect(cw + 2, c.y - 8, pw, 16); g.fillStyle = '#fff'; g.fillText(pt, cw + 7, c.y);
    if (k) {
      const tt = fmtT(k.t), tw2 = g.measureText(tt).width + 10, tx2 = Math.max(0, Math.min(cw - tw2, xx - tw2 / 2));
      g.fillStyle = '#334155'; g.fillRect(tx2, H - padB + 2, tw2, 16); g.fillStyle = '#fff'; g.fillText(tt, tx2 + 5, H - padB + 10);
      const ch = 100 * (k.c / k.o - 1), info = `O ${fp(k.o, sym)}  H ${fp(k.h, sym)}  L ${fp(k.l, sym)}  C ${fp(k.c, sym)}  ${pc(ch)}`;
      g.font = '600 10px JetBrains Mono'; const iw = g.measureText(info).width + 10;
      g.fillStyle = 'rgba(8,12,24,.88)'; g.fillRect(4, 40, Math.min(cw - 8, iw), 16);
      g.fillStyle = ch >= 0 ? '#4ade80' : '#fb7185'; g.fillText(info, 9, 48);
    }
    g.textBaseline = 'alphabetic';
  }
};

/* ---------- chart controls: zoom / pan / pinch / crosshair / full screen (TradingView-like) ---------- */
HS.chartInteract = function (cv) {
  cv._bound = true;
  const wrap = document.createElement('div'); wrap.className = 'chwrap';
  cv.parentNode.insertBefore(wrap, cv); wrap.appendChild(cv);
  const bar = document.createElement('div'); bar.className = 'chbar';
  bar.innerHTML = '<button data-a="out" title="تصغير">−</button><button data-a="in" title="تكبير">+</button><button data-a="reset" title="الوضع الأصلي">⟲</button><button data-a="full" title="ملء الشاشة">⛶</button>';
  wrap.appendChild(bar);
  const V = () => cv._vw, G = () => cv._geo, redraw = () => { if (cv._o) HS.drawChart(cv, cv._o); };
  const zoom = f => { const v = V(), g = G(); if (!v || !g) return; v.n = Math.max(8, Math.min(1000, g.n * f)); redraw(); };
  const reset = () => { const v = V(); if (v) { v.n = null; v.off = 0; v.ys = 1; v.yo = 0; v.cx = null; } redraw(); };
  const full = on => {
    wrap.classList.toggle('full', on); document.body.classList.toggle('chfull', on);
    if (on) { cv._h = cv.style.height; cv.style.height = 'calc(100dvh - 8px)'; } else cv.style.height = cv._h || '';
    bar.querySelector('[data-a=full]').textContent = on ? '✕' : '⛶'; redraw();
  };
  bar.onclick = e => { const a = e.target.dataset && e.target.dataset.a; if (!a) return; e.stopPropagation();
    if (a === 'in') zoom(1 / 1.35); else if (a === 'out') zoom(1.35); else if (a === 'reset') reset(); else full(!wrap.classList.contains('full')); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && wrap.classList.contains('full')) full(false); });
  cv.addEventListener('wheel', e => { e.preventDefault(); const v = V(), g = G(); if (!v || !g) return;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { v.off += (e.deltaX || e.deltaY) / g.step * 0.6; redraw(); }
    else zoom(e.deltaY > 0 ? 1.12 : 1 / 1.12); }, { passive: false });
  const P = new Map(); let st = null, moved = false, lastTap = 0;
  const pos = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture && cv.setPointerCapture(e.pointerId); P.set(e.pointerId, pos(e));
    const v = V(), g = G(); if (!v || !g) return; moved = false;
    if (P.size === 2) { const [a, b] = [...P.values()]; st = { pinch: Math.hypot(a.x - b.x, a.y - b.y) || 1, n: g.n }; }
    else { const p = pos(e); st = { x: p.x, y: p.y, off: v.off, yo: v.yo, ys: v.ys, axis: p.x > g.cw, step: g.step, ph: g.H - g.padT - g.padB }; }
  });
  cv.addEventListener('pointermove', e => {
    const v = V(), g = G(); if (!v || !g) return; const p = pos(e);
    if (!P.has(e.pointerId)) { if (e.pointerType === 'mouse') { v.cx = p; redraw(); } return; }
    P.set(e.pointerId, p);
    if (!st) return;
    if (st.pinch && P.size >= 2) { const [a, b] = [...P.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y) || 1; v.n = Math.max(8, Math.min(1000, st.n * st.pinch / d)); moved = true; redraw(); return; }
    if (st.pinch) return;
    const dx = p.x - st.x, dy = p.y - st.y;
    if (!moved && Math.hypot(dx, dy) < 6) return; moved = true;
    if (st.axis) v.ys = Math.max(0.15, Math.min(20, st.ys * Math.exp(-dy / 160)));
    else { v.off = st.off + dx / st.step; if (e.pointerType === 'mouse' || wrap.classList.contains('full')) v.yo = st.yo + dy / st.ph / v.ys; }
    if (e.pointerType === 'mouse') v.cx = null;
    redraw();
  });
  const up = e => {
    const v = V(); P.delete(e.pointerId);
    if (P.size < 2 && st && st.pinch) st = null;
    if (!P.size) {
      if (!moved && v && e.type === 'pointerup') {
        const now = Date.now();
        if (now - lastTap < 320) reset();
        else if (e.pointerType !== 'mouse') { const p = pos(e); v.cx = v.cx && Math.abs(v.cx.x - p.x) < 14 ? null : p; redraw(); }
        lastTap = now;
      }
      st = null;
    }
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', e => { const v = V(); if (e.pointerType === 'mouse' && v && !P.size) { v.cx = null; redraw(); } });
};
// levels object for drawChart from a scan record or URL params
HS.levelsFrom = function (r) {
  const pts = [];
  if (r.x != null && r.x_time) pts.push({ l: 'X', v: r.x, t: +r.x_time });
  if (r.a_time) pts.push({ l: 'A', v: r.a, t: +r.a_time });
  if (r.b_time) pts.push({ l: 'B', v: r.b, t: +r.b_time });
  if (r.c_time) pts.push({ l: 'C', v: r.c, t: +r.c_time });
  return { e1: r.e1, e2: r.e2, sl: r.sl, targets: r.targets, pts, formedT: r.formed_time != null ? +r.formed_time : r.formedT };
};
HS.rowsToK = rows => rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));

/* ---------- tape (real prices of all permitted pairs) ---------- */
let tapeBuilt = false;
function renderTape() {
  const tr = $('#tapeTrack'); if (!tr) return;
  const syms = S.coins.filter(s => S.px[s] != null).sort((a, b) => (S.qv[b] || 0) - (S.qv[a] || 0)).slice(0, 60);
  if (!syms.length) return;
  if (!tapeBuilt || tr.childElementCount !== syms.length * 2) {
    tr.innerHTML = syms.concat(syms).map(s => `<span class="it coin" data-s="${s}" data-coin="${s}"><b>${base(s)}</b><span class="p num"></span><span class="c num"></span></span>`).join('');
    tapeBuilt = true;
  }
  const now = performance.now();
  for (const it of tr.children) {
    const s = it.dataset.s, c = S.chg[s];
    it.children[1].textContent = fp(S.px[s], s);
    it.children[2].textContent = (c >= 0 ? '▲ ' : '▼ ') + pc(c);
    it.children[2].className = 'c num ' + (c >= 0 ? 'up' : 'dn');
    const fresh = now - (S.pulse[s] || 0) < 900;
    it.classList.toggle('flash-up', fresh && S.dir[s] > 0); it.classList.toggle('flash-dn', fresh && S.dir[s] < 0);
  }
}

/* ---------- router ---------- */
HS.views = {};
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  let name = h.split('/')[0] || '', arg = h.split('/').slice(1);
  if (!name && Q.get('s') && Q.get('e1')) { name = 'signal'; arg = ['__params']; }
  if (!name) name = 'terminal';
  if (!HS.views[name]) name = 'terminal';
  if (S.view && S.view.unmount) S.view.unmount();
  const root = $('#app'); root.innerHTML = '';
  S.view = HS.views[name]; S.viewName = name;
  for (const a of document.querySelectorAll('#nav a,#tabs a')) a.classList.toggle('on', a.dataset.v === (name === 'signal' ? 'signals' : name));
  S.view.mount(root, arg);
  window.scrollTo(0, 0);
}
HS.go = h => { location.hash = h; };
// any coin name anywhere → its chart: the signal page when it has a live pattern, otherwise the terminal chart
HS.openCoin = function (sym, e1) {
  if (!sym) return;
  const sc = S.scans.get(sym), recs = sc && sc.recs ? sc.recs : [];
  const rec = (e1 != null && recs.find(r => String(r.e1) === String(e1))) || recs.filter(r => r.qualified)[0] || recs.slice().sort((a, b) => b.strength - a.strength)[0];
  if (rec) return HS.go(`#/signal/${sym}/${rec.e1}`);
  HS.setFocus(sym, null);
  if (S.viewName !== 'terminal') HS.go('#/terminal');
  setTimeout(() => { const c = document.getElementById('cvChart'); const p = c && c.closest('.panel'); if (p) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 350);
};
document.addEventListener('click', e => {
  const el = e.target.closest && e.target.closest('[data-coin]'); if (!el) return;
  e.preventDefault(); e.stopPropagation(); HS.openCoin(el.dataset.coin, el.dataset.e1);
}, true);

/* ---------- ?go=tv|bn|tf : open an app straight from a Telegram button ---------- */
function goMode() {
  const sym = (Q.get('s') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const which = Q.get('go'); const L = HS.links(sym, TF)[which] || HS.links(sym, TF).tv;
  const name = { tv: 'TradingView', bn: 'Binance', tf: 'The Free Chart' }[which] || 'TradingView';
  $('#app').innerHTML = `<div class="simple"><div class="card" style="text-align:center;padding:34px 18px">
    <div style="font-size:40px;margin-bottom:10px">📊</div><div style="font-size:18px;font-weight:700;margin-bottom:6px">جارٍ فتح ${name}…</div>
    <div class="mut num" style="margin-bottom:20px">${esc(base(sym))}/USDT · ${TF}</div>
    <a class="app primary" href="${esc(L.app)}">افتح في التطبيق</a>
    <a class="app" href="${esc(L.web)}" style="justify-content:center;margin-top:9px;font-weight:500">فتح في المتصفح بدلاً من ذلك</a></div></div>`;
  if (HS.mobile) setTimeout(() => { location.href = L.app; }, 60);
}

/* ---------- paper trading: ready-made results (GitHub, hourly) ---------- */
const PAPER_START = Date.parse('2026-12-01T00:00:00+03:00');        // paper trading starts 1/12/2026
const PAPER_URL = 'https://raw.githubusercontent.com/mohammadnemrat1234-cell/orderbook-radar/data/';
S.bt = { recs: new Map(), running: false, prog: null, done: null };
async function loadPaper() {
  try {
    const r = await fetch(`${PAPER_URL}paper_${TF}.json?h=${Math.floor(Date.now() / 6e5)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (Date.now() - j.at > 3 * 36e5) throw new Error('stale');         // older than 3 hours: compute here instead
    S.replay.clear(); for (const v of j.replay) S.replay.set(v.sym, v);
    if (j.learn && j.learn.ok) S.learn = j.learn;
    else {                                              // bot 3 learns on 1h candles; show its wallet on every timeframe
      try { const q = await fetch(`${PAPER_URL}learn.json?h=${Math.floor(Date.now() / 6e5)}`, { cache: 'no-store' }); if (q.ok) { const l = await q.json(); if (l.learn && l.learn.ok) S.learn = l.learn; } } catch (e) {}
    }
    S.paperAt = j.at; S.replayAt = Date.now(); S.phase = 'idle'; S.labLoaded = false;
    HS.log('sys', `paper results loaded (computed on GitHub ${Math.round((Date.now() - j.at) / 6e4)} min ago) · ${j.coins} coins`);
    if (HS.onReplayDone) HS.onReplayDone();
    return true;
  } catch (e) { HS.log('warn', 'ready paper results unavailable (' + e.message + ') — computing on this device'); return false; }
}
// the learning lab also needs the patterns the bot did NOT send: a second file, loaded only when the lab opens
HS.loadLab = async function () {
  if (!S.paperAt || S.labLoaded || S.labLoading) return;
  S.labLoading = true;
  try {
    const r = await fetch(`${PAPER_URL}lab_${TF}.json?h=${Math.floor(S.paperAt / 6e5)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    for (const v of j.lab) { const x = S.replay.get(v.sym); if (x) x.recs = x.recs.filter(q => q.alert).concat(v.recs).sort((a, b) => a.t - b.t); }
    S.labLoaded = true; S.replayAt = Date.now();
  } catch (e) { HS.log('warn', 'lab data unavailable: ' + e.message); S.labLoaded = true; }
  S.labLoading = false;
};
// ready-made backtest (computed hourly on GitHub for the last ~3 months, every setting) → result at once;
// dates older than that, or a missing/stale file, fall back to replaying on the device
const BTC = {};
HS.runBacktest = async (from, to) => {
  const bt = S.bt = { recs: new Map(), running: true, prog: { stage: 'load' }, done: null, from, to };
  if (HS.onBt) HS.onBt();
  try {
    const tf = TF;
    let j = BTC[tf];
    if (!j || Date.now() - j.got > 30 * 6e4) {
      const r = await fetch(`${PAPER_URL}bt_${tf}.json?h=${Math.floor(Date.now() / 6e5)}`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      j = BTC[tf] = Object.assign(await r.json(), { got: Date.now() });
    }
    if (S.bt !== bt) return;
    if (j.from <= from && Date.now() - j.at < 3 * 36e5) {
      for (const v of j.bt) {
        const recs = v.recs.filter(x => x.t >= from && x.t <= to).map(x => Object.assign({ sym: v.sym, dir: 'Bullish', alert: true }, x));
        if (recs.length) bt.recs.set(v.sym, { sym: v.sym, recs });
      }
      bt.running = false; bt.done = { from, to, fast: true, at: j.at };
      if (HS.onBt) HS.onBt();
      return;
    }
  } catch (e) { HS.log('warn', 'ready-made backtest unavailable: ' + e.message); }
  if (S.bt !== bt) return;
  bt.prog = null; W.postMessage({ cmd: 'backtest', from, to });
};
setInterval(() => { if (S.paperAt && Date.now() - S.paperAt > 70 * 6e4) loadPaper(); }, 10 * 6e4);   // pick up the next hourly update
Object.assign(HS, { PAPER_START, NAMES_ALL: ['Gartley', 'Bat', 'Alt Bat', 'Butterfly', 'Shark', 'Crab', 'Deep Crab', 'Lightning Bolt'] });

/* ---------- boot ---------- */
HS.boot = async function () {
  if (Q.get('go')) { $('#tape').classList.add('hide'); goMode(); return; }
  const sp = Q.get('s'); if (sp) { S.focus = sp.toUpperCase(); S.userFocus = true; }
  // the scanner (V55 engine) runs in a worker so the page stays smooth
  await loadSettings();
  W = new Worker('assets/worker.js?v=33');
  W.onmessage = e => onWorker(e.data);
  W.onerror = e => HS.log('err', 'worker error: ' + (e.message || e));
  window.addEventListener('hashchange', route);
  route();
  await syncTime();
  await poll24();
  await pollPrices();
  renderTape();
  const ready = await loadPaper();                    // paper results computed on GitHub every hour: no waiting here
  W.postMessage({ cmd: 'init', tf: TF, offset: S.offset, cfg: BOT, coins: S.coins, order: S.qv, focus: sp ? sp.toUpperCase() : null, skipReplay: ready, paperFrom: PAPER_START });
  wsOpen();
  setInterval(pollPrices, 3000);
  setInterval(poll24, 60000);
  setInterval(syncTime, 30000);
  setInterval(() => { S.msgSec.push(S.msgs); S.msgs = 0; if (S.msgSec.length > 90) S.msgSec.shift(); }, 1000);
  // hourly rescan right after each candle closes (+8s so Binance has the final candle)
  const step = TF_MS[TF];
  const sched = () => { const now = Date.now() + S.offset; const next = (Math.floor(now / step) + 1) * step + 8000; S.nextScanAt = next - S.offset; setTimeout(() => { W.postMessage({ cmd: 'rescan' }); S.candleCache.clear(); sched(); }, next - now); };
  sched();
  // UI loop
  let lastSlow = 0;
  const loop = t => {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    if (S.view && S.view.frame) S.view.frame(t);
    if (t - lastSlow > 500) {
      lastSlow = t;
      renderTape();
      const dot = $('#liveDot'), txt = $('#liveTxt');
      const ok = S.pxAt && Date.now() - S.pxAt < 10000;
      dot.className = 'dot' + (ok ? '' : ' warn');
      txt.textContent = ok ? `LIVE · ${fmtT(Date.now(), 'UTC', { second: '2-digit' })} UTC` : 'RECONNECTING';
      const pr = S.prog, bar = $('#progBar');
      if (bar) bar.style.width = (S.phase === 'fetch' || S.phase === 'scan' || S.phase === 'replay') && pr.total ? (100 * pr.done / pr.total).toFixed(1) + '%' : '0';
      if (S.view && S.view.slow) S.view.slow();
    }
  };
  requestAnimationFrame(loop);
};
})();
