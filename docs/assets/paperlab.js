/* Paper trading + learning lab.
 * Both run on the bot's exact past decisions: the V50 engine is replayed hour by hour on real Binance
 * candles (verified identical to a true sliding-window scan), and each signal's outcome is read from the
 * indicator's own trade lifecycle. History accumulates on this device (IndexedDB) visit after visit. */
(function () {
'use strict';
const { S, $, esc, fp, pc, base, fmtT, fmtD, big } = HS;
const START = 1000, ALLOC = 100, FEE = 0.2;           // $1,000 account, $100 per signal (50% at E1, 50% at E2), 0.1% per side
const KEY = 'hsi.reviews.v1';

function allReplay() { const a = []; for (const v of S.replay.values()) for (const r of v.recs) if (r.dir === 'Bullish') a.push(r); return a.sort((x, y) => x.t - y.t); }
function windowInfo() {
  let from = Infinity, to = 0, bars = 0;
  for (const v of S.replay.values()) { from = Math.min(from, v.from); to = Math.max(to, v.to); bars = Math.max(bars, v.bars); }
  return { from, to, bars, coins: S.replay.size };
}
const realG = r => (r.real_gain != null ? r.real_gain : r.gain);   // actual exit price, not the best target touched
function liveGain(r) { const p = S.px[r.sym]; if (p == null) return r.gain; const b = r.both ? (r.e1 + r.e2) / 2 : r.e1; return 100 * (p - b) / b; }
const hrs = (a, b) => (b - a) / 3.6e6;
function median(a) { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }
function kpi(l, v, s) { return `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s || ''}</div></div>`; }
function progress() {
  const ph = S.phase, p = S.prog;
  if (ph === 'replay') return `جارٍ إعادة تشغيل البوت ساعة بساعة… <span class="num">${p.done}/${p.total}</span>`;
  if (ph === 'fetch' || ph === 'scan' || ph === 'deepen') return `جارٍ تحميل الشموع وفحص السوق… <span class="num">${p.done}/${p.total}</span>`;
  return '';
}

/* ======================= PAPER TRADING ======================= */
let proot = null, cvEq = null;
const P0 = () => HS.PAPER_START || Date.parse('2026-12-01T00:00:00+03:00');
function book(list) {                                   // list: backtest records; default = paper trading since 1/12/2026
  const al = (list || allReplay().filter(r => r.t >= P0())).filter(r => r.alert);
  const trades = al.filter(r => r.entered).map(r => {
    const inv = r.both ? ALLOC : ALLOC / 2, g = r.result === 'open' ? liveGain(r) : realG(r), net = g - FEE;
    return Object.assign({}, r, { inv, g, net, pnl: inv * net / 100 });
  });
  const closed = trades.filter(t => t.result === 'closed').sort((a, b) => a.exit_t - b.exit_t), open = trades.filter(t => t.result === 'open');
  const waiting = al.filter(r => r.result === 'waiting'), cancelled = al.filter(r => r.result === 'cancelled');
  const realized = closed.reduce((a, t) => a + t.pnl, 0), unreal = open.reduce((a, t) => a + t.pnl, 0);
  const res = trades.filter(t => t.win != null), wins = res.filter(t => t.win).length;
  const curve = [[al.length ? al[0].t : Date.now(), START]]; let bal = START;
  for (const t of closed) { bal += t.pnl; curve.push([t.exit_t, bal]); }
  curve.push([Date.now(), bal + unreal]);
  let peak = -Infinity, mdd = 0; for (const [, v] of curve) { peak = Math.max(peak, v); mdd = Math.max(mdd, (peak - v) / peak); }
  return { al, trades, closed, open, waiting, cancelled, realized, unreal, wins, resolved: res.length, curve, mdd, balance: START + realized, equity: START + realized + unreal };
}
function paperMount(el) {
  proot = el;
  HS.want(['btcusdt@miniTicker']);
  el.innerHTML = `<div class="wide">
    <div class="simple" style="max-width:none"><div class="card"><h1>📒 التداول الورقي</h1>
      <div class="lead">محفظة تجريبية تنفّذ <b>كل إشارة كان البوت سيرسلها</b> بالضبط، على شموع Binance الحقيقية — بدون أموال حقيقية. أُعيد تشغيل البوت ساعة بساعة (مطابق 100% للفحص الحي في اختباراتنا)، ونتيجة كل صفقة تأتي من منطق المؤشر نفسه: الدخول، وقف الخسارة على إغلاق الشمعة، الأهداف، وتحريك الوقف.</div>
      <div class="note" style="margin-top:10px">القواعد: رصيد <b class="num">$1,000</b> · <b class="num">$100</b> لكل إشارة (نصفها عند E1 ونصفها عند E2) · عمولة <b class="num">0.1%</b> لكل جهة · بدون رافعة · الصفقات المفتوحة تُقيَّم بالسعر الحي · الربح محسوب على <b>سعر الخروج الفعلي</b> (الستوب المتحرك)، وليس على أعلى هدف لمسه السعر.</div>
      <div class="eyebrow" style="margin:12px 0 0"><span class="dot"></span><span id="ppLine"></span></div></div></div>
    <div class="eyebrow" style="margin:4px 0 8px">💳 بطاقات الأرباح المعزولة (البوتات الشغّالة)</div>
    <div id="pcards" class="pcards"></div>
    <div class="simple" style="max-width:none"><div class="card bt-card"><h1>🔬 باك تست — اختبار فترة سابقة</h1>
      <div class="note">التداول الورقي فوق يبدأ ثابتاً من <b>${fmtD(P0())}</b> ولا يتغيّر. لرؤية أي فترة أخرى اختر التاريخ هنا — يُحسب على هذا الجهاز فقط عند الضغط، ولا يغيّر شيئاً فوق.</div>
      <div class="bt-row"><label>باك تست من <input type="date" id="btFrom"></label><label>إلى <input type="date" id="btTo"></label></div>
      <div class="bt-row">${[7, 30, 60, 90].map(d => `<button class="btn" data-btd="${d}">منذ ${d} يوم</button>`).join('')}</div>
      <button class="btn" id="btSetBtn" style="margin-top:10px">⚙️ إعدادات الباك تست (جرّب أي إعدادات)</button>
      <div id="btSet" class="bt-set hide">
        <div class="note">هذه الإعدادات للتجربة هنا فقط — لا تغيّر القناة. غيّرها بعد ما يخلص الباك تست وتتحدّث النتيجة فوراً. الفريم هو المختار فوق (${esc(HS.TF)}).</div>
        <div class="bt-row"><label>أقل قوة <select id="btStr">${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(x => `<option value="${x}"${x === (+HS.BOT.min_strength || 0) ? ' selected' : ''}>${x} / 8</option>`).join('')}</select></label>
          <label>أقل عائد/مخاطرة <select id="btRR">${[['0', 'أي نسبة'], ['1', '1:1'], ['1.5', '1.5:1'], ['2', '2:1'], ['2.5', '2.5:1'], ['3', '3:1']].map(([v, n]) => `<option value="${v}"${v === String(HS.rrNum() || 0) ? ' selected' : ''}>${n}</option>`).join('')}</select></label></div>
        <div class="bt-row"><label>الستوب من <input type="number" id="btSl1" step="0.1" min="0" value="${HS.BOT.min_stop_loss}">%</label><label>إلى <input type="number" id="btSl2" step="0.1" min="0" value="${HS.BOT.max_stop_loss}">%</label></div>
        <div class="bt-row"><label>رأس المال $ <input type="number" id="btCap" step="100" min="100" value="1000"></label></div>
        <div class="bt-row"><label>حجم الصفقة <select id="btMode"><option value="fixed">مبلغ ثابت لكل إشارة</option><option value="risk">مخاطرة ثابتة من رأس المال (طريقة صهيب)</option></select></label></div>
        <div class="bt-row" id="btFixedRow"><label>المبلغ لكل إشارة $ <input type="number" id="btAmt" step="10" min="10" value="100"></label><span class="mut" style="font-size:12px">نصفه عند الدخول 1 ونصفه عند الدخول 2</span></div>
        <div class="bt-row hide" id="btRiskRow"><label>المخاطرة لكل صفقة % <input type="number" id="btRisk" step="0.1" min="0.1" value="0.5"></label><span class="mut" style="font-size:12px">حجم الصفقة = رأس المال × المخاطرة ÷ نسبة الستوب (بحد أقصى رأس المال)</span></div>
        <div class="sl" style="margin:10px 0 6px">النماذج</div>
        <div class="pats">${HS.NAMES_ALL.map(n => `<label class="chip"><input type="checkbox" data-btp="${esc(n)}"${(HS.BOT.visible || HS.NAMES_ALL).includes(n) ? ' checked' : ''}><span>${esc(n)}</span></label>`).join('')}</div>
      </div>
      <button class="app primary" id="btRun" style="width:100%;justify-content:center;margin-top:10px">▶️ شغّل الباك تست وانظر كم أصبحت المحفظة</button>
      <div id="btOut" class="bt-out"></div></div></div>
    <div class="kgrid" id="ppK"></div>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">01</span><span class="t">EQUITY CURVE</span><span class="ar">منحنى الرصيد</span><span class="r"><span class="chip live">REAL CANDLES</span></span></div><canvas id="cvEq" style="height:240px;padding:0 10px 10px"></canvas></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">02</span><span class="t">OPEN POSITIONS</span><span class="ar">صفقات مفتوحة — تقييم حي</span></div><div class="scroll" id="ppOpen"></div></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">03</span><span class="t">PENDING ORDERS</span><span class="ar">أوامر بانتظار الدخول</span></div><div class="scroll" id="ppWait"></div></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">04</span><span class="t">CLOSED TRADES</span><span class="ar">صفقات مغلقة</span></div><div class="scroll" id="ppClosed"></div></section>
    <div class="simple" style="max-width:none"><div class="card"><h1>🤖 البوت الورقي 2 — إدارة صهيب</h1>
      <div class="lead">نفس الإشارات، بإدارة مختلفة: بيع <b>50%</b> عند الهدف 1، و<b>25%</b> عند الهدف 3، و<b>25%</b> عند الهدف 5. الستوب الأصلي <b>بإغلاق شمعة</b> تحته؛ الستوب المتحرك <b>باللمس</b> (الهدف 1 و2 ← الدخول 1، الهدف 3 ← الهدف 1، الهدف 4 ← الهدف 2...). عند تفعيل الدخولين: الوصول للدخول 1 (Entry 1 Target) يرفع الستوب للدخول 2، والعودة له = ⚪ متعادلة. نفس الحساب: $1,000 و$100 لكل إشارة وعمولة 0.1%. (القناة صارت ترسل حركة السعر فقط بدون إدارة مال — هذا البوت ورقي على الموقع فقط.)</div></div></div>
    <div class="kgrid" id="pp2K"></div>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">05</span><span class="t">BOT 2 · TRADES</span><span class="ar">صفقات البوت 2</span></div><div class="scroll" id="pp2T"></div></section>
    <div id="lrnBox"></div>
  </div>`;
  cvEq = $('#cvEq');
  if (HS.renderLearn) HS.renderLearn($('#lrnBox'));
  const iso = ms => new Date(ms + 3 * 36e5).toISOString().slice(0, 10);
  $('#btTo').value = iso(Date.now()); $('#btFrom').value = iso(Date.now() - 30 * 864e5);
  el.querySelectorAll('[data-btd]').forEach(b => b.onclick = () => { $('#btFrom').value = iso(Date.now() - b.dataset.btd * 864e5); $('#btTo').value = iso(Date.now()); });
  $('#btRun').onclick = () => {
    const from = Date.parse($('#btFrom').value + 'T00:00:00+03:00'), to = Date.parse($('#btTo').value + 'T23:59:59+03:00');
    if (!(from < to)) { $('#btOut').innerHTML = '<div class="note">اختر تاريخ بداية قبل تاريخ النهاية.</div>'; return; }
    HS.runBacktest(from, Math.min(to, Date.now())); btRender();
  };
  $('#btSetBtn').onclick = () => $('#btSet').classList.toggle('hide');
  $('#btMode').onchange = () => { const r = $('#btMode').value === 'risk'; $('#btRiskRow').classList.toggle('hide', !r); $('#btFixedRow').classList.toggle('hide', r); btRender(); };
  $('#btSet').querySelectorAll('input,select').forEach(x => { if (x.id !== 'btMode') x.addEventListener(x.type === 'checkbox' || x.tagName === 'SELECT' ? 'change' : 'input', btRender); });
  HS.onBt = btRender; btRender();
  paperSlow(true);
}
let btShown = null;
function btRender() {
  const el = $('#btOut'); if (!el) return; const bt = S.bt;
  if (!bt || (!bt.running && !bt.done)) { el.innerHTML = ''; return; }
  if (bt.running) {
    const p = bt.prog;
    el.innerHTML = `<div class="note">⏳ ${p && p.stage === 'load' ? 'جارٍ تحميل نتائج الباك تست الجاهزة…' : p ? (p.stage === 'fetch' ? `جلب الشموع القديمة… <span class="num">${p.done}/${p.total}</span>` : `تشغيل البوت على الفترة… <span class="num">${p.done}/${p.total}</span>`) : 'جارٍ البدء…'}</div>`;
    return;
  }
  if (bt.done.err) { el.innerHTML = `<div class="note">تعذّر الباك تست: ${esc(bt.done.err)}</div>`; return; }
  const jump = bt.done !== btShown; btShown = bt.done;
  const val = (id, d) => { const e = $('#' + id); const v = e ? parseFloat(e.value) : NaN; return Number.isFinite(v) ? v : d; };
  const minS = val('btStr', 0), minRR = val('btRR', 0), sl1 = val('btSl1', 0), sl2 = val('btSl2', 100), cap = Math.max(1, val('btCap', 1000));
  const mode = ($('#btMode') || {}).value || 'fixed', amt = Math.max(1, val('btAmt', 100)), riskPct = Math.max(0.01, val('btRisk', 0.5));
  const pats = new Set([...document.querySelectorAll('[data-btp]')].filter(x => x.checked).map(x => x.dataset.btp));
  const recs = []; for (const v of bt.recs.values()) for (const r of v.recs)
    if (r.dir === 'Bullish' && r.strength >= minS && (r.rrr == null || r.rrr >= minRR - 1e-9) && r.sl_pct >= sl1 - 1e-9 && r.sl_pct <= sl2 + 1e-9 && (!pats.size || pats.has(r.name))) recs.push(r);
  recs.sort((a, b) => a.t - b.t);
  // size of the whole position (both entries) for each signal; bot 1 / bot 2 results are per $100 → scaled
  const size = r => mode === 'risk' ? Math.min(cap, cap * riskPct / Math.max(0.05, r.sl_pct)) : amt;
  const days = Math.max(1, (bt.to - bt.from) / 864e5);
  let n = 0, ent = 0, canc = 0, r1 = 0, u1 = 0, c1 = 0, w1 = 0, l1 = 0, r2 = 0, u2 = 0, wn2 = 0, ls2 = 0, ev2 = 0, maxSz = 0, minSz = Infinity;
  for (const r of recs) {
    n++; if (r.result === 'cancelled') canc++;
    if (!r.entered) continue; ent++;
    const k = size(r) / 100; maxSz = Math.max(maxSz, size(r)); minSz = Math.min(minSz, size(r));
    const inv = r.both ? 100 : 50;
    if (r.result === 'closed') { const p = k * inv * (realG(r) - FEE) / 100; r1 += p; c1++; if (p >= 0) w1++; else l1++; }
    else if (r.result === 'open') u1 += k * inv * (liveGain(r) - FEE) / 100;
    if (r.m2) { if (r.m2.cls === 'open') u2 += k * r.m2.usd; else { r2 += k * r.m2.usd; if (r.m2.cls === 'win') wn2++; else if (r.m2.cls === 'loss') ls2++; else ev2++; } }
  }
  const $u = v => `<bdi dir="ltr" class="${v >= 0 ? 'up' : 'dn'}">${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}</bdi>`;
  const wal = v => `<bdi dir="ltr">$${(cap + v).toFixed(2)}</bdi>`;
  const how = mode === 'risk' ? `مخاطرة ${riskPct}% لكل صفقة (حجم ${ent ? '$' + minSz.toFixed(0) + '–$' + maxSz.toFixed(0) : '—'})` : `$${amt} لكل إشارة`;
  el.innerHTML = `<div class="eyebrow" style="margin:12px 0 6px">نتيجة الباك تست: من <span class="num">${fmtD(bt.from)}</span> إلى <span class="num">${fmtD(bt.to)}</span> (<span class="num">${days.toFixed(0)}</span> يوم) · ${esc(HS.TF)} · قوة ${minS}+ · RRR ${minRR || 'أي'} · ستوب ${sl1}–${sl2}% · رأس مال $${cap} · ${how}</div>
    <div class="kgrid">${kpi('الإشارات', n, `${ent} دخلت · ${canc} ألغيت`)}
    ${kpi('البوت 1 — المحفظة أصبحت', wal(r1), `${$u(r1)} مغلق · مفتوح ${$u(u1)}`)}
    ${kpi('البوت 1 — بالشهر', $u(r1 / days * 30), `${c1} صفقة · ${w1} رابحة · ${l1} خاسرة`)}
    ${kpi('البوت 2 — المحفظة أصبحت', wal(r2), `${$u(r2)} مغلق · مفتوح ${$u(u2)}`)}
    ${kpi('البوت 2 — بالشهر', $u(r2 / days * 30), `🟢${wn2} 🔴${ls2} ⚪${ev2}`)}</div>
    <div class="note">البوت 1 = إدارة محمد (الصفقة كاملة مع ستوب متحرك) · البوت 2 = إدارة صهيب (بيع 50% عند الهدف 1، 25% عند 3، 25% عند 5). رأس المال ثابت والأرباح غير مركّبة؛ لا يوجد حد لعدد الصفقات المفتوحة معاً. الباك تست للبوتين 1 و2 فقط.</div>`;
  if (jump) {                                    // finished → take the user straight to the result cards
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.remove('bt-flash'); void el.offsetWidth; el.classList.add('bt-flash');
  }
}
function tbl(head, rows) { return `<table class="tbl"><thead><tr>${head.map(h => `<th class="${h[1] || ''}">${h[0]}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}" class="mut" style="padding:16px">—</td></tr>`}</tbody></table>`; }
let lastPaper = 0;
function paperSlow(force) {
  if (!proot || !$('#ppK')) return;
  if (!force && Date.now() - lastPaper < 2000) return; lastPaper = Date.now();
  const w = windowInfo(), B = book();
  $('#ppLine').innerHTML = S.replay.size ? `التداول الورقي بدأ <span class="num">${fmtD(P0())}</span> ← حتى <span class="num">${fmtD(w.to)} ${fmtT(w.to)}</span> · <span class="num">${w.coins}</span> عملة${S.paperAt ? ` · محدّث تلقائياً كل ساعة (آخر تحديث قبل <span class="num">${Math.round((Date.now() - S.paperAt) / 6e4)}</span> دقيقة)` : ''}` : (progress() || 'جارٍ التحميل…');
  const net = B.equity - START, wr = B.resolved ? 100 * B.wins / B.resolved : null;
  const avg = B.closed.length ? B.closed.reduce((a, t) => a + t.net, 0) / B.closed.length : null;
  $('#ppK').innerHTML = kpi('BALANCE', `$${B.balance.toFixed(2)}`, 'realized') + kpi('EQUITY', `$${B.equity.toFixed(2)}`, 'with open positions (live)') +
    kpi('NET P&L', `<span class="${net >= 0 ? 'up' : 'dn'}">${net >= 0 ? '+' : ''}$${net.toFixed(2)}</span>`, pc(100 * net / START)) +
    kpi('TP1 HIT RATE', wr != null ? wr.toFixed(0) + '%' : '—', `${B.wins}/${B.resolved} resolved`) +
    kpi('SIGNALS', B.al.length, `${B.trades.length} filled · ${B.cancelled.length} cancelled`) + kpi('CLOSED / OPEN', `${B.closed.length} / ${B.open.length}`, `${B.waiting.length} pending`) +
    kpi('AVG CLOSED TRADE', avg != null ? `<span class="${avg >= 0 ? 'up' : 'dn'}">${pc(avg)}</span>` : '—', 'after fees') + kpi('MAX DRAWDOWN', (100 * B.mdd).toFixed(2) + '%', 'peak to trough');
  const sym = r => `<b class="mono coin" data-coin="${r.sym}">${base(r.sym)}</b>`;
  $('#ppOpen').innerHTML = tbl([['coin'], ['pattern'], ['signal'], ['entry'], ['filled', 'r'], ['live', 'r'], ['P&L', 'r'], ['status']],
    B.open.map(t => `<tr><td>${sym(t)}</td><td>${esc(t.name)} · ${t.strength}/8</td><td class="mono">${fmtD(t.t)} ${fmtT(t.t)}</td><td class="mono">${fmtD(t.entry_t)} ${fmtT(t.entry_t)}</td><td class="r mono">$${t.inv}</td><td class="r mono">${fp(S.px[t.sym], t.sym)}</td><td class="r mono ${t.net >= 0 ? 'up' : 'dn'}">${pc(t.net)}</td><td class="mut">${esc(t.status)}</td></tr>`));
  $('#ppWait').innerHTML = tbl([['coin'], ['pattern'], ['signal'], ['E1', 'r'], ['E2', 'r'], ['SL', 'r'], ['distance', 'r']],
    B.waiting.map(r => { const p = S.px[r.sym], d = p ? 100 * (p / r.e1 - 1) : null; return `<tr><td>${sym(r)}</td><td>${esc(r.name)} · ${r.strength}/8</td><td class="mono">${fmtD(r.t)} ${fmtT(r.t)}</td><td class="r mono">${fp(r.e1, r.sym)}</td><td class="r mono">${fp(r.e2, r.sym)}</td><td class="r mono">${fp(r.sl, r.sym)}</td><td class="r mono ${d != null && d <= 1 ? 'gold' : ''}">${pc(d)}</td></tr>`; }));
  $('#ppClosed').innerHTML = tbl([['coin'], ['pattern'], ['signal'], ['closed'], ['result'], ['net', 'r'], ['P&L', 'r']],
    B.closed.slice().reverse().map(t => `<tr><td>${sym(t)}</td><td>${esc(t.name)} · ${t.strength}/8</td><td class="mono">${fmtD(t.t)} ${fmtT(t.t)}</td><td class="mono">${fmtD(t.exit_t)} ${fmtT(t.exit_t)}</td><td class="mut">${esc(t.status)}</td><td class="r mono ${t.net >= 0 ? 'up' : 'dn'}">${pc(t.net)}</td><td class="r mono ${t.pnl >= 0 ? 'up' : 'dn'}">${t.pnl >= 0 ? '+' : ''}$${t.pnl.toFixed(2)}</td></tr>`));
  drawEq(B.curve);
  renderCards(B, w);
  const t2 = B.al.filter(r => r.m2), c2 = t2.filter(r => r.m2.cls !== 'open');
  const n = k => c2.filter(r => r.m2.cls === k).length, usd2 = c2.reduce((a, r) => a + r.m2.usd, 0), un2 = t2.filter(r => r.m2.cls === 'open').reduce((a, r) => a + r.m2.usd, 0);
  const avg2 = c2.length ? c2.reduce((a, r) => a + r.m2.net, 0) / c2.length : null;
  $('#pp2K').innerHTML = kpi('BALANCE', `$${(START + usd2).toFixed(2)}`, 'realized') + kpi('NET P&L', `<span class="${usd2 >= 0 ? 'up' : 'dn'}">${usd2 >= 0 ? '+' : ''}$${usd2.toFixed(2)}</span>`, `open: ${un2 >= 0 ? '+' : ''}$${un2.toFixed(2)}`) +
    kpi('🟢 / 🔴 / ⚪', `${n('win')} / ${n('loss')} / ${n('even')}`, `${c2.length} closed · ${t2.length - c2.length} open`) +
    kpi('AVG CLOSED TRADE', avg2 != null ? `<span class="${avg2 >= 0 ? 'up' : 'dn'}">${pc(avg2)}</span>` : '—', 'after fees');
  const ic = { win: '🟢', loss: '🔴', even: '⚪', open: '⏳' };
  $('#pp2T').innerHTML = tbl([['coin'], ['pattern'], ['signal'], ['result'], ['best TP', 'r'], ['net', 'r'], ['P&L', 'r']],
    t2.slice().reverse().map(r => `<tr><td>${sym(r)}</td><td>${esc(r.name)} · ${r.strength}/8</td><td class="mono">${fmtD(r.t)} ${fmtT(r.t)}</td><td>${ic[r.m2.cls]}${r.m2.exit_t ? ` <span class="mono mut">${fmtD(r.m2.exit_t)} ${fmtT(r.m2.exit_t)}</span>` : ''}</td><td class="r mono">${r.m2.best}</td><td class="r mono ${r.m2.net >= 0 ? 'up' : 'dn'}">${pc(r.m2.net)}</td><td class="r mono ${r.m2.usd >= 0 ? 'up' : 'dn'}">${r.m2.usd >= 0 ? '+' : ''}$${r.m2.usd.toFixed(2)}</td></tr>`));
}
/* ---------- isolated-profit cards (Mohammad's method) ----------
 * Fixed $1,000. Every closed trade's P&L goes to a separate profit wallet; losses are paid from that wallet so the
 * trading capital goes back to $1,000; whatever is left in the wallet is withdrawn automatically at the end of each
 * week (Friday 24:00 Jordan time). Open trades are never force-closed. A manual withdrawal can also be recorded
 * here (paper only — saved on this device). */
const WK = 7 * 864e5, JO = 3 * 36e5;
function weekEnd(ms) { const d = new Date(ms + JO), dow = d.getUTCDay(), base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - JO; return base + ((6 - dow + 7) % 7 || 7) * 864e5; } // next Saturday 00:00 Jordan
function dayStart(ms) { const d = new Date(ms + JO); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - JO; }
function manualWd(id) { try { return JSON.parse(localStorage.getItem('hs_wd_' + id) || '[]'); } catch (e) { return []; } }
function isoCard(id, title, sub, list, since, mm) {
  const now = Date.now(), closed = list.filter(t => !t.open && t.x).sort((a, b) => a.x - b.x), open = list.filter(t => t.open);
  const ev = closed.map(t => ({ t: t.x, k: 'tr', v: t.usd })).concat(manualWd(id).map(w => ({ t: w.t, k: 'man', v: w.usd })));
  if (closed.length) for (let w = weekEnd(closed[0].x); w <= now; w += WK) ev.push({ t: w, k: 'wk' });
  ev.sort((a, b) => a.t - b.t || (a.k === 'tr' ? -1 : 1));
  let wallet = 0, withdrawn = 0, lastWd = null, minWallet = 0; const wds = [];
  for (const e of ev) {
    if (e.k === 'tr') { wallet += e.v; minWallet = Math.min(minWallet, wallet); }
    else if (wallet > 0) { const v = e.k === 'man' ? Math.min(wallet, e.v) : wallet; wallet -= v; withdrawn += v; lastWd = { t: e.t, v, k: e.k }; wds.push(lastWd); }
  }
  const realized = closed.reduce((a, t) => a + t.usd, 0), unreal = open.reduce((a, t) => a + t.usd, 0);
  const today = closed.filter(t => t.x >= dayStart(now)).reduce((a, t) => a + t.usd, 0);
  const as = list.map(t => t.a).filter(Number.isFinite), first = as.length ? Math.min(...as) : null;
  if (!Number.isFinite(since)) since = null;
  const days = ms => Math.max(.1, (now - ms) / 864e5), $u = v => `<bdi dir="ltr">${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}</bdi>`, p = v => `<bdi dir="ltr">${v >= 0 ? '+' : ''}${(v / 10).toFixed(2)}%</bdi>`;
  const avgSince = since ? realized / days(since) : null, avgFirst = first ? realized / days(first) : null;
  return `<div class="pcard" data-id="${id}">
    <div class="pc-t">💳 بطاقة الأرباح المعزولة — ${title}</div><div class="pc-s">${sub}</div>
    ${mm ? `<div class="pc-mm"><div class="pc-mm-t">💼 الإدارة المالية</div>
      <div class="pc-mm-k">🔁 الربح لا يتراكم — رأس المال يبقى دائماً <b><bdi dir="ltr">$1,000</bdi></b></div>
      <div>✅ صفقة رابحة ← ربحها يذهب إلى <b>محفظة الأرباح</b></div>
      <div>❌ صفقة خاسرة ← تُدفع خسارتها من <b>محفظة الأرباح</b> فيرجع رأس المال <b><bdi dir="ltr">$1,000</bdi></b></div>
      <div>📤 ما يتبقى في محفظة الأرباح يُسحب كل جمعة</div>
      <div class="pc-mm-k" style="margin-top:6px">📏 حجم الصفقة:</div>${mm.map(x => `<div>• ${x}</div>`).join('')}</div>` : ''}
    <div class="pc-big"><bdi dir="ltr">${realized < 0 ? '-' : ''}$${Math.abs(realized).toFixed(2)}</bdi></div><div class="pc-pct">${p(realized)} من رأس المال</div>
    <div class="pc-l">ربح اليوم (صفقات مغلقة): <b>${$u(today)}</b> (${p(today)}) | ⏳ مفتوح الآن: <b>${$u(unreal)}</b></div>
    ${since ? `<div class="pc-l">⏱️ شغّال منذ ${fmtD(since)} (${days(since).toFixed(1)} يوم) — متوسط الربح: <b>${$u(avgSince)}</b> في اليوم (${p(avgSince)})</div>` : ''}
    ${first ? `<div class="pc-l">🎯 أول صفقة فعلية: ${fmtD(first)} (${days(first).toFixed(1)} يوم) — المتوسط منذها: <b>${$u(avgFirst)}</b> في اليوم (${p(avgFirst)})</div>` : '<div class="pc-l">🎯 لا صفقات فعلية بعد.</div>'}
    <div class="pc-l">🛡️ أدنى نقطة للمحفظة المعزولة: <b>${$u(minWallet)}</b>${wallet < 0 ? ` · ⚠️ عجز ${$u(wallet)} يُعوَّض من الأرباح القادمة قبل أي سحب` : ''}</div>
    <div class="pc-f">الربح المغلق ${p(realized)} (${$u(realized)}) على رأس مال ثابت $1,000 بدون تراكب. السحب التلقائي: كل جمعة 24:00 بتوقيت الأردن، يُسحب كل ما في المحفظة المعزولة إذا كان موجباً.</div>
    <div class="pc-w">📤 ${wds.length ? `تم سحب <b><bdi dir="ltr">$${withdrawn.toFixed(2)}</bdi></b> على <b>${wds.length}</b> ${wds.length === 1 ? 'دفعة' : 'دفعات'} خلال <b>${days(wds[0].t).toFixed(0)}</b> يوم (من ${fmtD(wds[0].t)}) · آخر سحب قبل <b>${days(lastWd.t).toFixed(0)}</b> يوم
      <details style="margin-top:6px"><summary>سجل السحوبات</summary>${wds.slice().reverse().map(x => `<div class="num">${fmtD(x.t)} · <bdi dir="ltr">$${x.v.toFixed(2)}</bdi> · ${x.k === 'man' ? 'يدوي' : 'أسبوعي'}</div>`).join('')}</details>` : 'لم يتم أي سحب بعد.'}</div>
    <button class="pc-b" data-wd="${id}" data-v="${wallet.toFixed(2)}"${wallet > 0 ? '' : ' disabled'}>💸 سحب المعزول (<bdi dir="ltr">$${Math.max(0, wallet).toFixed(2)}</bdi>)</button>
  </div>`;
}
function renderCards(B, w) {
  const el = $('#pcards'); if (!el) return;
  const b1 = B.closed.map(t => ({ a: t.entry_t || t.t, x: t.exit_t, usd: t.pnl })).concat(B.open.map(t => ({ a: t.entry_t || t.t, usd: t.pnl, open: true })));
  const b2 = B.al.filter(r => r.m2).map(r => ({ a: r.entry_t || r.t, x: r.m2.cls === 'open' ? null : r.m2.exit_t, usd: r.m2.usd, open: r.m2.cls === 'open' }));
  const MM12 = [
    'كل إشارة <b>$100</b>: <b>$50</b> عند الدخول 1 و<b>$50</b> عند الدخول 2 (إشارة بدخول واحد = <b>$50</b> فقط)',
    'بدون رافعة · عمولة <b>0.1%</b> دخول و<b>0.1%</b> خروج · بدون حد لعدد الصفقات المفتوحة',
    'الستوب الأصلي بإغلاق شمعة تحته · أقصى خسارة للصفقة = نسبة الستوب من المبلغ المدخول (ستوب 1–4% ≈ <b>$1–$4</b>)'];
  let html = isoCard('b1', 'البوت 1 (إدارة محمد)', 'كل إشارة $100 (نصفها E1 ونصفها E2) · الصفقة كاملة مفتوحة مع ستوب متحرك', b1, P0(),
      MM12.concat(['الخروج: الصفقة كاملة تبقى مفتوحة، والستوب يتحرك مع الأهداف (الهدف 1 و2 ← الدخول 1، الهدف 3 ← الهدف 1 …) حتى يُضرب'])) +
    isoCard('b2', 'البوت 2 (إدارة صهيب)', 'بيع 50% عند الهدف 1 · 25% عند الهدف 3 · 25% عند الهدف 5', b2, P0(),
      MM12.concat(['الخروج: بيع <b>50%</b> عند الهدف 1، <b>25%</b> عند الهدف 3، <b>25%</b> عند الهدف 5 · الستوب المتحرك باللمس']));
  const L = S.learn;
  if (L && L.ok && L.trades) html += isoCard('b3', 'البوت 3 (المتعلّم — على شموع الساعة)', 'مخاطرة 1% بالصفقة · 5 مقاعد · قرار المجلس', (L.ledger || L.trades).filter(t => t.t >= P0()).map(t => ({ a: t.t, x: t.open ? null : t.x, usd: t.usd, open: t.open })), P0(),
    [
     'حجم الصفقة بالمخاطرة: يخسر <b>1%</b> (<b>$10</b>) إذا ضُرب الستوب، وحجم الصفقة يُحسب من مسافة الستوب',
     'قاعدة لسا بيتعلمها (أقل من 30 صفقة): <b>0.25%</b> (<b>$2.5</b>) فقط · قاعدة مثبتة بقوة: حتى <b>2%</b> (<b>$20</b>)',
     'إذا نزلت المحفظة أكثر من <b>5%</b> عن أعلى نقطة: المخاطرة تنقص للنص',
     'أقصى <b>5</b> صفقات مفتوحة · مجموع المخاطرة المفتوحة ≤ <b>5%</b> ($50) · الصفقة الواحدة ≤ <b>30%</b> من رأس المال ($300)',
     'عمولة <b>0.1%</b> + انزلاق <b>0.05%</b> لكل جهة · بدون رافعة']);
  el.innerHTML = html;
  el.querySelectorAll('[data-wd]').forEach(b => b.onclick = () => {
    const v = +b.dataset.v; if (!(v > 0)) return;
    if (!confirm(`تسجيل سحب ورقي بقيمة $${v.toFixed(2)}؟ (للتجربة فقط — لا يوجد مال حقيقي)`)) return;
    const k = 'hs_wd_' + b.dataset.wd, l = manualWd(b.dataset.wd); l.push({ t: Date.now(), usd: v });
    try { localStorage.setItem(k, JSON.stringify(l)); } catch (e) {}
    paperSlow(true);
  });
}
function drawEq(curve) {
  if (!cvEq) return;
  const dpr = Math.min(2, devicePixelRatio || 1), W = cvEq.clientWidth - 20, H = cvEq.clientHeight - 10;
  if (W <= 0) return;
  cvEq.width = Math.round((W + 20) * dpr); cvEq.height = Math.round((H + 10) * dpr);
  const g = cvEq.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W + 20, H + 10);
  if (curve.length < 2) return;
  const t0 = curve[0][0], t1 = Math.max(curve[curve.length - 1][0], t0 + 1);
  let lo = Math.min(...curve.map(c => c[1]), START), hi = Math.max(...curve.map(c => c[1]), START); const pd = (hi - lo) * 0.15 || 5; lo -= pd; hi += pd;
  const x = t => 10 + 50 + (t - t0) / (t1 - t0) * (W - 60), y = v => 8 + (hi - v) / (hi - lo) * (H - 26);
  g.strokeStyle = 'rgba(130,150,200,.12)'; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(60, y(START)); g.lineTo(W + 10, y(START)); g.stroke(); g.setLineDash([]);
  g.font = '10px JetBrains Mono'; g.fillStyle = '#5a6480'; g.fillText('$' + START, 12, y(START) + 3); g.fillText('$' + hi.toFixed(0), 12, 14); g.fillText('$' + lo.toFixed(0), 12, H - 18);
  g.fillText(fmtD(t0), 60, H + 6); g.textAlign = 'right'; g.fillText(fmtD(t1), W + 10, H + 6); g.textAlign = 'left';
  const last = curve[curve.length - 1][1], col = last >= START ? '34,197,94' : '244,63,94';
  const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, `rgba(${col},.28)`); grd.addColorStop(1, `rgba(${col},0)`);
  g.beginPath(); g.moveTo(x(curve[0][0]), y(curve[0][1]));
  for (let k = 1; k < curve.length; k++) { g.lineTo(x(curve[k][0]), y(curve[k - 1][1])); g.lineTo(x(curve[k][0]), y(curve[k][1])); }
  g.lineTo(x(curve[curve.length - 1][0]), H - 18); g.lineTo(x(curve[0][0]), H - 18); g.closePath(); g.fillStyle = grd; g.fill();
  g.beginPath(); g.moveTo(x(curve[0][0]), y(curve[0][1]));
  for (let k = 1; k < curve.length; k++) { g.lineTo(x(curve[k][0]), y(curve[k - 1][1])); g.lineTo(x(curve[k][0]), y(curve[k][1])); }
  g.strokeStyle = `rgb(${col})`; g.lineWidth = 1.8; g.stroke();
  g.fillStyle = `rgb(${col})`; g.beginPath(); g.arc(x(curve[curve.length - 1][0]), y(last), 3.5, 0, 7); g.fill();
}
HS.views.paper = { mount: paperMount, unmount: () => { proot = null; cvEq = null; }, slow: () => paperSlow(false), onData: (t) => { if (t === 'replayDone' || t === 'replay') paperSlow(t === 'replayDone'); if ((t === 'learn' || t === 'phase') && HS.renderLearn) HS.renderLearn($('#lrnBox')); } };

