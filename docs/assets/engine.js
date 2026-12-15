/*!
 * Suhaib Harmonic Strategy Indicator — V32 engine (JavaScript port).
 * Line-by-line port of the Python V32 engine used by the Telegram bot, so the website
 * computes exactly the same patterns from the same Binance candles.
 * No randomness, no network access here: candles in -> patterns out.
 */
(function (root) {
'use strict';

const NAMES = ['Gartley', 'Bat', 'Alt Bat', 'Butterfly', 'Shark', 'Crab', 'Deep Crab', 'Lightning Bolt'];
const B_LO = [.588, .382, .352, .755, .382, .382, .886];
const B_HI = [.648, .55, .382, .816, .618, .618, .936];
const C_LO = [.382, .382, .382, .382, 1.13, .382, .382];
const C_HI = [.999, .999, .999, .999, 1.618, .999, .999];
const E1_R = [.786, .886, 1.13, 1.272, .886, 1.618, 1.618];
const E2_R = [1., 1., 1.272, 1.414, 1., 1.902, 1.902];
const BOLT_FIB = [.382, .5, .618, .707, .786, .886, 1., 1.13, 1.272, 1.414, 1.618, 2., 2.24, 2.618, 3.14, 3.618];
const NORMAL_TP = [.236, .382, .5, .618, .786, 1., 1.272];
const GARTLEY_TP = [.382, .5, .618, .786, 1., 1.272, 1.618];
const EPS = Number.EPSILON;                  // == math.ulp(1.0)
const STATUSES = ['Prospective', 'Active (Entry Valid)', 'Active (Targets Hit)', 'Closed'];

/* ---------- helpers that mirror Python semantics ---------- */
function argMin(lo, hi, key) {               // first index of the minimum, like min(range(lo,hi), key=...)
  let best = lo, bv = key(lo);
  for (let j = lo + 1; j < hi; j++) { const v = key(j); if (v < bv) { bv = v; best = j; } }
  return best;
}
function argMax(lo, hi, key) {               // first index of the maximum
  let best = lo, bv = key(lo);
  for (let j = lo + 1; j < hi; j++) { const v = key(j); if (v > bv) { bv = v; best = j; } }
  return best;
}
function maxSlice(a, lo, hi) { let m = a[lo]; for (let k = lo + 1; k < hi; k++) if (a[k] > m) m = a[k]; return m; }
function minSlice(a, lo, hi) { let m = a[lo]; for (let k = lo + 1; k < hi; k++) if (a[k] < m) m = a[k]; return m; }
function cmpTuple(a, b) {                    // Python tuple comparison
  for (let k = 0; k < Math.min(a.length, b.length); k++) {
    if (a[k] < b[k]) return -1;
    if (a[k] > b[k]) return 1;
  }
  return a.length - b.length;
}
function pyRound10(x) { return Number(x.toFixed(10)); }      // round(x, 10)
function pct2(v) { return (v > 0 ? '+' : '') + v.toFixed(2) + '%'; }

// Decimal(str(x)) as BigInt mantissa + base-10 exponent (str(float) == shortest repr in both languages)
function toDec(x) {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(x));
  if (!m) throw new Error('bad number ' + x);
  const frac = m[3] || '';
  let dig = BigInt((m[2] + frac).replace(/^0+(?=\d)/, ''));
  if (m[1]) dig = -dig;
  return { d: dig, e: (m[4] ? parseInt(m[4], 10) : 0) - frac.length };
}
const P10 = n => 10n ** BigInt(n);
// Settings.price: (Decimal(str(p))/tick).quantize(1, ROUND_HALF_UP) * tick  -> float
function makePrice(tick) {
  if (tick == null) return p => p;
  const T = toDec(tick);
  return function (p) {
    const P = toDec(p);
    let num = P.d < 0n ? -P.d : P.d, den = T.d;
    const de = P.e - T.e;
    if (de >= 0) num *= P10(de); else den *= P10(-de);
    let q = num / den; const r = num - q * den;
    if (2n * r >= den) q += 1n;                     // ROUND_HALF_UP (away from zero)
    if (P.d < 0n) q = -q;
    const mant = q * T.d;
    return Number(mant.toString() + 'e' + T.e);
  };
}

/* ---------- settings ---------- */
function Settings(o) {
  const s = Object.assign({
    calculated_bars: 800, lookback: 400, major: 8, minor: 2, max_a: 16, rsi_length: 14,
    macd_fast: 12, macd_slow: 26, macd_signal: 9, ob_length: 5, ob_keep: 25, mitigation: 'Wick',
    max_active: 120, max_draw: 20, tick_size: null, visible: NAMES.slice(), overlap_mode: 'Show All Patterns',
    lightning_bolt_prz: 'PRZ Only', patterns_type: 'Bullish Patterns', minimum_rrr: '1:1',
    min_stop_loss: 1., max_stop_loss: 4., stop_loss: 'Show', pattern_label: 'Show', min_strength: 1,
    prospective_threshold: 1., statuses: ['Prospective', 'Active (Entry Valid)'], best_fib_only: true,
  }, o || {});
  if (s.min_stop_loss > s.max_stop_loss) { const t = s.min_stop_loss; s.min_stop_loss = s.max_stop_loss; s.max_stop_loss = t; }
  s.price = makePrice(s.tick_size);
  return s;
}

/* ---------- pattern ---------- */
class Pattern {
  constructor(f) { Object.assign(this, {
    hit: false, di: null, dl: null, xd: false, bd: false, mac: false, xb: false, fib_accurate: false, trend: false,
    best_tp: 0, support: null, primary1: null, primary2: null, early1: null, early2: null, early_sl: null,
    fixed_d: null, time_end: null, chosen: 0, second: false, recovery: false, closed_bar: null, final_status: '',
    formed_bar: null, bearish: false, prz_freeze_bar: null, trend_line: null, early_trend_line: null,
    fvg_zone: null, early_fvg_zone: null, reversal: false }, f); }
  clone(changes) { const c = Object.create(Pattern.prototype); Object.assign(c, this, changes || {}); return c; }
  get name() { return NAMES[this.kind]; }
  get strength_items() {
    return [['RSI', !!(this.xd || this.bd || this.xb)], ['MACD', !!this.mac], ['OB', this.support != null], ['FVG', this.fvg_zone != null],
      ['FIB', !!this.fib_accurate], ['TL', !!this.trend], ['REV', !!this.reversal]];
  }
  get score() { return this.strength_items.reduce((n, v) => n + (v[1] ? 1 : 0), 0); }
  get closed() { return this.closed_bar != null; }
  get category() {
    if (this.closed) return 'Closed';
    if (this.hit) return (this.best_tp || this.recovery) ? 'Active (Targets Hit)' : 'Active (Entry Valid)';
    return 'Prospective';
  }
  gain(price) {
    const base = this.second ? (this.e1 + this.e2) / 2 : this.e1;
    return (this.bearish ? -1 : 1) * 100 * (price - base) / Math.abs(base);
  }
  get target_prefix() { return this.bearish ? 'T' : 'TP'; }
  get status() {
    if (this.closed) return this.final_status;
    if (!this.hit) return 'Prospective';
    if (this.best_tp) return `${this.target_prefix} ${this.best_tp} hit (${pct2(this.gain(this.targets[this.best_tp - 1]))})`;
    if (this.recovery) return `Entry 1 target hit (${pct2(this.gain(this.e1))})`;
    return this.second ? 'Reached (Entry 2)' : 'Reached (Entry 1)';
  }
  trail() {
    if (this.best_tp >= 3) return this.targets[this.best_tp - 3];
    if (this.best_tp >= 1) return this.e1;
    return this.recovery ? this.e2 : null;
  }
  // exit_gain = the indicator's own report (best target reached); exit_real = the price the position actually leaves at
  finish(i, status, g, px) { this.closed_bar = i; this.final_status = status; this.exit_gain = g == null ? 0 : g; this.exit_real = px == null ? this.exit_gain : this.gain(px); }
  finish_tp(i, px) { const g = this.gain(this.targets[this.best_tp - 1]); this.finish(i, `Closed after ${this.target_prefix} ${this.best_tp} (${pct2(g)})`, g, px); }
}

/* ---------- display rules ---------- */
const FIT_REFS = [
  [[.618], [1.272, 1.618], [1], null, 1],
  [[.5], [1.618, 2], [1.272], null, 1],
  [[.382], [2, 2.24, 2.618, 3.14, 3.618], [1.618], null, 1],
  [[.786], [1.618], [1, 1.272], null, 1],
  [[.382, .5, .618], [1.618, 2, 2.24], null, [1.13, 1.272, 1.414, 1.618], 1],
  [[.382, .5, .618], [2.618, 3.14, 3.618], [1.272, 1.618], null, .5],
  [[.886], [2.24, 2.618, 3.14, 3.618], [1, 1.272], null, 1],
];
function zone_eligible(e1, e2, sl, tp1, cfg) {
  if (![e1, e2, sl, tp1].every(v => v != null && Number.isFinite(v))) return false;
  const avg = (e1 + e2) / 2, base = Math.abs(avg), risk = avg - sl, reward = tp1 - avg;
  if (!(base > 0 && e1 > e2 && sl < e2 && tp1 > e1 && risk > 0 && reward > 0)) return false;
  const pct = 100 * risk / base;
  const tol = EPS * 32 * Math.max(Math.abs(e1), Math.abs(e2), Math.abs(sl), Math.abs(tp1));
  const pct_tol = 100 * tol / base;
  if (pct < cfg.min_stop_loss - pct_tol || pct > cfg.max_stop_loss + pct_tol) return false;
  const r = cfg.minimum_rrr === 'All Ratios' ? 0 : parseFloat(cfg.minimum_rrr.split(':')[0]);
  return r === 0 || reward + tol * Math.max(1, r) >= r * risk;
}
// same checks, split by reason (for the website's accept/reject log)
function zone_reason(e1, e2, sl, tp1, cfg) {
  if (![e1, e2, sl, tp1].every(v => v != null && Number.isFinite(v))) return 'levels';
  const avg = (e1 + e2) / 2, base = Math.abs(avg), risk = avg - sl, reward = tp1 - avg;
  if (!(base > 0 && e1 > e2 && sl < e2 && tp1 > e1 && risk > 0 && reward > 0)) return 'levels';
  const pct = 100 * risk / base;
  const tol = EPS * 32 * Math.max(Math.abs(e1), Math.abs(e2), Math.abs(sl), Math.abs(tp1));
  const pct_tol = 100 * tol / base;
  if (pct < cfg.min_stop_loss - pct_tol || pct > cfg.max_stop_loss + pct_tol) return 'sl';
  const r = cfg.minimum_rrr === 'All Ratios' ? 0 : parseFloat(cfg.minimum_rrr.split(':')[0]);
  return (r === 0 || reward + tol * Math.max(1, r) >= r * risk) ? '' : 'rrr';
}
function display_zones(p, cfg) {
  const main = zone_eligible(p.e1, p.e2, p.sl, p.targets.length ? p.targets[0] : null, cfg);
  if (p.kind !== 7) return [main, false];
  const primary = cfg.lightning_bolt_prz !== 'PRZ 2 Only', early = cfg.lightning_bolt_prz !== 'PRZ Only';
  if (p.chosen) return [main && (p.chosen === 2 ? early : primary), false];
  return [main && primary, early && zone_eligible(p.early1, p.early2, p.early_sl, p.primary1, cfg)];
}
function display_pattern(p, cfg) {
  const [main, alt] = display_zones(p, cfg);
  if (p.kind === 7 && p.chosen === 0 && !main && alt)
    return p.clone({ chosen: 2, e1: p.early1, e2: p.early2, sl: p.early_sl, targets: [p.primary1].concat(p.targets.slice(0, 6)),
      trend_line: p.early_trend_line, trend: !!(p.early_trend_line && p.early_trend_line[4]), fvg_zone: p.early_fvg_zone });
  return p;
}
function status_visible(p, cfg) {
  return cfg.statuses.includes(p.category) && (p.hit || p.closed || cfg.statuses.includes('Active (Entry Valid)'));
}
function same_d(a, b) { return Math.abs(a - b) <= EPS * 16 * Math.max(Math.abs(a), Math.abs(b)); }
function shape(p) {
  let v = [p.a, p.b, p.c].concat(p.xi != null ? [p.x] : []);
  if (p.bearish) v = v.map(x => -x);
  return [p.xi == null ? p.ai : p.xi, p.born, Math.min(...v), Math.max(...v)];
}
function strength_rank(item) {
  const [i, p, s] = item;
  return [p.score, s[3] - s[2], p.formed_bar != null ? p.formed_bar : p.born, p.born, i];
}
function fib_error(p) {
  if (p.kind === 7) {
    const ab = p.a - p.b, cd = p.c - p.primary1;
    return Math.min(ab, cd) > 0 ? Math.abs(Math.log(cd / ab)) : Infinity;
  }
  if (p.xi == null) return Infinity;
  const xa = p.a - p.x, ab = p.a - p.b, bc = p.c - p.b, cd = p.c - p.e1;
  if (Math.min(xa, ab, bc, cd) <= 0) return Infinity;
  const [br, cr, ar, ir, w] = FIT_REFS[p.kind];
  const err = (v, refs) => Math.min(...refs.map(r => Math.abs(Math.log(v / r))));
  const main = 2 * err(ab / xa, br) + 2 * err(cd / bc, cr);
  return ir ? (main + err(bc / ab, ir)) / 5 : (main + w * err(cd / ab, ar)) / (4 + w);
}
function fib_better(a, b) {
  const ea = fib_error(a[1]), eb = fib_error(b[1]);
  if (ea !== eb && (!Number.isFinite(ea) || !Number.isFinite(eb) || Math.abs(ea - eb) > 1e-12)) return ea < eb;
  return cmpTuple(strength_rank(a), strength_rank(b)) > 0;
}
function overlap_limit(s, keep, limit) {
  const [a, b, lo, hi] = s; const clips = [];
  for (const [, , [c, d, l, h]] of keep) {
    const r = [Math.max(a, c), Math.min(b, d), Math.max(lo, l), Math.min(hi, h)];
    if (r[0] < r[1] && r[2] < r[3]) clips.push(r);
  }
  if (clips.length < limit) return false;
  if (limit === 1) return true;
  const edges = [...new Set(clips.flatMap(r => [r[0], r[1]]))].sort((x, y) => x - y);
  for (let k = 0; k + 1 < edges.length; k++) {
    const x = edges[k], y = edges[k + 1];
    const events = [];
    for (const [c, d, l, h] of clips) if (c < y && d > x) { events.push([l, 1]); events.push([h, -1]); }
    events.sort((u, v) => cmpTuple(u, v));
    let n = 0;
    for (const [, delta] of events) { n += delta; if (n >= limit) return true; }
  }
  return false;
}

function divergence(p, r, d, dr) {
  return p != null && r != null && dr != null && ((d < p && dr > r) || (d > p && dr < r));
}
function stop_price(e1, e2, support_low, cfg) {
  const w = e1 - e2;
  const pct = pyRound10(100 * w / Math.abs(e2));
  const factor = pct < 4 ? .5 : pct <= 5 ? .4 : 1 / 3;
  const dist = support_low == null ? w * factor : Math.max(w / 3, Math.min(w / 2, e2 - support_low));
  return cfg.price(e2 - dist);
}
function targets(kind, r1, c, e1, cfg) {
  const ratios = (kind === 0 && r1 === .786) ? GARTLEY_TP : NORMAL_TP;
  return ratios.map(r => cfg.price(e1 + (c - e1) * r));
}
function bolt_entries(ab, bc) {
  const j = argMin(0, BOLT_FIB.length, k => Math.abs(ab / bc - BOLT_FIB[k]));
  return j + 2 < BOLT_FIB.length ? [BOLT_FIB[j], BOLT_FIB[j + 2]] : null;
}
function ema(values, length) {
  const a = 2 / (length + 1); const out = []; let prev = null;
  for (const v of values) { prev = prev == null ? v : a * v + (1 - a) * prev; out.push(prev); }
  return out;
}
function rsi(values, length) {
  const out = new Array(values.length).fill(null); let gain = 0., loss = 0.;
  for (let i = 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1], g = Math.max(delta, 0), l = Math.max(-delta, 0);
    if (i <= length) { gain += g / length; loss += l / length; }
    else { gain = (gain * (length - 1) + g) / length; loss = (loss * (length - 1) + l) / length; }
    if (i >= length) out[i] = loss === 0 ? 100. : gain === 0 ? 0. : 100 - 100 / (1 + gain / loss);
  }
  return out;
}
function pivot(values, j, left, right, high) {
  if (high === undefined) high = true;
  if (j - left < 0 || j + right >= values.length) return false;
  const v = values[j];
  for (let k = j - left; k < j; k++) if (high ? !(v >= values[k]) : !(v <= values[k])) return false;
  for (let k = j + 1; k < j + right + 1; k++) if (high ? !(v > values[k]) : !(v < values[k])) return false;
  return true;
}
function validCandle(c) {
  const f = [c.open, c.high, c.low, c.close, c.volume];
  if (!f.every(Number.isFinite)) return false;
  return 0 < c.low && c.low <= Math.min(c.open, c.close) && Math.min(c.open, c.close) <= Math.max(c.open, c.close)
    && Math.max(c.open, c.close) <= c.high && c.volume >= 0;
}

