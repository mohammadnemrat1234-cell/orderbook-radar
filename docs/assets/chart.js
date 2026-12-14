/* Signal chart on TradingView Lightweight Charts (Apache-2.0, vendored in assets/lwc.js).
   Smooth pinch / drag / price-axis scaling like TradingView, plus:
   targets / entries / average entry / stop with % from E1 and from the average,
   risk & reward zones, optional X-A-B-C-D drawing (toggle), ruler (measure %), full screen.
   Falls back to the old canvas chart if the library did not load. */
(function () {
'use strict';
const LW = window.LightweightCharts;
if (!LW || !window.HS) return;
const { fp, pc } = HS;
HS.drawChartCanvas = HS.drawChart;
const TZ = 'Asia/Amman';
const F = {};
const fmt = (ms, o) => { const k = JSON.stringify(o); return (F[k] || (F[k] = new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: TZ, hour12: false }, o)))).format(new Date(ms)); };
const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
const decs = (v, sym) => { const s = fp(v, sym); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };
const sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + '%';

HS.drawChart = function (cv, o) {
  let C = cv._lw;
  if (C && C.dead) return;
  if (!C) { try { C = cv._lw = make(cv); } catch (e) { console.warn('lwc failed', e); HS.drawChart = HS.drawChartCanvas; return HS.drawChartCanvas(cv, o); } }
  C.o = o; update(C, o);
};

