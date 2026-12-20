/* Live terminal. Every moving element is driven by a real data source:
 *  pipeline particles  = real pattern evaluations from the V26 engine (one particle per pattern)
 *  constellation pulses = real price changes of each permitted coin (3-second polling)
 *  links               = real 72h return correlations between coins
 *  chart / book / tape = Binance live streams for the focus coin */
(function () {
'use strict';
const { S, $, esc, fp, pc, big, base, fmtT } = HS;
const STAGES = [['SCAN', 'فحص'], ['PATTERNS', 'نماذج'], ['STRENGTH', 'القوة'], ['STOP', 'الستوب'], ['R:R', 'العائد'], ['SIGNALS', 'إشارات']];
let root, cvPipe, cvConst, cvChart, cvSpark, parts = [], ringHit = new Array(6).fill(0), lastSpawn = 0, nodes = null, chartRows = null, chartSym = null, lastChartDraw = 0, lastBook = 0;

function panel(cls, n, title, ar, body, right) {
  return `<section class="panel ${cls}"><div class="ph"><span class="n">${n}</span><span class="t">${title}</span><span class="ar">${ar}</span><span class="r">${right || ''}</span></div>${body}</section>`;
}
function mount(el) {
  root = el;
  el.innerHTML = `
  <div class="hdr" id="kpis"></div>
  <div class="grid">
    ${panel('c5', '01', 'SCANNER PIPELINE', 'خط الفحص الحي', `<canvas id="cvPipe" style="height:250px"></canvas><div class="pipe-foot" id="pipeFoot"></div>`, '<span class="chip scan" id="pipeChip">SYNC</span>')}
    ${panel('c4', '02', 'MARKET CONSTELLATION', 'خريطة العملات المباحة', `<canvas id="cvConst" style="height:330px;cursor:pointer"></canvas><div class="legend" style="padding:0 14px 12px;direction:ltr">
       <span><i style="background:#22c55e"></i>24h up</span><span><i style="background:#f43f5e"></i>24h down</span><span><i style="background:#f5b942"></i>qualified signal</span><span><i style="background:#22d3ee"></i>focus</span><span class="mut">size = volume · pulse = price tick · line = most correlated</span></div>`, '<span class="chip live">LIVE</span>')}
    ${panel('c3', '03', 'SIGNAL BOARD', 'الإشارات المؤهلة', `<div class="board" id="board"></div>`, '<span class="chip blue" id="boardChip">0</span>')}
    ${panel('c6', '04', 'FOCUS', 'الشموع + النموذج + الأهداف', `<canvas id="cvChart" style="height:390px"></canvas><div class="legend" style="padding:0 14px 12px;direction:ltr">
       <span><i style="background:#60a5fa"></i>pattern X-A-B-C-D</span><span><i style="background:#f5b942"></i>entry zone E1–E2</span><span><i style="background:#4ade80"></i>targets T1–T7</span><span><i style="background:#fb7185"></i>stop</span><span id="focusInfo" class="mut"></span></div>`, '<span class="chip live">STREAM</span>')}
    ${panel('c3', '05', 'ORDER BOOK', 'دفتر الأوامر', `<div class="minis" id="bookMinis"></div><div class="book" id="book"></div>`, '<span class="chip live">100ms</span>')}
    ${panel('c3', '06', 'LIVE TAPE', 'الصفقات المنفذة', `<div class="minis" id="tapeMinis"></div><div class="trades" id="trades"></div>`, '<span class="chip live">aggTrade</span>')}
    ${panel('c5', '07', 'ENGINE LOG', 'سجل قرارات المحرك', `<div class="log" id="log"></div>`, '<span class="chip">tail -f</span>')}
    ${panel('c4', '08', 'MARKET BREADTH', 'اتساع السوق — 24 ساعة', `<div class="minis" id="brMinis"></div><div class="adbar" id="adbar"></div><div class="heat" id="heat"></div>`, '')}
    ${panel('c3', '09', 'PROOF · NETWORK', 'إثبات أن كل شيء حقيقي', `<canvas id="cvSpark" style="height:46px;padding:0 14px"></canvas><div class="proof" id="proof"></div>`, '<span class="chip live">VERIFIED</span>')}
  </div>`;
  cvPipe = $('#cvPipe'); cvConst = $('#cvConst'); cvChart = $('#cvChart'); cvSpark = $('#cvSpark');
  cvConst.addEventListener('click', onConstClick);
  // replay the events of the current/last scan through the pipeline so the panel is never empty
  parts = []; spawnQ = S.events.slice(-140);
  HS.want(HS.focusStreams(S.focus).concat(['btcusdt@miniTicker']));
  loadChart(S.focus);
  slow();
}
let spawnQ = [];
function onData(type, m) {
  if (type === 'scan' && m.recs.length) spawnQ.push(...S.events.slice(-m.recs.length));
  if (type === 'phase' && m.phase === 'scan') { spawnQ = []; parts = []; }
  if (type === 'candles' && m.sym === S.focus) { chartRows = HS.rowsToK(m.rows); chartSym = m.sym; }
}
function onFocus(sym) { HS.want(HS.focusStreams(sym).concat(['btcusdt@miniTicker'])); loadChart(sym); }
function loadChart(sym) { chartRows = null; chartSym = sym; HS.candles(sym, 1000).then(rows => { if (sym === S.focus) { chartRows = HS.rowsToK(rows); chartSym = sym; } }); }
function unmount() { root = null; }

/* ---------- pipeline ---------- */
function ringPos(W, H) {
  const pts = [];
  if (W >= 520) { const gap = W / 6; for (let i = 0; i < 6; i++) pts.push([gap * i + gap / 2, H * 0.42]); }
  else { const gap = W / 3; for (let i = 0; i < 6; i++) { const row = i < 3 ? 0 : 1, col = row ? 2 - (i - 3) : i; pts.push([gap * col + gap / 2, row ? H * 0.72 : H * 0.26]); } }
  return pts;
}
function drawPipe(t) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = cvPipe.clientWidth, H = cvPipe.clientHeight;
  if (cvPipe.width !== Math.round(W * dpr)) { cvPipe.width = Math.round(W * dpr); cvPipe.height = Math.round(H * dpr); }
  const g = cvPipe.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const P = S.pipe, pos = ringPos(W, H), R = Math.min(34, W / 15, H / 6.2);
  const total = S.prog.total || S.coins.length;
  const vals = [P.coins, P.found, P.strength, P.sl, P.rrr, P.signals];
  const frac = [total ? P.coins / total : 0, P.found ? 1 : 0, P.found ? P.strength / P.found : 0, P.found ? P.sl / P.found : 0, P.found ? P.rrr / P.found : 0, P.found ? P.signals / P.found : 0];
  // connectors
  g.lineWidth = 1.2;
  for (let i = 0; i < 5; i++) {
    const [x1, y1] = pos[i], [x2, y2] = pos[i + 1];
    const grd = g.createLinearGradient(x1, y1, x2, y2); grd.addColorStop(0, 'rgba(34,211,238,.35)'); grd.addColorStop(1, 'rgba(59,130,246,.35)');
    g.strokeStyle = grd; g.setLineDash([2, 5]); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
  }
  g.setLineDash([]);
  // rings
  const cols = ['#22d3ee', '#60a5fa', '#a78bfa', '#fb7185', '#f5b942', '#4ade80'];
  for (let i = 0; i < 6; i++) {
    const [x, y] = pos[i], hit = Math.max(0, 1 - (t - ringHit[i]) / 500);
    g.strokeStyle = 'rgba(130,150,200,.14)'; g.lineWidth = 5; g.beginPath(); g.arc(x, y, R, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = cols[i]; g.lineWidth = 5; g.lineCap = 'round';
    g.shadowColor = cols[i]; g.shadowBlur = 8 + 14 * hit;
    g.beginPath(); g.arc(x, y, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac[i])); g.stroke();
    g.shadowBlur = 0; g.lineCap = 'butt';
    g.fillStyle = '#e7ecf6'; g.font = `700 ${Math.round(R * 0.52)}px JetBrains Mono`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(vals[i]), x, y + 1);
    g.font = `600 ${Math.max(8.5, R * 0.3)}px JetBrains Mono`; g.fillStyle = cols[i]; g.fillText(STAGES[i][0], x, y + R + 14);
    g.font = `500 ${Math.max(9, R * 0.3)}px IBM Plex Sans Arabic`; g.fillStyle = '#5a6480'; g.fillText(STAGES[i][1], x, y + R + 27);
  }
  if (P.coins < total && S.phase === 'scan') { g.font = '600 10px JetBrains Mono'; g.fillStyle = '#5a6480'; g.fillText(`${P.coins}/${total}`, pos[0][0], pos[0][1] - R - 10); }
  // spawn particles from the real event queue
  const backlog = spawnQ.length;
  const gap = backlog > 120 ? 12 : backlog > 40 ? 35 : 80;
  if (backlog && t - lastSpawn > gap) { lastSpawn = t; const ev = spawnQ.shift(); if (ev) parts.push({ ev, t0: t, seg: 0 }); }
  const SEG = 380;
  for (let k = parts.length - 1; k >= 0; k--) {
    const p = parts[k], stop = p.ev.stop || 6;
    const el = (t - p.t0) / SEG; let seg = Math.floor(el), f = el - seg;
    const failSeg = stop - 1;                        // the gate it fails is between ring failSeg and failSeg+1
    if (p.dead) {
      const a = 1 - (t - p.dead) / 700; if (a <= 0) { parts.splice(k, 1); continue; }
      p.vy += 0.25; p.x += p.vx; p.y += p.vy;
      g.globalAlpha = a; g.fillStyle = '#f43f5e'; g.beginPath(); g.arc(p.x, p.y, 2.6, 0, 7); g.fill();
      g.font = '700 9px JetBrains Mono'; g.fillText('×', p.x + 6, p.y); g.globalAlpha = 1; continue;
    }
    if (seg >= 5) { ringHit[5] = t; parts.splice(k, 1); burst.push({ t0: t, x: pos[5][0], y: pos[5][1] }); continue; }
    if (seg > p.seg) { ringHit[seg] = t; p.seg = seg; }
    const [x1, y1] = pos[seg], [x2, y2] = pos[seg + 1];
    const x = x1 + (x2 - x1) * f, y = y1 + (y2 - y1) * f - Math.sin(f * Math.PI) * 10;
    if (stop < 6 && seg === failSeg && f > 0.5) { p.dead = t; p.x = x; p.y = y; p.vx = (x2 - x1) * 0.004; p.vy = -1.2; continue; }
    const c = stop === 6 ? '#f5b942' : '#7dd3fc';
    g.fillStyle = c; g.shadowColor = c; g.shadowBlur = 10; g.beginPath(); g.arc(x, y, stop === 6 ? 3.6 : 2.4, 0, 7); g.fill(); g.shadowBlur = 0;
  }
  for (let k = burst.length - 1; k >= 0; k--) {
    const b = burst[k], a = 1 - (t - b.t0) / 900; if (a <= 0) { burst.splice(k, 1); continue; }
    g.strokeStyle = `rgba(245,185,66,${a})`; g.lineWidth = 2; g.beginPath(); g.arc(b.x, b.y, R + (1 - a) * 26, 0, 7); g.stroke();
  }
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
}
let burst = [];

