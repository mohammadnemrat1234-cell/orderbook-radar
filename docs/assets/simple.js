/* Simple system (Arabic): live signals list + signal page (candles, pattern, targets on the candles, levels, times, apps). */
(function () {
'use strict';
const { S, $, esc, fp, pc, base, fmtT, fmtD, tz, TF, TF_MS, Q, CHANNEL } = HS;
const AR_REASON = { strength: r => `القوة ${r.strength}/8 — المطلوب ${HS.BOT.min_strength} فأكثر`, sl: r => `الستوب ${slPct(r).toFixed(2)}% — المطلوب بين ${HS.BOT.min_stop_loss}% و${HS.BOT.max_stop_loss}%`, rrr: r => `العائد/المخاطرة ${rr(r).toFixed(2)} — المطلوب ${HS.rrNum()} فأكثر`, overlap: () => 'يتداخل مع نموذج أقوى من نفس النوع (لا تكرار لنفس النموذج)' };
const slPct = r => { const a = (r.e1 + r.e2) / 2; return 100 * (a - r.sl) / a; };
const rr = r => { const a = (r.e1 + r.e2) / 2; return (r.targets[0] - a) / (a - r.sl); };
const dots = n => `<span class="sdots" style="margin:0">${'<i class="on"></i>'.repeat(n)}${'<i></i>'.repeat(Math.max(0, 8 - n))}</span>`;
const badgeOf = st => st.k === 'in' || st.k === 'tp' ? 'b-g' : st.k === 'apex' ? 'b-a' : 'b-p';

/* ================= signals list ================= */
let root = null, tab = 'q', fq = '', fEntry = false, fAll = false;
// custom search (Suhaib): any strength / RRR / stop / pattern / how close — the channel itself keeps its own settings
const CF = Object.assign({ smin: 0, smax: 8, st: 'near', dmax: 3, rrr: 0, slmax: 0, pats: [] }, (() => { try { return JSON.parse(localStorage.getItem('hs_cf') || '{}'); } catch (e) { return {}; } })());
const cfSave = () => { try { localStorage.setItem('hs_cf', JSON.stringify(CF)); } catch (e) {} };
const PAT_ALL = ['Gartley', 'Bat', 'Alt Bat', 'Butterfly', 'Shark', 'Crab', 'Deep Crab', 'Lightning Bolt'];
function cfMatch(r) {
  if (r.strength < CF.smin || r.strength > CF.smax) return false;
  if (CF.pats.length && !CF.pats.includes(r.name)) return false;
  if (CF.rrr && !(rr(r) >= CF.rrr)) return false;
  if (CF.slmax && !(slPct(r) <= CF.slmax)) return false;
  const k = HS.liveState(r).k, d = HS.dist(r);
  if (k === 'off' || k === 'tp') return false;                          // already ran to the targets
  if (CF.st === 'entry') return k === 'in';
  if (CF.st === 'apex') return k === 'apex';
  if (CF.st === 'near') return k === 'in' || k === 'apex' || (d != null && d <= CF.dmax);
  return true;
}
function cfPanel() {
  const ch = (grp, val, lab, on) => `<button class="chipb sm${on ? ' on' : ''}" data-cf="${grp}" data-v="${val}">${lab}</button>`;
  return `<div class="card sfilt" id="cfBox">
    <div class="eyebrow">🔧 بحث مخصص — أي قوة وأي شروط (القناة تبقى على إعداداتها)</div>
    <div class="cfl">💪 القوة من</div><div class="sfrow">${[0, 1, 2, 3, 4, 5, 6].map(v => ch('smin', v, v + '+', CF.smin === v)).join('')}</div>
    <div class="cfl">📍 الحالة</div><div class="sfrow">${[['entry', '🎯 عند الدخول'], ['apex', '🔔 منطقة APEX'], ['near', '📏 قريبة'], ['all', 'الكل']].map(([v, l]) => ch('st', v, l, CF.st === v)).join('')}</div>
    ${CF.st === 'near' ? `<div class="cfl">📏 قريبة = فوق الدخول بأقل من</div><div class="sfrow">${[1, 2, 3, 5, 10].map(v => ch('dmax', v, v + '%', CF.dmax === v)).join('')}</div>` : ''}
    <div class="cfl">⚖️ أقل عائد/مخاطرة</div><div class="sfrow">${[[0, 'الكل'], [1, '1:1'], [1.5, '1.5:1'], [2, '2:1']].map(([v, l]) => ch('rrr', v, l, CF.rrr === v)).join('')}</div>
    <div class="cfl">🛑 الستوب حتى</div><div class="sfrow">${[[0, 'الكل'], [3, '3%'], [4, '4%'], [6, '6%'], [10, '10%']].map(([v, l]) => ch('slmax', v, l, CF.slmax === v)).join('')}</div>
    <div class="cfl">🧩 النماذج <span class="dim">(بدون اختيار = الكل)</span></div><div class="sfrow">${PAT_ALL.map(n => ch('pats', n, n, CF.pats.includes(n))).join('')}</div>
    <div class="note" style="margin-top:8px">للفريم المختار فوق (${TF}) · محسوبة لحظياً على جهازك</div></div>`;
}
// other timeframes: the bot's own signals from the hourly GitHub build (still waiting or open), with live prices
const OTH = {}, PAPER = 'https://raw.githubusercontent.com/mohammadnemrat1234-cell/orderbook-radar/data/';
async function loadOther() {
  for (const tf of ['30m', '1h', '2h', '4h']) {
    if (tf === TF || (OTH[tf] && Date.now() - OTH[tf].got < 15 * 6e4)) continue;
    OTH[tf] = { got: Date.now(), recs: [], loading: true };
    try {
      const r = await fetch(`${PAPER}paper_${tf}.json?h=${Math.floor(Date.now() / 6e5)}`, { cache: 'no-store' });
      const j = await r.json(), out = [];
      for (const v of j.replay) for (const x of v.recs) if (x.alert && (x.result === 'waiting' || x.result === 'open'))
        out.push(Object.assign({}, x, { _tf: tf, qualified: true, formed_time: x.t,
          category: x.result === 'open' ? (x.best_tp > 0 ? 'Active (Targets Hit)' : 'Active (Entry Valid)') : '' }));
      OTH[tf] = { got: Date.now(), recs: out, at: j.at };
    } catch (e) { OTH[tf] = { got: Date.now(), recs: [], err: true }; }
    listSlow();
  }
}
function listMount(el) {
  root = el;
  HS.want(['btcusdt@miniTicker']);
  el.innerHTML = `<div class="simple">
    <div class="card"><h1>الإشارات الحية</h1>
      <div class="lead">نماذج هارمونيك مؤهلة الآن على العملات المباحة فقط — بنفس شروط بوت القناة تماماً (${HS.rulesAr()})، ومحسوبة لحظياً داخل جهازك من بيانات Binance.</div>
      <div class="eyebrow" style="margin:12px 0 0"><span class="dot"></span><span id="scanLine">جارٍ الفحص…</span></div></div>
    <div class="card sfilt">
      <input id="sq" type="search" placeholder="🔍 ابحث عن عملة… (مثال: SOL)" autocomplete="off">
      <div class="sfrow"><button class="chipb" id="fEntry">🎯 واصلة للدخول الآن</button>
        <button class="chipb" id="fAll">🕐 كل الفريمات</button></div>
      <div class="note" id="fNote" style="margin-top:6px"></div></div>
    <div class="segs"><button data-t="q" class="on">مؤهلة الآن <span id="nq" class="num"></span></button><button data-t="n">قريبة من التأهل <span id="nn" class="num"></span></button><button data-t="c">🔧 بحث مخصص <span id="nc" class="num"></span></button></div>
    <div id="cfWrap"></div>
    <div id="list"></div>
    <div class="card"><div class="eyebrow">كيف تعمل الإشارات</div>
      <div class="note" style="line-height:2">1) <b>نموذج استباقي</b>: يظهر عند إغلاق الشمعة مع منطقة الدخول PRZ والأهداف.<br>2) <b>تنبيه APEX</b>: حين يقترب السعر لمسافة ${HS.SET.apex_near_pct}% فوق الدخول الأول، ويتكرر إن صعد للهدف ثم عاد.<br>3) يتوقف التنبيه عند تنفيذ الدخول الأول أو وصول السعر للهدف ${HS.SET.apex_stop_target}.</div></div>
    <a class="app primary" href="${CHANNEL}" target="_blank" rel="noopener" style="margin-bottom:10px">انضم إلى القناة</a>
    <div class="halal">☪️ العملات من القائمة المباحة فقط ✅</div>
    <div class="foot">تنبيهات آلية من مؤشر Suhaib Harmonic Strategy — ليست توصية مالية.</div></div>`;
  const sync = () => { $('#fEntry').classList.toggle('on', fEntry); $('#fAll').classList.toggle('on', fAll); $('#sq').value = fq; };
  $('#sq').oninput = e => { fq = e.target.value.trim().toUpperCase().replace(/USDT$|\/.*$/g, ''); listSlow(); };
  $('#fEntry').onclick = () => { fEntry = !fEntry; sync(); listSlow(); };
  $('#fAll').onclick = () => { fAll = !fAll; sync(); if (fAll) loadOther(); listSlow(); };
  sync(); if (fAll) loadOther();
  $('#cfWrap').onclick = e => {
    const b = e.target.closest('[data-cf]'); if (!b) return;
    const g = b.dataset.cf, v = b.dataset.v;
    if (g === 'pats') CF.pats = CF.pats.includes(v) ? CF.pats.filter(x => x !== v) : CF.pats.concat(v);
    else CF[g] = g === 'st' ? v : +v;
    cfSave(); listSlow();
  };
  for (const b of el.querySelectorAll('.segs button')) b.onclick = () => { tab = b.dataset.t; for (const x of el.querySelectorAll('.segs button')) x.classList.toggle('on', x === b); listSlow(); };
  listSlow();
}
// Suhaib's order (whatever the strength): prospective → APEX zone → inside the entry zone (E1..SL) → took the entry and bounced above it
function grp(r) {
  const p = S.px[r.sym], k = HS.liveState(r).k;
  if (k === 'tp' || k === 'off') return 5;
  const entered = r.category === 'Active (Entry Valid)' || r.result === 'open';
  if (p == null) return 4;
  if (p <= r.e1) return p > r.sl ? 2 : 4;
  if (entered) return 3;
  return p <= r.e1 * HS.apexMul() ? 1 : 0;
}
const GRP_AR = ['🔔 نموذج استباقي', '🟡 في منطقة APEX', '🎯 في منطقة الدخول (E1 → SL)', '↗️ أخذ الدخول وارتد', '', ''];
const byGrp = (a, b) => grp(a) - grp(b) || Math.abs(HS.dist(a) ?? 99) - Math.abs(HS.dist(b) ?? 99);
function card(r, near, cust) {
  const st = HS.liveState(r), d = HS.dist(r), p = S.px[r.sym];
  const t1 = r.targets[0], w = p == null ? 0 : Math.max(0, Math.min(100, (t1 - p) / (t1 - r.e1) * 100));
  const tf = r._tf || TF, formed = r.formed_time ? +r.formed_time + TF_MS[tf] : null;
  return `<a class="scard" href="${tf === TF ? '' : `?tf=${tf}`}#/signal/${r.sym}/${r.e1}">
    <div class="top"><div class="pair">${base(r.sym)}<span>/USDT</span></div><span class="badge ${near ? 'b-p' : badgeOf(st)}">${near ? 'غير مؤهلة' : st.ar}</span>${cust ? `<span class="badge ${r.qualified ? 'b-g' : 'b-p'}" style="margin-inline-start:6px">${r.qualified ? '📢 بالقناة' : 'خارج القناة'}</span>` : ''}</div>
    <div class="row2"><span class="pill">${esc(r.name)}</span><span class="pill">القوة ${dots(r.strength)} <span class="num">${r.strength}/8</span></span><span class="pill${tf !== TF ? ' tfo' : ''}"><span class="num">${tf}</span></span>${formed ? `<span class="pill">منذ ${HS.ago(formed)}</span>` : ''}</div>
    ${near ? `<div class="note" style="margin-top:10px">⛔ ${AR_REASON[r.reason] ? AR_REASON[r.reason](r) : esc(r.reason)}</div>` : `<div class="meter"><span style="width:${w.toFixed(1)}%"></span></div>`}
    <div class="foot"><span>E1 <b class="num">${fp(r.e1, r.sym)}</b> · SL <b class="num">${fp(r.sl, r.sym)}</b></span><span>${d == null ? '' : d > 0 ? `فوق الدخول بـ <b class="num">${d.toFixed(2)}%</b>` : '<b>داخل منطقة الدخول</b>'}</span></div></a>`;
}
function listSlow() {
  if (!root || !$('#list')) return;
  const all = HS.allRecs(), q = all.filter(r => r.qualified).sort((a, b) => (HS.dist(a) ?? 99) - (HS.dist(b) ?? 99));
  const near = all.filter(r => !r.qualified && (r.reason !== 'strength' || r.strength === 3)).sort((a, b) => b.strength - a.strength || (HS.dist(a) ?? 99) - (HS.dist(b) ?? 99)).slice(0, 30);
  $('#nq').textContent = `(${q.length})`; $('#nn').textContent = `(${near.length})`;
  const scanning = S.phase === 'fetch' || S.phase === 'scan';
  $('#scanLine').innerHTML = scanning ? `جارٍ الفحص… <span class="num">${S.prog.done}/${S.prog.total}</span>` :
    S.lastScanAt ? `آخر فحص <span class="num">${fmtT(S.lastScanAt)}</span> · <span class="num">${S.coins.length}</span> عملة · الفحص القادم <span class="num">${S.nextScanAt ? fmtT(S.nextScanAt) : '—'}</span>` : 'جارٍ التحميل…';
  const cust = all.filter(cfMatch);
  $('#nc').textContent = tab === 'c' ? `(${cust.length})` : '';
  $('#cfWrap').innerHTML = tab === 'c' ? cfPanel() : '';
  let items = tab === 'q' ? q.slice() : tab === 'c' ? cust.slice() : near.slice();
  if (fAll && tab === 'q') for (const tf in OTH) if (tf !== TF) items.push(...OTH[tf].recs);
  if (fq) items = items.filter(r => base(r.sym).toUpperCase().startsWith(fq));
  if (fEntry) items = items.filter(r => { const k = HS.liveState(r).k; return k === 'in'; });
  items.sort(byGrp);
  const loading = fAll && Object.values(OTH).some(o => o.loading);
  $('#fNote').innerHTML = [fEntry ? '🎯 يظهر فقط ما وصل سعره للدخول 1 أو دخل الصفقة ولم يحقق هدفاً بعد' : '',
    fAll ? (tab === 'q' ? `🕐 كل الفريمات: ${TF} محسوب لحظياً على جهازك، والباقي من إشارات البوت (يتحدّث كل ساعة)${loading ? ' — جارٍ التحميل…' : ''}` : '🕐 "قريبة من التأهل" للفريم المختار فقط') : '',
    (fq || fEntry || fAll) ? `النتيجة: <b class="num">${items.length}</b>` : ''].filter(Boolean).join('<br>');
  let lastG = -1;
  $('#list').innerHTML = items.length ? items.map(r => { const g = grp(r), h = g !== lastG && GRP_AR[g] ? `<div class="grph">${GRP_AR[g]}</div>` : ''; lastG = g; return h + card(r, tab === 'n', tab === 'c'); }).join('') : tab === 'c' && !scanning ? '<div class="card empty">لا يوجد نماذج بهذه الشروط الآن — جرّب توسيع الفلتر.</div>' :
    `<div class="card empty">${scanning || S.scans.size < S.coins.length ? 'جارٍ فحص السوق… تظهر الإشارات هنا فور تأهلها' : tab === 'q' ? `لا توجد إشارة مؤهلة الآن.<br><span class="dim">وُجد <span class="num">${all.length}</span> نموذج حي، ولم يجتز أيٌّ منها كل الشروط.</span>` : 'لا يوجد نماذج قريبة الآن.'}</div>`;
}
HS.views.signals = { mount: listMount, unmount: () => { root = null; }, slow: listSlow, onData: (t) => { if (t === 'scan' || t === 'scanDone') listSlow(); } };

/* ================= signal page ================= */
let sroot = null, sig = null, rows = null, cv = null, lastDraw = 0;
function fromParams() {
  const t = (Q.get('t') || '').split(',').map(Number).filter(isFinite);
  const sym = (Q.get('s') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const tf = TF, ts = parseInt(Q.get('ts') || '0', 10) * 1000;
  const pts = [];
  for (const [l, pk, tk] of [['X', 'xp', 'xt'], ['A', 'ap', 'at'], ['B', 'bp', 'bt'], ['C', 'cp', 'ct']])
    if (Q.get(pk) && Q.get(tk)) pts.push({ l, v: +Q.get(pk), t: +Q.get(tk) });
  return { sym, name: Q.get('n') || 'Harmonic', strength: Math.max(0, Math.min(6, parseInt(Q.get('st') || '0', 10))), dir: Q.get('d') === 'B' ? 'Bearish' : 'Bullish',
    e1: +Q.get('e1'), e2: +Q.get('e2'), sl: +Q.get('sl'), targets: t, formedT: ts ? ts - TF_MS[tf] : null, pts, mode: Q.get('m') || 'p', fromBot: true };
}
function fromRec(r) {
  const L = HS.levelsFrom(r);
  return { sym: r.sym, name: r.name, strength: r.strength, dir: r.direction, e1: r.e1, e2: r.e2, sl: r.sl, targets: r.targets, formedT: L.formedT, pts: L.pts, mode: 'p', rec: r, fromBot: false };
}
function matchRec(sg) {
  const sc = S.scans.get(sg.sym); if (!sc) return undefined;
  const tick = S.ticks[sg.sym] || 0;
  return sc.recs.find(r => r.name === sg.name && Math.abs(r.e1 - sg.e1) <= tick / 2 + 1e-12 && Math.abs(r.e2 - sg.e2) <= tick / 2 + 1e-12) || null;
}
function sigMount(el, arg) {
  sroot = el;
  if (arg[0] === '__params') sig = fromParams();
  else {
    const sym = (arg[0] || '').toUpperCase(), e1 = +arg[1];
    const sc = S.scans.get(sym), r = sc && sc.recs.find(x => x.e1 === e1);
    if (!r) { el.innerHTML = `<div class="simple"><div class="card empty">${S.scans.size ? 'هذه الإشارة لم تعد ظاهرة في الفحص الحالي.' : 'جارٍ تحميل الفحص…'}<br><br><a class="btn" href="#/signals">← كل الإشارات</a></div></div>`;
      if (!S.scans.size) HS.views.signal._retry = arg; return; }
    sig = fromRec(r);
  }
  HS.views.signal._retry = null;
  const sym = sig.sym, L = HS.links(sym, TF);
  HS.want([`${sym.toLowerCase()}@kline_${TF}`, `${sym.toLowerCase()}@aggTrade`]);
  S.focus = sym;
  const formedClose = sig.formedT != null ? sig.formedT + TF_MS[TF] : null;
  el.innerHTML = `<div class="simple">
    <div class="card">
      <div class="sig-head"><div class="pair">${base(sym)}<span>/USDT</span></div><span class="badge b-p" id="sgBadge">نموذج استباقي</span></div>
      <div class="row2" style="display:flex;gap:7px;flex-wrap:wrap;margin-top:14px"><span class="pill">${esc(sig.name)}</span><span class="pill">الفريم <span class="num">${TF}</span></span><span class="pill">${sig.dir === 'Bearish' ? 'هابط 🔴' : 'صاعد 🟢'}</span></div>
      <div style="display:flex;align-items:center;gap:10px;margin-top:14px;font-size:13px;color:var(--muted)">القوة ${dots(sig.strength)} <span class="num">${sig.strength}/8</span></div>
      <div class="verify pending" id="verify">⏳ جارٍ التحقق بمحرك V26 داخل متصفحك…</div>
    </div>
    <div class="card"><div class="eyebrow"><span class="dot"></span>السعر الآن <span class="mut num" style="margin-inline-start:auto" id="sgAt"></span></div>
      <div class="live"><div class="state" id="sgState">جارٍ التحميل…</div><div class="bigp" id="sgPrice">—</div></div>
      <div class="meter" style="height:8px;border-radius:6px;background:rgba(255,255,255,.06);margin-top:14px;overflow:hidden;direction:ltr"><span id="sgMeter" style="display:block;height:100%;width:0;background:linear-gradient(90deg,var(--gold),#ffd98a);transition:width .6s"></span></div></div>
    <div class="card" style="padding:12px 6px 10px"><canvas id="cvSig" style="height:440px"></canvas>
      <div class="legend" style="padding:0 10px"><span><i style="background:#60a5fa"></i>النموذج X-A-B-C-D</span><span><i style="background:#f5b942"></i>منطقة الدخول</span><span><i style="background:#4ade80"></i>الأهداف</span><span><i style="background:#fb7185"></i>وقف الخسارة</span><span><i style="background:rgba(96,165,250,.5)"></i>شمعة الإشارة</span></div></div>
    <div class="card"><div class="eyebrow">المستويات</div><div id="sgLevels"></div></div>
    <div class="card"><div class="eyebrow">🕐 وقت صدور الإشارة (إغلاق الشمعة) <span class="num" style="margin-inline-start:auto">${formedClose ? fmtD(formedClose) : ''}</span></div>
      <div class="times">
        <div class="t"><div class="f">🇯🇴</div><div class="c">الأردن</div><div class="h">${formedClose ? fmtT(formedClose, tz.jo) : '—'}</div></div>
        <div class="t"><div class="f">🇪🇬</div><div class="c">مصر</div><div class="h">${formedClose ? fmtT(formedClose, tz.eg) : '—'}</div></div>
        <div class="t"><div class="f">🇮🇶</div><div class="c">العراق</div><div class="h">${formedClose ? fmtT(formedClose, tz.iq) : '—'}</div></div></div></div>
    <div class="apps">
      <a class="app" href="${esc(L.tv.app)}" ${HS.mobile ? '' : 'target="_blank"'}><span class="ic" style="background:#131722">📊</span><div>TradingView<small>الشارت على نفس الفريم</small></div><span class="ar">‹</span></a>
      <a class="app" href="${esc(L.bn.app)}" ${HS.mobile ? '' : 'target="_blank"'}><span class="ic" style="background:#2b2412">🟡</span><div>Binance<small>صفحة التداول الفوري</small></div><span class="ar">‹</span></a>
      ${L.tfHide ? '' : `<a class="app" href="${esc(L.tf.app)}" ${HS.mobile ? '' : 'target="_blank"'}><span class="ic" style="background:#0f2a22">📈</span><div>The Free Chart<small>نفس تخطيط صهيب</small></div><span class="ar">‹</span></a>`}
      <a class="app" href="${esc(L.cv.app)}" target="_blank" rel="noopener"><span class="ic" style="background:#1d1638">📐</span><div>Chartavia<small>شارتافيا</small></div><span class="ar">‹</span></a>
      <a class="app" href="#/terminal" id="toTerm"><span class="ic" style="background:#0b1f3a">⚡</span><div>الترمينال الحي<small>دفتر الأوامر والصفقات لحظة بلحظة</small></div><span class="ar">‹</span></a>
      <a class="app primary" href="${CHANNEL}" target="_blank" rel="noopener">انضم إلى القناة</a>
    </div>
    <div class="halal" style="margin-top:14px">☪️ الحكم الشرعي: مباح ✅</div>
    <div class="foot">كل رقم في هذه الصفحة محسوب داخل جهازك من بيانات Binance العامة — ليست توصية مالية.</div></div>`;
  $('#toTerm').onclick = () => HS.setFocus(sym, sig.rec || null);
  cv = $('#cvSig'); rows = null;
  HS.candles(sym, 1000).then(r => { if (sig && sig.sym === sym) rows = HS.rowsToK(r); });
  renderLevels(); sigSlow();
}
function renderLevels() {
  if (!sig || !$('#sgLevels')) return;
  const avg = (sig.e1 + sig.e2) / 2, best = sig.rec ? sig.rec.best_tp || 0 : 0;
  const out = [];
  sig.targets.slice().reverse().forEach((t, i) => { const k = sig.targets.length - i;
    out.push(`<div class="lv ${k <= best ? 'hit' : ''}"><span class="k"><i style="background:${k <= 4 ? '#4ade80' : 'rgba(74,222,128,.55)'}"></i>T${k}${k <= best ? ' ✓' : ''}</span><span class="v"><span class="pct num">${pc(100 * (t / sig.e1 - 1))}</span><span class="num">${fp(t, sig.sym, true)}</span></span></div>`); });
  out.push(`<div class="lv entry"><span class="k"><i style="background:#f5b942"></i>ENTRY 1</span><span class="v"><span class="pct num"></span><span class="num">${fp(sig.e1, sig.sym, true)}</span></span></div>`);
  out.push(`<div class="lv entry"><span class="k"><i style="background:#f5b942"></i>ENTRY 2</span><span class="v"><span class="pct num">${pc(100 * (sig.e2 / sig.e1 - 1))}</span><span class="num">${fp(sig.e2, sig.sym, true)}</span></span></div>`);
  out.push(`<div class="lv"><span class="k"><i style="background:#fb7185"></i>SL</span><span class="v"><span class="pct num">${pc(100 * (sig.sl / avg - 1))}</span><span class="num">${fp(sig.sl, sig.sym, true)}</span></span></div>`);
  $('#sgLevels').innerHTML = out.join('');
}
function sigSlow() {
  if (!sroot || !sig || !$('#sgState')) return;
  const sym = sig.sym, k = S.kline[sym], p = k ? k.c : S.px[sym];
  // verification against the in-browser engine
  const v = $('#verify');
  if (sig.fromBot) {
    const r = matchRec(sig);
    if (r) { if (!sig.rec) { sig.rec = r; if (!sig.pts.length) sig.pts = HS.levelsFrom(r).pts; if (sig.formedT == null) sig.formedT = HS.levelsFrom(r).formedT; renderLevels(); }
      v.className = 'verify'; v.innerHTML = `✓ مطابق تماماً لمحرك V26 داخل متصفحك — نفس النموذج ونفس المستويات (${r.qualified ? 'مؤهل الآن' : 'لم يعد مؤهلاً'})`; }
    else if (r === null) { v.className = 'verify miss'; v.innerHTML = 'ℹ️ النموذج لم يعد ظاهراً في الفحص الحالي — ربما ألغاه المؤشر (كسر السعر النقطة C) أو تغيّرت حالته.'; }
  } else { v.className = 'verify'; v.innerHTML = `✓ محسوب الآن بمحرك V26 داخل متصفحك من شموع Binance (${sig.rec && sig.rec.qualified ? 'مؤهل' : 'غير مؤهل'})`; }
  if (p == null) return;
  $('#sgPrice').textContent = fp(p, sym);
  $('#sgAt').textContent = fmtT(Date.now(), tz.jo, { second: '2-digit' });
  const d = 100 * (p / sig.e1 - 1), t4 = sig.targets[3];
  let s;
  if (p <= sig.sl) s = 'السعر <b>تحت وقف الخسارة</b>';
  else if (p <= sig.e2) s = 'السعر <b>بين الدخول الثاني والستوب</b>';
  else if (p <= sig.e1) s = 'السعر <b>داخل منطقة الدخول</b>';
  else if (p <= sig.e1 * HS.apexMul()) s = `<b>منطقة APEX</b> — فوق الدخول الأول بـ <b class="num">${d.toFixed(2)}%</b>`;
  else if (t4 && p >= t4) s = 'السعر <b>فوق الهدف الرابع</b>';
  else s = `فوق الدخول الأول بـ <b class="num">${d.toFixed(2)}%</b>`;
  $('#sgState').innerHTML = s;
  const t1 = sig.targets[0]; $('#sgMeter').style.width = Math.max(0, Math.min(100, (t1 - p) / (t1 - sig.e1) * 100)).toFixed(1) + '%';
  const b = $('#sgBadge'); const cat = sig.rec ? sig.rec.category : '';
  if (cat.startsWith('Active')) { b.className = 'badge b-g'; b.textContent = cat === 'Active (Targets Hit)' ? 'تحقق هدف' : 'داخل الصفقة'; }
  else if (sig.mode === 'a' || p <= sig.e1 * HS.apexMul()) { b.className = 'badge b-a'; b.textContent = 'APEX — اقترب من الدخول'; }
  else { b.className = 'badge b-p'; b.textContent = 'نموذج استباقي'; }
}
function sigFrame(t) {
  if (!sroot || !sig || !cv || t - lastDraw < 120) return; lastDraw = t;
  const k = S.kline[sig.sym];
  HS.drawChart(cv, { sym: sig.sym, minBars: 70, candles: rows || [], live: k ? { t: k.t, o: k.o, h: k.h, l: k.l, c: k.c } : null,
    levels: { e1: sig.e1, e2: sig.e2, sl: sig.sl, targets: sig.targets, pts: sig.pts, formedT: sig.formedT }, best: sig.rec ? sig.rec.best_tp || 0 : 0, price: k ? k.c : S.px[sig.sym] });
}
HS.views.signal = { mount: sigMount, unmount: () => { sroot = null; sig = null; }, slow: sigSlow, frame: sigFrame,
  onData: (type) => { const a = HS.views.signal._retry; if (a && type === 'scan' && S.scans.size > 0) { const r = S.scans.get((a[0] || '').toUpperCase()); if (r) sigMount(sroot || $('#app'), a); } } };
})();