/* ---------- engine ---------- */
class Engine {
  constructor(candles, cfg, bearish, extended_bolt, windowBars) {
    this.bearish = !!bearish; this.cfg = cfg; this.windowBars = windowBars || 0;
    this.original = candles.slice(-cfg.calculated_bars);
    this.candles = this.bearish
      ? this.original.map(c => ({ timestamp: c.timestamp, open: -c.open, high: -c.low, low: -c.high, close: -c.close, volume: c.volume, closed: c.closed }))
      : this.original;
    this.h = this.candles.map(c => c.high); this.l = this.candles.map(c => c.low);
    this.v = this.candles.map(c => c.volume); const cl = this.candles.map(c => c.close);
    this.rsi = rsi(cl, cfg.rsi_length);
    const ef = ema(cl, cfg.macd_fast), es = ema(cl, cfg.macd_slow);
    const m = ef.map((a, k) => a - es[k]); const sig = ema(m, cfg.macd_signal);
    this.mac = m.length ? [false].concat(m.slice(1).map((_, k) => m[k + 1] > sig[k + 1] && m[k] <= sig[k])) : [];
    this.seeds = []; this.blocks = []; this.active = []; this.extra_x = []; this.gaps = []; this.previous_gaps = [];
    this.trend_cache = new Map(); this.direction = 0;
    this.major_lows = new Set(); this.major_highs = new Set(); this.extended_bolt = !!extended_bolt;
  }
  positive(p) { return this.bearish ? p < 0 : p > 0; }
  support(e1, e2) {
    const center = e2 - (e1 - e2) * 5 / 12;
    let best = null, bv = Infinity;
    for (const o of this.blocks) {
      if (o.bull && o.top >= e2 && o.bot <= e1) { const v = Math.abs(o.bot - center); if (best === null || v < bv) { best = o; bv = v; } }
    }
    return best;
  }
  // V32: one valid rising support line crossing E1..SL at D (closest to the band centre, newest anchors)
  trend_between(e1, sl, d, i) {
    const cutoff = Math.min(d, i), n = this.cfg.minor, start = Math.max(0, cutoff - this.cfg.lookback);
    if (!this.trend_cache.has(cutoff)) {
      const pivots = [];
      for (let j = start + n; j < cutoff - n + 1; j++) if (pivot(this.l, j, n, n, false)) pivots.push(j);
      const lines = [];
      for (let ai = 0; ai < pivots.length - 1; ai++) {
        const j = pivots[ai], v = this.l[j];
        let m = Infinity; for (let k = j + 1; k < cutoff; k++) m = Math.min(m, (this.l[k] - v) / (k - j));
        if (!(m > 0)) continue;
        for (const k of pivots.slice(ai + 1)) {
          const slope = (this.l[k] - v) / (k - j);
          if (0 < slope && slope <= m + EPS * 32 * Math.max(Math.abs(v), Math.abs(this.l[k])) / (k - j)) lines.push([j, k, v, this.l[k], slope]);
        }
      }
      this.trend_cache.set(cutoff, lines);
      if (this.trend_cache.size > 64) this.trend_cache.delete(this.trend_cache.keys().next().value);
    }
    let best = null, rank = null;
    for (const [j, k, v, v2, slope] of this.trend_cache.get(cutoff)) {
      if (k >= d) continue;
      const price = v2 + slope * (d - k), tol = EPS * 32 * Math.max(Math.abs(price), Math.abs(e1), Math.abs(sl));
      if (price > e1 + tol || price < sl - tol) continue;
      const key = [Math.abs(price - (e1 + sl) / 2), -k, -j];
      if (rank === null || cmpTuple(key, rank) < 0) { rank = key; best = [j, v, d, price, true]; }
    }
    return best;
  }
  update_gaps(i) {
    const c = this.candles[i]; this.previous_gaps = this.gaps;
    this.gaps = this.gaps.filter(g => g[0] >= i - this.cfg.lookback && c.low > g[2]).map(g => [g[0], Math.min(g[1], c.low), g[2]]);
    if (i >= 2 && c.closed && this.l[i] > this.h[i - 2]) this.gaps.push([i, this.l[i], this.h[i - 2]]);
  }
  matching_gap(e1, e2, source) {
    let best = null;
    for (const [j, top, bot] of source) {
      if (!(Math.min(top, e1) > Math.max(bot, e2))) continue;
      const m = [Math.min(top, e1) - Math.max(bot, e2), j, top, bot];
      if (best === null || cmpTuple(m, best) > 0) best = m;
    }
    return best ? best.slice(1) : null;
  }
  reversal(i) {
    const c = this.candles[i], body = Math.abs(c.close - c.open), rg = c.high - c.low;
    if (!c.closed || rg <= 0) return false;
    if (rg * .05 <= body && body <= rg / 3 && Math.min(c.open, c.close) - c.low >= 2 * body && c.high - Math.max(c.open, c.close) <= body * .5) return true;
    if (i >= 1) {
      const p = this.candles[i - 1];
      if (p.close < p.open && c.close > c.open && c.open <= p.close && c.close >= p.open) return true;
      if (i >= 2) {
        const a = this.candles[i - 2], ab = a.open - a.close;
        if (ab > 0 && c.close > c.open && ab >= (a.high - a.low) * .6 && Math.abs(p.close - p.open) <= ab * .35 && Math.max(p.open, p.close) <= a.close + ab * .2 && c.close > (a.open + a.close) / 2) return true;
      }
    }
    const n = this.cfg.minor;
    for (let k = i - n - 1; k > Math.max(n, i - this.cfg.lookback) - 1; k--) {
      if (!pivot(this.l, k, n, n, false)) continue;
      let mn = Infinity; for (let t = k + 1; t < i; t++) mn = Math.min(mn, this.l[t]);
      if (mn >= this.l[k] && c.low < this.l[k] && this.l[k] < c.close) return true;
    }
    return false;
  }
  update_blocks(i) {
    const n = this.cfg.ob_length, j = i - n, c = this.candles[i];
    if (j >= 0) {
      const after_h = maxSlice(this.h, j + 1, i + 1), after_l = minSlice(this.l, j + 1, i + 1);
      if (this.h[j] > after_h) this.direction = 0;
      else if (this.l[j] < after_l) this.direction = 1;
      if (pivot(this.v, j, n, n) && this.v[j] > 0) {
        const mid = (this.h[j] + this.l[j]) / 2;
        if (this.direction === 1 && after_l >= this.l[j]) this.blocks.push({ i: j, top: mid, bot: this.l[j], bull: true, bearish: this.bearish });
        else if (this.direction === 0 && after_h <= this.h[j]) this.blocks.push({ i: j, top: this.h[j], bot: mid, bull: false, bearish: this.bearish });
      }
    }
    const kept = []; const counts = { true: 0, false: 0 };
    const minI = this.windowBars ? i - this.windowBars + 1 + n : -Infinity;   // replay: blocks a live 800-bar window could hold
    for (let k = this.blocks.length - 1; k >= 0; k--) {
      const o = this.blocks[k];
      if (o.i < minI) continue;
      const invalid = this.cfg.mitigation === 'Wick' ? (o.bull ? c.low < o.bot : c.high > o.top)
        : (c.closed && (o.bull ? c.close < o.bot : c.close > o.top));
      if (!invalid && counts[o.bull] < this.cfg.ob_keep) { kept.push(o); counts[o.bull] += 1; }
    }
    this.blocks = kept.reverse();
  }
  update(p, i) {
    if (p.closed) return true;
    const c = this.candles[i];
    if (p.kind === 7 && !p.hit && i >= p.fixed_d) { p.early1 = p.early2 = p.early_sl = null; }
    if (!p.hit && (c.high >= p.c || (p.kind === 7 && i > p.time_end))) return false;
    const newly_ready = !p.ready;
    if (newly_ready) {
      if (c.low > p.gate + EPS * 8 * Math.max(Math.abs(c.low), Math.abs(p.gate))) return true;
      p.ready = true; p.formed_bar = i;
    }
    if ((p.kind === 5 || p.kind === 6) && !p.hit && (newly_ready ? c.close : c.high) >= p.b) return false;
    const was_hit = p.hit;
    if (!p.mac && p.ready && p.best_tp === 0 && this.mac[i]) p.mac = true;
    if (!p.hit) {
      let enter = p.kind !== 7 && c.low <= p.e1;
      if (p.kind === 7) {
        if (p.ci <= i && i < p.fixed_d && p.early1 != null && c.low <= p.early1 && c.high >= p.early2) {
          p.chosen = 2; p.e1 = p.early1; p.e2 = p.early2; p.sl = p.early_sl;
          p.targets = [p.primary1].concat(p.targets.slice(0, -1));
          enter = true;
        } else if (p.fixed_d <= i && i <= p.time_end && c.low <= p.primary1 && c.high >= p.primary2) {
          p.chosen = 1; enter = true;
        }
      }
      if (enter) { p.hit = true; p.di = i; }
    }
    if (!was_hit) {
      const d = (p.kind === 7 && p.chosen !== 2) ? p.fixed_d : (p.hit ? p.di : i);
      p.trend_line = this.trend_between(p.e1, p.sl, d, i); p.trend = !!(p.trend_line && p.trend_line[4]);
      p.early_trend_line = (!p.hit && p.early1 != null) ? this.trend_between(p.early1, p.early_sl, i, i) : null;
      p.fvg_zone = this.matching_gap(p.e1, p.e2, p.hit ? this.previous_gaps : this.gaps);
      p.early_fvg_zone = (!p.hit && p.early1 != null) ? this.matching_gap(p.early1, p.early2, this.gaps) : null;
    }
    p.support = this.support(p.e1, p.e2);
    if (p.hit) {
      const later = was_hit && i > p.di, prev = p.best_tp;
      const prior_recovery = p.recovery, prior_second = p.second;
      const trail = prev ? p.trail() : null;
      if (!p.reversal && prev === 0 && c.high < p.targets[0] && c.close >= p.sl && this.reversal(i)) p.reversal = true;
      if (c.closed && c.close < p.sl) {
        p.second = true;
        const g = p.gain(c.close);
        p.finish(i, `SL hit (${pct2(g)})`, g);
      } else if (later && trail != null && c.low <= trail) {
        const tx = Math.min(c.open, trail);
        p.finish_tp(i, tx);
      } else if (later && prior_recovery && prev === 0 && c.low <= p.e2) {
        p.finish(i, 'Closed after entry 1 target (0%)', 0, Math.min(c.open, p.e2));
      } else {
        if (c.low <= p.e2) p.second = true;
        if (p.e2 <= c.low && c.low <= p.e1 && (p.dl == null || c.low <= p.dl)) {
          p.dl = c.low;
          p.xd = p.kind !== 7 && divergence(p.x, p.rx, c.low, this.rsi[i]);
          p.bd = divergence(p.b, p.rb, c.low, this.rsi[i]);
        }
        const progress = (later && (prior_second || !p.second)) ? c.high : c.close;
        if (p.second && progress >= p.e1) p.recovery = true;
        for (let k = 7; k > 0; k--) {
          if (progress >= p.targets[k - 1]) { p.best_tp = Math.max(p.best_tp, k); break; }
        }
        if (p.best_tp === 7) p.finish_tp(i, p.targets[6]);
        else if (later && p.best_tp > prev && p.best_tp >= 1) {
          if (c.close <= p.trail()) p.finish_tp(i, c.close);
        } else if (later && !prior_recovery && p.recovery && p.best_tp === 0 && c.close <= p.e2) {
          p.finish(i, 'Closed after entry 1 target (0%)', 0, c.close);
        }
        if (p.best_tp >= 1 && p.tp1_bar == null) p.tp1_bar = i;
        if (p.second && p.e2_bar == null) p.e2_bar = i;
      }
    }
    if (p.kind === 7 && p.hit && p.prz_freeze_bar == null && (p.best_tp >= 1 || p.closed)) p.prz_freeze_bar = i;
    return true;
  }
  register(s, i, kind, xi, x, rx, r_b, r_c, r1, r2, alternative) {
    const cfg = this.cfg;
    const span = kind === 7 ? s.c - s.b : s.a - x;
    const origin = kind === 7 ? s.c : s.a;
    const e1 = cfg.price(origin - r1 * span), e2 = cfg.price(origin - r2 * span);
    if (!(e1 > e2 && this.positive(e1) && this.positive(e2) && e1 < s.b)) return;
    const ob = this.support(e1, e2);
    let sl = stop_price(e1, e2, ob ? ob.bot : null, cfg);
    const crab = kind === 5 || kind === 6;
    const gate = crab ? s.a - 1.272 * (s.a - x) : s.c - cfg.prospective_threshold * (s.c - s.b);
    if (crab) sl = cfg.price(s.a - 2 * span);
    if (!(this.positive(sl) && sl < e2)) return;
    const pool = alternative ? this.extra_x : this.active;
    const duplicate = pool.find(p => p.kind === kind && p.bi === s.bi && p.ci === s.ci && (!alternative || p.xi === xi)) || null;
    if (duplicate !== null) {
      const rank = [s.a, -(xi == null ? s.ai : xi), -s.ai];
      const old_rank = [duplicate.a, -(duplicate.xi == null ? duplicate.ai : duplicate.xi), -duplicate.ai];
      if (duplicate.born !== i || cmpTuple(rank, old_rank) <= 0) return;
    }
    const p = new Pattern({ kind, xi, ai: s.ai, bi: s.bi, ci: s.ci, born: i, x, a: s.a, b: s.b, c: s.c, rx, rb: s.rb,
      ratio_b: r_b, ratio_c: r_c, ratio_d: r1, e1, e2, sl, gate, ready: !crab, targets: targets(kind, r1, s.c, e1, cfg),
      support: ob, formed_bar: crab ? null : i, bearish: this.bearish });
    p.primary1 = e1; p.primary2 = e2;
    p.xb = kind !== 7 && xi != null && divergence(x, rx, s.b, s.rb);
    p.fib_accurate = fib_error(p) <= Math.log(1.05) + 1e-12;
    if (kind === 7) {
      const span_t = s.ci - s.ai;
      p.fixed_d = s.bi + span_t; p.time_end = s.bi + Math.floor(1.382 * span_t + .5) + 4;
      const alt1 = cfg.price(s.c - 1.272 * (s.a - s.b)), alt2 = cfg.price(s.c - 1.618 * (s.a - s.b));
      if (alt1 > alt2 && this.positive(alt1) && this.positive(alt2) && alt1 < e1) {
        const ob2 = this.support(alt1, alt2);
        const sl2 = stop_price(alt1, alt2, ob2 ? ob2.bot : null, cfg);
        if (this.positive(sl2) && sl2 < alt2) { p.early1 = alt1; p.early2 = alt2; p.early_sl = sl2; }
      }
    }
    if (this.h[i] < p.c && this.update(p, i)) {
      if (duplicate !== null) pool.splice(pool.indexOf(duplicate), 1);
      pool.push(p);
    }
  }
  scan_seed(s, i, early, crabs) {
    const ab = s.a - s.b, bc = s.c - s.b;
    if (!(ab > 0) || !(bc > 0) || s.ci <= s.bi) return;
    const rc = bc / ab, ordinary = Math.max(s.before_b, s.c) <= s.a;
    const floor = Math.max(0, i - this.cfg.lookback);
    if (early && floor <= s.ai && s.ai < s.bi && s.bi < s.ci && s.ci < i) {
      let start = s.ai;
      for (let j = s.ai - 1; j > floor - 1; j--) {
        if (this.l[j] <= s.b || this.major_lows.has(j)) break;
        start = j;
      }
      const ai = argMax(start, s.bi, j => this.h[j]);
      const a = this.h[ai];
      if (a > s.b && s.c <= a && minSlice(this.l, ai, s.ci + 1) >= s.b && maxSlice(this.h, s.bi, i + 1) <= s.c && this.h[i] < s.c) {
        const bolt_rc = bc / (a - s.b);
        if (.382 <= bolt_rc && bolt_rc <= .886) {
          const rr = bolt_entries(a - s.b, bc);
          if (rr) this.register(Object.assign({}, s, { ai, a }), i, 7, null, null, null, null, bolt_rc, rr[0], rr[1]);
        }
      }
    }
    if (this.extended_bolt) return;
    if (s.before_b > s.a || this.h[s.bi] > s.c) return;
    if (s.ai <= floor) return;
    let start = floor;
    for (let j = s.ai - 1; j > floor - 1; j--) { if (this.h[j] >= s.a) { start = j + 1; break; } }
    if (start >= s.ai) return;
    const core = argMin(start, s.ai, j => this.l[j]), x0 = this.l[core];
    if (!(x0 < s.b) || !(x0 < s.a) || maxSlice(this.h, core, s.bi + 1) > s.a) return;
    const xs = [core]; let suffix = Infinity;                 // V32: nearer confirmed major troughs as extra X
    for (let j = s.ai - 1; j > core; j--) {
      const value = this.l[j], leg = value < suffix; suffix = Math.min(suffix, value);
      if (leg && x0 < value && value < s.b && this.major_lows.has(j) && j + this.cfg.major <= i) xs.push(j);
    }
    for (const xi of xs) {
      const x = this.l[xi], rb = ab / (s.a - x);
      for (let k = 0; k < 7; k++) {
        if (!((k === 5 || k === 6) ? crabs : early)) continue;
        if (!(B_LO[k] <= rb && rb <= B_HI[k] && C_LO[k] <= rc && rc <= C_HI[k] && (k === 4 || ordinary))) continue;
        let r1 = E1_R[k], r2 = E2_R[k];
        if ((k === 4 && s.c - 1.618 * bc < x) || (k === 0 && s.c - ab < x)) { r1 = 1.13; r2 = 1.272; }
        this.register(s, i, k, xi, x, this.rsi[xi], rb, rc, r1, r2, xi !== core);
      }
    }
  }
  run() {
    for (let i = 0; i < this.candles.length; i++) this.step(i);
    return { candles: this.original, active: this.merged(), blocks: this.blocks };
  }
  // ordinary patterns + extra-X patterns (extra ones never duplicate an ordinary kind/X/B/C), by birth
  merged() {
    const ok = p => p.kind + '|' + p.xi + '|' + p.bi + '|' + p.ci, have = new Set(this.active.filter(p => p.kind !== 7).map(ok));
    const out = this.active.slice();
    for (const p of this.extra_x) { const k = ok(p); if (!have.has(k)) { out.push(p); have.add(k); } }
    return out.sort((u, v) => u.born - v.born);
  }
  step(i) {
    const cfg = this.cfg;
    {
      const c = this.candles[i];
      const j = i - cfg.major;
      if (pivot(this.l, j, cfg.major, cfg.major, false)) this.major_lows.add(j);
      if (this.extended_bolt && pivot(this.h, j, cfg.major, cfg.major, true)) this.major_highs.add(j);
      this.update_blocks(i); this.update_gaps(i);
      this.active = this.active.filter(p => this.update(p, i));
      this.extra_x = this.extra_x.filter(p => this.update(p, i));
      for (let k = this.seeds.length - 1; k >= 0; k--) {
        const s = this.seeds[k];
        if (i - s.ai > cfg.lookback) continue;
        const breaks = c.low < s.b;
        if (s.ci != null && s.ci > s.bi && c.high < s.c) {
          const gate = s.c - cfg.prospective_threshold * (s.c - s.b);
          const early = !s.scanned_early && c.low <= gate + EPS * 8 * Math.max(Math.abs(c.low), Math.abs(gate));
          if (early || breaks) this.scan_seed(s, i, early, breaks);
          if (early) s.scanned_early = true;
        }
        if (breaks) {
          s.bi = i; s.b = c.low; s.rb = this.rsi[i]; s.before_b = Math.max(s.max_seen, c.high); s.ci = null; s.c = null; s.scanned_early = false;
        } else if (i > s.bi && (s.c == null || c.high > s.c)) { s.ci = i; s.c = c.high; s.scanned_early = false; }
        s.max_seen = Math.max(s.max_seen, c.high);
      }
      this.seeds = this.seeds.filter(s => i - s.ai <= cfg.lookback);
      if (pivot(this.h, i - 1, cfg.minor, 1) && c.low < this.h[i - 1])
        this.seeds.push({ ai: i - 1, a: this.h[i - 1], bi: i, b: c.low, rb: this.rsi[i], max_seen: c.high, before_b: c.high, ci: null, c: null, scanned_early: false });
      if (this.seeds.length > cfg.max_a) {
        if (!this.extended_bolt) this.seeds = this.seeds.slice(-cfg.max_a);
        else {
          const recent = this.seeds.length - cfg.max_a;
          this.seeds = this.seeds.filter((seed, k) => k >= recent || this.major_highs.has(seed.ai) || i - seed.ai < cfg.major);
        }
      }
      let live = 0; const keep = [];
      for (let k = this.active.length - 1; k >= 0; k--) {
        const p = this.active[k];
        if (!p.closed) live += 1;
        if (p.closed || live <= cfg.max_active) keep.push(p);
      }
      this.active = keep.reverse();
      let xlive = 0; const xkeep = [];
      for (let k = this.extra_x.length - 1; k >= 0; k--) {
        const p = this.extra_x[k];
        if (!p.closed) xlive += 1;
        if (p.closed || xlive <= cfg.max_active) xkeep.push(p);
      }
      this.extra_x = xkeep.reverse();
    }
  }
}

