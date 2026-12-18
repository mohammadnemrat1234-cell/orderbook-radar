/* Paper bot 3 (the learner) + bot 4 (the researcher) — runs inside the scanner worker (and in Node for tests).
 *
 * Researcher: labels EVERY opportunity in the stored history with what really happened afterwards
 *   (V26 harmonic signals + 4 idea families on the permitted coins), for several exit plans, net of fees and slippage.
 * Learner: walks through time hour by hour. At any hour it only knows outcomes that had already finished before that
 *   hour (no look-ahead), so its profits are honest. A 7-member council decides every trade:
 *   market observer, trading expert, statistician, critic, risk manager, accountant, judge.
 * Knowledge is cumulative (recent results weigh more — the market changes), rules are tagged by market regime,
 * new rule variants are bred from the best ones, and the judge learns which member to trust.
 * Deterministic: the same candles always give the same result on every device. */
(function (root) {
'use strict';
const HOUR = 36e5, DAY = 864e5;
const P = {
  start: 1000, fee: 0.1, slip: 0.05,          // % per side
  baseRisk: 1, warmRisk: 0.25, maxRisk: 2,    // % of balance risked per trade
  seats: 5, totalRisk: 5, perTradeCap: 30,    // max open trades, max open risk %, max notional % of balance
  minNotional: 10, coolLossH: 6, dailyStop: 3, killDD: 15, pauseH: 48,
  tau: 21 * DAY,                              // forgetting: weight halves every ~2 weeks
  trustN: 30, minN: 12, regimeN: 15, maxHoldV26: 120, maxHold: 72,
  breedEvery: 14 * DAY, testDays: 30,
  anchor: Date.UTC(2026, 7, 16),             // fixed start (16 Aug 2026): same result on every device, then cumulative
};
const FAM_AR = { v26: 'إشارات صهيب (V26)', vol: 'انفجار فوليوم', brk: 'اختراق قمة', dip: 'شراء بعد هبوط قوي', pb: 'ارتداد بترند صاعد', sqz: 'عصرة الشورتات', flush: 'تفريغ العقود ثم ارتداد', smart: 'كبار المتداولين لونج والسعر نازل' };
const PLAN_AR = { S1: 'إدارة صهيب 50/25/25', S2: 'بيع كامل عند T1', S3: 'نصف T1 ونصف T3', X1: 'بيع كامل عند 1R', X2: 'نصف عند 1R والباقي 2R', X3: 'بيع كامل عند 3R' };
const REG_AR = r => `${r & 1 ? 'بيتكوين صاعد' : 'بيتكوين هابط'} · ${r & 2 ? 'أغلب العملات فوق المتوسط' : 'أغلب العملات تحت المتوسط'} · ${r & 4 ? 'تذبذب عالي' : 'تذبذب هادئ'}`;

/* ---------- indicators ---------- */
function ema(a, n) { const o = new Float64Array(a.length), k = 2 / (n + 1); let e = a[0]; for (let i = 0; i < a.length; i++) { e = i ? a[i] * k + e * (1 - k) : a[i]; o[i] = e; } return o; }
function prep(rows) {
  const n = rows.length, t = new Float64Array(n), o = new Float64Array(n), h = new Float64Array(n), l = new Float64Array(n), c = new Float64Array(n), v = new Float64Array(n);
  for (let i = 0; i < n; i++) { const r = rows[i]; t[i] = r[0]; o[i] = r[1]; h[i] = r[2]; l[i] = r[3]; c[i] = r[4]; v[i] = r[5]; }
  const e20 = ema(c, 20), e50 = ema(c, 50), atr = new Float64Array(n), rsi = new Float64Array(n), va = new Float64Array(n);
  let a = 0, up = 0, dn = 0, vs = 0;
  for (let i = 0; i < n; i++) {
    const tr = i ? Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])) : h[i] - l[i];
    a = i < 14 ? (a * i + tr) / (i + 1) : (a * 13 + tr) / 14; atr[i] = 100 * a / c[i];
    const d = i ? c[i] - c[i - 1] : 0;
    up = i < 14 ? (up * i + Math.max(d, 0)) / (i + 1) : (up * 13 + Math.max(d, 0)) / 14;
    dn = i < 14 ? (dn * i + Math.max(-d, 0)) / (i + 1) : (dn * 13 + Math.max(-d, 0)) / 14;
    rsi[i] = dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
    vs += v[i]; if (i >= 20) vs -= v[i - 20]; va[i] = vs / Math.min(i + 1, 20);
  }
  const idx = new Map(); for (let i = 0; i < n; i++) idx.set(t[i], i);
  return { n, t, o, h, l, c, v, e20, e50, atr, rsi, va, idx };
}

