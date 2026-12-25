/* Arabic option: translates the site's English labels (terminal, paper, platform, lab) into Arabic.
 * Numbers, prices, coin names and charts stay as they are. Choice is kept on this device (button "ع / EN"). */
(function () {
'use strict';
const KEY = 'hs_lang';
let lang = 'en';
try { lang = localStorage.getItem(KEY) || ((navigator.language || '').toLowerCase().startsWith('ar') ? 'ar' : 'en'); } catch (e) {}

const D = {
  // header / status
  'STRATEGY · V55 · LIVE': 'الاستراتيجية · V55 · مباشر', 'CONNECTING': 'جارٍ الاتصال', 'LIVE': 'مباشر', 'SYNC': 'مزامنة',
  // terminal
  'SCANNED': 'تم فحصها', 'PATTERNS': 'النماذج', 'QUALIFIED': 'المؤهلة', 'APEX ZONE': 'منطقة APEX', 'BTC 24H': 'بيتكوين 24 س',
  'BREADTH': 'اتساع السوق', 'STREAM': 'البث', 'LATENCY': 'زمن الاستجابة', 'SCAN': 'فحص', 'STRENGTH': 'القوة', 'STOP': 'الستوب',
  'R:R': 'العائد/المخاطرة', 'SIGNALS': 'الإشارات', 'SCANNER PIPELINE': 'خط الفحص', 'LAST SCAN': 'آخر فحص', 'NEXT SCAN': 'الفحص القادم',
  'REJECTED · STRENGTH': 'مرفوض · القوة', 'REJECTED · STOP / R:R': 'مرفوض · الستوب / العائد', 'live harmonic patterns': 'نماذج هارمونيك حية',
  'pairs up / down 24h': 'عملات صاعدة / هابطة 24 س', 'VOLUME 1M': 'الحجم دقيقة', 'TRADES/MIN': 'صفقات/دقيقة', 'TAKER BUY': 'شراء السوق',
  'IMBALANCE': 'عدم التوازن', 'AVG 24H': 'متوسط 24 س', 'TOP': 'الأعلى', 'BOTTOM': 'الأدنى', 'VERIFIED': 'موثّق', 'REAL CANDLES': 'شموع حقيقية',
  'REAL OUTCOMES': 'نتائج حقيقية', 'ORDER BOOK': 'دفتر الأوامر', 'TRADES': 'الصفقات', 'JOURNAL': 'السجل', 'CORRELATION': 'الارتباط',
  // paper
  'BALANCE': 'الرصيد', 'EQUITY': 'القيمة الحالية', 'NET P&L': 'صافي الربح', 'TP1 HIT RATE': 'نسبة الوصول للهدف 1', 'CLOSED / OPEN': 'مغلقة / مفتوحة',
  'AVG CLOSED TRADE': 'متوسط الصفقة المغلقة', 'MAX DRAWDOWN': 'أقصى تراجع', 'EQUITY CURVE': 'منحنى الرصيد', 'OPEN POSITIONS': 'الصفقات المفتوحة',
  'PENDING ORDERS': 'أوامر بانتظار الدخول', 'CLOSED TRADES': 'الصفقات المغلقة', 'BOT 2 · TRADES': 'صفقات البوت 2', 'realized': 'محقق',
  'with open positions (live)': 'مع الصفقات المفتوحة (حي)', 'after fees': 'بعد العمولة', 'peak to trough': 'من القمة للقاع',
  'coin': 'العملة', 'pattern': 'النموذج', 'signal': 'الإشارة', 'entry': 'الدخول', 'filled': 'المنفّذ', 'live': 'حي', 'P&L': 'الربح', 'status': 'الحالة',
  'distance': 'المسافة', 'closed': 'أغلقت', 'result': 'النتيجة', 'net': 'الصافي', 'best TP': 'أعلى هدف', 'strength': 'القوة',
  // platform page
  'Bot 1': 'البوت 1', 'Bot 2': 'البوت 2', '24h High': 'أعلى 24 س', '24h Low': 'أدنى 24 س', '24h Vol (USDT)': 'حجم 24 س (USDT)', 'Price': 'السعر',
  'Amount': 'الكمية', 'Balance': 'الرصيد', 'Available': 'المتاح', 'In positions': 'داخل الصفقات', 'Unrealized': 'غير محقق', 'Today (closed)': 'اليوم (مغلق)',
  'Since start': 'منذ البداية', 'Entry 1': 'الدخول 1', 'Entry 2': 'الدخول 2', 'Stop': 'الستوب', 'Open Orders': 'الأوامر المفتوحة', 'Positions': 'المراكز',
  'History': 'السجل', 'Entry': 'الدخول', 'Mark': 'السعر الحالي', 'Size': 'المبلغ', 'Pattern': 'النموذج', 'Limit / Buy': 'شراء محدد', 'Long · Spot': 'شراء · فوري',
  'Closed · Profit': 'مغلقة · ربح', 'Closed · Loss': 'مغلقة · خسارة', 'No open orders': 'لا أوامر مفتوحة', 'No open positions': 'لا صفقات مفتوحة',
  'No trades yet': 'لا صفقات بعد', 'to entry': 'للدخول',
  // lab
  'PATTERNS STUDIED': 'النماذج المدروسة', 'qualified + not qualified': 'المؤهلة وغير المؤهلة', 'FILLED': 'دخلت', 'entry 1 reached': 'وصل الدخول 1',
  'RESOLVED': 'انحسمت', 'TP1 reached or trade closed': 'وصل الهدف 1 أو أغلقت', 'ALL · TP1 RATE': 'الكل · نسبة الهدف 1', 'BOT RULES · SIGNALS': 'شروط البوت · الإشارات',
  'BOT · TP1 RATE': 'البوت · نسبة الهدف 1', 'BOT · AVG NET': 'البوت · متوسط الصافي', 'MODEL AUC': 'دقة النموذج AUC', 'BY STRENGTH': 'حسب القوة',
  'BY PATTERN': 'حسب النموذج', 'BY SESSION (UTC)': 'حسب الجلسة (UTC)', 'BY R:R TO TP1': 'حسب العائد للهدف 1', 'BY DISTANCE TO E1 AT SIGNAL': 'حسب البعد عن الدخول عند الإشارة',
  'BY BTC 24H': 'حسب بيتكوين 24 س', 'ALL PATTERNS': 'كل النماذج', 'COUNCIL': 'المجلس', 'REJECTED': 'المرفوضة', 'RESEARCHER · BOT 4': 'الباحث · البوت 4',
  'needs more data': 'يحتاج بيانات أكثر', 'not qualified': 'غير مؤهل', 'qualified': 'مؤهل', 'resolved': 'انحسمت', 'avg net': 'متوسط الصافي',
  'syncing candles': 'مزامنة الشموع', 'Binance WebSocket live': 'بث Binance المباشر', 'Binance REST': 'اتصال Binance', 'msg/s': 'رسالة/ث', 'idle': 'جاهز',
  'train n': 'عدد التدريب', 'test n': 'عدد الاختبار', 'BTC hold': 'الاحتفاظ ببيتكوين', 'Suhaib all signals': 'كل إشارات صهيب',
};
const R = [   // dynamic phrases
  [/^(\d+) new this hour$/, '$1 جديدة هذه الساعة'], [/^last scan (.+)$/, 'آخر فحص $1'], [/^(\d+)\/(\d+) resolved$/, '$1/$2 انحسمت'],
  [/^(\d+) filled · (\d+) cancelled$/, '$1 دخلت · $2 ألغيت'], [/^(\d+) pending$/, '$1 بالانتظار'], [/^(\d+) closed, after fees$/, '$1 مغلقة، بعد العمولة'],
  [/^(\d+) resolved$/, '$1 انحسمت'], [/^avg net (.+)$/, 'متوسط الصافي $1'], [/^Paper Wallet · Bot (\d)$/, 'المحفظة الورقية · البوت $1'],
  [/^open: (.+)$/, 'مفتوح: $1'], [/^within ([\d.]+)% of entry 1$/, 'ضمن $1% من الدخول 1'],
  [/^strength ≥(\d+) · stop ([\d.]+)–([\d.]+)% · R:R ≥([\d.]+)$/, 'القوة ≥$1 · الستوب $2–$3% · العائد ≥$4'], [/^(\d+) closed · (\d+) open$/, '$1 مغلقة · $2 مفتوحة'],
];
const tr = t => { const k = t.trim(); if (!k) return null; if (D[k]) return t.replace(k, D[k]); for (const [re, to] of R) if (re.test(k)) return t.replace(k, k.replace(re, to)); return null; };
const SKIP = new Set(['SCRIPT', 'STYLE', 'CANVAS', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'svg']);
function walk(node) {
  if (lang !== 'ar' || !node) return;
  if (node.nodeType === 3) { const o = tr(node.nodeValue); if (o != null && o !== node.nodeValue) node.nodeValue = o; return; }
  if (node.nodeType !== 1 || SKIP.has(node.nodeName)) return;
  const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentNode && SKIP.has(n.parentNode.nodeName)) ? 2 : 1 });
  let n; while ((n = w.nextNode())) { const o = tr(n.nodeValue); if (o != null && o !== n.nodeValue) n.nodeValue = o; }
}
// translate right away (before the browser paints): waiting for the next frame showed the English text for one frame,
// so every live refresh made the page jump up and down (the "shaking" on phones)
const obs = new MutationObserver(ms => {
  if (lang !== 'ar') return;
  const q = new Set();
  for (const m of ms) { if (m.type === 'characterData') q.add(m.target); else m.addedNodes.forEach(x => q.add(x)); }
  q.forEach(walk);
});
function apply() {
  document.documentElement.dataset.ui = lang;
  const b = document.getElementById('langBtn'); if (b) b.textContent = lang === 'ar' ? 'EN' : 'ع';
  if (lang === 'ar') walk(document.body);
}
window.addEventListener('DOMContentLoaded', () => {
  const b = document.getElementById('langBtn');
  if (b) b.onclick = () => { lang = lang === 'ar' ? 'en' : 'ar'; try { localStorage.setItem(KEY, lang); } catch (e) {} if (lang === 'en') location.reload(); else apply(); };
  obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  apply();
});
window.HS = window.HS || {}; window.HS.lang = () => lang;
})();