/* ---------- result ---------- */
class Result {
  constructor(candles, active, blocks, settings) { this.candles = candles; this.active = active; this.blocks = blocks; this.settings = settings; }
  get displayed() {
    const cfg = this.settings;
    let eligible = [];
    this.active.forEach((p, i) => {
      if (p.ready && cfg.visible.includes(p.name) && status_visible(p, cfg) && display_zones(p, cfg).some(Boolean) && display_pattern(p, cfg).score >= cfg.min_strength)
        eligible.push([i, p, shape(p)]);
    });
    const mode = cfg.overlap_mode;
    let keep = []; const groups = new Map();
    for (const item of eligible) {
      const p = item[1];
      const bolt = p.kind === 7;
      if (!bolt && p.xi == null) { keep.push(item); continue; }
      const key = bolt ? [p.bearish, 'A', p.ai, p.a, p.fixed_d].join('|') : [p.bearish, 'X', p.xi, p.x].join('|');
      if (!groups.has(key)) groups.set(key, []);
      const group = groups.get(key);
      const d = bolt ? p.primary1 : p.e1;
      const j = group.findIndex(o => same_d(bolt ? o[1].primary1 : o[1].e1, d));
      if (j === -1) group.push(item);
      else if (fib_better(item, group[j])) group[j] = item;
    }
    for (const group of groups.values()) keep = keep.concat(group);
    eligible = (cfg.best_fib_only ? keep : eligible).slice().sort((u, v) => v[0] - u[0]);
    if (mode === 'Show All Patterns') return eligible.slice(0, cfg.max_draw).map(o => o[1]);
    const byRank = eligible.slice().sort((u, v) => -cmpTuple(strength_rank(u), strength_rank(v)));
    keep = [];
    if (mode === "Don't Repeat Same Pattern") {
      for (const item of byRank) {
        if (!overlap_limit(item[2], keep.filter(o => o[1].kind === item[1].kind), 1)) keep.push(item);
        if (keep.length >= cfg.max_draw) break;
      }
    } else {
      const limit = { 'One Pattern Only': 1, 'Two Patterns': 2, 'Three Patterns': 3, 'Four Patterns': 4 }[mode];
      for (const item of byRank) {
        if (!overlap_limit(item[2], keep, limit)) keep.push(item);
        if (keep.length >= cfg.max_draw) break;
      }
    }
    return keep.sort((u, v) => v[0] - u[0]).map(o => o[1]);
  }
  /** plain records in real (un-mirrored) prices, like Result.records() in Python */
  records(list) {
    const cs = this.candles;
    return (list || this.displayed).map(orig => {
      const p = display_pattern(orig, this.settings);
      const sg = p.bearish ? -1 : 1;
      const neg = v => (v == null ? null : sg * v);
      const ts = k => (k != null && k >= 0 && k < cs.length ? cs[k].timestamp : null);
      return {
        kind: p.kind, name: p.name, direction: p.bearish ? 'Bearish' : 'Bullish', strength: p.score,
        status: p.status, category: p.category, preview_only: p !== orig, chosen: p.chosen,
        x: neg(p.x), a: neg(p.a), b: neg(p.b), c: neg(p.c), e1: neg(p.e1), e2: neg(p.e2), sl: neg(p.sl),
        targets: p.targets.map(v => sg * v), early1: neg(p.early1), early2: neg(p.early2), early_sl: neg(p.early_sl),
        xi: p.xi, ai: p.ai, bi: p.bi, ci: p.ci, born: p.born, di: p.di, formed_bar: p.formed_bar,
        hit: p.hit, best_tp: p.best_tp, closed: p.closed,
        support: !!p.support, trend: p.trend, mac: p.mac, fib_accurate: p.fib_accurate, divergence: !!(p.xd || p.bd || p.xb),
        fvg: p.fvg_zone != null, reversal: !!p.reversal, fixed_d: p.fixed_d, time_end: p.time_end, primary1: p.primary1, primary2: p.primary2,
        x_time: ts(p.xi), a_time: ts(p.ai), b_time: ts(p.bi), c_time: ts(p.ci), formed_time: ts(p.formed_bar),
        entry_time: ts(p.di), discovered_time: ts(p.born),
      };
    });
  }
}