/* ---------- market regime per hour ---------- */
function regimes(D, T) {
  const btc = D.get('BTCUSDT'), out = new Map();
  if (!btc) return out;
  const e72 = ema(btc.c, 72), atrs = [];
  for (const t of T) {
    const i = btc.idx.get(t); if (i == null) continue;
    let up = 0, all = 0;
    for (const d of D.values()) { const k = d.idx.get(t); if (k == null || k < 50) continue; all++; if (d.c[k] > d.e50[k]) up++; }
    atrs.push(btc.atr[i]);
    const med = atrs.slice(-720).sort((a, b) => a - b)[Math.floor(Math.min(atrs.length, 720) / 2)];
    out.set(t, (btc.c[i] > e72[i] ? 1 : 0) | (all && up / all > 0.5 ? 2 : 0) | (btc.atr[i] > med ? 4 : 0));
  }
  return out;
}

/* ---------- rule variants (idea families) ---------- */
function baseVariants() {
  const V = [];
  for (const k of [3, 5]) for (const m of [1.5, 2.5]) V.push({ fam: 'vol', p: { k }, m });
  for (const N of [24, 72]) for (const m of [1.5, 2.5]) V.push({ fam: 'brk', p: { N }, m });
  for (const X of [8, 15]) for (const m of [1.5, 2.5]) V.push({ fam: 'dip', p: { X }, m });
  for (const R of [35, 45]) for (const m of [1.5, 2.5]) V.push({ fam: 'pb', p: { R }, m });
  for (const F of [10, 30]) for (const m of [1.5, 2.5]) V.push({ fam: 'sqz', p: { F }, m });
  for (const X of [10, 20]) for (const m of [1.5, 2.5]) V.push({ fam: 'flush', p: { X }, m });
  for (const L of [200, 250]) for (const m of [1.5, 2.5]) V.push({ fam: 'smart', p: { L }, m });
  return V.map(v => Object.assign(v, { id: vid(v), gen: 0, born: 0 }));
}
const vid = v => `${v.fam}:${Object.values(v.p).map(x => +(+x).toFixed(2)).join(',')}:${v.m}`;
function vDesc(v) {
  if (v.fam === 'v26') return FAM_AR.v26 + (v.p.name ? ' · ' + v.p.name : '');
  const s = { vol: `فوليوم أكبر من المعدل ${v.p.k}× وشمعة خضرا`, brk: `إغلاق فوق أعلى قمة آخر ${v.p.N} ساعة وفوق متوسط 50`, dip: `هبوط ${v.p.X}% أو أكثر خلال 24 ساعة ثم شمعة خضرا`, pb: `ترند صاعد ونزول RSI تحت ${v.p.R} ثم شمعة خضرا`,
    sqz: `تمويل سالب (الشورتات بيدفعوا) ${(v.p.F / 10).toFixed(1)} نقطة أساس أو أكثر والعقود المفتوحة طالعة وشمعة خضرا`,
    flush: `العقود المفتوحة نزلت ${v.p.X}% خلال 24 ساعة والسعر هابط 5% ثم شمعة خضرا`,
    smart: `كبار المتداولين لونج بنسبة ${(v.p.L / 100).toFixed(1)} أو أكثر والسعر نازل 3% ثم شمعة خضرا` }[v.fam];
  return `${FAM_AR[v.fam]}: ${s} · ستوب ${v.m}×ATR`;
}
function detect(v, d, i) {
  if (i < 80) return false;
  const c = d.c[i], o = d.o[i];
  if (v.fam === 'sqz' || v.fam === 'flush' || v.fam === 'smart') {
    const x = d.dv ? d.dv(d.t[i]) : null; if (!x || !(c > o)) return false;
    const r24 = 100 * (c / d.c[i - 24] - 1);
    if (v.fam === 'sqz') return x.prem != null && x.oi24 != null && x.prem <= -v.p.F && x.oi24 > 0;
    if (v.fam === 'flush') return x.oi24 != null && x.oi24 <= -v.p.X * 10 && r24 <= -5;
    return x.ls != null && x.ls >= v.p.L && r24 <= -3;
  }
  if (v.fam === 'vol') return c > o && d.v[i] > v.p.k * d.va[i - 1] && c / d.c[i - 1] < 1.08;
  if (v.fam === 'brk') { let mx = 0; for (let k = i - v.p.N; k < i; k++) mx = Math.max(mx, d.h[k]); return c > mx && c > d.e50[i]; }
  if (v.fam === 'dip') return c > o && 100 * (c / d.c[i - 24] - 1) <= -v.p.X;
  if (v.fam === 'pb') return c > o && c > d.e50[i] && d.e20[i] > d.e50[i] && d.rsi[i - 1] <= v.p.R && d.rsi[i] > d.rsi[i - 1];
  return false;
}