function make(cv) {
  const wrap = document.createElement('div'); wrap.className = 'lwwrap';
  wrap.style.height = cv.style.height || '360px';
  cv.parentNode.insertBefore(wrap, cv); wrap.appendChild(cv); cv.style.display = 'none';
  const bar = document.createElement('div'); bar.className = 'lwbar';
  const area = document.createElement('div'); area.className = 'lwarea'; wrap.appendChild(area);
  const host = document.createElement('div'); host.className = 'lwhost'; area.appendChild(host);
  const ov = document.createElement('canvas'); ov.className = 'lwov'; area.appendChild(ov);
  const ax = document.createElement('div'); ax.className = 'lwax'; area.appendChild(ax);
  const leg = document.createElement('div'); leg.className = 'lwleg'; wrap.insertBefore(leg, area);
  bar.innerHTML = '<button data-a="pat">ABCD</button><button data-a="ruler">📏</button><button data-a="reset">⟲</button><button data-a="full">⛶</button><button data-a="theme">☀️</button>';
  wrap.insertBefore(bar, area);
  const C = { cv, wrap, host, ov, ax, leg, bar, sym: null, key: '', lvKey: '', lines: [], fitted: false, A: [],
    showP: ls.get('hs_pat') === '1', light: ls.get('hs_chart') === 'light', ruler: false, R: null, full: false, sig: '' };
  const chart = LW.createChart(host, {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#8b95b0', fontFamily: 'JetBrains Mono, monospace', fontSize: 10, attributionLogo: true },
    grid: { vertLines: { color: 'rgba(130,150,200,.06)' }, horzLines: { color: 'rgba(130,150,200,.06)' } },
    rightPriceScale: { borderColor: 'rgba(130,150,200,.18)', scaleMargins: { top: 0.1, bottom: 0.14 } },
    timeScale: { borderColor: 'rgba(130,150,200,.18)', timeVisible: true, secondsVisible: false, rightOffset: 10, barSpacing: 6, minBarSpacing: 1.5,
      tickMarkFormatter: (t, type) => type < 3 ? fmt(t * 1000, { day: '2-digit', month: 'short' }) : fmt(t * 1000, { hour: '2-digit', minute: '2-digit' }) },
    crosshair: { mode: LW.CrosshairMode.Normal, vertLine: { color: 'rgba(200,210,235,.45)', labelBackgroundColor: '#334155' }, horzLine: { color: 'rgba(200,210,235,.45)', labelBackgroundColor: '#334155' } },
    localization: { timeFormatter: t => fmt(t * 1000, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }), priceFormatter: p => fp(p, C.sym) },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: true, mouseWheel: true, pinch: true },
    kineticScroll: { touch: true, mouse: false },
  });
  C.chart = chart;
  C.s = chart.addSeries(LW.CandlestickSeries, { upColor: '#22c55e', downColor: '#f43f5e', borderVisible: false, wickUpColor: '#22c55e', wickDownColor: '#f43f5e', priceLineColor: '#3b82f6',
    autoscaleInfoProvider: orig => { const r = orig(), lv = C.o && C.o.levels; if (!r || !r.priceRange || !lv) return r;
      r.priceRange.minValue = Math.min(r.priceRange.minValue, lv.sl, lv.e2); r.priceRange.maxValue = Math.max(r.priceRange.maxValue, lv.targets[3]); return r; } });
  C.v = chart.addSeries(LW.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
  chart.subscribeCrosshairMove(p => legend(C, p && p.seriesData ? p.seriesData.get(C.s) : null));
  bar.onclick = e => {
    const a = e.target.closest('button') && e.target.closest('button').dataset.a; if (!a) return; e.stopPropagation();
    if (a === 'pat') { C.showP = !C.showP; ls.set('hs_pat', C.showP ? '1' : '0'); }
    else if (a === 'ruler') setRuler(C, !C.ruler);
    else if (a === 'reset') resetView(C);
    else if (a === 'theme') { C.light = !C.light; ls.set('hs_chart', C.light ? 'light' : 'dark'); theme(C); }
    else setFull(C, !C.full);
    btns(C); C.sig = '';
  };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && C.full) setFull(C, false); });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && C.full && C.fsApi) { C.fsApi = false; setFull(C, false); } });
  rulerInput(C); axisInput(C); btns(C); theme(C);
  ['pointerdown', 'wheel', 'touchstart'].forEach(ev => host.addEventListener(ev, () => { C.userMoved = true; }, { passive: true }));
  const loop = () => {
    if (!wrap.isConnected) { C.dead = true; try { chart.remove(); } catch (e) {} return; }
    const w = host.clientWidth;
    if (w && w !== C.lastW) { C.lastW = w; if (!C.userMoved && C.A.length) resetView(C); }
    try { const ps = chart.priceScale('right').width(), th = chart.timeScale().height(); if (C.axW !== ps || C.axH !== th) { C.axW = ps; C.axH = th; ax.style.width = ps + 'px'; ax.style.bottom = th + 'px'; } } catch (e) {}
    try { overlay(C); } catch (e) {}
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return C;
}
function theme(C) {
  const L = C.light;
  C.wrap.classList.toggle('lwlight', L);
  C.chart.applyOptions({
    layout: { background: { type: 'solid', color: L ? '#ffffff' : 'transparent' }, textColor: L ? '#475569' : '#8b95b0' },
    grid: { vertLines: { color: L ? 'rgba(30,40,70,.07)' : 'rgba(130,150,200,.06)' }, horzLines: { color: L ? 'rgba(30,40,70,.07)' : 'rgba(130,150,200,.06)' } },
    rightPriceScale: { borderColor: L ? 'rgba(30,40,70,.2)' : 'rgba(130,150,200,.18)' }, timeScale: { borderColor: L ? 'rgba(30,40,70,.2)' : 'rgba(130,150,200,.18)' },
    crosshair: { vertLine: { color: L ? 'rgba(30,40,70,.45)' : 'rgba(200,210,235,.45)' }, horzLine: { color: L ? 'rgba(30,40,70,.45)' : 'rgba(200,210,235,.45)' } } });
  C.s.applyOptions({ upColor: L ? '#089981' : '#22c55e', wickUpColor: L ? '#089981' : '#22c55e', downColor: L ? '#f23645' : '#f43f5e', wickDownColor: L ? '#f23645' : '#f43f5e' });
  C.lvKey = ''; if (C.o) levels(C, C.o.levels, C.o.best || 0); C.sig = ''; btns(C);
}
function btns(C) {
  const q = a => C.bar.querySelector(`[data-a=${a}]`);
  q('pat').classList.toggle('on', C.showP); q('ruler').classList.toggle('on', C.ruler);
  q('full').textContent = C.full ? '✕' : '⛶'; q('theme').textContent = C.light ? '🌙' : '☀️';
}
function setRuler(C, on) {
  C.ruler = on; C.R = null; C.rs = 0; C.cur = null;
  C.ov.classList.toggle('act', on); C.wrap.classList.toggle('ruling', on);
  C.chart.applyOptions({ handleScroll: { horzTouchDrag: !on, pressedMouseMove: !on, vertTouchDrag: !on && C.full }, handleScale: { pinch: !on } });
}
function setFull(C, on) {
  C.full = on;
  C.wrap.classList.toggle('full', on); document.body.classList.toggle('chfull', on);
  C.chart.applyOptions({ handleScroll: { vertTouchDrag: on && !C.ruler } });
  if (on) {
    try { if (C.wrap.requestFullscreen) { C.wrap.requestFullscreen().then(() => { C.fsApi = true; try { screen.orientation.lock('landscape').catch(() => {}); } catch (e) {} }).catch(() => {}); } } catch (e) {}
  } else if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) {} }
  btns(C);
}
function defaultRange(C) {
  const o = C.o, A = C.A; let nd = o.minBars || 90;
  if (o.levels && o.levels.pts && o.levels.pts.length && A.length) {
    const t0 = Math.min(...o.levels.pts.map(p => p.t));
    let i0 = A.findIndex(k => k.t >= t0); if (i0 < 0) i0 = 0;
    nd = Math.min(220, Math.max(o.minBars || 60, A.length - i0 + 4));
  }
  return { from: A.length - nd, to: A.length + 9 };
}
function resetView(C) {
  C.chart.priceScale('right').applyOptions({ autoScale: true });
  if (C.A.length) C.chart.timeScale().setVisibleLogicalRange(defaultRange(C));
  C.R = null; C.userMoved = false;
}
function legend(C, d) {
  const A = C.A; if (!d) d = A.length ? { open: A[A.length - 1].o, high: A[A.length - 1].h, low: A[A.length - 1].l, close: A[A.length - 1].c } : null;
  if (!d || d.open == null) { C.leg.textContent = ''; return; }
  const ch = 100 * (d.close / d.open - 1), f = v => fp(v, C.sym);
  C.leg.innerHTML = `<span>O <b>${f(d.open)}</b></span><span>H <b>${f(d.high)}</b></span><span>L <b>${f(d.low)}</b></span><span>C <b>${f(d.close)}</b></span><span class="${ch >= 0 ? 'up' : 'dn'}">${pc(ch)}</span>`;
}

