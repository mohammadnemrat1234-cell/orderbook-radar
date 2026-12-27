/* Settings page: edits docs/settings.json in the GitHub repo. The Telegram bot re-reads that file every
 * 5 minutes and the site uses it for its own scanner, so channel, site, paper trading and lab stay identical.
 * Saving needs the owner's GitHub token (kept only in this browser). Visitors can only read. */
(function () {
'use strict';
const { $, esc } = HS;
const REPO = 'mohammadnemrat1234-cell/orderbook-radar', PATH = 'docs/settings.json';
const API = `https://api.github.com/repos/${REPO}/contents/${PATH}`;
const TK = 'hsi.ghtoken';
const TFS = [['5m', '5 دقائق'], ['15m', '15 دقيقة'], ['30m', '30 دقيقة'], ['1h', 'ساعة'], ['2h', 'ساعتين'], ['4h', '4 ساعات'], ['1d', 'يوم']];
const IV_L = ['Off', '1-Target Rebound', '2-Target Rebound', '3-Target Rebound', '4-Target Rebound'];
const NAMES = ['Gartley', 'Bat', 'Alt Bat', 'Butterfly', 'Shark', 'Crab', 'Deep Crab', 'Lightning Bolt'];
const tokenGet = () => { try { return localStorage.getItem(TK) || ''; } catch (e) { return ''; } };
const tokenSet = v => { try { v ? localStorage.setItem(TK, v) : localStorage.removeItem(TK); } catch (e) {} };
let root = null, cur = null, sha = null;

const b64 = s => btoa(unescape(encodeURIComponent(s)));
const unb64 = s => decodeURIComponent(escape(atob(s.replace(/\n/g, ''))));

async function load() {
  // GitHub API = the newest saved version (the site's own copy can be ~1 minute behind after a save)
  try {
    const h = { Accept: 'application/vnd.github+json' }; const t = tokenGet(); if (t) h.Authorization = 'Bearer ' + t;
    const r = await fetch(API + '?t=' + Date.now(), { headers: h, cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json(); sha = j.sha; return JSON.parse(unb64(j.content));
  } catch (e) {
    const r = await fetch('settings.json?t=' + Date.now(), { cache: 'no-store' }); sha = null; return r.json();
  }
}

const row = (label, help, ctl) => `<div class="setrow"><div><div class="sl">${label}</div>${help ? `<div class="sh">${help}</div>` : ''}</div><div class="sc">${ctl}</div></div>`;
const num = (id, v, step, min, max, unit) => `<span class="inp"><input id="${id}" type="number" inputmode="decimal" value="${v}" step="${step}" min="${min}" max="${max}">${unit ? `<i>${unit}</i>` : ''}</span>`;
const sel = (id, v, opts) => `<select id="${id}">${opts.map(([val, txt]) => `<option value="${val}"${String(val) === String(v) ? ' selected' : ''}>${txt}</option>`).join('')}</select>`;
const sw = (id, on) => `<label class="sw"><input id="${id}" type="checkbox"${on ? ' checked' : ''}><span></span></label>`;

function render() {
  const c = cur, t = tokenGet();
  root.innerHTML = `<div class="simple settings">
  <div class="card"><h1>⚙️ الإعدادات</h1>
    <div class="lead">هذه الإعدادات يقرأها <b>بوت القناة</b> تلقائياً كل 5 دقائق، ويستخدمها <b>الموقع</b> نفسه (الإشارات، التداول الورقي، المختبر) — بدون كولاب وبدون كود.</div>
    <div class="eyebrow" style="margin:10px 0 0">آخر حفظ: <span class="num">${esc(c.updated || '—')}</span></div></div>

  <div class="card"><div class="eyebrow">📡 القناة</div>
    ${row('إرسال الإشارات للقناة', 'إيقاف مؤقت لكل رسائل الإشارات الجديدة', sw('channel_on', c.channel_on !== false))}
    <div class="sl" style="margin:12px 0 8px">الفريمات</div>
    <div class="pats">${TFS.map(([f, n]) => `<label class="chip"><input type="checkbox" data-tf="${f}"${(c.timeframes || ['1h']).includes(f) ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div>
    <div class="sh" style="margin:6px 0 4px">كل فريم إضافي يزيد عمل البوت (مناسب لكولاب؛ على السيرفر يُفضّل الساعة فقط)</div>
    ${row('أقل قوة لرسالة Entry 1', 'النماذج الاستباقية تنزل بأي قوة؛ رسالة Entry 1 (اللي تنقلها لقناة VIP) فقط من هذه القوة وفوق', sel('min_strength', c.min_strength, [0, 1, 2, 3, 4, 5, 6, 7, 8].map(x => [x, x + " / 8"])))}
    ${row('أقل ستوب', '% من متوسط الدخول', num('min_stop_loss', c.min_stop_loss, 0.1, 0, 50, '%'))}
    ${row('أعلى ستوب', '% من متوسط الدخول', num('max_stop_loss', c.max_stop_loss, 0.1, 0.1, 50, '%'))}
    ${row('Target Rebound', 'إلغاء النموذج قبل الدخول إذا ارتد السعر هذا العدد من الأهداف', sel('prospective_invalidation', c.prospective_invalidation || '3-Target Rebound', IV_L.map(x => [x, x])))}
    ${row('أقل عائد/مخاطرة', 'للهدف الأول', sel('minimum_rrr', c.minimum_rrr, [['All Ratios', 'أي نسبة'], ['1:1', '1 : 1'], ['1.5:1', '1.5 : 1'], ['2:1', '2 : 1'], ['2.5:1', '2.5 : 1'], ['3:1', '3 : 1']]))}
    ${row('Prospective Threshold', 'متى يظهر النموذج الاستباقي (1 = اختراق مستوى 1 من تصحيح BC)', sel('prospective_threshold', c.prospective_threshold, [[0.382, '0.382'], [0.5, '0.5'], [0.618, '0.618'], [0.886, '0.886'], [1, '1'], [1.13, '1.13']]))}
    ${row('تنبيهات تغيّر القوة', 'رد قصير ⬆️/⬇️ على رسالة القوة عند ارتفاع أو انخفاض مجموعها (رسالة القوة تُعدَّل دائماً)', sw('upgrade_alerts', c.upgrade_alerts !== false))}
    ${row('الإشارات الفائتة عند إعادة التشغيل', 'آخر كم ساعة', num('catchup_hours', c.catchup_hours, 1, 0, 48, 'ساعة'))}
    <div class="sl" style="margin:12px 0 8px">النماذج المفعّلة</div>
    <div class="pats">${NAMES.map(n => `<label class="chip"><input type="checkbox" data-p="${esc(n)}"${(c.patterns || NAMES).includes(n) ? ' checked' : ''}><span>${esc(n)}</span></label>`).join('')}</div></div>


  <div class="card"><div class="eyebrow">💰 التداول الحقيقي (إن كانت مفاتيح باينانس مضافة للبوت)</div>
    ${row('فتح صفقات جديدة', 'إيقاف = لا صفقات جديدة؛ المفتوحة تبقى محمية بالستوب والأهداف', sw('trading_on', c.trading_on !== false))}
    ${row('المبلغ لكل إشارة', 'نصفه عند الدخول 1 ونصفه عند الدخول 2', num('trade_usdt', c.trade_usdt, 1, 6, 100000, '$'))}
    ${row('أقصى صفقات مفتوحة', '', num('max_open_trades', c.max_open_trades, 1, 1, 50, ''))}
    ${row('حد الخسارة اليومي', 'بعده لا صفقات جديدة حتى اليوم التالي', num('daily_max_loss_usdt', c.daily_max_loss_usdt, 1, 0.5, 1000000, '$'))}
    <div class="note">مفاتيح باينانس لا تُكتب هنا أبداً — تبقى داخل البوت فقط.</div></div>

  <div class="card"><div class="eyebrow">💾 حفظ إعدادات القناة</div>
    <div class="note">أي شخص يستطيع التعديل. عند الضغط على <b>حفظ</b> يفتح بوت تيليجرام ← اضغط <b>Start / ابدأ</b> إن ظهر ← يُطبَّق التعديل على القناة فوراً، ويُرسَل <b>إشعار بالتعديل</b> في القناة باسم من عدّل وما الذي تغيّر.</div>
    <button id="tgsave" class="app primary" style="width:100%;justify-content:center;margin-top:12px">💾 حفظ الإعدادات</button>
    <div id="tgmsg" class="note" style="margin-top:8px;text-align:center"></div></div>

  <details class="card"><summary class="eyebrow" style="cursor:pointer">🔐 لصاحب القناة: حفظ إعدادات التداول الحقيقي بمفتاح GitHub</summary>
    <div class="note">${t ? '✅ مفتاح GitHub محفوظ على هذا الجهاز.' : 'إعدادات التداول الحقيقي (المبلغ، عدد الصفقات، حد الخسارة) تحتاج مفتاح GitHub مرة واحدة على هذا الجهاز (يبقى في متصفحك فقط).'}</div>
    ${t ? '' : `<input id="tok" class="tok" type="password" placeholder="github_pat_..." autocomplete="off">
    <div class="note" style="margin-top:6px">طريقة إنشائه: <a class="lnk" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a> ← Repository access: <b>Only select repositories</b> ← <b>orderbook-radar</b> ← Permissions: <b>Contents = Read and write</b> ← Generate.</div>`}
    <button id="save" class="app" style="width:100%;justify-content:center;margin-top:12px">🔐 حفظ بالمفتاح</button>
    <div id="msg" class="note" style="margin-top:8px;text-align:center"></div>
    ${t ? '<button id="forget" class="btn" style="margin-top:6px">نسيان المفتاح من هذا الجهاز</button>' : ''}</details></div>`;
  $('#save', root).onclick = save;
  $('#tgsave', root).onclick = tgSave;
  const f = $('#forget', root); if (f) f.onclick = () => { tokenSet(''); render(); };
}

function collect() {
  const v = id => $('#' + id, root);
  const n = id => parseFloat(v(id).value);
  const out = Object.assign({}, cur, {
    channel_on: v('channel_on').checked, upgrade_alerts: v('upgrade_alerts').checked, trading_on: v('trading_on').checked,
    min_strength: parseInt(v('min_strength').value, 10), min_stop_loss: n('min_stop_loss'), max_stop_loss: n('max_stop_loss'),
    minimum_rrr: v('minimum_rrr').value, prospective_threshold: parseFloat(v('prospective_threshold').value),
    catchup_hours: n('catchup_hours'), prospective_invalidation: v('prospective_invalidation').value,
    trade_usdt: n('trade_usdt'), max_open_trades: Math.round(n('max_open_trades')),
    daily_max_loss_usdt: n('daily_max_loss_usdt'),
    timeframes: [...root.querySelectorAll('[data-tf]')].filter(x => x.checked).map(x => x.dataset.tf),
    patterns: [...root.querySelectorAll('[data-p]')].filter(x => x.checked).map(x => x.dataset.p),
  });
  const bad = [];
  for (const k of ['min_stop_loss', 'max_stop_loss', 'catchup_hours', 'trade_usdt', 'max_open_trades', 'daily_max_loss_usdt'])
    if (!isFinite(out[k])) bad.push(k);
  if (out.min_stop_loss >= out.max_stop_loss) bad.push('أقل ستوب يجب أن يكون أصغر من أعلى ستوب');
  if (!out.timeframes.length) bad.push('اختر فريماً واحداً على الأقل');
  if (!out.patterns.length) bad.push('فعّل نموذجاً واحداً على الأقل');
  if (out.trade_usdt < 6) bad.push('المبلغ لكل إشارة 6$ على الأقل');
  return { out, bad };
}

const BOT_USER = 'Harmonic_strategy_bot';
const RRR_L = ['All Ratios', '1:1', '1.5:1', '2:1', '2.5:1', '3:1'], TH_L = [0.382, 0.5, 0.618, 0.886, 1, 1.13], TF_L = TFS.map(x => x[0]);
function tgSave() {
  const msg = $('#tgmsg', root), { out, bad } = collect();
  if (bad.length) { msg.textContent = '⚠️ ' + bad.join(' — '); return; }
  const mask = (all, on) => all.reduce((a, x, i) => a | (on.includes(x) ? 1 << i : 0), 0);
  const same = (x, y) => Array.isArray(x) ? [...x].sort().join() === [...(y || [])].sort().join() : String(x) === String(y);
  const F = [['c', 'channel_on', o => o.channel_on ? 1 : 0], ['m', 'min_strength', o => o.min_strength], ['r', 'minimum_rrr', o => Math.max(0, RRR_L.indexOf(o.minimum_rrr))],
    ['l', 'min_stop_loss', o => Math.round(o.min_stop_loss * 10)], ['h', 'max_stop_loss', o => Math.round(o.max_stop_loss * 10)],
    ['t', 'timeframes', o => mask(TF_L, o.timeframes)], ['p', 'patterns', o => mask(NAMES, o.patterns)], ['d', 'prospective_threshold', o => Math.max(0, TH_L.indexOf(+o.prospective_threshold))],
    ['u', 'upgrade_alerts', o => o.upgrade_alerts ? 1 : 0], ['k', 'catchup_hours', o => Math.round(o.catchup_hours)], ['a', 'apex_near_pct', o => Math.round(o.apex_near_pct * 100)], ['x', 'apex_stop_target', o => o.apex_stop_target], ['i', 'prospective_invalidation', o => Math.max(0, IV_L.indexOf(o.prospective_invalidation))]];
  const old = Object.assign({}, HS.BOT, HS.SET, cur);
  const p = 'set' + F.filter(([, k]) => !same(out[k], old[k])).map(([c, , fn]) => c + fn(out)).join('');   // send only what was changed
  if (p === 'set') { msg.textContent = 'ℹ️ لم تغيّر أي إعداد بعد.'; return; }
  const money = ['trading_on', 'trade_usdt', 'max_open_trades', 'daily_max_loss_usdt'].some(k => String(out[k]) !== String(cur[k]));
  msg.innerHTML = '📲 جارٍ فتح تيليجرام… اضغط <b>Start / ابدأ</b> إن ظهر، وسيصلك تأكيد الحفظ.' + (money ? '<br>⚠️ تغييرات التداول الحقيقي لا تُحفظ من هنا (تحتاج مفتاح صاحب القناة).' : '');
  HS.applySettings(Object.assign({}, cur, out, { trading_on: cur.trading_on, trade_usdt: cur.trade_usdt, max_open_trades: cur.max_open_trades, daily_max_loss_usdt: cur.daily_max_loss_usdt }));
  const url = 'https://t.me/' + BOT_USER + '?start=' + p;
  try { if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openTelegramLink) { Telegram.WebApp.openTelegramLink(url); return; } } catch (e) {}
  location.href = url;
}

async function save() {
  const msg = $('#msg', root), btn = $('#save', root);
  const tokIn = $('#tok', root); if (tokIn && tokIn.value.trim()) tokenSet(tokIn.value.trim());
  const t = tokenGet();
  if (!t) { msg.textContent = 'ضع مفتاح GitHub أولاً.'; return; }
  const { out, bad } = collect();
  if (bad.length) { msg.textContent = '⚠️ ' + bad.join(' — '); return; }
  out.updated = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Amman' }).replace(' ', 'T') + '+03:00';
  btn.disabled = true; msg.textContent = 'جارٍ الحفظ…';
  try {
    const h = { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' };
    const g = await fetch(API + '?t=' + Date.now(), { headers: h, cache: 'no-store' });
    if (g.status === 401 || g.status === 403) throw new Error('المفتاح غير صالح أو لا يملك صلاحية Contents');
    if (g.ok) sha = (await g.json()).sha;
    const body = { message: 'settings: updated from the website', content: b64(JSON.stringify(out, null, 2) + '\n') };
    if (sha) body.sha = sha;
    const r = await fetch(API, { method: 'PUT', headers: h, body: JSON.stringify(body) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error((r.status === 401 || r.status === 403 || r.status === 404) ? 'المفتاح غير صالح أو لا يملك صلاحية Contents على orderbook-radar' : (e.message || r.status)); }
    sha = (await r.json()).content.sha; cur = out;
    HS.applySettings(out);
    msg.innerHTML = '✅ تم الحفظ. البوت يطبّقها خلال 5 دقائق. <b>أعد فتح الموقع</b> ليُعاد الفحص بالإعدادات الجديدة.';
  } catch (e) {
    msg.textContent = '❌ لم يتم الحفظ: ' + e.message;
  } finally { btn.disabled = false; }
}

async function mount(el) {
  root = el;
  el.innerHTML = '<div class="simple"><div class="card"><h1>⚙️ الإعدادات</h1><div class="lead">جارٍ التحميل…</div></div></div>';
  try { cur = await load(); } catch (e) { cur = Object.assign({}, HS.BOT, HS.SET); }
  if (root === el) render();
}
HS.views.settings = { mount, unmount: () => { root = null; } };
})();