function scan(candles, settings) {
  const cfg = settings || Settings(); const results = [];
  for (const bearish of [false, true]) {
    if (cfg.patterns_type === (bearish ? 'Bullish Patterns' : 'Bearish Patterns')) continue;
    const original = new Engine(candles, cfg, bearish, false).run();
    const extra = new Engine(candles, cfg, bearish, true).run();
    const seen = new Set(original.active.filter(p => p.kind === 7).map(p => p.bi + ',' + p.ci));
    for (const p of extra.active) {
      const key = p.bi + ',' + p.ci;
      if (p.kind === 7 && !seen.has(key)) { original.active.push(p); seen.add(key); }
    }
    results.push(original);
  }
  const all = [].concat(...results.map(r => r.active)).sort((u, v) => u.born - v.born);
  return new Result(results[0].candles, all, [].concat(...results.map(r => r.blocks)), cfg);
}


/* ---------- replay: what the live bot would have alerted, bar by bar, and how each signal ended ----------
 * One pass over all candles with both engines stepped together. At every bar i the set of patterns is
 * restricted to what a live 800-bar window ending at i contains (patterns born inside it, order blocks it
 * could hold), then the bot's own display filter decides the alerts formed on bar i.
 * Validated against a true sliding-window scan (see tests). Outcomes are read from the indicator's own
 * trade lifecycle (entry, SL on close, targets, trailing) as the following candles arrive. */