function update(C, o) {
  const A = (o.candles || []).slice(), live = o.live;
  if (live && A.length && live.t > A[A.length - 1].t) A.push(Object.assign({ v: 0 }, live));
  else if (live && A.length && live.t === A[A.length - 1].t) A[A.length - 1] = Object.assign({}, A[A.length - 1], live);
  if (o.sym !== C.sym) {
    C.sym = o.sym; C.userMoved = false; C.key = ''; C.lvKey = ''; C.fitted = false; C.R = null;
    const p = A.length ? A[A.length - 1].c : 1, d = decs(p, o.sym);
    C.s.applyOptions({ priceFormat: { type: 'price', precision: d, minMove: Math.pow(10, -d) } });
  }
  C.A = A;
  if (!A.length) return;
  const key = A.length + ':' + A[0].t + ':' + (A.length > 1 ? A[A.length - 2].t : 0);
  const bar = k => ({ time: k.t / 1000, open: k.o, high: k.h, low: k.l, close: k.c });
  const vol = k => ({ time: k.t / 1000, value: k.v || 0, color: k.c >= k.o ? 'rgba(34,197,94,.28)' : 'rgba(244,63,94,.28)' });
  if (key !== C.key) {
    C.key = key; C.s.setData(A.map(bar)); C.v.setData(A.map(vol));
    if (!C.fitted) { C.fitted = true; resetView(C); }
    legend(C, null);
  } else { const k = A[A.length - 1]; C.s.update(bar(k)); }
  levels(C, o.levels, o.best || 0);
}