/* ---------- outcome simulation (hindsight labels) — R multiples net of fees + slippage ---------- */
const costR = (entry, exit, riskFrac, fee, slip) => ((entry + exit) / entry * fee / 100) / riskFrac; // fees as R
function simFamily(d, i, v, plan) {
  const slip = P.slip / 100, entry = d.c[i] * (1 + slip);
  const sd = Math.min(8, Math.max(1, v.m * d.atr[i])) / 100, stop0 = entry * (1 - sd), R = entry - stop0;
  const tps = plan === 'X1' ? [[1, 1]] : plan === 'X2' ? [[1, 0.5], [2, 0.5]] : [[3, 1]];
  let left = 1, pnl = 0, stop = stop0, k = 0, j = i + 1;
  for (; j < d.n && j <= i + P.maxHold; j++) {
    if (d.l[j] <= stop) { pnl += left * (stop * (1 - slip) - entry); left = 0; break; }
    while (k < tps.length && d.h[j] >= entry + tps[k][0] * R) { const q = Math.min(left, tps[k][1]); pnl += q * (tps[k][0] * R); left -= q; k++; if (plan === 'X2' && k === 1) stop = entry; }
    if (left <= 1e-9) break;
  }
  if (left > 1e-9) {                                  // time exit, or not finished yet (no label)
    if (i + P.maxHold >= d.n) { const u = pnl + left * (d.c[d.n - 1] * (1 - slip) - entry); return { r: u / R - costR(entry, entry + u, sd, P.fee, P.slip), x: Infinity, riskFrac: sd, open: true }; }
    j = i + P.maxHold; pnl += left * (d.c[j] * (1 - slip) - entry);
  }
  const exitPx = entry + pnl;
  return { r: pnl / R - costR(entry, exitPx, sd, P.fee, P.slip), x: d.t[Math.min(j, d.n - 1)], riskFrac: sd };
}
function simV26(d, s, plan, scale) {
  // s: { ei (entry bar), e1, e2, sl, tg }
  const slip = P.slip / 100, T = s.tg, sells = plan === 'S1' ? { 1: 0.5, 3: 0.25, 5: 0.25 } : plan === 'S2' ? { 1: 1 } : { 1: 0.5, 3: 0.5 };
  const avgFull = (s.e1 + s.e2) / 2, riskUnit = scale ? (avgFull - s.sl) : (s.e1 - s.sl);
  if (!(riskUnit > 0)) return null;
  let qty = scale ? 0.5 : 1, cost = qty * s.e1, left = qty, proceeds = 0, best = 0, e2 = false, j = s.ei;
  const stopOf = () => best >= 3 ? T[best - 3] : best >= 1 ? s.e1 : s.sl;
  for (; j < d.n && j <= s.ei + P.maxHoldV26; j++) {
    let hi = d.h[j]; const lo = d.l[j]; if (j === s.ei) hi = Math.min(hi, s.e1);
    if (scale && !e2 && best === 0 && lo <= s.e2) { e2 = true; qty += 0.5; left += 0.5; cost += 0.5 * s.e2; }
    const sp = stopOf();
    if (lo <= sp) { proceeds += left * sp * (1 - slip); left = 0; break; }
    while (best < 7 && hi >= T[best]) { best++; const f = sells[best]; if (f) { const q = Math.min(left, f * qty); proceeds += q * T[best - 1]; left -= q; } if (left <= 1e-9) break; }
    if (left <= 1e-9) break;
  }
  let openNow = false;
  if (left > 1e-9) { if (s.ei + P.maxHoldV26 >= d.n) { openNow = true; j = d.n - 1; } else j = s.ei + P.maxHoldV26; proceeds += left * d.c[j] * (1 - slip); }
  const pnl = proceeds - cost, fees = (cost + proceeds) * P.fee / 100;
  return { r: (pnl - fees) / riskUnit, x: openNow ? Infinity : d.t[Math.min(j, d.n - 1)], riskFrac: riskUnit / s.e1, e2, best, open: openNow };
}

/* ---------- decayed statistics ---------- */
const stat = () => ({ sw: 0, swr: 0, swr2: 0, sww: 0, n: 0, win: 0 });
function add(st, r, w) { st.sw += w; st.swr += w * r; st.swr2 += w * r * r; st.sww += w * w; st.n++; if (r > 0) st.win += w; }
function rd(st) {
  if (!st || !st.sw) return { m: 0, s: 1, ne: 0, lb: -1, n: 0, wr: 0 };
  const m = st.swr / st.sw, s = Math.sqrt(Math.max(1e-6, st.swr2 / st.sw - m * m)), ne = st.sw * st.sw / st.sww;
  return { m, s, ne, lb: m - 2 * s / Math.sqrt(ne), n: st.n, wr: st.win / st.sw };
}