function atrPct(c, i, n) {
  let s = 0, k0 = Math.max(1, i - n + 1), m = 0;
  for (let k = k0; k <= i; k++) { s += Math.max(c[k].high - c[k].low, Math.abs(c[k].high - c[k - 1].close), Math.abs(c[k].low - c[k - 1].close)); m++; }
  return m ? 100 * (s / m) / c[i].close : null;
}
function volRatio(c, i, n) {
  let s = 0, m = 0;
  for (let k = Math.max(0, i - n); k < i; k++) { s += c[k].volume; m++; }
  return m && s > 0 ? c[i].volume / (s / m) : null;
}
function replay(candles, cfg, opts) {
  opts = opts || {};
  const W = cfg.calculated_bars, N = candles.length;
  const from = Math.max(W - 1, opts.from || 0);
  const longCfg = Object.assign({}, cfg, { calculated_bars: N });
  const dirs = [false, true].filter(b => cfg.patterns_type !== (b ? 'Bullish Patterns' : 'Bearish Patterns'));
  const pairs = dirs.map(b => [new Engine(candles, longCfg, b, false, W), new Engine(candles, longCfg, b, true, W)]);
  const out = [], seen = new Map();
  for (let i = 0; i < N; i++) {
    for (const [o, e] of pairs) { o.step(i); e.step(i); }
    if (i < from) continue;
    const minBorn = i - W + 1;
    let merged = [];
    for (const [o, e] of pairs) {
      const list = o.merged();
      const keys = new Set(list.filter(p => p.kind === 7).map(p => p.bi + ',' + p.ci));
      for (const p of e.active) { const k = p.bi + ',' + p.ci; if (p.kind === 7 && !keys.has(k)) { list.push(p); keys.add(k); } }
      merged = merged.concat(list.map(p => [p, (o.active.includes(p) || o.extra_x.includes(p)) ? o : e]));
    }
    merged = merged.filter(([p]) => p.born >= minBorn).sort((u, v) => u[0].born - v[0].born);
    const engOf = new Map(merged.map(([p, eng]) => [p, eng]));
    const res = new Result(candles, merged.map(m => m[0]), [], cfg);
    const shown = new Set(res.displayed);
    for (const [p] of merged) {
      if (!(p.ready && p.formed_bar === i && p.category === 'Prospective')) continue;
      if (!opts.candidates && !shown.has(p)) continue;
      const d = display_pattern(p, cfg);
      const sg = p.bearish ? -1 : 1;
      const e1 = sg * d.e1, e2 = sg * d.e2, sl = sg * d.sl, tg = d.targets.map(v => sg * v);
      const why = zone_reason(d.e1, d.e2, d.sl, d.targets[0], cfg);
      if (why === 'levels') continue;                       // not a tradable geometry at all
      const key = [p.bearish ? 'S' : 'L', p.kind, p.xi, p.ai, p.bi, p.ci].join(',');
      if (seen.has(key)) continue;
      const avg = (e1 + e2) / 2, cl = candles[i].close;
      const rec = {
        key, bar: i, time: candles[i].timestamp, kind: p.kind, name: p.name, dir: p.bearish ? 'Bearish' : 'Bullish',
        alert: shown.has(p), strength: p.score, support: p.support != null, divergence: !!(p.xd || p.bd || p.xb), mac: !!p.mac,
        fib: !!p.fib_accurate, trend: !!p.trend, fvg: p.fvg_zone != null, rev: !!p.reversal, e1, e2, sl, targets: tg,
        x: p.x == null ? null : sg * p.x, a: sg * p.a, b: sg * p.b, c: sg * p.c, xi: p.xi, ai: p.ai, bi: p.bi, ci: p.ci,
        sl_pct: 100 * Math.abs(avg - sl) / Math.abs(avg), rrr: Math.abs(tg[0] - avg) / Math.abs(avg - sl),
        prz_pct: 100 * Math.abs(e1 - e2) / Math.abs(e1), dist_pct: 100 * (cl - e1) / Math.abs(e1) * sg,
        atr_pct: atrPct(candles, i, 14), vol_ratio: volRatio(candles, i, 20), hour: new Date(Number(candles[i].timestamp)).getUTCHours(),
        why: why || (p.score < cfg.min_strength ? 'strength' : (shown.has(p) ? '' : 'display')),
        _p: p, _eng: engOf.get(p),
      };
      seen.set(key, rec); out.push(rec);
    }
  }
  // outcomes
  const lastClose = candles[N - 1].close;
  for (const r of out) {
    const p = r._p, alive = r._eng.active.includes(p) || (r._eng.extra_x || []).includes(p);
    r.entered = !!p.hit; r.entry_bar = p.hit ? p.di : null; r.both = !!p.second;
    r.tp1_bar = p.tp1_bar == null ? null : p.tp1_bar; r.best_tp = p.best_tp;
    r.closed = p.closed; r.exit_bar = p.closed_bar; r.status = p.hit ? p.status : (alive ? 'Waiting for entry' : 'Cancelled before entry');
    if (!p.hit) { r.result = alive ? 'waiting' : 'cancelled'; r.gain = null; }
    else if (p.closed) { r.result = 'closed'; r.gain = p.exit_gain; r.real_gain = p.exit_real; }
    else { r.result = 'open'; r.gain = p.gain((p.bearish ? -1 : 1) * lastClose); }
    r.win = p.hit ? (p.best_tp >= 1 ? true : (p.closed ? false : null)) : null;     // TP1 before the trade ended
    delete r._p; delete r._eng;
  }
  return out;
}

/* ---------- live APEX facts (same thresholds as the bot) ---------- */
const APEX = { NEAR_PCT: 0.6, STOP_TARGET: 4 };

const HSI = { NAMES, STATUSES, Settings, Engine, Result, Pattern, scan, display_zones, display_pattern, zone_eligible,
  zone_reason, status_visible, fib_error, replay, atrPct, volRatio, stop_price, makePrice, validCandle, APEX, version: 'V32-js-1' };
if (typeof module !== 'undefined' && module.exports) module.exports = HSI;
else root.HSI = HSI;
})(typeof self !== 'undefined' ? self : this);