/* ---------- constellation ---------- */
function buildNodes() {
  const syms = S.coins.slice().sort((a, b) => (S.qv[b] || 0) - (S.qv[a] || 0));
  const N = syms.length, ga = Math.PI * (3 - Math.sqrt(5));
  nodes = syms.map((s, k) => { const yy = 1 - 2 * (k + 0.5) / N, r = Math.sqrt(1 - yy * yy), th = k * ga; return { s, x: Math.cos(th) * r, y: yy, z: Math.sin(th) * r }; });
  nodes.byS = new Map(nodes.map(n => [n.s, n]));
}
let proj = [];
function drawConst(t) {
  if (!nodes || nodes.length !== S.coins.length) buildNodes();
  const dpr = Math.min(2, devicePixelRatio || 1), W = cvConst.clientWidth, H = cvConst.clientHeight;
  if (cvConst.width !== Math.round(W * dpr)) { cvConst.width = Math.round(W * dpr); cvConst.height = Math.round(H * dpr); }
  const g = cvConst.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.64;
  const a = t * 0.00009, tilt = 0.38, ca = Math.cos(a), sa = Math.sin(a), ct = Math.cos(tilt), st = Math.sin(tilt);
  const core = g.createRadialGradient(cx, cy, 0, cx, cy, R * 0.55); core.addColorStop(0, 'rgba(59,130,246,.22)'); core.addColorStop(1, 'rgba(59,130,246,0)');
  g.fillStyle = core; g.beginPath(); g.arc(cx, cy, R * 0.55, 0, 7); g.fill();
  g.strokeStyle = 'rgba(96,165,250,.10)'; g.lineWidth = 1;
  for (const rr of [0.55, 1.0]) { g.beginPath(); g.ellipse(cx, cy, R * rr, R * rr * 0.32, 0, 0, 7); g.stroke(); }
  const vols = S.coins.map(s => Math.log10((S.qv[s] || 1e4) + 1)); const vmin = Math.min(...vols), vmax = Math.max(...vols);
  const qual = new Set(HS.qualified().map(r => r.sym));
  proj = nodes.map(n => {
    const x1 = n.x * ca + n.z * sa, z1 = -n.x * sa + n.z * ca, y1 = n.y * ct - z1 * st, z2 = n.y * st + z1 * ct;
    const sc = 1.7 / (2.7 - z2); return { n, X: cx + x1 * R * sc, Y: cy + y1 * R * sc, z: z2, sc };
  });
  const P = new Map(proj.map(p => [p.n.s, p]));
  // correlation links
  for (const [s1, s2, c] of S.links) {
    if (c < 0.75) continue; const p1 = P.get(s1), p2 = P.get(s2); if (!p1 || !p2) continue;
    const al = 0.06 + 0.16 * ((p1.z + p2.z) / 2 + 1) / 2;
    g.strokeStyle = `rgba(125,211,252,${al})`; g.beginPath(); g.moveTo(p1.X, p1.Y); g.lineTo(p2.X, p2.Y); g.stroke();
  }
  proj.sort((u, v) => u.z - v.z);
  const now = performance.now();
  for (const p of proj) {
    const s = p.n.s, ch = S.chg[s] || 0, depth = (p.z + 1) / 2;
    const v = Math.log10((S.qv[s] || 1e4) + 1), rad = (1.3 + 3.6 * (vmax > vmin ? (v - vmin) / (vmax - vmin) : 0.5)) * p.sc;
    const k = Math.min(1, Math.abs(ch) / 8);
    const col = ch >= 0 ? `rgba(${Math.round(34 + 40 * (1 - k))},${Math.round(197 + 30 * (1 - k))},${Math.round(94 + 120 * (1 - k))},` : `rgba(244,${Math.round(63 + 90 * (1 - k))},${Math.round(94 + 110 * (1 - k))},`;
    g.fillStyle = col + (0.25 + 0.75 * depth) + ')';
    g.beginPath(); g.arc(p.X, p.Y, rad, 0, 7); g.fill();
    const age = now - (S.pulse[s] || -1e9);
    if (age < 1400) { const q = age / 1400; g.strokeStyle = (S.dir[s] > 0 ? 'rgba(74,222,128,' : 'rgba(251,113,133,') + (0.8 * (1 - q)) * depth + ')'; g.lineWidth = 1.2; g.beginPath(); g.arc(p.X, p.Y, rad + 2 + q * 12, 0, 7); g.stroke(); }
    if (qual.has(s)) { g.strokeStyle = 'rgba(245,185,66,.95)'; g.lineWidth = 1.6; g.beginPath(); g.arc(p.X, p.Y, rad + 4 + Math.sin(now / 300) * 1.2, 0, 7); g.stroke(); }
    if (s === S.focus) { g.strokeStyle = '#22d3ee'; g.lineWidth = 1.6; g.beginPath(); g.arc(p.X, p.Y, rad + 7, 0, 7); g.stroke(); }
    if ((qual.has(s) || s === S.focus || p.n === nodes[0] || p.n === nodes[1] || p.n === nodes[2]) && depth > 0.25) {
      g.font = '600 10px JetBrains Mono'; g.fillStyle = s === S.focus ? '#67e8f9' : qual.has(s) ? '#fcd34d' : '#9aa6c0';
      g.fillText(base(s), p.X + rad + 6, p.Y + 3);
    }
  }
  g.font = '700 10px JetBrains Mono'; g.fillStyle = 'rgba(147,197,253,.55)'; g.textAlign = 'center';
  g.fillText('V26 · ' + S.coins.length + ' PAIRS', cx, cy + 3); g.textAlign = 'left';
}
function onConstClick(e) {
  const r = cvConst.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  let best = null, bd = 18 * 18;
  for (const p of proj) { if (p.z < -0.3) continue; const d = (p.X - x) ** 2 + (p.Y - y) ** 2; if (d < bd) { bd = d; best = p; } }
  if (best) HS.setFocus(best.n.s, bestRec(best.n.s));
}
function bestRec(sym) {
  const sc = S.scans.get(sym); if (!sc || !sc.recs.length) return null;
  return sc.recs.filter(r => r.qualified)[0] || sc.recs.slice().sort((a, b) => b.strength - a.strength)[0];
}