// price lines: titles carry the % so they stay glued to the lines while zooming
function levels(C, lv, best) {
  const k = lv ? JSON.stringify([lv.e1, lv.e2, lv.sl, lv.targets, best]) : '';
  if (k === C.lvKey) return; C.lvKey = k;
  for (const l of C.lines) C.s.removePriceLine(l); C.lines = [];
  if (!lv) return;
  const avg = (lv.e1 + lv.e2) / 2, two = Math.abs(lv.e1 - lv.e2) / lv.e1 > 1e-6;
  C.labels = [];
  const dk = c => !C.light ? c : c.startsWith('rgba(74,222,128') ? (c.endsWith('.5)') ? 'rgba(22,163,74,.6)' : '#16a34a') : c === '#f5b942' ? '#d97706' : c === '#fb7185' ? '#e11d48' : c === '#c084fc' ? '#9333ea' : c;
  const add = (price, color0, style, w, title) => { const color = dk(color0); C.labels.push({ price, color, title }); C.lines.push(C.s.createPriceLine({ price, color, lineStyle: style, lineWidth: w, axisLabelVisible: true, title: '' })); };
  lv.targets.forEach((t, i) => {
    const hit = i + 1 <= best;
    add(t, i < 4 ? 'rgba(74,222,128,.85)' : 'rgba(74,222,128,.5)', LW.LineStyle.Dashed, 1,
      `T${i + 1}${hit ? '✓' : ''} ${sgn(100 * (t / lv.e1 - 1))}${two ? ' | AVG ' + sgn(100 * (t / avg - 1)) : ''}`);
  });
  add(lv.e1, '#f5b942', LW.LineStyle.Solid, 2, 'E1');
  if (two) {
    add(lv.e2, '#f5b942', LW.LineStyle.Solid, 2, `E2 ${sgn(100 * (lv.e2 / lv.e1 - 1))}`);
    add(avg, '#c084fc', LW.LineStyle.LargeDashed, 2, 'AVG');
  }
  add(lv.sl, '#fb7185', LW.LineStyle.Dashed, 2, `SL ${sgn(100 * (lv.sl / lv.e1 - 1))}${two ? ' | AVG ' + sgn(100 * (lv.sl / avg - 1)) : ''}`);
}

