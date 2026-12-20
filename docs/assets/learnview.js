/* Views for paper bot 3 (the learner, on the paper page) and bot 4 (the researcher, on the lab page). */
(function () {
'use strict';
const { S, $, esc, fmtT } = HS;
const usd = v => (v >= 0 ? '+' : '−') + '$' + Math.abs(v).toFixed(2);
const pct = (a, b) => ((a / b - 1) * 100 >= 0 ? '+' : '') + ((a / b - 1) * 100).toFixed(1) + '%';
const day = t => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Amman', day: '2-digit', month: 'short' }).format(new Date(t));
const when = t => day(t) + ' ' + fmtT(t);
function waiting() {
  if (S.learnErr) return `<div class="note rtl">⚠️ ${esc(S.learnErr)}</div>`;
  if (HS.TF !== '1h' && !S.paperAt) return '<div class="note rtl">البوت المتعلّم بيشتغل على فريم الساعة بس (إنت هلأ على ' + HS.TF + '). <button class="btn" onclick="HS.setTF(\'1h\')" style="margin-top:8px">⏱️ حوّل لفريم الساعة</button></div>';
  return `<div class="note rtl">⏳ ${S.phase === 'learn' ? 'الطاولة بتدرس التاريخ ساعة بساعة… (أول مرة ممكن تاخد دقيقة على الجوال)' : 'بانتظار تحميل الشموع وإعادة تشغيل الإشارات…'}</div>`;
}

/* ---------- bot 3 ---------- */
HS.renderLearn = function (box) {
  if (!box) return;
  const L = S.learn;
  const head = `<div class="simple" style="max-width:none"><div class="card"><h1>🧠 البوت الورقي 3 — المتعلّم</h1>
    <div class="lead">بيمشي على التاريخ <b>ساعة بساعة</b>، وبكل ساعة بيعرف بس نتائج الصفقات اللي خلصت قبلها — فأرباحه <b>صادقة</b>. قبل كل صفقة بتتشاور <b>طاولة من 7 أعضاء</b> (مراقب السوق، خبير التداول، الإحصائي، الناقد، مدير المخاطر، المحاسب، الحَكَم). بيتداول إشارات صهيب و4 عائلات أفكار على العملات المباحة بس، وما بيبعت إشي للقناة.</div>
    <div class="note" style="margin-top:10px">رصيد <b class="num">$1,000</b> · مخاطرة <b class="num">1%</b> بالصفقة (سقف <b class="num">2%</b>، و<b class="num">0.25%</b> قبل ما يوثق) · <b class="num">5</b> مقاعد · أقصى مخاطرة مفتوحة <b class="num">5%</b> · حد يومي <b class="num">3%</b> · كابح طوارئ <b class="num">15%</b> · عمولة <b class="num">0.1%</b> + انزلاق <b class="num">0.05%</b> بكل جهة</div></div></div>`;
  if (!L || !L.ok) { box.innerHTML = head + waiting(); return; }
  const eq = L.eq + (L.unreal || 0), closed = L.nClosed, wr = closed ? (100 * L.wins / closed).toFixed(0) + '%' : '—';
  const k = (l, v, s, c) => `<div class="kpi"><div class="l">${l}</div><div class="v ${c || ''}">${v}</div><div class="s">${s || ''}</div></div>`;
  const tr = L.trades.slice(0, 40).map((t, i) => `<details class="lrn-t"><summary><span class="num">${when(t.t)}</span> <b class="coin" data-coin="${t.sym}">${t.sym.replace('USDT', '')}</b> <span class="${t.usd >= 0 ? 'up' : 'dn'} num">${t.open ? '⏳ ' : ''}${usd(t.usd)} (${t.r > 0 ? '+' : ''}${t.r}R)</span><div class="mut" style="font-size:12px">${esc(t.v)} · ${esc(t.plan)} · مخاطرة ${t.riskPct}% · حجم $${t.notional}</div></summary><pre class="lrn-note">${esc(t.note)}</pre></details>`).join('');
  const rej = L.rejectedSample.slice(0, 15).map(d => `<div class="lrn-r"><span class="num">${when(d.t)}</span> <b class="coin" data-coin="${d.sym}">${d.sym.replace('USDT', '')}</b> <span class="mut">${esc(d.v)}</span><br>❌ ${esc(d.why)} · <span class="${d.r > 0 ? 'up' : 'dn'}">النتيجة كانت ${d.r > 0 ? '+' : ''}${d.r}R</span></div>`).join('');
  const lg = L.log.slice(0, 25).map(x => `<div class="lrn-r"><span class="num">${day(x.t)}</span> ${x.note ? esc(x.note) : (x.on.length ? '✅ صارت مثبتة: ' + x.on.map(esc).join(' | ') : '') + (x.on.length && x.off.length ? '<br>' : '') + (x.off.length ? '⛔ بطّلت تنفع: ' + x.off.map(esc).join(' | ') : '')}</div>`).join('');
  const AR = { observer: '🔭 مراقب السوق', expert: '📈 خبير التداول', statistician: '🧮 الإحصائي', critic: '🧐 الناقد', accountant: '🧾 المحاسب' };
  const mem = L.members.map(m => `<tr><td>${AR[m.m]}</td><td class="r num">${m.acc}%</td><td class="r num">${m.w}</td></tr>`).join('');
  box.innerHTML = head + `<div class="kgrid">
      ${k('الرصيد', '$' + eq.toFixed(2), pct(eq, L.start) + ' منذ ' + day(L.from), eq >= L.start ? 'up' : 'dn')}
      ${k('لو اشتريت بيتكوين وتركتها', '$' + (L.btcHold ?? 0).toFixed(2), L.btcHold ? pct(L.btcHold, L.start) : '')}
      ${k('كل إشارات صهيب بنفس المخاطرة', '$' + L.base.toFixed(2), pct(L.base, L.start))}
      ${k('الصفقات', L.nTrades, `نجاح ${wr} · مفتوحة ${L.open}`)}
      ${k('فرص رفضتها الطاولة', L.rejected, `منها ${L.missedWinners} كانت ستربح أكثر من 1R`)}
      ${k('السوق الآن', '', esc(L.regimeNow))}
    </div>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">L1</span><span class="t">EQUITY</span><span class="ar">الرصيد مقارنة بالبيتكوين وإشارات صهيب</span></div><canvas id="cvLrn" style="height:220px;padding:0 10px 10px"></canvas>
      <div class="legend" style="padding:0 14px 12px;direction:ltr"><span><i style="background:#22d3ee"></i>bot 3</span><span><i style="background:#f5b942"></i>BTC hold</span><span><i style="background:#a78bfa"></i>Suhaib all signals</span></div></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">L2</span><span class="t">TRADES</span><span class="ar">الصفقات ونقاش الطاولة (اضغط على الصفقة)</span></div><div style="padding:6px 12px 12px">${tr || '<div class="mut">—</div>'}</div></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">L3</span><span class="t">REJECTED</span><span class="ar">فرص رفضها — وشو كان صار فيها</span></div><div style="padding:6px 12px 12px">${rej || '<div class="mut">—</div>'}</div></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">L4</span><span class="t">JOURNAL</span><span class="ar">سجل التطوّر: شو تعلّم وشو بطّل يستعمل</span></div><div style="padding:6px 12px 12px">${lg || '<div class="mut">لسا ما تغيّر إشي</div>'}</div></section>
    <section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">L5</span><span class="t">COUNCIL</span><span class="ar">الطاولة: مين رأيه أصح (الحَكَم بيعطيه وزن أكبر)</span></div><div class="scroll"><table class="tbl"><thead><tr><th>العضو</th><th class="r">دقة رأيه</th><th class="r">وزنه</th></tr></thead><tbody>${mem}</tbody></table></div></section>
    <div class="note rtl">الفترة ${day(L.from)} ← ${day(L.to)} · ${L.coins} عملة · ${L.cands.toLocaleString()} فرصة درسها · ${L.variants} قاعدة · حُسب على جهازك بـ ${(L.ms / 1000).toFixed(1)} ثانية. كل ما فتحت الموقع بيكمّل من البيانات الجديدة.</div>`;
  drawLrn($('#cvLrn', box), L.curve);
};
function drawLrn(cv, C) {
  if (!cv || !C || C.length < 2) return;
  const dpr = Math.min(2, devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const keys = [['eq', '#22d3ee'], ['btc', '#f5b942'], ['base', '#a78bfa']];
  let lo = Infinity, hi = -Infinity; for (const c of C) for (const [k] of keys) if (c[k] != null) { lo = Math.min(lo, c[k]); hi = Math.max(hi, c[k]); }
  const pad = (hi - lo) * 0.08 || 10; lo -= pad; hi += pad;
  const x = i => 8 + i / (C.length - 1) * (W - 60), y = v => 8 + (hi - v) / (hi - lo) * (H - 26);
  g.strokeStyle = 'rgba(130,150,200,.25)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, y(1000)); g.lineTo(W - 50, y(1000)); g.stroke(); g.setLineDash([]);
  for (const [k, col] of keys) { g.strokeStyle = col; g.lineWidth = k === 'eq' ? 2 : 1.3; g.beginPath(); let st = false; C.forEach((c, i) => { if (c[k] == null) return; st ? g.lineTo(x(i), y(c[k])) : g.moveTo(x(i), y(c[k])); st = true; }); g.stroke();
    const last = C[C.length - 1][k]; if (last != null) { g.fillStyle = col; g.font = '600 10px JetBrains Mono'; g.fillText('$' + last.toFixed(0), W - 48, y(last) + 3); } }
  g.fillStyle = '#5a6480'; g.font = '10px JetBrains Mono'; g.fillText(day(C[0].t), 8, H - 4); g.fillText(day(C[C.length - 1].t), W - 110, H - 4);
}

/* ---------- bot 4: the researcher ---------- */
HS.renderResearch = function (box) {
  if (!box) return;
  const L = S.learn;
  const head = `<section class="panel" style="margin-bottom:12px"><div class="ph"><span class="n">R</span><span class="t">RESEARCHER · BOT 4</span><span class="ar">الباحث: القواعد اللي اكتشفها</span></div><div style="padding:10px 14px">
    <div class="note rtl" style="margin-bottom:8px">الباحث بيشوف كل فرصة بالتاريخ وشو صار بعدها، وبيطلّع قواعد. <b>ما إله أرباح</b> لأنه بيشوف المستقبل. الحكم الصادق عليه: <b>آخر 30 يوم مخبّاة</b> عنه — اختار أفضل خروج من الفترة اللي قبلها، وبعدين جرّبناه على الشهر المخبّى. <b>R</b> = مضاعف المخاطرة بعد العمولة (+1R يعني ربحت قد ما خاطرت).</div>`;
  if (!L || !L.ok) { box.innerHTML = head + waiting() + '</div></section>'; return; }
  const sR = v => v == null ? '—' : `<b class="num ${v > 0 ? 'up' : 'dn'}">${v > 0 ? '+' : ''}${v}R</b>`;
  const rows = L.rules.map(r => `<div class="lrn-r">${r.active ? '✅ ' : ''}<b>${esc(r.desc)}</b>${r.gen ? ` <span class="chip">جيل ${r.gen}</span>` : ''}
    <div class="mut" style="font-size:12px">${esc(r.plan)}${r.bestReg ? '<br>أحسن سوق: ' + esc(r.bestReg) : ''}${r.worstReg ? '<br>أسوأ سوق: ' + esc(r.worstReg) : ''}</div>
    <div>الدراسة: ${sR(r.trainR)} <span class="mut">(${r.trainN} صفقة)</span> · الشهر المخبّى: ${sR(r.testR)} <span class="mut">(${r.testN} صفقة${r.testWin != null ? '، نجاح ' + r.testWin + '%' : ''})</span></div></div>`).join('');
  box.innerHTML = head + rows + `
    <div class="note rtl" style="margin-top:8px">✅ = قاعدة البوت 3 واثق فيها هلأ. قارن "الدراسة" مع "الشهر المخبّى": القاعدة الحقيقية بتضل رابحة بالاثنين.</div></div></section>`;
};
})();