/* ======================= LEARNING LAB ======================= */
let lroot = null, labCache = null, labAt = 0;
const SESS = h => h < 8 ? 'Asia' : h < 14 ? 'Europe' : h < 21 ? 'US' : 'Late US';
function stats(list) {
  const ent = list.filter(r => r.entered), res = ent.filter(r => r.win != null), wins = res.filter(r => r.win);
  const cl = ent.filter(r => r.result === 'closed').map(r => realG(r) - FEE);
  const exp = cl.length ? cl.reduce((a, b) => a + b, 0) / cl.length : null;
  const sd = cl.length > 1 ? Math.sqrt(cl.reduce((a, b) => a + (b - exp) ** 2, 0) / (cl.length - 1)) : null;
  const h = wins.filter(r => r.tp1_t).map(r => hrs(r.t, r.tp1_t));
  return { n: list.length, ent: ent.length, entry: list.length ? ent.length / list.length : null, res: res.length, win: res.length ? wins.length / res.length : null, cl: cl.length, exp, sd, hrs: median(h) };
}
function rowStats(label, s, extra) {
  const bar = s.win != null ? `<div class="bar2"><span style="width:${(100 * s.win).toFixed(0)}%;background:${s.win >= 0.6 ? '#22c55e' : s.win >= 0.45 ? '#f5b942' : '#f43f5e'}"></span></div>` : '';
  return `<tr><td>${label}</td><td class="r mono">${s.n}</td><td class="r mono">${s.entry != null ? (100 * s.entry).toFixed(0) + '%' : '—'}</td><td class="r mono">${s.res}</td><td class="r mono">${s.win != null ? (100 * s.win).toFixed(0) + '%' : '—'}</td><td>${bar}</td><td class="r mono ${s.exp == null ? '' : s.exp >= 0 ? 'up' : 'dn'}">${s.exp != null ? pc(s.exp) : '—'}</td><td class="r mono">${s.hrs != null ? s.hrs.toFixed(0) + 'h' : '—'}</td>${extra || ''}</tr>`;
}
const HEAD = [['group'], ['signals', 'r'], ['filled', 'r'], ['resolved', 'r'], ['TP1 rate', 'r'], [''], ['avg net', 'r'], ['to TP1', 'r']];
function group(data, key, order) {
  const m = new Map(); for (const r of data) { const k = key(r); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  const keys = order ? order.filter(k => m.has(k)) : [...m.keys()].sort((a, b) => m.get(b).length - m.get(a).length);
  return keys.map(k => [k, stats(m.get(k))]);
}
const slB = r => r.sl_pct < 1 ? '< 1%' : r.sl_pct < 2 ? '1–2%' : r.sl_pct < 3 ? '2–3%' : r.sl_pct <= 4 ? '3–4%' : '> 4%';
const rrB = r => r.rrr < 1 ? '< 1' : r.rrr < 1.5 ? '1–1.5' : r.rrr < 2 ? '1.5–2' : '≥ 2';
const dB = r => r.dist_pct < 1 ? '< 1%' : r.dist_pct < 3 ? '1–3%' : r.dist_pct < 6 ? '3–6%' : '≥ 6%';

/* rule search with a chronological train/test split (walk-forward) */
function ruleSearch(data) {
  const ok = data.filter(r => r.entered && r.win != null).sort((a, b) => a.t - b.t);
  if (ok.length < 60) return null;
  const cut = ok[Math.floor(ok.length * 0.6)].t;
  const train = ok.filter(r => r.t < cut), test = ok.filter(r => r.t >= cut);
  const byKind = group(ok, r => r.name).slice(0, 4).map(x => x[0]);
  const kindSets = [['كل النماذج', null], ['الهارمونيك فقط', r => r.kind !== 7], ['Lightning Bolt فقط', r => r.kind === 7]].concat(byKind.map(k => [k + ' فقط', r => r.name === k]));
  const slSets = [['أي ستوب', 0, 100], ['ستوب 1–4%', 1, 4], ['ستوب 1–3%', 1, 3], ['ستوب 2–4%', 2, 4]];
  const rrSets = [0, 1, 1.5, 2];
  const reqSets = [['', null], ['مع دعم OB', r => r.support], ['مع خط ترند', r => r.trend], ['مع دايفرجنس', r => r.divergence]];
  const btcSets = [['', null], ['BTC صاعد 24س', r => r.btc24 != null && r.btc24 >= 0]];
  const ev = (rule, set) => {
    const L = set.filter(rule); if (!L.length) return null;
    const w = L.filter(r => r.win).length, cl = L.filter(r => r.result === 'closed').map(r => realG(r) - FEE);
    const exp = cl.length ? cl.reduce((a, b) => a + b, 0) / cl.length : null;
    const sd = cl.length > 1 ? Math.sqrt(cl.reduce((a, b) => a + (b - exp) ** 2, 0) / (cl.length - 1)) : 0;
    const h = median(L.filter(r => r.win && r.tp1_t).map(r => hrs(r.t, r.tp1_t)));
    let sig = L.length; for (const r of L) sig = (sig * 31 + (r.t % 1e7) + r.e1 * 1e3) % 2147483647;
    return { n: L.length, win: w / L.length, exp, cl: cl.length, lb: exp != null && cl.length >= 2 ? exp - sd / Math.sqrt(cl.length) : -1e9, hrs: h, sig };
  };
  const out = [];
  for (const [kn, kf] of kindSets) for (let ms = 1; ms <= 5; ms++) for (const [sn, a, b] of slSets) for (const rmin of rrSets) for (const [qn, qf] of reqSets) for (const [bn, bf] of btcSets) {
    const rule = r => (!kf || kf(r)) && r.strength >= ms && r.sl_pct >= a && r.sl_pct <= b && r.rrr >= rmin && (!qf || qf(r)) && (!bf || bf(r));
    const tr = ev(rule, train); if (!tr || tr.cl < 25) continue;
    out.push({ desc: [kn, ms > 1 ? `القوة ${ms}+` : '', sn === 'أي ستوب' ? '' : sn, rmin ? `R:R ${rmin}+` : '', qn, bn].filter(Boolean).join(' · ') || 'كل النماذج', rule, tr });
  }
  // the same set of trades can be selected by many equivalent rules: keep the first (simplest) of each
  const seenSig = new Set(), uniq = [];
  for (const o of out) { const k = o.tr.sig + ':' + o.tr.n; if (seenSig.has(k)) continue; seenSig.add(k); uniq.push(o); }
  out.length = 0; out.push(...uniq);
  const best = out.slice().sort((a, b) => b.tr.lb - a.tr.lb).slice(0, 5);
  const fast = out.filter(o => o.tr.win >= 0.6 && o.tr.hrs != null && o.tr.exp > 0).sort((a, b) => a.tr.hrs - b.tr.hrs).slice(0, 3);
  for (const o of best.concat(fast)) o.te = ev(o.rule, test);
  const botRule = r => r.alert;
  return { train: train.length, test: test.length, cut, tested: out.length, best, fast, bot: { tr: ev(botRule, train), te: ev(botRule, test) } };
}

/* logistic regression: probability that a filled trade closes in profit after fees */
function feats(r) {
  const k = new Array(8).fill(0); k[r.kind] = 1;
  return [r.strength, +r.support, +r.divergence, +r.mac, +r.fib, +r.trend, r.sl_pct, Math.min(r.rrr, 5), r.prz_pct, Math.max(-5, Math.min(20, r.dist_pct || 0)), r.atr_pct || 0,
    Math.log(Math.max(0.05, r.vol_ratio || 1)), r.btc24 || 0, Math.sin(2 * Math.PI * (r.hour || 0) / 24), Math.cos(2 * Math.PI * (r.hour || 0) / 24)].concat(k.slice(1));
}
const FNAMES = ['القوة', 'دعم OB', 'دايفرجنس', 'تقاطع MACD', 'دقة فيبوناتشي', 'خط ترند', 'نسبة الستوب', 'العائد/المخاطرة', 'عرض منطقة الدخول', 'بعد السعر عن E1', 'التذبذب ATR', 'حجم التداول', 'اتجاه BTC', 'الساعة (sin)', 'الساعة (cos)'].concat(['Bat', 'Alt Bat', 'Butterfly', 'Shark', 'Crab', 'Deep Crab', 'Lightning Bolt']);
function auc(y, p) {
  const idx = p.map((v, i) => i).sort((a, b) => p[a] - p[b]); let rank = 0, pos = 0, neg = 0, sum = 0;
  for (const i of idx) { rank++; if (y[i]) { pos++; sum += rank; } else neg++; }
  return pos && neg ? (sum - pos * (pos + 1) / 2) / (pos * neg) : null;
}
// label = the trade closed in profit after fees (what actually matters), not merely "touched TP1"
const LBL = r => (realG(r) - FEE > 0 ? 1 : 0);
function model(data) {
  const ok = data.filter(r => r.entered && r.result === 'closed').sort((a, b) => a.t - b.t);
  if (ok.length < 80) return null;
  const cut = Math.floor(ok.length * 0.6), tr = ok.slice(0, cut), te = ok.slice(cut);
  const X = tr.map(feats), y = tr.map(LBL), d = X[0].length;
  const mu = new Array(d).fill(0), sd = new Array(d).fill(0);
  for (const x of X) x.forEach((v, j) => (mu[j] += v / X.length));
  for (const x of X) x.forEach((v, j) => (sd[j] += (v - mu[j]) ** 2 / X.length));
  for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = x => x.map((v, j) => Math.max(-3, Math.min(3, (v - mu[j]) / sd[j])));   // clip outliers: no overconfidence
  const Xz = X.map(Z); let w = new Array(d).fill(0), b = 0;
  const sig = z => 1 / (1 + Math.exp(-z));
  for (let it = 0; it < 700; it++) {
    const gw = new Array(d).fill(0); let gb = 0;
    for (let i = 0; i < Xz.length; i++) { const p = sig(b + Xz[i].reduce((a, v, j) => a + v * w[j], 0)), e = p - y[i]; gb += e; for (let j = 0; j < d; j++) gw[j] += e * Xz[i][j]; }
    for (let j = 0; j < d; j++) w[j] -= 0.3 * (gw[j] / Xz.length + 0.01 * w[j]);
    b -= 0.3 * gb / Xz.length;
  }
  const predict = r => sig(b + Z(feats(r)).reduce((a, v, j) => a + v * w[j], 0));
  const pte = te.map(predict), yte = te.map(LBL);
  const A = auc(yte, pte), Atr = auc(y, tr.map(predict));
  const top = w.map((v, j) => [FNAMES[j], v]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 6);
  return { n: ok.length, train: tr.length, test: te.length, auc: A, aucTrain: Atr, base: yte.reduce((a, v) => a + v, 0) / yte.length, top, predict };
}
function insights(data) {
  const ent = data.filter(r => r.entered && r.win != null);
  const flags = [['support', 'منطقة دعم (Order Block)'], ['trend', 'خط ترند صاعد'], ['divergence', 'دايفرجنس RSI'], ['mac', 'تقاطع MACD'], ['fib', 'دقة فيبوناتشي ±5%']];
  const out = [];
  for (const [k, ar] of flags) {
    const a = ent.filter(r => r[k]), b = ent.filter(r => !r[k]); if (a.length < 15 || b.length < 15) continue;
    const wa = a.filter(r => r.win).length / a.length, wb = b.filter(r => r.win).length / b.length;
    out.push({ d: wa - wb, t: `${ar}: الوصول للهدف الأول <b class="num">${(100 * wa).toFixed(0)}%</b> مع وجوده مقابل <b class="num">${(100 * wb).toFixed(0)}%</b> بدونه <span class="dim num">(n=${a.length}/${b.length})</span>` });
  }
  const up = ent.filter(r => r.btc24 != null && r.btc24 >= 0), dn = ent.filter(r => r.btc24 != null && r.btc24 < 0);
  if (up.length >= 15 && dn.length >= 15) { const a = up.filter(r => r.win).length / up.length, b = dn.filter(r => r.win).length / dn.length; out.push({ d: a - b, t: `عندما يكون BTC صاعداً خلال 24 ساعة: <b class="num">${(100 * a).toFixed(0)}%</b> مقابل <b class="num">${(100 * b).toFixed(0)}%</b> عندما يكون هابطاً <span class="dim num">(n=${up.length}/${dn.length})</span>` }); }
  return out.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
}
function computeLab() {
  const data = allReplay();
  const all = stats(data), bot = stats(data.filter(r => r.alert));
  return { data, all, bot, rules: ruleSearch(data), m: model(data), ins: insights(data), w: windowInfo() };
}
function addReview(L) {
  let list = []; try { list = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) {}
  if (!L.w.to || (list.length && list[0].to === L.w.to)) return list;
  const R = L.rules, best = R && R.best[0];
  let rec = 'الإبقاء على شروط البوت الحالية — لا يوجد بديل أثبت تفوقه على بيانات لم يتدرب عليها.';
  if (best && best.te && R.bot.te && best.te.n >= 25 && best.te.exp != null && R.bot.te.exp != null && best.te.exp > R.bot.te.exp + 0.3 && best.te.win >= R.bot.te.win)
    rec = `مرشح للتحسين: «${best.desc}» تفوّق على شروط البوت في فترة الاختبار (${pc(best.te.exp)} مقابل ${pc(R.bot.te.exp)}، n=${best.te.n}). يحتاج تأكيداً في مراجعات قادمة قبل تغيير البوت.`;
  const entry = { at: Date.now(), from: L.w.from, to: L.w.to, coins: L.w.coins, n: L.all.n, resolved: L.all.res, allWin: L.all.win, allExp: L.all.exp,
    botN: L.bot.n, botWin: L.bot.win, botExp: L.bot.exp, best: best ? { desc: best.desc, tr: best.tr, te: best.te } : null, auc: L.m ? L.m.auc : null, rec };
  list.unshift(entry); list = list.slice(0, 300);
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) {}
  return list;
}
function labMount(el) {
  lroot = el;
  HS.want(['btcusdt@miniTicker']);
  el.innerHTML = `<div class="wide">
    <div class="simple" style="max-width:none"><div class="card"><h1>🧠 مختبر التعلم التراكمي</h1>
      <div class="lead">يتعلّم من <b>كل نموذج</b> ظهر في الماضي — المؤهل وغير المؤهل — ونتيجته الحقيقية، ليبحث عن أقوى الشروط وأسرعها ربحاً، وعن أشياء قد لا نراها. كل نتيجة تُختبر على فترة لاحقة لم يتدرب عليها (Walk-forward)، وكل مراجعة تُحفظ في سجل المراجعات على جهازك وتتراكم مع الوقت.</div>
      <div class="eyebrow" style="margin:12px 0 0"><span class="dot"></span><span id="lbLine"></span></div></div></div>
    <div id="rsBox"></div><div id="lbBody"></div></div>`;
  if (HS.renderResearch) HS.renderResearch($('#rsBox'));
  labCache = null; labSlow(true);
}
function labSlow(force) {
  if (!lroot || !$('#lbBody')) return;
  const w = windowInfo();
  $('#lbLine').innerHTML = progress() || (S.replay.size ? `البيانات: <span class="num">${fmtD(w.from)}</span> ← <span class="num">${fmtD(w.to)}</span> · <span class="num">${w.bars}</span> ساعة × <span class="num">${w.coins}</span> عملة` : 'جارٍ التحميل…');
  if (S.paperAt && !S.labLoaded) {
    if (!S.labLoading && HS.loadLab) HS.loadLab().then(() => { labCache = null; labSlow(true); });
    $('#lbBody').innerHTML = `<div class="simple" style="max-width:none"><div class="card empty">جارٍ تحميل بيانات المختبر…</div></div>`; return; }
  if (!S.replayAt) { $('#lbBody').innerHTML = `<div class="simple" style="max-width:none"><div class="card empty">جارٍ إعادة تشغيل البوت على التاريخ لجمع النتائج… ${progress()}</div></div>`; return; }
  if (!force && labCache && labAt === S.replayAt) return;
  labAt = S.replayAt; const L = labCache = HS._lab = computeLab(); const reviews = addReview(L);
  const R = L.rules, M = L.m;
  const sec = (n, t, ar, body, chip) => `<section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">${n}</span><span class="t">${t}</span><span class="ar">${ar}</span><span class="r">${chip || ''}</span></div><div class="pb">${body}</div></section>`;
  const tb = (rows, extraHead) => `<div class="scroll"><table class="tbl"><thead><tr>${HEAD.concat(extraHead || []).map(h => `<th class="${h[1] || ''}">${h[0]}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const ruleRow = o => `<tr><td style="white-space:normal;min-width:220px" class="rtl">${esc(o.desc)}</td><td class="r mono">${o.tr.n}</td><td class="r mono">${(100 * o.tr.win).toFixed(0)}%</td><td class="r mono ${o.tr.exp >= 0 ? 'up' : 'dn'}">${pc(o.tr.exp)}</td><td class="r mono">${o.te ? o.te.n : 0}${!o.te || o.te.n < 20 ? ' <span title="عينة صغيرة" class="gold">⚠</span>' : ''}</td><td class="r mono">${o.te && o.te.n ? (100 * o.te.win).toFixed(0) + '%' : '—'}</td><td class="r mono ${o.te && o.te.exp != null ? (o.te.exp >= 0 ? 'up' : 'dn') : ''}">${o.te && o.te.exp != null ? pc(o.te.exp) : '—'}</td><td class="r mono">${o.tr.hrs != null ? o.tr.hrs.toFixed(0) + 'h' : '—'}</td></tr>`;
  const RH = `<thead><tr><th>rule · الشرط</th><th class="r">train n</th><th class="r">TP1</th><th class="r">avg net</th><th class="r">test n</th><th class="r">TP1</th><th class="r">avg net</th><th class="r">to TP1</th></tr></thead>`;
  const live = HS.allRecs();
  $('#lbBody').innerHTML =
    `<div class="kgrid">${kpi('PATTERNS STUDIED', L.all.n, 'qualified + not qualified')}${kpi('FILLED', L.all.ent, 'entry 1 reached')}${kpi('RESOLVED', L.all.res, 'TP1 reached or trade closed')}${kpi('ALL · TP1 RATE', L.all.win != null ? (100 * L.all.win).toFixed(0) + '%' : '—', 'avg net ' + pc(L.all.exp))}
       ${kpi('BOT RULES · SIGNALS', L.bot.n, HS.rulesEn())}${kpi('BOT · TP1 RATE', L.bot.win != null ? (100 * L.bot.win).toFixed(0) + '%' : '—', `${L.bot.res} resolved`)}${kpi('BOT · AVG NET', L.bot.exp != null ? `<span class="${L.bot.exp >= 0 ? 'up' : 'dn'}">${pc(L.bot.exp)}</span>` : '—', `${L.bot.cl} closed, after fees`)}${kpi('MODEL AUC', M && M.auc != null ? M.auc.toFixed(2) : '—', M ? 'unseen data · 0.50 = chance' : 'needs more data')}</div>` +
    sec('01', 'WHAT WE MIGHT NOT SEE', 'ما قد لا نراه', L.ins.length ? `<div class="note rtl" style="line-height:2.1">${L.ins.slice(0, 6).map(i => '• ' + i.t).join('<br>')}</div>` : '<div class="note rtl">نحتاج بيانات أكثر (15 حالة على الأقل في كل جهة).</div>', '<span class="chip blue">REAL OUTCOMES</span>') +
    sec('02', 'BEST RULES · WALK-FORWARD', 'أفضل الشروط — اختبار على بيانات لم يرها', R ? `<div class="note rtl" style="margin-bottom:8px">جُرّب <b class="num">${R.tested}</b> شرطاً على أول 60% من الفترة (<span class="num">${R.train}</span> صفقة)، ثم اختُبرت الأفضل على آخر 40% (<span class="num">${R.test}</span> صفقة) لم تُستخدم في الاختيار. الترتيب بالحد الأدنى المتوقع للربح (يعاقب العينات الصغيرة). ⚠ = أقل من 20 صفقة في الاختبار: لا يُبنى عليها قرار.</div>
      <div class="scroll"><table class="tbl">${RH}<tbody><tr><td class="rtl" style="white-space:normal"><b>شروط البوت الحالية</b></td><td class="r mono">${R.bot.tr ? R.bot.tr.n : 0}</td><td class="r mono">${R.bot.tr ? (100 * R.bot.tr.win).toFixed(0) + '%' : '—'}</td><td class="r mono">${R.bot.tr && R.bot.tr.exp != null ? pc(R.bot.tr.exp) : '—'}</td><td class="r mono">${R.bot.te ? R.bot.te.n : 0}</td><td class="r mono">${R.bot.te ? (100 * R.bot.te.win).toFixed(0) + '%' : '—'}</td><td class="r mono">${R.bot.te && R.bot.te.exp != null ? pc(R.bot.te.exp) : '—'}</td><td class="r mono">${R.bot.tr && R.bot.tr.hrs != null ? R.bot.tr.hrs.toFixed(0) + 'h' : '—'}</td></tr>${R.best.map(ruleRow).join('')}</tbody></table></div>
      ${R.fast.length ? `<div class="eyebrow" style="margin-top:14px">⚡ الأسرع وصولاً للهدف الأول (نسبة نجاح 60%+ وربح موجب في فترة التدريب)</div><div class="scroll"><table class="tbl">${RH}<tbody>${R.fast.map(ruleRow).join('')}</tbody></table></div>` : ''}` : '<div class="note rtl">نحتاج 60 صفقة محسومة على الأقل — اجلب تاريخاً أقدم من صفحة التداول الورقي أو انتظر تراكم البيانات.</div>', '<span class="chip scan">TRAIN 60% · TEST 40%</span>') +
    sec('03', 'MACHINE LEARNING MODEL', 'نموذج تعلّم آلي (انحدار لوجستي)', M ? `<div class="note rtl" style="margin-bottom:6px">نسبة الصفقات الرابحة في فترة الاختبار: <b class="num">${(100 * M.base).toFixed(0)}%</b> — أي احتمال أعلى منها يعني أن النموذج يراها أفضل من المتوسط.</div><div class="note rtl">يتوقع احتمال أن تُغلق الصفقة <b>على ربح بعد العمولة</b> (وليس مجرد لمس الهدف الأول). دُرّب على <span class="num">${M.train}</span> صفقة واختُبر على <span class="num">${M.test}</span> لاحقة: AUC = <b class="num">${M.auc != null ? M.auc.toFixed(2) : '—'}</b> (0.50 = عشوائي، تدريب ${M.aucTrain != null ? M.aucTrain.toFixed(2) : '—'}). ${M.auc == null || M.auc < 0.62 ? '<b>قدرته على التمييز ضعيفة حتى الآن — لا يُعتمد عليه، ويبقى للمتابعة حتى تتراكم بيانات أكثر.</b>' : '<b>له قدرة تمييز معقولة على بيانات لم يرها — يبقى مؤشراً مساعداً لا قراراً.</b>'}</div>
      <div class="eyebrow" style="margin-top:12px">أقوى العوامل تأثيراً</div><div class="note rtl">${M.top.map(([n, v]) => `${v > 0 ? '⬆️' : '⬇️'} ${esc(n)} <span class="num dim">(${v > 0 ? '+' : ''}${v.toFixed(2)})</span>`).join(' · ')}</div>
      ${live.filter(r => r.qualified || r.strength >= 3).length ? `<div class="eyebrow" style="margin-top:12px">تقييم النماذج الحية الآن</div><div class="scroll"><table class="tbl"><thead><tr><th>coin</th><th>pattern</th><th class="r">strength</th><th class="r">P(profit)</th><th>status</th></tr></thead><tbody>${live.filter(r => r.qualified || r.strength >= 3).map(r => ({ r, p: M.predict(Object.assign({ kind: HSI.NAMES.indexOf(r.name), fib: r.fib_accurate, sl_pct: 100 * ((r.e1 + r.e2) / 2 - r.sl) / ((r.e1 + r.e2) / 2), rrr: (r.targets[0] - (r.e1 + r.e2) / 2) / ((r.e1 + r.e2) / 2 - r.sl), prz_pct: 100 * (r.e1 - r.e2) / r.e1 }, r)) })).sort((a, b) => b.p - a.p).slice(0, 12).map(({ r, p }) => `<tr><td><b class="mono coin" data-coin="${r.sym}" data-e1="${r.e1}">${base(r.sym)}</b></td><td>${esc(r.name)}</td><td class="r mono">${r.strength}/8</td><td class="r mono ${p >= M.base ? 'up' : 'dn'}">${(100 * p).toFixed(0)}%</td><td class="mut">${r.qualified ? 'qualified' : 'not qualified'}</td></tr>`).join('')}</tbody></table></div>` : ''}` : '<div class="note rtl">نحتاج 80 صفقة محسومة على الأقل لتدريب النموذج واختباره بأمانة.</div>', '<span class="chip blue">LOGISTIC · L2</span>') +
    sec('04', 'BREAKDOWN', 'النتائج حسب كل عامل', tb([`<tr><td colspan="8" class="gold mono">BY PATTERN</td></tr>`].concat(group(L.data, r => r.name).map(([k, s]) => rowStats(esc(k), s)),
      [`<tr><td colspan="8" class="gold mono">BY STRENGTH</td></tr>`], group(L.data, r => r.strength, [0, 1, 2, 3, 4, 5, 6, 7, 8]).map(([k, s]) => rowStats(k + '/8', s)),
      [`<tr><td colspan="8" class="gold mono">BY STOP %</td></tr>`], group(L.data, slB, ['< 1%', '1–2%', '2–3%', '3–4%', '> 4%']).map(([k, s]) => rowStats(k, s)),
      [`<tr><td colspan="8" class="gold mono">BY R:R TO TP1</td></tr>`], group(L.data, rrB, ['< 1', '1–1.5', '1.5–2', '≥ 2']).map(([k, s]) => rowStats(k, s)),
      [`<tr><td colspan="8" class="gold mono">BY DISTANCE TO E1 AT SIGNAL</td></tr>`], group(L.data, dB, ['< 1%', '1–3%', '3–6%', '≥ 6%']).map(([k, s]) => rowStats(k, s)),
      [`<tr><td colspan="8" class="gold mono">BY BTC 24H</td></tr>`], group(L.data, r => r.btc24 == null ? null : r.btc24 >= 0 ? 'BTC up' : 'BTC down', ['BTC up', 'BTC down']).map(([k, s]) => rowStats(k, s)),
      [`<tr><td colspan="8" class="gold mono">BY SESSION (UTC)</td></tr>`], group(L.data, r => SESS(r.hour), ['Asia', 'Europe', 'US', 'Late US']).map(([k, s]) => rowStats(k, s)))), '<span class="chip">ALL PATTERNS</span>') +
    sec('05', 'REVIEW LOG', 'سجل المراجعات — تراكمي', `<div class="note rtl" style="margin-bottom:10px">مراجعة جديدة تُضاف تلقائياً كلما وصلت بيانات جديدة (كل ساعة)، وتُحفظ على هذا الجهاز. <button class="btn" id="exp" style="margin-inline-start:8px">⬇ تصدير JSON</button></div>
      ${reviews.slice(0, 30).map(v => `<div class="rev"><h4>${fmtD(v.at)} ${fmtT(v.at)} · data ${fmtD(v.from)} → ${fmtD(v.to)} · ${v.coins} coins · ${v.n} patterns</h4>
        <p class="rtl">الكل: الهدف الأول <span class="num">${v.allWin != null ? (100 * v.allWin).toFixed(0) + '%' : '—'}</span> · شروط البوت: <span class="num">${v.botN}</span> إشارة، الهدف الأول <span class="num">${v.botWin != null ? (100 * v.botWin).toFixed(0) + '%' : '—'}</span>، متوسط <span class="num">${v.botExp != null ? pc(v.botExp) : '—'}</span>${v.best ? ` · أفضل شرط: «${esc(v.best.desc)}» اختبار <span class="num">${v.best.te && v.best.te.exp != null ? pc(v.best.te.exp) : '—'}</span>` : ''}${v.auc != null ? ` · AUC <span class="num">${v.auc.toFixed(2)}</span>` : ''}<br><b>${esc(v.rec)}</b></p></div>`).join('')}`, `<span class="chip live">${reviews.length} REVIEWS</span>`) +
    `<div class="simple" style="max-width:none"><div class="card note rtl"><b>تنبيه أمانة:</b> كل الأرقام هنا نتائج حقيقية من الماضي على هذه الفترة فقط، والماضي لا يضمن المستقبل. الاختبار على بيانات لاحقة يقلل خداع الصدفة لكنه لا يلغيه، خاصة مع العينات الصغيرة. لا يغيّر المختبر شروط البوت تلقائياً — أي تغيير يكون بقرار منك بعد أن يثبت التحسن في أكثر من مراجعة.</div></div>`;
  const ex = $('#exp'); if (ex) ex.onclick = () => { const blob = new Blob([JSON.stringify(reviews, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'harmonic-review-log.json'; a.click(); };
}
HS.views.lab = { mount: labMount, unmount: () => { lroot = null; }, slow: () => labSlow(false), onData: (t) => { if (t === 'replayDone') labSlow(true); if ((t === 'learn' || t === 'phase') && HS.renderResearch) HS.renderResearch($('#rsBox')); } };
})();