/* ---------- main ---------- */
function learn(rowsBySym, v26recs, opt) {
  opt = opt || {};
  const t0 = Date.now();
  // same window on every device: indicators start 7 days before the fixed start, whatever extra history a device has
  const from0 = (opt.anchor || P.anchor) - 4 * DAY;
  const D = new Map(); for (const [s, rows0] of rowsBySym) { const rows = rows0 ? rows0.filter(r => r[0] >= from0) : []; if (rows.length > 200) D.set(s, prep(rows)); }
  const DV = opt.deriv && opt.deriv.c ? opt.deriv : null;
  if (DV) for (const [s, d] of D) {                      // futures positioning known at the close of the candle (never after)
    const a = DV.c[s]; if (!a) continue;
    d.dv = t => { const k = Math.floor((t + HOUR - DV.t0) / DV.step); if (k < 0 || k >= DV.n) return null;
      return { oi4: a[0][k], oi24: a[1][k], ls: a[2][k], tk: a[3][k], prem: a[4][k] }; };
  }
  const dctx = (sym, t) => { const d = D.get(sym), x = d && d.dv ? d.dv(t) : null; if (!x || x.prem == null || x.oi24 == null) return -1; return (x.prem < 0 ? 1 : 0) | (x.oi24 > 0 ? 2 : 0); };
  const allT = new Set(); for (const d of D.values()) for (let i = 0; i < d.n; i++) allT.add(d.t[i]);
  const T = [...allT].sort((a, b) => a - b);
  if (T.length < 300) return { ok: false, why: 'not enough candles yet' };
  const tEnd = T[T.length - 1], tStart = T[0] <= from0 + HOUR ? (opt.anchor || P.anchor) : T[Math.min(T.length - 1, 100)];
  const REG = regimes(D, T);
  const wOf = t => Math.exp((t - tEnd) / P.tau);

  /* researcher: candidates + hindsight labels for every variant */
  const cands = [];   // {t, sym, vid, fam, out:{plan:{r,x,riskFrac}}, reg, i}
  const variants = new Map();
  function addVariantCands(v) {
    variants.set(v.id, v);
    for (const [sym, d] of D) {
      let last = -1e9;
      for (let i = 80; i < d.n; i++) {   // 80 hours of warm-up inside the fixed window
        if (d.t[i] < tStart || i - last < 12 || !detect(v, d, i)) continue;
        last = i;
        const out = {};
        for (const pl of ['X1', 'X2', 'X3']) out[pl] = simFamily(d, i, v, pl);
        cands.push({ t: d.t[i], sym, vid: v.id, fam: v.fam, out, done: !Object.values(out).some(o => o.open), reg: REG.get(d.t[i]) || 0, dc: dctx(sym, d.t[i]), px: d.c[i], riskFrac: Math.min(8, Math.max(1, v.m * d.atr[i])) / 100 });
      }
    }
  }
  for (const v of baseVariants()) addVariantCands(v);
  // V26 signals (alerts + rejected candidates — the learner studies both)
  const v26v = { id: 'v26', fam: 'v26', p: {}, m: 0, gen: 0, born: 0 }; variants.set('v26', v26v);
  let nV = 0;
  for (const r of v26recs || []) {
    const d = D.get(r.sym); if (!d || r.dir !== 'Bullish') continue;
    const t = Number(r.time != null ? r.time : r.t); if (!(t >= tStart)) continue;
    const id = r.alert ? 'v26:ok' : 'v26:s' + r.strength; if (!variants.has(id)) variants.set(id, { id, fam: 'v26', p: { name: r.alert ? 'مؤهلة (شروط القناة)' : 'غير مؤهلة · قوة ' + r.strength + '/6' }, m: 0, gen: 0, born: 0 });
    let out = null;
    const ei = r.entry_t != null ? d.idx.get(Number(r.entry_t)) : null;
    if (ei != null) {
      out = {}; const s = { ei, e1: r.e1, e2: r.e2, sl: r.sl, tg: r.targets };
      for (const pl of ['S1', 'S2', 'S3']) for (const sc of [1, 0]) out[pl + (sc ? 'b' : 'e')] = simV26(d, s, pl, sc);
      if (Object.values(out).some(o => !o)) out = null;
    }
    // not filled (cancelled / still waiting) => no trade, no label
    if (ei == null) continue;                          // limit order never filled: no trade (decided at fill time)
    const tf = d.t[ei];                                 // the council decides when E1 is touched, knowing only the past
    if (!out) continue;
    cands.push({ t: tf, alertT: t, sym: r.sym, vid: id, fam: 'v26', alert: !!r.alert, strength: r.strength, out, done: !Object.values(out).some(o => o.open), reg: REG.get(tf) || 0, dc: dctx(r.sym, tf), px: r.e1,
      e1: r.e1, e2: r.e2, sl: r.sl, entry_t: ei != null ? d.t[ei] : null, name: r.name });
    nV++;
  }
  const planList = fam => fam === 'v26' ? ['S1b', 'S1e', 'S2b', 'S2e', 'S3b', 'S3e'] : ['X1', 'X2', 'X3'];
  const defPlan = fam => fam === 'v26' ? 'S1b' : 'X2';

  /* learner: walk forward through time */
  const ST = new Map(), sget = k => ST.get(k) || (ST.set(k, stat()), ST.get(k));
  const MEM = ['observer', 'expert', 'statistician', 'critic', 'accountant'];
  const memSt = Object.fromEntries(MEM.map(m => [m, { sw: 1, sc: 0.5 }]));
  const memW = m => Math.max(0.05, memSt[m].sc / memSt[m].sw - 0.45);
  const comp = [];  // learning completions {x, c}
  for (const c of cands) if (c.done) { let x = 0; for (const k in c.out) x = Math.max(x, c.out[k].x); comp.push({ x, c }); }
  comp.sort((a, b) => a.x - b.x);
  const ord = (a, b) => a.t - b.t || (a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : 0) || (a.vid < b.vid ? -1 : a.vid > b.vid ? 1 : 0);
  cands.sort(ord);   // fully deterministic order (devices fetch coins in different orders)
  let ci = 0, pi = 0, eq = P.start, peak = P.start, pausedUntil = 0, dayKey = '', dayStartEq = eq, dayStopped = false;
  const open = [], trades = [], curve = [], log = [], lossCool = new Map(), decisions = [];
  let activePrev = new Set(), lastBreed = tStart, nextGen = 1;
  const btc = D.get('BTCUSDT'); const btc0 = btc ? btc.c[btc.idx.get(tStart)] : null;
  let base = P.start; const baseOpen = [];   // baseline: every V26 alert, 1% risk, Suhaib plan

  function learnFrom(c) {
    const wt = wOf(c.t);
    for (const pl of planList(c.fam)) { const o = c.out[pl]; add(sget(c.vid + '|' + pl), o.r, wt); add(sget(c.vid + '|' + pl + '|' + c.reg), o.r, wt); if (c.fam !== 'v26') add(sget(c.fam + '|' + pl + '|' + c.reg), o.r, wt); if (c.dc >= 0) add(sget(c.vid + '|' + pl + '|d' + c.dc), o.r, wt); }
    if (c.fam === 'v26') for (const pl of planList('v26')) add(sget('v26all|' + pl), c.out[pl].r, wt);
    if (c.votes) {                                      // judge learns which member was right
      const r = c.out[c.plan || defPlan(c.fam)].r;
      for (const m of MEM) { const v = c.votes[m]; if (!v) continue; memSt[m].sw += wt; if ((v > 0) === (r > 0)) memSt[m].sc += wt; }
    }
  }
  function breed(t) {                                   // new variants from the best ones (researcher)
    const ranked = [...variants.values()].filter(v => v.fam !== 'v26').map(v => ({ v, s: rd(sget(v.id + '|' + bestPlan(v).pl)) })).filter(x => x.s.ne >= P.minN).sort((a, b) => b.s.lb - a.s.lb).slice(0, 2);
    const born = [];
    for (const { v } of ranked) {
      const p = Object.assign({}, v.p); const key = Object.keys(p)[0];
      for (const f of [0.8, 1.25]) {
        const q = Object.assign({}, p, { [key]: key === 'N' ? Math.round(p[key] * f) : +(p[key] * f).toFixed(2) });
        const nv = { fam: v.fam, p: q, m: v.m, gen: v.gen + 1, born: t, parent: v.id }; nv.id = vid(nv);
        if (variants.has(nv.id)) continue;
        const before = cands.length; addVariantCands(nv);
        const fresh = cands.splice(before);                // children: past labels that were already complete at t are known now
        for (const c of fresh) {
          if (!c.done) continue; let x = 0; for (const k in c.out) x = Math.max(x, c.out[k].x);
          if (x <= t) learnFrom(c); else comp.push({ x, c });
        }
        for (const c of fresh) { c.child = true; cands.push(c); }
        born.push(nv);
      }
    }
    if (born.length) { comp.sort((a, b) => a.x - b.x); const rest = cands.splice(ci).sort(ord); for (const c of rest) cands.push(c); }
    return born;
  }
  function bestPlan(v) {
    let best = { pl: defPlan(v.fam), s: rd(null) };
    for (const pl of planList(v.fam)) { const s = rd(ST.get(v.id + '|' + pl)); if (s.ne >= 5 && (best.s.ne < 5 || s.m > best.s.m)) best = { pl, s }; }
    return best;
  }
  const openRisk = () => open.reduce((a, o) => a + o.riskPct, 0);

  for (const t of T) {
    if (t < tStart) continue;
    // 1) finished outcomes become knowledge
    while (pi < comp.length && comp[pi].x <= t) { learnFrom(comp[pi].c); pi++; }
    // 2) close trades
    for (let k = open.length - 1; k >= 0; k--) {
      const o = open[k]; if (o.x > t) continue;
      const usd = o.r * o.riskUsd; eq += usd; o.usd = usd; o.closed = true; open.splice(k, 1);
      if (o.r < 0) lossCool.set(o.sym, t + P.coolLossH * HOUR);
    }
    for (let k = baseOpen.length - 1; k >= 0; k--) if (baseOpen[k].x <= t) { base += baseOpen[k].usd; baseOpen.splice(k, 1); }
    peak = Math.max(peak, eq);
    const dd = 100 * (1 - eq / peak);
    const dk = new Date(t + 3 * HOUR).toISOString().slice(0, 10);
    if (dk !== dayKey) {
      if (dayKey) curve.push({ t, eq: +eq.toFixed(2), btc: btc0 && btc ? +(P.start * btc.c[btc.idx.get(t) ?? 0] / btc0).toFixed(2) : null, base: +base.toFixed(2) });
      // daily journal: what changed in the knowledge
      const active = new Set();
      for (const v of variants.values()) { const b = bestPlan(v); if (b.s.ne >= P.trustN && b.s.lb > 0) active.add(v.id); }
      const on = [...active].filter(x => !activePrev.has(x)), off = [...activePrev].filter(x => !active.has(x));
      if (dayKey && (on.length || off.length)) log.push({ t, on: on.map(x => vDesc(variants.get(x))), off: off.map(x => vDesc(variants.get(x))) });
      activePrev = active; dayKey = dk; dayStartEq = eq; dayStopped = false;
    }
    if (100 * (1 - eq / dayStartEq) >= P.dailyStop) dayStopped = true;
    if (dd >= P.killDD && pausedUntil < t) { pausedUntil = t + P.pauseH * HOUR; peak = eq; log.push({ t, note: `🛑 كابح الطوارئ: الرصيد نزل ${dd.toFixed(1)}% — إيقاف الدخول ${P.pauseH} ساعة ومتابعة الدراسة` }); }
    if (t - lastBreed >= P.breedEvery) { const b = breed(t); lastBreed = t; if (b.length) log.push({ t, note: '🧬 الباحث ولّد قواعد جديدة: ' + b.map(vDesc).join(' | ') }); }
    // 3) new opportunities at this hour — the council decides
    const batch = [];
    while (ci < cands.length && cands[ci].t <= t) { const c = cands[ci++]; if (c.t === t) batch.push(c); }
    // when several opportunities appear in the same hour, the best-proven ones get the seats first
    const sc = c => { const v = variants.get(c.vid); return rd(ST.get(c.vid + '|' + bestPlan(v).pl)).lb; };
    for (const c of batch) c._sc = sc(c);
    batch.sort((a, b) => b._sc - a._sc || ord(a, b));
    for (const c of batch) {
      const v = variants.get(c.vid); const bp = bestPlan(v), s = bp.s;
      const rg = rd(ST.get(c.vid + '|' + bp.pl + '|' + c.reg)), fr = c.fam === 'v26' ? rd(ST.get('v26all|' + bp.pl)) : rd(ST.get(c.fam + '|' + bp.pl + '|' + c.reg));
      const warm = s.ne < P.trustN;
      const dg = c.dc >= 0 ? rd(ST.get(c.vid + '|' + bp.pl + '|d' + c.dc)) : null;
      const votes = {
        observer: rg.ne >= P.regimeN ? (rg.m > 0 ? 1 : -1) : (fr.ne >= P.regimeN ? (fr.m > 0 ? 1 : -1) : 0),
        expert: s.ne >= 5 ? (s.m > 0 ? 1 : -1) : (c.fam === 'v26' && c.alert ? 1 : 0),
        statistician: s.ne >= P.minN ? (s.m > 0 ? 1 : -1) : 0,
        critic: s.ne >= P.minN ? (s.lb > 0 ? 1 : -1) : 0,
        accountant: s.ne >= 5 ? (s.m > 0.05 ? 1 : -1) : 0,
      };
      if (rg.ne >= P.regimeN ? rg.lb <= 0 : true) votes.critic = Math.min(votes.critic, s.ne >= P.minN ? -1 : 0);   // must be proven in this market mood too
      c.votes = votes; c.plan = bp.pl;
      let score = 0, wsum = 0; for (const m of MEM) { score += memW(m) * votes[m]; wsum += memW(m) * Math.abs(votes[m]); }
      // risk manager: size + hard limits
      let riskPct = warm ? P.warmRisk : Math.min(P.maxRisk, P.baseRisk * (1 + Math.max(0, Math.min(1, s.lb / 0.4))));
      if (dd > 5) riskPct *= 0.5;
      const why = [];
      if (warm && !(c.fam === 'v26' && c.alert)) why.push('ما في خبرة كافية بعد (' + s.ne.toFixed(0) + ' صفقة) — بيتعلم منها بس');
      if (!(score > 0) && !(warm && c.fam === 'v26' && c.alert && score >= 0)) why.push('الطاولة رفضت');
      if (!warm && votes.critic < 0) why.push('الناقد رفض: الربح مش مثبت كفاية');
      if (votes.observer < 0 && !(warm && c.fam === 'v26' && c.alert)) why.push('مراقب السوق رفض: هالقاعدة بتخسر بهيك سوق');
      if (dg && dg.ne >= P.regimeN && dg.m < 0 && !warm) why.push('مراقب العقود رفض: هالقاعدة بتخسر بهيك وضع تمويل وعقود');
      if (t < pausedUntil) why.push('كابح الطوارئ شغّال');
      if (dayStopped) why.push('وصل حد الخسارة اليومي');
      if (open.length >= P.seats) why.push('المقاعد مليانة');
      if (openRisk() + riskPct > P.totalRisk) why.push('مخاطرة الحساب المفتوحة وصلت السقف');
      if (open.some(o => o.sym === c.sym)) why.push('في صفقة مفتوحة على نفس العملة');
      if ((lossCool.get(c.sym) || 0) > t) why.push('خسارة قريبة على هالعملة');
      const o = c.out[bp.pl]; const riskUsd = P.start * riskPct / 100, notional = riskUsd / o.riskFrac;   // fixed $1000: profits are not reinvested
      if (notional > P.start * P.perTradeCap / 100) { riskPct *= P.start * P.perTradeCap / 100 / notional; }
      const riskUsd2 = P.start * riskPct / 100, notional2 = riskUsd2 / o.riskFrac;
      if (notional2 < P.minNotional) why.push('المبلغ أصغر من الحد الأدنى');
      const note = noteOf(c, v, bp, s, rg, votes, riskPct, notional2, warm);
      if (c.fam === 'v26' && c.alert) { const bo = c.out.S1b; const ru = P.start * 0.01; baseOpen.push({ x: bo.x, usd: bo.r * ru }); }
      const final = !why.length;
      decisions.push({ t, sym: c.sym, v: vDesc(v), take: final, why: final ? '' : why.join(' · '), r: +o.r.toFixed(2), plan: bp.pl });
      if (!final) continue;
      const tr = { t, sym: c.sym, vid: c.vid, v: vDesc(v), fam: c.fam, plan: bp.pl, planAr: PLAN_AR[bp.pl.slice(0, 2)] + (c.fam === 'v26' ? (bp.pl.endsWith('b') ? ' · مع تعزيز E2' : ' · بدون تعزيز') : ''),
        r: o.r, x: o.x, riskPct: +riskPct.toFixed(2), riskUsd: riskUsd2, notional: notional2, px: c.px, note, reg: c.reg, e2: o.e2 };
      open.push(tr); trades.push(tr);
    }
  }
  const unreal = open.reduce((a, o) => a + o.r * o.riskUsd, 0);
  curve.push({ t: tEnd, eq: +(eq + unreal).toFixed(2), btc: btc0 ? +(P.start * btc.c[btc.n - 1] / btc0).toFixed(2) : null, base: +base.toFixed(2) });

  /* researcher report: rules, with an honest check on the last 30 days it did not study */
  const cut = tEnd - P.testDays * DAY, rules = [];
  for (const v of variants.values()) {
    const tr = new Map(), te = new Map();
    for (const c of cands) {
      if (c.vid !== v.id || !c.done) continue;
      const m = c.t < cut ? tr : te;
      for (const pl of planList(c.fam)) { if (!m.has(pl)) m.set(pl, []); m.get(pl).push(c.out[pl].r); }
    }
    let bp = null, bm = -1e9;
    for (const [pl, a] of tr) { const m = a.reduce((x, y) => x + y, 0) / a.length; if (a.length >= 8 && m > bm) { bm = m; bp = pl; } }
    if (!bp) continue;
    const ta = te.get(bp) || [], tm = ta.length ? ta.reduce((x, y) => x + y, 0) / ta.length : null;
    const live = rd(ST.get(v.id + '|' + bestPlan(v).pl));
    const regs = []; for (let g = 0; g < 8; g++) { const s = rd(ST.get(v.id + '|' + bestPlan(v).pl + '|' + g)); if (s.ne >= P.regimeN) regs.push({ g, m: +s.m.toFixed(2), n: Math.round(s.ne) }); }
    regs.sort((a, b) => b.m - a.m);
    rules.push({ id: v.id, desc: vDesc(v), fam: v.fam, gen: v.gen, plan: PLAN_AR[bp.slice(0, 2)] + (v.fam === 'v26' ? (bp.endsWith('b') ? ' + تعزيز' : '') : ''),
      trainN: tr.get(bp).length, trainR: +bm.toFixed(3), testN: ta.length, testR: tm == null ? null : +tm.toFixed(3),
      testWin: ta.length ? +(100 * ta.filter(x => x > 0).length / ta.length).toFixed(0) : null,
      nowR: +live.m.toFixed(3), nowLb: +live.lb.toFixed(3), nowN: Math.round(live.ne), active: activePrev.has(v.id),
      bestReg: regs[0] ? REG_AR(regs[0].g) + ` (${regs[0].m > 0 ? '+' : ''}${regs[0].m}R)` : null, worstReg: regs.length > 1 ? REG_AR(regs[regs.length - 1].g) + ` (${regs[regs.length - 1].m}R)` : null });
  }
  const rk = r => r.trainN >= 30 ? r.trainR : r.trainR - 100;   // tiny samples go to the bottom
  rules.sort((a, b) => rk(b) - rk(a));   // ranked by the study period only, so the hidden-month column stays an honest check
  const closed = trades.filter(x => x.closed);
  return {
    ok: true, deriv: !!DV, derivCoins: DV ? Object.keys(DV.c).length : 0, days: (tEnd - tStart) / DAY, byFam: cands.reduce((m, c) => (m[c.fam] = (m[c.fam] || 0) + 1, m), {}), sig: [...D.keys()].sort().map(k => D.get(k).n).reduce((a, b) => a + b, 0), from: tStart, to: tEnd, ms: Date.now() - t0, coins: D.size, cands: cands.length, v26: nV, variants: variants.size,
    eq: +eq.toFixed(2), unreal: +unreal.toFixed(2), start: P.start, peak: +peak.toFixed(2), curve, base: +base.toFixed(2),
    btcHold: btc0 ? +(P.start * btc.c[btc.n - 1] / btc0).toFixed(2) : null,
    trades: trades.slice(-150).reverse().map(x => ({ t: x.t, sym: x.sym, v: x.v, plan: x.planAr, riskPct: x.riskPct, notional: +x.notional.toFixed(0),
      usd: x.closed ? +x.usd.toFixed(2) : +(x.r * x.riskUsd).toFixed(2), r: +x.r.toFixed(2), x: x.closed ? x.x : null, note: x.note, open: !x.closed })),
    ledger: trades.map(x => ({ t: x.t, x: x.closed ? x.x : null, usd: x.closed ? +x.usd.toFixed(2) : +(x.r * x.riskUsd).toFixed(2), open: !x.closed })),   // every trade, for the profit card
    nTrades: trades.length, nClosed: closed.length, wins: closed.filter(x => x.r > 0).length,
    open: open.length, rejected: decisions.filter(d => !d.take).length,
    rejectedSample: decisions.filter(d => !d.take).slice(-40).reverse(),
    missedWinners: decisions.filter(d => !d.take && d.r > 1).length,
    members: MEM.map(m => ({ m, acc: +(100 * memSt[m].sc / memSt[m].sw).toFixed(1), w: +memW(m).toFixed(3) })),
    _all: opt.debug ? trades.map(x => ({ t: x.t, fam: x.fam, vid: x.vid, plan: x.plan, r: x.r, usd: x.usd, riskPct: x.riskPct, closed: !!x.closed })) : undefined,
    log: log.slice(-60).reverse(), rules: rules.slice(0, 40), regimeNow: REG_AR(REG.get(tEnd) || 0), params: P,
  };
}
function noteOf(c, v, bp, s, rg, votes, riskPct, notional, warm) {
  const y = x => x > 0 ? '✅' : x < 0 ? '❌' : '➖';
  return [
    `🔭 مراقب السوق ${y(votes.observer)}: ${REG_AR(c.reg)}${rg.ne >= P.regimeN ? ` — هالقاعدة بهيك سوق ${rg.m > 0 ? '+' : ''}${rg.m.toFixed(2)}R` : ' — خبرة قليلة بهالمود'}`,
    `📊 العقود: ${c.dc < 0 ? 'ما في بيانات عقود لهالعملة' : (c.dc & 1 ? 'التمويل سالب (الشورتات بيدفعوا)' : 'التمويل موجب (اللونجات بيدفعوا)') + ' · ' + (c.dc & 2 ? 'العقود المفتوحة طالعة' : 'العقود المفتوحة نازلة')}`,
    `📈 خبير التداول ${y(votes.expert)}: أفضل خروج "${PLAN_AR[bp.pl.slice(0, 2)]}"${c.fam === 'v26' ? (bp.pl.endsWith('b') ? '، مع تعزيز عند E2' : '، بدون تعزيز عند E2') : ''}`,
    `🧮 الإحصائي ${y(votes.statistician)}: متوسط ${s.m > 0 ? '+' : ''}${s.m.toFixed(2)}R على ${s.ne.toFixed(0)} صفقة، نجاح ${(100 * s.wr).toFixed(0)}%`,
    `🧐 الناقد ${y(votes.critic)}: أسوأ تقدير معقول ${s.lb > 0 ? '+' : ''}${s.lb.toFixed(2)}R${warm ? ' — لسا ما وثقت فيها كفاية' : ''}`,
    `🛡️ مدير المخاطر: مخاطرة ${riskPct.toFixed(2)}% · حجم ${notional.toFixed(0)}$`,
    `🧾 المحاسب ${y(votes.accountant)}: الأرقام بعد العمولة والانزلاق`,
  ].join('\n');
}
const LEARNER = { learn, params: P, version: 'learner-2', _x: { prep, simFamily, detect, simV26 } };
if (typeof module !== 'undefined' && module.exports) module.exports = LEARNER;
else root.HSLEARN = LEARNER;
})(typeof self !== 'undefined' ? self : this);
