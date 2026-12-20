/* Paper trading in a spot-trading-platform layout (the site's own look, not any exchange's brand).
 * Same paper data as the paper page (from 1/12/2026): pair header + chart with the trade's levels,
 * live order book, paper wallet, and Open orders / Positions / History tabs for bot 1 or bot 2. */
(function () {
'use strict';
const { S, $, esc, fp, pc, base, fmtT, fmtD } = HS;
const START = 1000, FEE = 0.2;
let picked = false, root = null, cv = null, rows = null, rowsSym = null, sym = null, bot = 1, tab = 'pos', lastDraw = 0;
try { bot = +(localStorage.getItem('hs_spot_bot') || 1) || 1; } catch (e) {}

const realG = r => (r.real_gain != null ? r.real_gain : r.gain);
const avgOf = r => (r.both ? (r.e1 + r.e2) / 2 : r.e1);
function data() {
  const P0 = HS.PAPER_START;
  const al = []; for (const v of S.replay.values()) for (const r of v.recs) if (r.alert && r.dir === 'Bullish' && r.t >= P0) al.push(r);
  al.sort((a, b) => a.t - b.t);
  const pend = al.filter(r => r.result === 'waiting');
  let open, closed;
  if (bot === 1) {
    open = al.filter(r => r.entered && r.result === 'open').map(r => { const p = S.px[r.sym], g = p != null ? 100 * (p / avgOf(r) - 1) : r.gain; return { r, inv: r.both ? 100 : 50, g, pnl: (r.both ? 100 : 50) * (g - FEE) / 100 }; });
    closed = al.filter(r => r.entered && r.result === 'closed').map(r => ({ r, inv: r.both ? 100 : 50, g: realG(r), pnl: (r.both ? 100 : 50) * (realG(r) - FEE) / 100, x: r.exit_t }));
  } else {
    open = al.filter(r => r.m2 && r.m2.cls === 'open').map(r => ({ r, inv: r.both ? 100 : 50, g: r.m2.net, pnl: r.m2.usd }));
    closed = al.filter(r => r.m2 && r.m2.cls !== 'open').map(r => ({ r, inv: r.both ? 100 : 50, g: r.m2.net, pnl: r.m2.usd, x: r.m2.exit_t, cls: r.m2.cls }));
  }
  closed.sort((a, b) => (b.x || 0) - (a.x || 0));
  const realized = closed.reduce((a, t) => a + t.pnl, 0), unreal = open.reduce((a, t) => a + t.pnl, 0);
  const used = open.reduce((a, t) => a + t.inv, 0);
  const d0 = new Date(Date.now() + 3 * 36e5); const today = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate()) - 3 * 36e5;
  const todayPnl = closed.filter(t => (t.x || 0) >= today).reduce((a, t) => a + t.pnl, 0);
  return { al, pend, open, closed, realized, unreal, used, todayPnl };
}
function pickDefault(D) {
  if (sym && (S.px[sym] != null || D.al.some(r => r.sym === sym))) return;
  sym = (D.open[0] && D.open[0].r.sym) || (D.pend[0] && D.pend[0].sym) || 'BTCUSDT';
}
const usd = v => `<bdi dir="ltr" class="${v >= 0 ? 'up' : 'dn'}">${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}</bdi>`;

function mount(el) {
  root = el; rows = null; rowsSym = null;
  const D = data(); pickDefault(D);
  el.innerHTML = `<div class="spot" dir="ltr">
    <div class="sp-head">
      <button class="sp-pair" id="spPair"><b id="spSym"></b><span>/USDT</span> <i>▾</i></button>
      <div class="sp-seg" id="spBot"><button data-b="1">Bot 1</button><button data-b="2">Bot 2</button></div>
    </div>
    <div class="sp-price"><div><div class="sp-last" id="spLast">—</div><div class="sp-chg" id="spChg"></div></div>
      <div class="sp-stats"><div><span>24h High</span><b id="spHi">—</b></div><div><span>24h Low</span><b id="spLo">—</b></div><div><span>24h Vol (USDT)</span><b id="spVol">—</b></div></div></div>
    <div class="sp-list hide" id="spList"></div>
    <div class="sp-chart"><canvas id="spCv"></canvas></div>
    <div class="sp-mid">
      <div class="sp-book"><div class="sp-bh"><span>Price</span><span>Amount</span></div><div id="spAsks"></div><div class="sp-bmid" id="spMid">—</div><div id="spBids"></div></div>
      <div class="sp-wallet" id="spWallet"></div>
    </div>
    <div class="sp-tabs" id="spTabs"><button data-t="ord">Open Orders</button><button data-t="pos">Positions</button><button data-t="his">History</button></div>
    <div class="sp-rows" id="spRows"></div>
    <div class="sp-note" dir="rtl">📒 تداول ورقي بدون أموال حقيقية — نفس إشارات البوت من <b>${fmtD(HS.PAPER_START)}</b>، رأس مال ثابت $1,000 و$100 لكل إشارة. الأسعار ودفتر الأوامر حيّة من Binance Spot.</div>
  </div>`;
  cv = $('#spCv');
  el.querySelectorAll('#spBot button').forEach(b => b.onclick = () => { bot = +b.dataset.b; try { localStorage.setItem('hs_spot_bot', bot); } catch (e) {} slow(true); });
  el.querySelectorAll('#spTabs button').forEach(b => b.onclick = () => { tab = b.dataset.t; slow(true); });
  $('#spPair').onclick = () => { const l = $('#spList'); l.classList.toggle('hide'); if (!l.classList.contains('hide')) list(); };
  setSym(sym);
}
function list() {
  const D = data(), act = new Set(D.open.map(t => t.r.sym).concat(D.pend.map(r => r.sym)));
  const syms = S.coins.slice().sort((a, b) => (act.has(b) - act.has(a)) || ((S.qv[b] || 0) - (S.qv[a] || 0)));
  $('#spList').innerHTML = syms.map(s => `<button data-s="${s}"><b>${base(s)}</b><span class="mut">/USDT</span>${act.has(s) ? '<i>●</i>' : ''}<em class="${(S.chg[s] || 0) >= 0 ? 'up' : 'dn'}">${pc(S.chg[s])}</em></button>`).join('');
  $('#spList').querySelectorAll('button').forEach(b => b.onclick = () => { $('#spList').classList.add('hide'); picked = true; setSym(b.dataset.s); });
}
function setSym(s) {
  sym = s; rows = null; HS.setFocus(s, null, true); HS.want(HS.focusStreams(s));
  HS.candles(s, 300).then(r => { if (sym === s) { rows = HS.rowsToK(r); rowsSym = s; } });
  slow(true);
}
function focusRec(D) {
  const o = D.open.find(t => t.r.sym === sym); if (o) return o.r;
  const p = D.pend.filter(r => r.sym === sym).pop(); if (p) return p;
  const c = D.closed.find(t => t.r.sym === sym); return c ? c.r : null;
}
function slow(force) {
  if (!root || !$('#spRows')) return;
  const D = data();
  if (!picked && D.open.length && !D.open.some(t => t.r.sym === sym)) { setSym(D.open[D.open.length - 1].r.sym); return; }
  $('#spSym').textContent = base(sym);
  root.querySelectorAll('#spBot button').forEach(b => b.classList.toggle('on', +b.dataset.b === bot));
  root.querySelectorAll('#spTabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
  const p = S.px[sym], c = S.chg[sym];
  $('#spLast').textContent = fp(p, sym); $('#spLast').className = 'sp-last ' + ((c || 0) >= 0 ? 'up' : 'dn');
  $('#spChg').innerHTML = `<span class="${(c || 0) >= 0 ? 'up' : 'dn'}">${pc(c)}</span>`;
  $('#spHi').textContent = fp(S.hi24[sym], sym); $('#spLo').textContent = fp(S.lo24[sym], sym);
  const qv = S.qv[sym]; $('#spVol').textContent = qv == null ? '—' : qv >= 1e6 ? (qv / 1e6).toFixed(2) + 'M' : (qv / 1e3).toFixed(1) + 'K';
  // paper wallet of the chosen bot
  const bal = START + D.realized, avail = bal - D.used;
  $('#spWallet').innerHTML = `<div class="sp-wt">Paper Wallet · Bot ${bot}</div>
    <div class="sp-wr"><span>Balance</span><b>$${bal.toFixed(2)}</b></div>
    <div class="sp-wr"><span>Available</span><b>$${avail.toFixed(2)}</b></div>
    <div class="sp-wr"><span>In positions</span><b>$${D.used.toFixed(0)}</b></div>
    <div class="sp-wr"><span>Unrealized</span><b>${usd(D.unreal)}</b></div>
    <div class="sp-wr"><span>Today (closed)</span><b>${usd(D.todayPnl)}</b></div>
    <div class="sp-wr"><span>Since start</span><b>${usd(D.realized)}</b></div>
    ${(() => { const r = focusRec(D); if (!r) return ''; return `<div class="sp-lv"><div class="sp-wt">${esc(r.name)} · ${r.strength}/8</div>
      ${r.targets.slice(0, 4).reverse().map((t, i) => `<div class="sp-wr"><span class="up">T${4 - i}</span><b>${fp(t, r.sym)}</b></div>`).join('')}
      <div class="sp-wr"><span>Entry 1</span><b>${fp(r.e1, r.sym)}</b></div><div class="sp-wr"><span>Entry 2</span><b>${fp(r.e2, r.sym)}</b></div>
      <div class="sp-wr"><span class="dn">Stop</span><b>${fp(r.sl, r.sym)}</b></div></div>`; })()}`;
  // tabs
  const row = (cells, s) => `<div class="sp-r" data-s="${s}">${cells}</div>`;
  let html = '';
  if (tab === 'ord') {
    html = D.pend.length ? D.pend.slice().reverse().map(r => row(`<div class="sp-c1"><b>${base(r.sym)}/USDT</b><span class="sp-tag buy">Limit / Buy</span><span class="mut">${fmtD(r.t)} ${fmtT(r.t)}</span></div>
      <div class="sp-c2"><span>Price</span><b>${fp(r.e1, r.sym)}</b><span>Amount</span><b>$50 + $50</b><span>Stop</span><b>${fp(r.sl, r.sym)}</b></div>
      <div class="sp-c3 mut">${esc(r.name)} · ${r.strength}/8<br>${S.px[r.sym] ? pc(100 * (S.px[r.sym] / r.e1 - 1)) + ' to entry' : ''}</div>`, r.sym)).join('') : '<div class="sp-empty">No open orders</div>';
  } else if (tab === 'pos') {
    html = D.open.length ? D.open.slice().reverse().map(t => { const r = t.r; return row(`<div class="sp-c1"><b>${base(r.sym)}/USDT</b><span class="sp-tag buy">Long · Spot</span><span class="mut">${fmtD(r.entry_t || r.t)} ${fmtT(r.entry_t || r.t)}</span></div>
      <div class="sp-c2"><span>Entry</span><b>${fp(avgOf(r), r.sym)}</b><span>Mark</span><b>${fp(S.px[r.sym], r.sym)}</b><span>Size</span><b>$${t.inv}</b></div>
      <div class="sp-c3"><span class="${t.pnl >= 0 ? 'up' : 'dn'}"><b>${t.pnl >= 0 ? '+' : '-'}$${Math.abs(t.pnl).toFixed(2)}</b><br>${pc(t.g)}</span></div>`, r.sym); }).join('') : '<div class="sp-empty">No open positions</div>';
  } else {
    html = D.closed.length ? D.closed.slice(0, 120).map(t => { const r = t.r; return row(`<div class="sp-c1"><b>${base(r.sym)}/USDT</b><span class="sp-tag ${t.pnl >= 0 ? 'buy' : 'sell'}">${t.pnl >= 0 ? 'Closed · Profit' : 'Closed · Loss'}</span><span class="mut">${t.x ? fmtD(t.x) + ' ' + fmtT(t.x) : ''}</span></div>
      <div class="sp-c2"><span>Entry</span><b>${fp(avgOf(r), r.sym)}</b><span>Pattern</span><b>${esc(r.name)}</b><span>Size</span><b>$${t.inv}</b></div>
      <div class="sp-c3"><span class="${t.pnl >= 0 ? 'up' : 'dn'}"><b>${t.pnl >= 0 ? '+' : '-'}$${Math.abs(t.pnl).toFixed(2)}</b><br>${pc(t.g)}</span></div>`, r.sym); }).join('') : '<div class="sp-empty">No trades yet</div>';
  }
  $('#spRows').innerHTML = html;
  $('#spRows').querySelectorAll('.sp-r').forEach(e => e.onclick = () => { if (e.dataset.s !== sym) { picked = true; setSym(e.dataset.s); window.scrollTo({ top: 0, behavior: 'smooth' }); } });
}
function book() {
  const b = S.book && S.book.sym === sym ? S.book : null;
  if (!b) return;
  const asks = b.asks.slice(0, 8).reverse(), bids = b.bids.slice(0, 8), mx = Math.max(...asks.concat(bids).map(x => x[1]), 1e-12);
  const am = q => q >= 1e6 ? (q / 1e6).toFixed(2) + 'M' : q >= 1e3 ? (q / 1e3).toFixed(2) + 'K' : q.toFixed(q < 10 ? 3 : 1);
  const line = (x, cls) => `<div class="sp-bl ${cls}"><i style="width:${(100 * x[1] / mx).toFixed(0)}%"></i><span>${fp(x[0], sym)}</span><span>${am(x[1])}</span></div>`;
  $('#spAsks').innerHTML = asks.map(x => line(x, 'dn')).join(''); $('#spBids').innerHTML = bids.map(x => line(x, 'up')).join('');
  const c = S.chg[sym] || 0; $('#spMid').innerHTML = `<b class="${c >= 0 ? 'up' : 'dn'}">${fp(S.px[sym], sym)}</b>`;
}
function frame(t) {
  if (!root || !cv || t - lastDraw < 150) return; lastDraw = t;
  book();
  const D = data(), r = focusRec(D), k = S.kline[sym];
  HS.drawChart(cv, { sym, minBars: 80, candles: rowsSym === sym && rows ? rows : [], live: k ? { t: k.t, o: k.o, h: k.h, l: k.l, c: k.c } : null,
    levels: r ? { e1: r.e1, e2: r.e2, sl: r.sl, targets: r.targets, pts: [] } : null, best: r ? r.best_tp || 0 : 0, price: k ? k.c : S.px[sym] });
}
HS.views.spot = { mount, unmount: () => { root = null; cv = null; }, slow: () => slow(false), frame, onData: t => { if (t === 'replayDone') slow(true); } };
})();