/* ---------- overlay: zones, X-A-B-C-D, ruler (redrawn only when the view changes) ---------- */
function idxOf(A, t) { if (t == null || !A.length || t < A[0].t) return null; let a = 0, b = A.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (A[m].t <= t) a = m; else b = m - 1; } return a; }
function overlay(C) {
  const ts = C.chart.timeScale(), s = C.s, o = C.o || {}, lv = o.levels, A = C.A;
  const W = ts.width(), H = C.host.clientHeight - ts.height();
  if (!W || H <= 0) return;
  const r = ts.getVisibleLogicalRange();
  const sig = [W, H, r && r.from.toFixed(3), r && r.to.toFixed(3), s.priceToCoordinate(A.length ? A[A.length - 1].c : 1), lv && s.priceToCoordinate(lv.e1), C.showP, C.ruler, JSON.stringify(C.R), C.lvKey, A.length, C.full, C.light, C.rs, C.cur && C.cur.x, C.cur && C.cur.y].join('|');
  if (sig === C.sig) return; C.sig = sig;
  const cv = C.ov, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.style.width = W + 'px'; cv.style.height = H + 'px';
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const Y = v => s.priceToCoordinate(v), X = i => ts.logicalToCoordinate(i);
  if (lv && A.length) {
    const fi = idxOf(A, lv.formedT);
    const xs = fi != null ? Math.max(0, X(fi)) : W * 0.55;
    const box = (p1, p2, fill) => { const a = Y(p1), b = Y(p2); if (a == null || b == null || xs >= W) return; g.fillStyle = fill; g.fillRect(xs, Math.min(a, b), W - xs, Math.abs(b - a)); };
    box(lv.targets[3], lv.e1, 'rgba(34,197,94,.08)');
    box(lv.e1, lv.e2, 'rgba(245,185,66,.12)');
    box(lv.e2, lv.sl, 'rgba(244,63,94,.10)');
    if (fi != null) { const x = X(fi), bw = Math.max(3, (X(fi + 1) - x) || 6); g.fillStyle = 'rgba(96,165,250,.12)'; g.fillRect(x - bw / 2, 0, bw, H); }
    if (C.showP && lv.pts && lv.pts.length) {
      const P = [];
      for (const p of lv.pts) { const i = idxOf(A, p.t); if (i == null) continue; const x = X(i), y = Y(p.v); if (x == null || y == null) continue; P.push({ x, y, l: p.l }); }
      if (P.length >= 2) {
        const dI = (fi != null ? fi : A.length - 1) + 3, dX = X(dI), dY = Y((lv.e1 + lv.e2) / 2);
        g.strokeStyle = 'rgba(96,165,250,.95)'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(P[0].x, P[0].y);
        for (const p of P.slice(1)) g.lineTo(p.x, p.y); g.stroke();
        if (dX != null && dY != null) {
          g.setLineDash([4, 4]); g.beginPath(); g.moveTo(P[P.length - 1].x, P[P.length - 1].y); g.lineTo(dX, dY); g.stroke(); g.setLineDash([]);
          g.fillStyle = 'rgba(96,165,250,.07)'; g.beginPath(); g.moveTo(P[0].x, P[0].y); for (const p of P.slice(1)) g.lineTo(p.x, p.y); g.lineTo(dX, dY); g.closePath(); g.fill();
          P.push({ x: dX, y: dY, l: 'D' });
        }
        g.font = '700 11px JetBrains Mono'; g.textAlign = 'center'; g.textBaseline = 'middle';
        for (const p of P) {
          g.fillStyle = '#0b1222'; g.beginPath(); g.arc(p.x, p.y, 8, 0, 7); g.fill();
          g.strokeStyle = p.l === 'D' ? '#f5b942' : '#60a5fa'; g.lineWidth = 1.2; g.stroke();
          g.fillStyle = p.l === 'D' ? '#f5b942' : '#dbeafe'; g.fillText(p.l, p.x, p.y + 0.5);
        }
        g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      }
    }
  }
  if (lv && C.labels) {
    const L = C.labels.map(l => ({ y: Y(l.price), t: l.title, c: l.color })).filter(l => l.y != null && l.y > -6 && l.y < H + 6).sort((a, b) => a.y - b.y);
    for (const l of L) l.ty = l.y < 12 ? l.y + 12 : l.y - 4;
    for (let i = 1; i < L.length; i++) if (L[i].ty - L[i - 1].ty < 12) L[i].ty = L[i - 1].ty + 12;
    g.font = '600 10px JetBrains Mono, monospace'; g.textAlign = 'right'; g.lineJoin = 'round';
    for (const l of L) { g.lineWidth = 3; g.strokeStyle = C.light ? 'rgba(255,255,255,.9)' : 'rgba(6,10,20,.85)'; g.strokeText(l.t, W - 4, l.ty); g.fillStyle = l.c; g.fillText(l.t, W - 4, l.ty); }
    g.textAlign = 'left';
  }
  if (C.R) drawRuler(C, g, W, H, X, Y);
  if (C.ruler && C.cur) {
    g.strokeStyle = 'rgba(59,130,246,.9)'; g.lineWidth = 1; g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(C.cur.x, 0); g.lineTo(C.cur.x, H); g.moveTo(0, C.cur.y); g.lineTo(W, C.cur.y); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#3b82f6'; g.beginPath(); g.arc(C.cur.x, C.cur.y, 4, 0, 7); g.fill();
  }
  if (C.ruler && C.rs !== 2) {
    const t = !C.rs ? '📏 حرّك إصبعك لمكان البداية ثم اضغط' : '📏 اسحب أو اضغط مكان النهاية';
    g.font = '600 12px system-ui'; const tw = g.measureText(t).width + 16;
    g.fillStyle = 'rgba(29,78,216,.92)'; g.fillRect(W / 2 - tw / 2, 6, tw, 22); g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(t, W / 2, 21); g.textAlign = 'left';
  }
}
function drawRuler(C, g, W, H, X, Y) {
  const R = C.R, x1 = X(R.a.i), x2 = X(R.b.i), y1 = Y(R.a.p), y2 = Y(R.b.p);
  if ([x1, x2, y1, y2].some(v => v == null)) return;
  const up = R.b.p >= R.a.p, col = up ? '59,130,246' : '244,63,94';
  g.fillStyle = `rgba(${col},.18)`; g.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  g.strokeStyle = `rgba(${col},.95)`; g.lineWidth = 1.2;
  g.beginPath(); g.moveTo(x1, (y1 + y2) / 2); g.lineTo(x2, (y1 + y2) / 2); g.moveTo((x1 + x2) / 2, y1); g.lineTo((x1 + x2) / 2, y2); g.stroke();
  const A = C.A, step = A.length > 1 ? A[A.length - 1].t - A[A.length - 2].t : 9e5;
  const bars = Math.round(R.b.i - R.a.i), mins = Math.abs(bars) * step / 6e4;
  const dur = mins >= 1440 ? `${Math.floor(mins / 1440)}d ${Math.round((mins % 1440) / 60)}h` : mins >= 60 ? `${Math.floor(mins / 60)}h ${Math.round(mins % 60)}m` : `${Math.round(mins)}m`;
  const pct = 100 * (R.b.p / R.a.p - 1);
  const l1 = `${sgn(pct)}  (${fp(R.b.p - R.a.p, C.sym)})`, l2 = `${Math.abs(bars)} bars · ${dur}`;
  g.font = '700 12px JetBrains Mono, system-ui'; const w = Math.max(g.measureText(l1).width, g.measureText(l2).width) + 16;
  let bx = Math.min(W - w - 4, Math.max(4, (x1 + x2) / 2 - w / 2)), by = up ? Math.min(y1, y2) - 44 : Math.max(y1, y2) + 6;
  by = Math.max(4, Math.min(H - 42, by));
  g.fillStyle = `rgba(${col},.95)`; g.beginPath(); g.roundRect ? g.roundRect(bx, by, w, 38, 6) : g.rect(bx, by, w, 38); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(l1, bx + w / 2, by + 15); g.font = '600 11px system-ui'; g.fillText(l2, bx + w / 2, by + 31); g.textAlign = 'left';
}
// price axis: drag up/down with one finger to stretch/squeeze prices (the page must not scroll here)
function axisInput(C) {
  const ax = C.ax, ps = () => C.chart.priceScale('right');
  let st = null, lastTap = 0;
  ax.addEventListener('pointerdown', e => {
    e.preventDefault(); ax.setPointerCapture && ax.setPointerCapture(e.pointerId);
    const r = ps().getVisibleRange(); if (!r) return; C.userMoved = true;
    st = { y: e.clientY, from: r.from, to: r.to, moved: false };
  });
  ax.addEventListener('pointermove', e => {
    if (!st) return; const dy = e.clientY - st.y; if (Math.abs(dy) > 3) st.moved = true; if (!st.moved) return;
    const f = Math.exp(dy / 140), mid = (st.from + st.to) / 2, half = (st.to - st.from) / 2 * f;
    ps().setVisibleRange({ from: mid - half, to: mid + half });
  });
  const end = () => { if (st && !st.moved) { const now = Date.now(); if (now - lastTap < 350) ps().setAutoScale(true); lastTap = now; } st = null; };
  ax.addEventListener('pointerup', end); ax.addEventListener('pointercancel', end);
}
function rulerInput(C) {
  const ov = C.ov;
  const at = e => { const r = ov.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const i = C.chart.timeScale().coordinateToLogical(x), p = C.s.coordinateToPrice(y); return i == null || p == null ? null : { i, p }; };
  let drag = false;
  // rs: 0 = choose start (finger moves a cursor), 1 = choose end (measure follows the finger), 2 = done
  let down = null;
  const xy = e => { const r = ov.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  ov.addEventListener('pointerdown', e => { if (!C.ruler) return; e.preventDefault(); ov.setPointerCapture && ov.setPointerCapture(e.pointerId);
    down = { x: e.clientX, y: e.clientY, moved: false };
    if (C.rs === 2) { C.R = null; C.rs = 0; }
    if (!C.rs) C.cur = xy(e); else { const q = at(e); if (q) C.R.b = q; } });
  ov.addEventListener('pointermove', e => { if (!C.ruler) return;
    if (e.pointerType === 'mouse' && !down) { if (!C.rs) C.cur = xy(e); else if (C.rs === 1) { const q = at(e); if (q) C.R.b = q; } return; }
    if (!down) return; if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) down.moved = true;
    if (!C.rs) C.cur = xy(e); else if (C.rs === 1) { const q = at(e); if (q) C.R.b = q; } });
  const end = e => { if (!C.ruler || !down) return; const wasTap = !down.moved; down = null;
    if (e.type === 'pointercancel') return;
    if (!C.rs) { if (!wasTap && e.pointerType !== 'mouse') return; const q = at(e); if (q) { C.R = { a: q, b: q }; C.rs = 1; C.cur = null; } }
    else if (C.rs === 1) { const q = at(e); if (q) C.R.b = q; C.rs = 2; } };
  ov.addEventListener('pointerup', end); ov.addEventListener('pointercancel', end);
}
})();
