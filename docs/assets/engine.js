/*!
 * Suhaib Harmonic Strategy Indicator — V55 engine (JavaScript port).
 * Line-by-line port of the Python V55 engine used by the Telegram bot, so the website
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
const EXTENDED_TP = [.382, .618, .886, 1.272, 1.618, 2., 2.618];
const INVALIDATION_MODES = ['Off', '1-Target Rebound', '2-Target Rebound', '3-Target Rebound', '4-Target Rebound'];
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
    max_active: 120, max_draw: 30, tick_size: null, visible: NAMES.slice(), overlap_mode: "Don't Repeat Same Pattern",
    lightning_bolt_prz: 'Both', crab_entry: '1.618', patterns_type: 'Bullish Patterns', minimum_rrr: '1.5:1',
    min_stop_loss: 1., max_stop_loss: 4., stop_loss_method: 'Below OBs', stop_loss_type: 'Candle Close',
    trailing_type: '2-Target Trailing', entry1_as_target: true, min_strength: 0,
    prospective_threshold: 1., statuses: ['Prospective', 'Active (Entry Valid)'], high_precision_only: false,
    // V55
    alternative_x_mode: 'Show Main', lightning_bolt_overlap: 'Hide Shared BC', targets_type: 'Default',
    crab_threshold: '1.272 XA', prospective_invalidation: '2-Target Rebound',
  }, o || {});
  s.crab_follow_bc = s.crab_threshold === 'Same as PDT';
  s.rebound_distance = Math.max(0, INVALIDATION_MODES.indexOf(s.prospective_invalidation));
  if (s.min_stop_loss > s.max_stop_loss) { const t = s.min_stop_loss; s.min_stop_loss = s.max_stop_loss; s.max_stop_loss = t; }
  s.price = makePrice(s.tick_size);
  return s;
}

/* ---------- pattern ---------- */
class Pattern {
  constructor(f) { Object.assign(this, {
    hit: false, di: null, dl: null, xd: false, bd: false, mac: false, xb: false, fib_accurate: false, trend: false,
    trend_line: null, early_trend_line: null, early_trend: false, strength_window_ended: false,
    fvg_zone: null, early_fvg_zone: null, reversal: false, reversal_bar: null, reversal_low: null,
    tlb: false, breakout_broken: false, tlb_break_bar: null, tlb_renew_from: null, tlb_required_peak: null,
    tlb_required_peak_price: null, tlb_before_entry: false, tlb_close: null, tlb_window_ended: false, breakout_line: null,
    best_tp: 0, single: false, support: null, primary1: null, primary2: null, early1: null, early2: null, early_sl: null,
    fixed_d: null, time_end: null, chosen: 0, second: false, recovery: false, closed_bar: null, final_status: '',
    formed_bar: null, bearish: false, prz_freeze_bar: null,
    local_rsi: false, rebound_floor: 7, early_rebound_floor: 7, early_targets: null }, f); }
  clone(changes) { const c = Object.create(Pattern.prototype); Object.assign(c, this, changes || {}); return c; }
  get name() { return NAMES[this.kind]; }
  get strength_items() {
    return [['RSI', !!(this.xd || this.bd || this.xb || this.local_rsi)], ['MACD', !!this.mac], ['OB', this.support != null], ['FVG', this.fvg_zone != null],
      ['FIB', !!this.fib_accurate], ['TL', !!this.trend], ['TLB', !!this.tlb], ['REV', !!this.reversal]];
  }
  get score() { return this.strength_items.reduce((n, v) => n + (v[1] ? 1 : 0), 0); }
  get closed() { return this.closed_bar != null; }
  get category() {
    if (this.closed) return this.final_status === 'Closed after entry 1 target (0%)' ? 'Closed (Break-even)'
      : this.final_status.startsWith('SL hit') ? 'Closed (Loss)' : 'Closed (Profit)';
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
  trail(cfg) {
    const lag = cfg ? parseInt(cfg.trailing_type[0], 10) : 2;
    if (this.best_tp > lag) return this.targets[this.best_tp - lag - 1];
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
function zone_eligible(e1, e2, sl, tp1, cfg, single) {
  if (![e1, e2, sl, tp1].every(v => v != null && Number.isFinite(v))) return false;
  const avg = single ? e1 : (e1 + e2) / 2, base = Math.abs(avg), risk = avg - sl, reward = tp1 - avg;
  if (!(base > 0 && e1 >= e2 && sl <= e2 && tp1 > e1 && risk > 0 && reward > 0)) return false;
  const pct = 100 * risk / base;
  const tol = EPS * 32 * Math.max(Math.abs(e1), Math.abs(e2), Math.abs(sl), Math.abs(tp1));
  const pct_tol = 100 * tol / base;
  if (pct < cfg.min_stop_loss - pct_tol || pct > cfg.max_stop_loss + pct_tol) return false;
  const r = cfg.minimum_rrr === 'All Ratios' ? 0 : parseFloat(cfg.minimum_rrr.split(':')[0]);
  return r === 0 || reward + tol * Math.max(1, r) >= r * risk;
}
// same checks, split by reason (for the website's accept/reject log)
function zone_reason(e1, e2, sl, tp1, cfg, single) {
  if (![e1, e2, sl, tp1].every(v => v != null && Number.isFinite(v))) return 'levels';
  const avg = single ? e1 : (e1 + e2) / 2, base = Math.abs(avg), risk = avg - sl, reward = tp1 - avg;
  if (!(base > 0 && e1 >= e2 && sl <= e2 && tp1 > e1 && risk > 0 && reward > 0)) return 'levels';
  const pct = 100 * risk / base;
  const tol = EPS * 32 * Math.max(Math.abs(e1), Math.abs(e2), Math.abs(sl), Math.abs(tp1));
  const pct_tol = 100 * tol / base;
  if (pct < cfg.min_stop_loss - pct_tol || pct > cfg.max_stop_loss + pct_tol) return 'sl';
  const r = cfg.minimum_rrr === 'All Ratios' ? 0 : parseFloat(cfg.minimum_rrr.split(':')[0]);
  return (r === 0 || reward + tol * Math.max(1, r) >= r * risk) ? '' : 'rrr';
}
function display_zones(p, cfg) {
  const main = zone_eligible(p.e1, p.e2, p.sl, p.targets.length ? p.targets[0] : null, cfg, p.single);
  if (p.kind !== 7) return [main, false];
  const primary = cfg.lightning_bolt_prz !== 'PRZ 2 Only', early = cfg.lightning_bolt_prz !== 'PRZ Only';
  if (p.chosen) return [main && (p.chosen === 2 ? early : primary), false];
  return [main && primary, early && zone_eligible(p.early1, p.early2, p.early_sl, p.primary1, cfg, p.single)];
}
function display_pattern(p, cfg) {
  const [main, alt] = display_zones(p, cfg);
  if (p.kind === 7 && p.chosen === 0 && !main && alt)
    return p.clone({ chosen: 2, e1: p.early1, e2: p.early2, sl: p.early_sl, targets: p.early_targets,
      trend_line: p.early_trend_line, trend: p.early_trend, fvg_zone: p.early_fvg_zone });
  return p;
}
function status_visible(p, cfg) { return cfg.statuses.includes(p.category); }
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
const RETRACEMENT_REFS = [.382, .5, .618, .707, .786, .886];
function ratio_precise(value, refs) {
  return value > 0 && Number.isFinite(value) && refs.some(r => Math.abs(value - r) < .05 * r - EPS * 8 * Math.max(value, r));
}
function fibonacci_accurate(p) {
  const ab = p.a - p.b, bc = p.c - p.b;
  if (Math.min(ab, bc) <= 0) return false;
  if (p.kind === 7) return ratio_precise(bc / ab, RETRACEMENT_REFS);
  if (p.xi == null) return false;
  const xa = p.a - p.x, cd = p.c - p.e1;
  if (Math.min(xa, cd) <= 0) return false;
  const [br, cr, , ir] = FIT_REFS[p.kind];
  return ratio_precise(ab / xa, br) && ratio_precise(bc / ab, ir || RETRACEMENT_REFS) && ratio_precise((p.a - p.e1) / xa, [p.ratio_d]) && ratio_precise(cd / bc, cr);
}
// kept for the website's research views (log-distance from the reference ratios)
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
function original_stop_hit(p, c, cfg) {
  return cfg.stop_loss_type === 'Touch' ? c.low <= p.sl : (c.closed && c.close < p.sl);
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
function stop_price(e1, e2, support_low, cfg, kind, origin, span, r2, atr) {
  if (kind === undefined) kind = 1;
  if (r2 === undefined) r2 = 1.;
  const t = cfg.tick_size;
  const down = v => t ? Math.floor(v / t + EPS * 8 * Math.max(1, Math.abs(v / t))) * t : v;
  const up = v => t ? Math.ceil(v / t - EPS * 8 * Math.max(1, Math.abs(v / t))) * t : v;
  if (cfg.stop_loss_method === 'Adaptive ATR') return atr != null && atr > 0 ? down(e2 - .5 * atr) : NaN;
  const crab = kind === 5 || kind === 6;
  if (!crab && cfg.stop_loss_method === 'E2 as SL') return e2;
  if (!crab && cfg.stop_loss_method === 'Fibonacci') {
    const ratio = BOLT_FIB.find(v => v > r2 + 1e-10);
    return ratio != null && origin != null && span != null ? origin - ratio * span : NaN;
  }
  const w = e1 - e2, pct = pyRound10(100 * w / Math.abs(e2)), floor = e2 - .01 * Math.abs(e2);
  let base = pct <= 1 ? cfg.price(e2 - w) : cfg.price(Math.min(e2 - w * (pct <= 4 ? .5 : pct < 10 ? .4 : .333), floor));
  if (pct > 1 && base > floor) base = down(floor);
  if (crab) base = cfg.price(origin - 2 * span);
  if (cfg.stop_loss_method !== 'Below OBs' || support_low == null || support_low >= base || origin == null) return base;
  let ratio = null;
  if (kind === 7) {
    const j = BOLT_FIB.findIndex(r => Math.abs(r - r2) < 1e-10);
    ratio = (0 <= j && j < BOLT_FIB.length - 1) ? BOLT_FIB[j + 1] : null;
  } else if (kind === 1 || ((kind === 0 || kind === 4) && r2 === 1)) ratio = 1.13;
  else if (kind === 2 || ((kind === 0 || kind === 4) && r2 === 1.272)) ratio = 1.414;
  else if (kind === 3) ratio = 1.618;
  else if (crab) ratio = 2.24;
  if (ratio == null) return base;
  const cap = origin - ratio * span;
  if (cap >= base) return base;
  let edge = down(support_low);
  if (t && edge >= support_low) edge -= t;
  return Math.min(base, up(Math.max(cap, edge)));
}
function atr_series(bars, n) {
  n = n || 14; const out = []; let acc = 0., prev = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const tr = i ? Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)) : b.high - b.low;
    if (b.closed) {
      if (prev == null) { acc += tr; if (i === n - 1) prev = acc / n; }
      else prev = (prev * (n - 1) + tr) / n;
    }
    out.push(prev);
  }
  return out;
}

/* ---------- V46/V47 trendline breakout (TLB) ---------- */
const TLB_MIN_TOUCHES = 2, TLB_MIN_LENGTH = 30, TLB_MIN_SPACING = 4, TLB_TOUCH_TOL = .002;
// t = [first i, second i, first price, slope, touches, error, last touch, second price, last touch price]
function tl_level(t, i) { return t[7] + t[3] * (i - t[1]); }
function above(c, t, i) { return c.closed && Math.min(c.open, c.close) > tl_level(t, i); }
function below(c, t, i) { return c.closed && Math.max(c.open, c.close) < tl_level(t, i); }
function contact_error(t, h, j) { const level = tl_level(t, j); return Math.abs(h[j] - level) / Math.max(Math.abs(level), 1e-30); }

class BreakoutTracker {
  constructor(bars, h, cfg) { this.bars = bars; this.h = h; this.cfg = cfg; this.pivots = []; this.lines = []; this.peak = null; }
  advance(i) {
    const q = this.cfg, n = Math.max(1, q.minor), h = this.h, bars = this.bars, floor = Math.max(0, i - q.lookback);
    this.peak = null;
    if (!bars[i].closed) return this.lines;
    let lines = this.lines.filter(t => t[0] >= floor && !above(bars[i], t, i));
    const pivots = this.pivots.filter(j => j >= floor); const j = i - n;
    if (j >= floor && pivot(h, j, n, n)) {
      this.peak = [j, h[j]];
      lines = lines.map(t => {
        const err = contact_error(t, h, j);
        return (j - t[6] >= TLB_MIN_SPACING && err <= TLB_TOUCH_TOL) ? [t[0], t[1], t[2], t[3], t[4] + 1, t[5] + err, j, t[7], h[j]] : t;
      });
      for (const a of pivots) {
        if (j - a < TLB_MIN_SPACING || h[j] >= h[a]) continue;
        const t = [a, j, h[a], (h[j] - h[a]) / (j - a), 2, 0., j, h[j], h[j]];
        let bad = false;
        for (let k = a + 1; k <= i; k++) {
          if (k <= j) { const lv = tl_level(t, k); if (bars[k].close > lv + EPS * 32 * Math.max(Math.abs(lv), Math.abs(bars[k].close))) { bad = true; break; } }
          else if (above(bars[k], t, k)) { bad = true; break; }
        }
        if (bad) continue;
        let last = a, count = 2, err = 0.;
        for (const k of pivots) {
          if (k <= a || k >= j || k - last < TLB_MIN_SPACING || j - k < TLB_MIN_SPACING) continue;
          const d = contact_error(t, h, k);
          if (d <= TLB_TOUCH_TOL) { count += 1; err += d; last = k; }
        }
        if (count >= TLB_MIN_TOUCHES) lines.push([t[0], t[1], t[2], t[3], count, err, j, h[j], h[j]]);
      }
      pivots.push(j);
    }
    this.lines = lines; this.pivots = pivots;
    return lines;
  }
}
function breakout_geometry(p, i, q) {
  const z = display_zones(p, q);
  const early = p.kind === 7 && (p.chosen === 2 || (!p.hit && !z[0] && z[1]));
  const d = (p.kind === 7 && !early) ? p.fixed_d : (p.di != null ? p.di : i);
  const dp = early && !p.hit ? p.early1 : p.e1;
  if (d == null || d <= p.ci || dp == null || !Number.isFinite(dp) || dp >= p.c) return null;
  return [(dp - p.c) / (d - p.ci), Math.max(TLB_MIN_SPACING, Math.ceil((Math.max(p.ai + 1, p.di != null ? p.di : i) - p.ai) * TLB_MIN_LENGTH / 100))];
}
function eligible_tlb(t, p, i, g, renew_from, required_peak) {
  if (renew_from === undefined) renew_from = null;
  if (required_peak === undefined) required_peak = null;
  if (!(t && g && t[0] >= p.ci && t[1] < i && t[1] - t[0] >= g[1] && t[3] < 0 && t[4] >= TLB_MIN_TOUCHES)) return false;
  if (renew_from != null && !(t[1] >= renew_from)) return false;
  if (required_peak != null && t[0] !== required_peak && t[1] !== required_peak) return false;
  const r = t[3] / g[0];
  return .5 <= r && r <= 1.5;
}
function compare_tlb(a, b, g) {
  const diff = Math.abs(a[3] - g[0]) - Math.abs(b[3] - g[0]), tol = EPS * 32 * Math.max(Math.abs(g[0]), Math.abs(a[3]), Math.abs(b[3]));
  return (b[4] - a[4]) || (Math.abs(diff) > tol ? diff : 0) || ((b[1] - b[0]) - (a[1] - a[0])) || (a[5] - b[5]) || (b[1] - a[1]);
}
function choose_tlb(lines, p, i, q, renew_from, required_peak) {
  const g = breakout_geometry(p, i, q); let best = null;
  for (const t of lines) if (eligible_tlb(t, p, i, g, renew_from, required_peak) && (best === null || compare_tlb(t, best, g) < 0)) best = t;
  return best;
}
function same_tlb(a, b) { return !!(a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[7] === b[7]); }
function set_breakout(p, t) {
  if (!same_tlb(p.breakout_line, t)) { p.tlb = false; p.tlb_before_entry = false; p.tlb_close = null; p.breakout_broken = false; p.tlb_break_bar = null; }
  p.breakout_line = t;
}
function refresh_tlb(p, lines, i, q) {
  const g = breakout_geometry(p, i, q), old = p.breakout_line, req = p.tlb_required_peak;
  const best = choose_tlb(lines, p, i, q, p.tlb_renew_from, req);
  if (!eligible_tlb(old, p, i, g, null, req)) { set_breakout(p, best); return; }
  if (best === null) return;
  if (same_tlb(old, best) || (p.tlb_renew_from != null && old[1] < p.tlb_renew_from) || compare_tlb(best, old, g) < 0) set_breakout(p, best);
}
function update_tlb(p, bars, i, previous, current, q, peak) {
  if (p.tlb_window_ended) return;
  const c = bars[i];
  if (p.hit && (p.best_tp > 0 || p.closed || c.high >= p.targets[0] || original_stop_hit(p, c, q))) { p.tlb_window_ended = true; return; }
  if (p.hit && p.di === i && p.tlb && p.tlb_before_entry && p.tlb_close >= p.targets[1]) { p.tlb = false; p.tlb_before_entry = false; }
  const prior = p.breakout_line, prior_broken = p.breakout_broken, prior_bar = p.tlb_break_bar;
  if (p.hit) { p.tlb_required_peak = null; p.tlb_required_peak_price = null; }
  refresh_tlb(p, previous, i, q); const t = p.breakout_line;
  if (t && c.closed) {
    if (p.breakout_broken && below(c, t, i)) {
      p.tlb = false; p.tlb_before_entry = false; p.tlb_close = null; p.breakout_broken = false;
      p.tlb_renew_from = Math.max(p.tlb_renew_from || 0, p.tlb_break_bar != null ? p.tlb_break_bar : i); p.tlb_break_bar = null;
    } else if (above(c, t, i)) {
      if (!p.breakout_broken) { p.breakout_broken = true; p.tlb_break_bar = i; }
      if (!p.tlb && (!p.hit ? c.close < p.targets[1] : i > p.di)) { p.tlb = true; p.tlb_before_entry = !p.hit; p.tlb_close = c.close; }
    }
  }
  if (c.closed) {
    if (!p.hit && peak) {
      const [j, v] = peak;
      const after = p.tlb_break_bar != null ? p.tlb_break_bar : p.tlb_renew_from != null ? p.tlb_renew_from : i;
      const last_price = u => (u.length > 8 ? u[8] : bars[u[6]].high);
      const higher = !!(t && (p.breakout_broken || p.tlb_renew_from != null) && j >= after && j > t[6] && v > last_price(t))
        || !!(prior_broken && prior && j >= (prior_bar != null ? prior_bar : i) && j > prior[6] && v > last_price(prior));
      const pending = p.tlb_required_peak != null && j > p.tlb_required_peak && v > p.tlb_required_peak_price;
      if (higher || pending) { p.tlb_required_peak = j; p.tlb_required_peak_price = v; p.tlb_renew_from = null; set_breakout(p, null); }
    }
    refresh_tlb(p, current, i + 1, q);
  }
}

/* ---------- V41+ supporting trendline (revocable point) ---------- */
function support_level(t, i) { return t[1] + (t[3] - t[1]) * (i - t[0]) / (t[2] - t[0]); }
function support_in_band(t, d, e1, sl) {
  if (!t || !t[4] || t[6] >= d) return false;
  const v = support_level(t, d), tol = EPS * 32 * Math.max(Math.abs(v), Math.abs(e1), Math.abs(sl));
  return sl - tol <= v && v <= e1 + tol;
}
function support_point(point, c, t, i) {
  if (!t) return false;
  if (!c.closed) return !!point;
  const v = support_level(t, i);
  return c.close > v ? true : c.close < v ? false : !!point;
}
function update_macd(p, c, up, down) {
  if (!p.strength_window_ended && c.closed) { if (down) p.mac = false; else if (up) p.mac = true; }
}

function targets(kind, r1, c, e1, cfg) {
  const original = (kind === 0 && r1 === .786) ? GARTLEY_TP : NORMAL_TP;
  const mode = (kind === 5 || kind === 6) && cfg.crab_entry === '1.902' ? 'Default' : cfg.targets_type;
  const ratios = { 'Default': original, 'First Target: 0.236': NORMAL_TP, 'First Target: 0.382': GARTLEY_TP, 'Extended Targets': EXTENDED_TP }[mode] || original;
  return ratios.map(r => cfg.price(e1 + (c - e1) * r));
}
function bolt_early_targets(c, d, cfg) {
  const ratios = cfg.targets_type === 'Extended Targets' ? EXTENDED_TP : NORMAL_TP;
  return [d].concat(ratios.slice(0, 6).map(r => cfg.price(d + (c - d) * r)));
}
function rebound_step(levels, prior, c, distance) {          // V55 prospective invalidation
  if (!distance || !levels || levels.length !== 7) return [prior, false];
  const crossed = k => k + distance < 7 && levels[k + distance] > levels[k];
  if (crossed(prior) && c.high >= levels[prior + distance]) return [prior, true];
  let floor = prior;
  for (let k = 0; k < prior; k++) if (c.low <= levels[k]) { floor = k; break; }
  return [floor, floor < prior && crossed(floor) && c.close >= levels[floor + distance]];
}
function rebound_key(p) { return [p.kind, p.kind === 7 ? null : p.xi, p.ai, p.bi, p.ci].join('|'); }
function prospective_rebound(p, c, cfg) {
  if (!cfg.rebound_distance || p.hit || !p.ready) return false;
  let cancel;
  if (p.kind !== 7 || cfg.lightning_bolt_prz !== 'PRZ 2 Only') {
    [p.rebound_floor, cancel] = rebound_step(p.targets, p.rebound_floor, c, cfg.rebound_distance);
    if (cancel) return true;
  }
  if (p.kind === 7 && cfg.lightning_bolt_prz !== 'PRZ Only' && p.early1 != null && p.early_targets) {
    [p.early_rebound_floor, cancel] = rebound_step(p.early_targets, p.early_rebound_floor, c, cfg.rebound_distance);
    if (cancel) return true;
  }
  return false;
}
function update_local_rsi(p, pair) {
  if (!pair || !p.hit || p.local_rsi || p.strength_window_ended || p.closed || p.best_tp) return;
  const [[i1, v1, r1], [i2, v2, r2]] = pair;
  const bottom = (p.kind === 5 || p.kind === 6) && p.single ? p.sl : p.e2;
  if (i1 > p.ci && i2 >= p.di && bottom <= v2 && v2 <= p.e1 && r1 != null && r2 != null && v2 < v1 && r2 > r1) p.local_rsi = true;
}
function alternative_x_selection(active, mode) {
  if (mode === 'Show Both') return active;
  const groups = new Map();
  for (const p of active) if (p.ready && p.kind !== 7 && p.xi != null && p.x != null) {
    const k = [p.bearish, p.kind, p.ai, p.bi].join('|');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const main = new Map();
  for (const [k, g] of groups) if (new Set(g.map(p => p.xi)).size > 1) {
    let best = g[0];
    for (const p of g) if (p.x < best.x || (p.x === best.x && p.xi < best.xi)) best = p;
    main.set(k, best.xi);
  }
  return active.filter(p => { if (!p.ready || p.kind === 7) return true; const k = [p.bearish, p.kind, p.ai, p.bi].join('|');
    return !main.has(k) || ((p.xi === main.get(k)) === (mode === 'Show Main')); });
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
  constructor(candles, cfg, bearish, extended_bolt, windowBars, extended_harmonics) {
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
    this.mac_opposite = m.length ? [false].concat(m.slice(1).map((_, k) => m[k + 1] < sig[k + 1] && m[k] >= sig[k])) : [];
    this.seeds = []; this.late_seeds = []; this.blocks = []; this.active = []; this.extra_x = []; this.gaps = []; this.previous_gaps = [];
    this.trend_cache = new Map(); this.direction = 0;
    this.atr = cfg.stop_loss_method === 'Adaptive ATR' ? atr_series(this.candles) : null;
    this.breakout_tracker = new BreakoutTracker(this.candles, this.h, cfg); this.previous_breakout = []; this.current_breakout = [];
    this.major_lows = new Set(); this.major_highs = new Set(); this.extended_bolt = !!extended_bolt; this.extended_harmonics = !!extended_harmonics;
    this.rebound_cancelled = new Map(); this.previous_local_pivot = null; this.local_rsi_pair = null;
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
  stop_support(e1, e2) {
    if (this.cfg.stop_loss_method !== 'Below OBs') return null;
    let m = null;
    for (const o of this.blocks) if (o.bull && o.top >= e2 && o.bot <= e1 && (m === null || o.bot < m)) m = o.bot;
    return m;
  }
  // one valid rising support line crossing E1..SL at D (closest to the band centre, newest anchors)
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
      if (rank === null || cmpTuple(key, rank) < 0) { rank = key; best = [j, v, d, price, true, '#22C55E', k]; }
    }
    return best;
  }
  update_trend(p, i, was_hit) {
    const c = this.candles[i];
    if (!was_hit && p.hit && p.kind === 7 && p.chosen === 2) { p.trend_line = p.early_trend_line; p.trend = p.early_trend; }
    if (p.strength_window_ended) return;
    const d = (p.kind === 7 && p.chosen !== 2) ? p.fixed_d : (p.hit ? p.di : i);
    const zone = (line, point, e1, sl, anchor, can_select) => {
      if (can_select && !support_in_band(line, anchor, e1, sl)) {
        line = this.trend_between(e1, sl, anchor, i); point = !!line;
        const j = c.closed ? i : i - 1;
        if (line && j >= 0) point = support_point(point, this.candles[j], line, j);
      }
      return [line, support_point(point, c, line, i)];
    };
    [p.trend_line, p.trend] = zone(p.trend_line, p.trend, p.e1, p.sl, d, !was_hit);
    if (p.kind === 7 && !p.hit && p.early1 != null) [p.early_trend_line, p.early_trend] = zone(p.early_trend_line, p.early_trend, p.early1, p.early_sl, i, true);
    else { p.early_trend_line = null; p.early_trend = false; }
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
    if (i >= 2) {
      const group = this.candles.slice(i - 2, i + 1);
      if (group.every((b, j) => b.closed && b.high > b.low && b.close > b.open && b.close - b.open >= .6 * (b.high - b.low) && b.high - b.close <= .2 * (b.high - b.low)
        && (j === 0 || (group[j - 1].open <= b.open && b.open <= group[j - 1].close && group[j - 1].close < b.close)))) return true;
    }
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
    const cfg = this.cfg, c = this.candles[i];
    if (p.kind === 7 && !p.hit && i >= p.fixed_d) { p.early1 = p.early2 = p.early_sl = null; }
    if (!p.hit && (c.high >= p.c || (p.kind === 7 && i > p.time_end))) return false;
    const newly_ready = !p.ready;
    if (newly_ready) {
      if (c.low > p.gate + EPS * 8 * Math.max(Math.abs(c.low), Math.abs(p.gate))) return true;
      p.ready = true; p.formed_bar = i;
    }
    if ((p.kind === 5 || p.kind === 6) && !cfg.crab_follow_bc && !p.hit && (newly_ready ? c.close : c.high) >= p.b) return false;
    const was_hit = p.hit;
    if (!p.hit) {
      let enter = p.kind !== 7 && c.low <= p.e1;
      if (p.kind === 7) {
        if (p.ci <= i && i < p.fixed_d && p.early1 != null && c.low <= p.early1 && c.high >= p.early2) {
          p.chosen = 2; p.e1 = p.early1; p.e2 = p.early2; p.sl = p.early_sl;
          p.targets = p.early_targets;
          enter = true;
        } else if (p.fixed_d <= i && i <= p.time_end && c.low <= p.primary1 && c.high >= p.primary2) {
          p.chosen = 1; enter = true;
        }
      }
      if (enter) { p.hit = true; p.di = i; }
      else if (prospective_rebound(p, c, cfg)) {
        const k = rebound_key(p); if (!this.rebound_cancelled.has(k)) this.rebound_cancelled.set(k, i);
        return false;
      }
    }
    if (p.hit && (p.best_tp > 0 || c.high >= p.targets[0] || original_stop_hit(p, c, cfg))) p.strength_window_ended = true;
    if (!was_hit || !p.strength_window_ended) this.update_trend(p, i, was_hit);
    update_macd(p, c, this.mac[i], this.mac_opposite[i]);
    if (!was_hit) {
      p.fvg_zone = this.matching_gap((p.kind === 5 || p.kind === 6) ? p.primary1 : p.e1, p.e2, p.hit ? this.previous_gaps : this.gaps);
      p.early_fvg_zone = (!p.hit && p.early1 != null) ? this.matching_gap(p.early1, p.early2, this.gaps) : null;
    }
    p.support = this.support((p.kind === 5 || p.kind === 6) ? p.primary1 : p.e1, p.e2);
    if (p.hit) {
      const later = was_hit && i > p.di, prev = p.best_tp;
      const prior_recovery = p.recovery, prior_second = p.second;
      const trail = prev ? p.trail(cfg) : null;
      if (original_stop_hit(p, c, cfg)) {
        p.second = !p.single;
        const px = cfg.stop_loss_type === 'Touch' ? p.sl : c.close, g = p.gain(px);
        p.finish(i, `SL hit (${pct2(g)})`, g, cfg.stop_loss_type === 'Touch' ? Math.min(c.open, p.sl) : c.close);
      } else if (later && trail != null && c.low <= trail) {
        p.finish_tp(i, Math.min(c.open, trail));
      } else if (later && cfg.entry1_as_target && prior_recovery && prev === 0 && c.low <= p.e2) {
        p.finish(i, 'Closed after entry 1 target (0%)', 0, Math.min(c.open, p.e2));
      } else {
        if (!p.single && c.low <= p.e2) p.second = true;
        if (p.e2 <= c.low && c.low <= ((p.kind === 5 || p.kind === 6) ? p.primary1 : p.e1) && (p.dl == null || c.low <= p.dl)) {
          p.dl = c.low;
          p.xd = p.kind !== 7 && divergence(p.x, p.rx, c.low, this.rsi[i]);
          p.bd = divergence(p.b, p.rb, c.low, this.rsi[i]);
        }
        const progress = (later && (prior_second || !p.second)) ? c.high : c.close;
        if (cfg.entry1_as_target && p.second && progress >= p.e1) p.recovery = true;
        for (let k = 7; k > 0; k--) {
          if (progress >= p.targets[k - 1]) { p.best_tp = Math.max(p.best_tp, k); break; }
        }
        if (p.best_tp === 7) p.finish_tp(i, p.targets[6]);
        else if (later && p.best_tp > prev && p.best_tp >= 1) {
          if (c.close <= p.trail(cfg)) p.finish_tp(i, c.close);
        } else if (later && cfg.entry1_as_target && !prior_recovery && p.recovery && p.best_tp === 0 && c.close <= p.e2) {
          p.finish(i, 'Closed after entry 1 target (0%)', 0, c.close);
        }
        if (p.best_tp >= 1 && p.tp1_bar == null) p.tp1_bar = i;
        if (p.second && p.e2_bar == null) p.e2_bar = i;
      }
      update_local_rsi(p, this.local_rsi_pair);
      if (c.closed && p.best_tp === 0) {
        if (p.reversal && i > p.reversal_bar && c.close < p.reversal_low) { p.reversal = false; p.reversal_bar = p.reversal_low = null; }
        else if (!p.reversal && !p.closed && c.high < p.targets[0] && c.close >= p.sl && this.reversal(i)) { p.reversal = true; p.reversal_bar = i; p.reversal_low = c.low; }
      }
    }
    update_tlb(p, this.candles, i, this.previous_breakout, this.current_breakout, cfg, this.breakout_tracker.peak);
    if (p.kind === 7 && p.hit && p.prz_freeze_bar == null && (p.best_tp >= 1 || p.closed)) p.prz_freeze_bar = i;
    return true;
  }
  register(s, i, kind, xi, x, rx, r_b, r_c, r1, r2, alternative) {
    const cfg = this.cfg;
    if (this.rebound_cancelled.has([kind, kind === 7 ? null : xi, s.ai, s.bi, s.ci].join('|'))) return;
    const span = kind === 7 ? s.c - s.b : s.a - x;
    const origin = kind === 7 ? s.c : s.a;
    const e1 = cfg.price(origin - r1 * span), e2 = cfg.price(origin - r2 * span);
    if (!(e1 > e2 && this.positive(e1) && this.positive(e2) && e1 < s.b)) return;
    const atr = this.atr && i ? this.atr[i - 1] : null;
    const ob = this.support(e1, e2), sl = stop_price(e1, e2, this.stop_support(e1, e2), cfg, kind, origin, span, r2, atr);
    const crab = kind === 5 || kind === 6;
    const gate = crab && !cfg.crab_follow_bc ? s.a - parseFloat(cfg.crab_threshold) * (s.a - x) : s.c - cfg.prospective_threshold * (s.c - s.b);
    if (!(this.positive(sl) && sl <= e2)) return;
    const pool = alternative ? this.extra_x : this.active;
    const duplicate = pool.find(p => p.kind === kind && p.bi === s.bi && p.ci === s.ci && (!alternative || p.xi === xi)) || null;
    if (duplicate !== null) {
      const rank = [s.a, -(xi == null ? s.ai : xi), -s.ai];
      const old_rank = [duplicate.a, -(duplicate.xi == null ? duplicate.ai : duplicate.xi), -duplicate.ai];
      if (duplicate.born !== i || cmpTuple(rank, old_rank) <= 0) return;
    }
    const p = new Pattern({ kind, xi, ai: s.ai, bi: s.bi, ci: s.ci, born: i, x, a: s.a, b: s.b, c: s.c, rx, rb: s.rb,
      ratio_b: r_b, ratio_c: r_c, ratio_d: r1, e1, e2, sl, gate, ready: !crab || cfg.crab_follow_bc, targets: targets(kind, r1, s.c, e1, cfg),
      support: ob, formed_bar: crab && !cfg.crab_follow_bc ? null : i, bearish: this.bearish });
    p.primary1 = e1; p.primary2 = e2;
    p.xb = kind !== 7 && xi != null && divergence(x, rx, s.b, s.rb);
    p.fib_accurate = fibonacci_accurate(p);
    p.single = !crab && cfg.stop_loss_method === 'E2 as SL';
    if (crab && cfg.crab_entry === '1.902') { p.single = true; p.targets = [e1].concat(p.targets.slice(0, 6)); p.e1 = e2; }
    if (kind === 7) {
      const span_t = s.ci - s.ai;
      p.fixed_d = s.bi + span_t; p.time_end = s.bi + Math.floor(1.382 * span_t + .5) + 4;
      const alt1 = cfg.price(s.c - 1.272 * (s.a - s.b)), alt2 = cfg.price(s.c - 1.618 * (s.a - s.b));
      if (alt1 > alt2 && this.positive(alt1) && this.positive(alt2) && alt1 < e1) {
        const sl2 = stop_price(alt1, alt2, this.stop_support(alt1, alt2), cfg, 7, s.c, s.a - s.b, 1.618, atr);
        if (this.positive(sl2) && sl2 <= alt2) { p.early1 = alt1; p.early2 = alt2; p.early_sl = sl2; p.early_targets = bolt_early_targets(s.c, e1, cfg); }
      }
    }
    if (this.h[i] < p.c && this.update(p, i)) {
      if (duplicate !== null) pool.splice(pool.indexOf(duplicate), 1);
      pool.push(p);
    }
  }
  scan_seed(s, i, early, crabs) {
    const cfg_follow = e => e.cfg.crab_follow_bc;
    const ab = s.a - s.b, bc = s.c - s.b;
    if (!(ab > 0) || !(bc > 0) || s.ci <= s.bi) return;
    const rc = bc / ab, ordinary = Math.max(s.before_b, s.c) <= s.a;
    const floor = Math.max(0, i - this.cfg.lookback);
    if (early && !this.extended_harmonics && floor <= s.ai && s.ai < s.bi && s.bi < s.ci && s.ci < i) {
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
    if (this.extended_bolt && !this.extended_harmonics) return;
    if (s.before_b > s.a || this.h[s.bi] > s.c) return;
    if (s.ai <= floor) return;
    let start = floor;
    for (let j = s.ai - 1; j > floor - 1; j--) { if (this.h[j] >= s.a) { start = j + 1; break; } }
    if (start >= s.ai) return;
    const core = argMin(start, s.ai, j => this.l[j]), x0 = this.l[core];
    if (!(x0 < s.b) || !(x0 < s.a) || maxSlice(this.h, core, s.bi + 1) > s.a) return;
    const xs = [core]; let suffix = Infinity;
    for (let j = s.ai - 1; j > core; j--) {
      const value = this.l[j], leg = value < suffix; suffix = Math.min(suffix, value);
      if (leg && x0 < value && value < s.b && this.major_lows.has(j) && j + this.cfg.major <= i) xs.push(j);
    }
    for (const xi of xs) {
      const x = this.l[xi], rb = ab / (s.a - x);
      for (let k = 0; k < 7; k++) {
        if (!((k === 5 || k === 6) ? (cfg_follow(this) ? early : crabs) : early)) continue;
        if (!(B_LO[k] <= rb && rb <= B_HI[k] && C_LO[k] <= rc && rc <= C_HI[k] && (k === 4 || ordinary))) continue;
        let r1 = E1_R[k], r2 = E2_R[k];
        if ((k === 4 && s.c - 1.618 * bc < x) || (k === 0 && s.c - ab < x)) { r1 = 1.13; r2 = 1.272; }
        this.register(s, i, k, xi, x, this.rsi[xi], rb, rc, r1, r2, xi !== core);
      }
    }
  }
  run() {
    for (let i = 0; i < this.candles.length; i++) this.step(i);
    return { candles: this.original, active: this.merged(), blocks: this.blocks, rebound_cancelled: this.rebound_cancelled };
  }
  // ordinary patterns + extra-X patterns (extra ones never duplicate an ordinary kind/X/B/C), by birth
  merged() {
    const ok = p => p.kind + '|' + p.xi + '|' + p.bi + '|' + p.ci, have = new Set(this.active.filter(p => p.kind !== 7).map(ok));
    const out = this.active.slice();
    for (const p of this.extra_x) { const k = ok(p); if (!have.has(k)) { out.push(p); have.add(k); } }
    return out.sort((u, v) => u.born - v.born);
  }
  step(i) {
    const cfg = this.cfg, c = this.candles[i];
    this.local_rsi_pair = null;
    if (c.closed && pivot(this.l, i - 2, 2, 2, false)) {          // V53: local confirmed 2-left/2-right lows for the CD RSI divergence
      const cur = [i - 2, this.l[i - 2], this.rsi[i - 2]];
      if (this.previous_local_pivot != null) this.local_rsi_pair = [this.previous_local_pivot, cur];
      this.previous_local_pivot = cur;
    }
    const j = i - cfg.major;
    if (pivot(this.l, j, cfg.major, cfg.major, false)) this.major_lows.add(j);
    if (this.extended_bolt && pivot(this.h, j, cfg.major, cfg.major, true)) this.major_highs.add(j);
    this.previous_breakout = this.current_breakout; this.current_breakout = this.breakout_tracker.advance(i);
    this.update_blocks(i); this.update_gaps(i);
    this.active = this.active.filter(p => this.update(p, i));
    this.extra_x = this.extra_x.filter(p => this.update(p, i));
    const th = cfg.prospective_threshold;
    if (th > 1) {
      const pending = [];
      for (const s of this.late_seeds) {
        if (i - s.ai >= cfg.lookback || c.high >= s.c) continue;
        const gate = s.c - th * (s.c - s.b);
        if (c.low <= gate + EPS * 8 * Math.max(Math.abs(c.low), Math.abs(gate))) this.scan_seed(s, i, true, false);
        else pending.push(s);
      }
      this.late_seeds = pending;
    }
    for (let k = this.seeds.length - 1; k >= 0; k--) {
      const s = this.seeds[k];
      if (i - s.ai > cfg.lookback) continue;
      const breaks = c.low < s.b;
      if (s.ci != null && s.ci > s.bi && c.high < s.c) {
        const gate = s.c - th * (s.c - s.b);
        const early = !s.scanned_early && c.low <= gate + EPS * 8 * Math.max(Math.abs(c.low), Math.abs(gate));
        if (early || breaks) this.scan_seed(s, i, early, breaks);
        if (early) s.scanned_early = true;
        else if (breaks && !s.scanned_early && th > 1) this.late_seeds.push(Object.assign({}, s));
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

/* ---------- result ---------- */
class Result {
  constructor(candles, active, blocks, settings) { this.candles = candles; this.active = active; this.blocks = blocks; this.settings = settings; }
  get displayed() {
    const cfg = this.settings;
    let eligible = [];
    alternative_x_selection(this.active, cfg.alternative_x_mode).forEach((p, i) => {
      if (p.ready && cfg.visible.includes(p.name) && status_visible(p, cfg) && display_zones(p, cfg).some(Boolean) && display_pattern(p, cfg).score >= cfg.min_strength)
        eligible.push([i, p, shape(p)]);
    });
    const mode = cfg.overlap_mode;
    eligible = eligible.filter(item => !cfg.high_precision_only || item[1].fib_accurate).sort((u, v) => v[0] - u[0]);
    if (cfg.lightning_bolt_overlap === 'Hide Shared BC') {               // V54: hide a Bolt sharing B and C with a classical pattern
      const keys = new Set(eligible.filter(o => o[1].kind !== 7).map(o => [o[1].bearish, o[1].bi, o[1].ci, o[1].b, o[1].c].join('|')));
      eligible = eligible.filter(o => o[1].kind !== 7 || !keys.has([o[1].bearish, o[1].bi, o[1].ci, o[1].b, o[1].c].join('|')));
    }
    if (mode === 'Show All Patterns') return eligible.slice(0, cfg.max_draw).map(o => o[1]);
    const byRank = eligible.slice().sort((u, v) => -cmpTuple(strength_rank(u), strength_rank(v)));
    const keep = [];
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
        support: !!p.support, trend: !!p.trend, mac: p.mac, fib_accurate: p.fib_accurate, divergence: !!(p.xd || p.bd || p.xb || p.local_rsi),
        fvg: p.fvg_zone != null, tlb: !!p.tlb, reversal: !!p.reversal, fixed_d: p.fixed_d, time_end: p.time_end, primary1: p.primary1, primary2: p.primary2,
        x_time: ts(p.xi), a_time: ts(p.ai), b_time: ts(p.bi), c_time: ts(p.ci), formed_time: ts(p.formed_bar),
        entry_time: ts(p.di), discovered_time: ts(p.born),
      };
    });
  }
}

// three replays per direction, merged like the canonical V47 JS: ordinary (+extra X), older Bolts, major-A classical
// V55: a pattern cancelled by the prospective rebound in any of the three replays is dropped from all of them
// (kept only if it had already been entered on or before that bar)
function cancelFilter(engines) {
  const m = new Map();
  for (const en of engines) for (const [k, b] of en.rebound_cancelled) m.set(k, m.has(k) ? Math.min(m.get(k), b) : b);
  return p => { const b = m.get(rebound_key(p)); return b == null || (p.hit && p.di <= b); };
}
function mergeTriple(o, e, k) {
  const list = o.merged ? o.merged() : o.active.slice();
  const seen = new Set(list.filter(p => p.kind === 7).map(p => p.bi + ',' + p.ci));
  for (const p of (e.merged ? e.active : e.active)) { const key = p.bi + ',' + p.ci; if (p.kind === 7 && !seen.has(key)) { list.push(p); seen.add(key); } }
  const ok = p => p.kind + '|' + p.xi + '|' + p.bi + '|' + p.ci;
  const have = new Set(list.filter(p => p.kind !== 7).map(ok));
  for (const p of (k.merged ? k.merged() : k.active)) { const key = ok(p); if (p.kind !== 7 && !have.has(key)) { list.push(p); have.add(key); } }
  return list;
}
function scan(candles, settings) {
  const cfg = settings || Settings(); const results = [];
  for (const bearish of [false, true]) {
    if (cfg.patterns_type === (bearish ? 'Bullish Patterns' : 'Bearish Patterns')) continue;
    const o = new Engine(candles, cfg, bearish, false), e = new Engine(candles, cfg, bearish, true), k = new Engine(candles, cfg, bearish, true, 0, true);
    for (let i = 0; i < o.candles.length; i++) { o.step(i); e.step(i); k.step(i); }
    const keep = cancelFilter([o, e, k]);
    for (const en of [o, e, k]) { en.active = en.active.filter(keep); en.extra_x = en.extra_x.filter(keep); }
    results.push({ candles: o.original, active: mergeTriple(o, e, k), blocks: o.blocks });
  }
  const all = [].concat(...results.map(r => r.active)).sort((u, v) => u.born - v.born);
  return new Result(results[0].candles, all, [].concat(...results.map(r => r.blocks)), cfg);
}

/* ---------- replay: what the live bot would have alerted, bar by bar, and how each signal ended ----------
 * One pass over all candles with all engines stepped together. At every bar i the set of patterns is
 * restricted to what a live 800-bar window ending at i contains (patterns born inside it, order blocks it
 * could hold), then the bot's own display filter decides the alerts formed on bar i.
 * Outcomes are read from the indicator's own trade lifecycle as the following candles arrive. */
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
  const trips = dirs.map(b => [new Engine(candles, longCfg, b, false, W), new Engine(candles, longCfg, b, true, W), new Engine(candles, longCfg, b, true, W, true)]);
  const out = [], seen = new Map();
  const owner = (p, t) => (t[0].active.includes(p) || t[0].extra_x.includes(p)) ? t[0] : t[1].active.includes(p) ? t[1] : t[2];
  for (let i = 0; i < N; i++) {
    for (const t of trips) { t[0].step(i); t[1].step(i); t[2].step(i); }
    if (i < from) continue;
    const minBorn = i - W + 1;
    let merged = [];
    for (const t of trips) { const keep = cancelFilter(t); merged = merged.concat(mergeTriple(t[0], t[1], t[2]).filter(keep).map(p => [p, t])); }
    merged = merged.filter(([p]) => p.born >= minBorn).sort((u, v) => u[0].born - v[0].born);
    const res = new Result(candles, merged.map(m => m[0]), [], cfg);
    const shown = new Set(res.displayed);
    for (const [p, t] of merged) {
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
        alert: shown.has(p), strength: p.score, support: p.support != null, divergence: !!(p.xd || p.bd || p.xb || p.local_rsi), mac: !!p.mac,
        fib: !!p.fib_accurate, trend: !!p.trend, fvg: p.fvg_zone != null, tlb: !!p.tlb, rev: !!p.reversal, e1, e2, sl, targets: tg,
        x: p.x == null ? null : sg * p.x, a: sg * p.a, b: sg * p.b, c: sg * p.c, xi: p.xi, ai: p.ai, bi: p.bi, ci: p.ci,
        sl_pct: 100 * Math.abs(avg - sl) / Math.abs(avg), rrr: Math.abs(tg[0] - avg) / Math.abs(avg - sl),
        prz_pct: 100 * Math.abs(e1 - e2) / Math.abs(e1), dist_pct: 100 * (cl - e1) / Math.abs(e1) * sg,
        atr_pct: atrPct(candles, i, 14), vol_ratio: volRatio(candles, i, 20), hour: new Date(Number(candles[i].timestamp)).getUTCHours(),
        why: why || (p.score < cfg.min_strength ? 'strength' : (shown.has(p) ? '' : 'display')),
        _p: p, _eng: owner(p, t),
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
  zone_reason, status_visible, fib_error, fibonacci_accurate, replay, atrPct, volRatio, stop_price, makePrice, validCandle, APEX, version: 'V55-js-1' };
if (typeof module !== 'undefined' && module.exports) module.exports = HSI;
else root.HSI = HSI;
})(typeof self !== 'undefined' ? self : this);