/* ---------- focus chart ---------- */
function scrollChart() { const p = cvChart && cvChart.closest('.panel'); if (p && window.innerWidth < 900) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
function drawChartPanel(t) {
  if (t - lastChartDraw < 120) return; lastChartDraw = t;
  const sym = S.focus;
  let rec = S.focusRec && S.focusRec.sym === sym ? S.focusRec : bestRec(sym);
  const k = S.kline[sym];
  HS.drawChart(cvChart, { sym, minBars: 100, candles: chartSym === sym && chartRows ? chartRows : [], live: k ? { t: k.t, o: k.o, h: k.h, l: k.l, c: k.c } : null,
    levels: rec ? HS.levelsFrom(rec) : null, best: rec ? rec.best_tp || 0 : 0, price: S.px[sym] });
  const info = $('#focusInfo');
  if (info) info.textContent = rec ? `${base(sym)} · ${rec.name} · strength ${rec.strength}/8 · ${rec.qualified ? 'QUALIFIED' : 'not qualified: ' + ({ strength: `strength < ${HS.BOT.min_strength}`, sl: `stop outside ${HS.BOT.min_stop_loss}–${HS.BOT.max_stop_loss}%`, rrr: `R:R < ${HS.rrNum()}`, overlap: 'same pattern type overlaps a stronger one' }[rec.reason] || rec.reason)}` : `${base(sym)} · no live pattern right now`;
  const ph = cvChart.closest('.panel').querySelector('.ph .t'); if (ph) ph.textContent = `FOCUS · ${sym} · ${HS.TF.toUpperCase()}`;
}

/* ---------- book & tape ---------- */
function renderBook() {
  const b = S.book, el = $('#book'); if (!el) return;
  if (!b || b.sym !== S.focus) { el.innerHTML = '<div class="empty">connecting to order book…</div>'; return; }
  const asks = b.asks.slice(0, 9).reverse(), bids = b.bids.slice(0, 9);
  const mx = Math.max(...asks.concat(bids).map(x => x[0] * x[1]));
  const row = (x, cls) => `<div class="row ${cls}"><div class="bar" style="width:${(100 * x[0] * x[1] / mx).toFixed(1)}%"></div><span class="${cls === 'ask' ? 'dn' : 'up'}">${fp(x[0], b.sym)}</span><span>${x[1] < 10 ? x[1].toFixed(4) : big(x[1])}</span><span class="mut">${big(x[0] * x[1])}</span></div>`;
  const bb = b.bids[0][0], ba = b.asks[0][0], mid = (bb + ba) / 2;
  el.innerHTML = asks.map(x => row(x, 'ask')).join('') + `<div class="mid"><b class="num">${fp(mid, b.sym)}</b><span class="mut">spread ${((ba - bb) / mid * 1e4).toFixed(1)} bps</span></div>` + bids.map(x => row(x, 'bid')).join('');
  const bv = b.bids.reduce((a, x) => a + x[0] * x[1], 0), av = b.asks.reduce((a, x) => a + x[0] * x[1], 0);
  $('#bookMinis').innerHTML = `<div>BIDS $<b>${big(bv)}</b></div><div>ASKS $<b>${big(av)}</b></div><div>IMBALANCE<b class="${bv >= av ? 'up' : 'dn'}">${(100 * bv / (bv + av)).toFixed(0)}% bid</b></div>`;
}
function renderTrades() {
  const el = $('#trades'); if (!el) return;
  const tr = S.trades.filter(x => x.sym === S.focus);
  el.innerHTML = tr.slice(0, 22).map(x => `<div class="row"><span class="dim">${fmtT(x.t, HS.tz.jo, { second: '2-digit' })}</span><span class="${x.sell ? 'dn' : 'up'}">${fp(x.p, x.sym)}</span><span>${x.q < 10 ? x.q.toFixed(4) : big(x.q)}</span></div>`).join('') || `<div class="empty">no trades on ${base(S.focus)} since it was focused<br><span class="dim">thin pair right now — every trade appears here the moment it executes</span></div>`;
  const now = Date.now(), last = tr.filter(x => now - x.t < 60000);
  const vol = last.reduce((a, x) => a + x.p * x.q, 0), buy = last.filter(x => !x.sell).reduce((a, x) => a + x.p * x.q, 0);
  $('#tapeMinis').innerHTML = `<div>TRADES/MIN<b>${last.length}</b></div><div>VOLUME 1M<b>$${big(vol)}</b></div><div>TAKER BUY<b class="${buy >= vol / 2 ? 'up' : 'dn'}">${vol ? (100 * buy / vol).toFixed(0) : 0}%</b></div>`;
}

/* ---------- slow panels ---------- */
function median(a) { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }
function slow() {
  if (!root) return;
  const P = S.pipe, total = S.prog.total || S.coins.length;
  const qual = HS.qualified(), apex = qual.filter(r => ['apex', 'in'].includes(HS.liveState(r).k)).length, fresh = qual.filter(r => r.fresh).length;
  const btc = S.chg.BTCUSDT, ups = S.coins.filter(s => S.chg[s] > 0).length, dns = S.coins.filter(s => S.chg[s] < 0).length;
  const mps = S.msgSec.length ? S.msgSec[S.msgSec.length - 1] : 0, lat = median(S.lat);
  const scanning = S.phase === 'fetch' || S.phase === 'scan';
  $('#kpis').innerHTML = [
    ['SCANNED', `${scanning ? S.prog.done : P.coins || S.scans.size}/${total}`, scanning ? (S.phase === 'fetch' ? 'syncing candles' : 'V26 engine running') : S.lastScanAt ? 'last scan ' + fmtT(S.lastScanAt) : 'starting…'],
    ['PATTERNS', P.found, 'live harmonic patterns'],
    ['QUALIFIED', `<span class="gold">${P.signals}</span>`, fresh ? `${fresh} new this hour` : HS.rulesEn()],
    ['APEX ZONE', apex, `within ${HS.SET.apex_near_pct}% of entry 1`],
    ['BTC 24H', `<span class="${btc >= 0 ? 'up' : 'dn'}">${pc(btc)}</span>`, fp(S.px.BTCUSDT, 'BTCUSDT')],
    ['BREADTH', `<span class="up">${ups}</span><span class="dim">/</span><span class="dn">${dns}</span>`, 'pairs up / down 24h'],
    ['STREAM', `${mps}<span class="dim" style="font-size:12px"> msg/s</span>`, S.wsState === 'live' ? 'Binance WebSocket live' : S.wsState],
    ['LATENCY', lat != null ? `${lat}<span class="dim" style="font-size:12px"> ms</span>` : '—', S.weight ? `API weight ${S.weight}/6000` : 'Binance REST'],
  ].map(([l, v, s]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('');
  $('#pipeChip').textContent = scanning ? (S.phase === 'fetch' ? 'SYNC ' + S.prog.done + '/' + S.prog.total : 'SCANNING') : S.phase === 'replay' ? 'REPLAY' : 'IDLE';
  $('#pipeChip').className = 'chip ' + (scanning || S.phase === 'replay' ? 'scan' : 'live');
  const next = S.nextScanAt ? Math.max(0, S.nextScanAt - Date.now()) : null;
  $('#pipeFoot').innerHTML = `<div>REJECTED · STRENGTH<b>${P.rej.strength}</b></div><div>REJECTED · STOP / R:R<b>${P.rej.sl} / ${P.rej.rrr}</b></div><div>LAST SCAN<b>${S.scanMs ? (S.scanMs / 1000).toFixed(1) + 's' : '—'}</b></div><div>NEXT SCAN<b>${next != null ? Math.floor(next / 60000) + ':' + String(Math.floor(next / 1000) % 60).padStart(2, '0') : '—'}</b></div>`;
  // board
  const rows = qual.slice().sort((a, b) => (HS.dist(a) ?? 99) - (HS.dist(b) ?? 99));
  $('#boardChip').textContent = rows.length + ' LIVE';
  $('#board').innerHTML = rows.length ? rows.map(r => {
    const st = HS.liveState(r), d = HS.dist(r);
    return `<div class="brow ${r.sym === S.focus ? 'on' : ''}" data-s="${r.sym}" data-k="${r.e1}"><div><div class="sym">${base(r.sym)}<span class="sdots">${'<i class="on"></i>'.repeat(r.strength)}${'<i></i>'.repeat(6 - r.strength)}</span></div><div class="sub">${esc(r.name)} · E1 ${fp(r.e1, r.sym)}</div></div>
      <div class="dist ${d != null && d <= 1 ? 'gold' : ''}">${d != null ? pc(d) : '—'}</div><span class="st ${st.k}">${st.t}</span></div>`;
  }).join('') : `<div class="empty">${S.scans.size < S.coins.length ? 'scanning the market…<br><span class="dim">signals appear here the moment the engine qualifies them</span>' : 'No pattern passes all filters right now.<br><span class="dim">' + P.found + ' patterns found · filters: ' + HS.rulesEn() + '</span>'}</div>`;
  for (const el of root.querySelectorAll('.brow')) el.onclick = () => { const r = rows.find(x => x.sym === el.dataset.s && String(x.e1) === el.dataset.k); HS.setFocus(el.dataset.s, r); scrollChart(); };
  // log
  $('#log').innerHTML = S.logs.slice(0, 26).map(l => `<div class="ln"><span class="tm">${fmtT(l.t, HS.tz.jo, { second: '2-digit' })}</span> <span class="tag t-${l.tag}">${{ scan: 'SCAN', pass: 'PASS', rej: 'REJECT', ws: 'STREAM', sys: 'SYS', err: 'ERROR' }[l.tag] || l.tag}</span> ${esc(l.text)}</div>`).join('');
  // breadth
  const known = S.coins.filter(s => S.chg[s] != null).sort((a, b) => S.chg[b] - S.chg[a]);
  const flat = known.length - ups - dns;
  $('#adbar').innerHTML = `<span style="width:${100 * ups / Math.max(1, known.length)}%;background:#22c55e"></span><span style="width:${100 * flat / Math.max(1, known.length)}%;background:#5a6480"></span><span style="width:${100 * dns / Math.max(1, known.length)}%;background:#f43f5e"></span>`;
  $('#heat').innerHTML = known.map(s => { const c = S.chg[s], k = Math.min(1, Math.abs(c) / 8); return `<i title="${base(s)} ${pc(c)}" data-s="${s}" style="background:${c >= 0 ? `rgba(34,197,94,${0.15 + 0.85 * k})` : `rgba(244,63,94,${0.15 + 0.85 * k})`};${s === S.focus ? 'outline:1.5px solid #22d3ee' : ''}"></i>`; }).join('');
  for (const el of root.querySelectorAll('#heat i')) el.onclick = () => { HS.setFocus(el.dataset.s, bestRec(el.dataset.s)); scrollChart(); };
  const avg = known.length ? known.reduce((a, s) => a + S.chg[s], 0) / known.length : 0;
  $('#brMinis').innerHTML = `<div>AVG 24H<b class="${avg >= 0 ? 'up' : 'dn'}">${pc(avg)}</b></div><div>TOP<b class="up">${known[0] ? base(known[0]) + ' ' + pc(S.chg[known[0]], 1) : '—'}</b></div><div>BOTTOM<b class="dn">${known.length ? base(known[known.length - 1]) + ' ' + pc(S.chg[known[known.length - 1]], 1) : '—'}</b></div>`;
  // proof
  $('#proof').innerHTML = `<span class="ok">✓ No server. No simulation. No random numbers.</span><br>
    Every number is computed in your browser from Binance public market data:<br><code>data-api.binance.vision</code> <code>data-stream.binance.vision</code><br>
    Engine: <b>V26</b>, exact port of the Telegram bot — verified on 8,883 patterns with <span class="ok">0 differences</span>.<br>
    REST ${median(S.lat) ?? '—'} ms · clock drift ${Math.round(S.offset)} ms · stream ${S.wsState} · ${mps} msg/s
    <div class="raw" title="last raw message from Binance">${esc(S.raw || 'waiting for the first message…')}</div>
    <div style="margin-top:8px" class="mut">افتح أدوات المطور ← Network لترى كل طلب يذهب إلى Binance مباشرة.</div>`;
}
function drawSpark() {
  const dpr = Math.min(2, devicePixelRatio || 1), W = cvSpark.clientWidth - 28, H = cvSpark.clientHeight;
  if (W <= 0) return;
  if (cvSpark.width !== Math.round((W + 28) * dpr)) { cvSpark.width = Math.round((W + 28) * dpr); cvSpark.height = Math.round(H * dpr); }
  const g = cvSpark.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W + 28, H);
  const a = S.msgSec.slice(-60); if (a.length < 2) return;
  const mx = Math.max(10, ...a), x = i => 14 + i * W / 59, y = v => H - 6 - (v / mx) * (H - 14);
  const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(34,211,238,.35)'); grd.addColorStop(1, 'rgba(34,211,238,0)');
  g.beginPath(); g.moveTo(x(0), y(a[0])); a.forEach((v, i) => g.lineTo(x(i), y(v))); g.lineTo(x(a.length - 1), H); g.lineTo(x(0), H); g.closePath(); g.fillStyle = grd; g.fill();
  g.beginPath(); g.moveTo(x(0), y(a[0])); a.forEach((v, i) => g.lineTo(x(i), y(v))); g.strokeStyle = '#22d3ee'; g.lineWidth = 1.4; g.stroke();
  g.font = '600 9.5px JetBrains Mono'; g.fillStyle = '#5a6480'; g.fillText('WS MSG/S · 60s', 14, 10);
}
function frame(t) {
  if (!root) return;
  drawPipe(t); drawConst(t); drawChartPanel(t);
  if (t - lastBook > 200) { lastBook = t; renderBook(); renderTrades(); drawSpark(); }
}
HS.views.terminal = { mount, unmount, frame, slow, onData, onFocus };
})();
