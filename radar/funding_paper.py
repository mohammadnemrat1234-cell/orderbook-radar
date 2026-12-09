# Paper trading of the negative-funding strategy family (spot, long only, permitted coins) - three portfolios side by side:
#   A  original : funding in the coin's lowest 2% of 90 days + BTC above its 50-day average; 3 slots; exit after 72h or at +20%
#   H  hybrid   : A + half of the idle cash in BTC/ETH (each only while above its own 50-day average, volatility-capped)
#   S  safe     : A + the coin itself above its 50-day average + size scaled by how far BTC is above its average
# Plus "shadow" trades: what every signal rejected by the BTC filter would have done (shows what the filter saves).
# Fills are simulated on the REAL Binance spot order book at that moment (walking the levels) with the real 0.1% fee.
import asyncio, math, time, datetime as dt

UNIVERSE = ['ADA', 'ALGO', 'APT', 'AR', 'ARB', 'ATOM', 'AVAX', 'BCH', 'BIO', 'BTC', 'CHZ', 'DASH', 'DOGE', 'DOT', 'EIGEN',
            'ETC', 'ETH', 'FET', 'FIL', 'HBAR', 'ICP', 'KITE', 'LINK', 'LTC', 'NEAR', 'OP', 'ORDI', 'POL', 'RENDER', 'SEI',
            'SOL', 'SUI', 'TAO', 'TIA', 'TON', 'TRX', 'VIRTUAL', 'WLD', 'XLM', 'XPL', 'XRP', 'ZAMA', 'ZEC', 'ZEN', 'ZK', 'ZRO']
FAPI_HOSTS = ['https://fapi.binance.com', 'https://fapi1.binance.com', 'https://fapi2.binance.com', 'https://fapi3.binance.com']
SLOTS = 3; FEE = 0.001; Q = 0.02; LOOKBACK = 90; MIN_DAYS = 60; SMA = 50; TP = 0.20
HOLD_SEC = 3 * 86400; LATE_MAX = 2 * 3600; DAY = 86400
PF = {'A': {'name': 'الأصلية', 'emoji': '🟢'}, 'H': {'name': 'الهجومية', 'emoji': '🔴'}, 'S': {'name': 'الآمنة', 'emoji': '🔵'}}

SCHEMA = '''
CREATE TABLE IF NOT EXISTS pp_pos(id INTEGER PRIMARY KEY AUTOINCREMENT, pf TEXT, kind TEXT, sym TEXT, signal_day TEXT, funding REAL,
  entry_t INTEGER, entry_mid REAL, entry_px REAL, qty REAL, cost REAL, exit_due INTEGER,
  exit_t INTEGER, exit_px REAL, proceeds REAL, pnl_pct REAL, status TEXT, why TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS pp_sig(day TEXT, sym TEXT, funding REAL, qline REAL, pf TEXT, decision TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS pp_eq(t INTEGER, pf TEXT, equity REAL, cash REAL);
'''

def utc_day(ts): return dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime('%Y-%m-%d')
def day_start(day): return int(dt.datetime.strptime(day, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
def amman(ts): return dt.datetime.fromtimestamp(ts, dt.timezone(dt.timedelta(hours=3))).strftime('%d/%m %H:%M')

def quantile(xs, q):
    s = sorted(xs); k = (len(s) - 1) * q; f = math.floor(k); c = min(f + 1, len(s) - 1)
    return s[f] + (s[c] - s[f]) * (k - f)

def walk(levels, usd=None, qty=None):
    got_q = 0.0; spent = 0.0
    for p, q in levels:
        p = float(p); q = float(q)
        take = min(q, (usd - spent) / p) if usd is not None else min(q, qty - got_q)
        got_q += take; spent += take * p
        if (usd is not None and spent >= usd * 0.999999) or (qty is not None and got_q >= qty * 0.999999):
            return got_q, spent / got_q
    return None

class Paper:
    def __init__(self, ctx):
        self.c = ctx; self.db = ctx['db']; self.log = ctx['log']
        self.db.executescript(SCHEMA)
        self.start_usd = float(ctx['E']('PAPER_USD', '1000'))
        for pf in PF:
            if self.kv(f'pp_cash_{pf}') is None:
                self.kvset(f'pp_cash_{pf}', str(self.start_usd)); self.kvset(f'pp_start_{pf}', str(int(time.time())))
        self.status = {'last_run': None, 'error': None}

    # ---------------------------------------------------------------- helpers
    def kv(self, k):
        r = self.db.execute('SELECT v FROM kv WHERE k=?', (k,)).fetchone(); return r[0] if r else None
    def kvset(self, k, v): self.db.execute('INSERT OR REPLACE INTO kv VALUES(?,?)', (k, v))
    def cash(self, pf): return float(self.kv(f'pp_cash_{pf}'))
    def add_cash(self, pf, x): self.kvset(f'pp_cash_{pf}', str(self.cash(pf) + x))
    def universe(self): return [s for s in UNIVERSE if s in self.c['HALAL']()]
    def tg(self, msg, sym=''): self.c['tg'](msg, 'paper', sym)

    async def fget(self, path):
        last = None
        for h in FAPI_HOSTS:
            try:
                async with self.c['http']().get(h + path, timeout=__import__('aiohttp').ClientTimeout(total=20), allow_redirects=False) as r:
                    if r.status == 200: return await r.json()
                    last = f'{r.status} {h}'
            except Exception as e:
                last = f'{type(e).__name__} {h}'
        raise RuntimeError(last)

    async def funding_days(self, sym, end_day):
        t1 = day_start(end_day) + DAY; t0 = t1 - (LOOKBACK + 5) * DAY
        rows = await self.fget(f'/fapi/v1/fundingRate?symbol={sym}USDT&startTime={t0*1000}&endTime={t1*1000-1}&limit=1000')
        days = {}
        for r in rows:
            d = utc_day(r['fundingTime'] // 1000); days[d] = days.get(d, 0.0) + float(r['fundingRate'])
        keys = sorted(days)[-LOOKBACK:]
        return [days[k] for k in keys], keys

    async def closes(self, sym, end_day, n=SMA + 5):
        ks = await self.c['rest'](f'/api/v3/klines?symbol={sym}USDT&interval=1d&endTime={(day_start(end_day)+DAY)*1000-1}&limit={n}')
        return [float(k[4]) for k in ks if utc_day(k[0] // 1000) <= end_day]

    async def trend(self, sym, end_day):
        cl = await self.closes(sym, end_day)
        if len(cl) < SMA: return None
        sma = sum(cl[-SMA:]) / SMA
        rets = [math.log(cl[i] / cl[i - 1]) for i in range(len(cl) - 30, len(cl))]
        m = sum(rets) / len(rets); vol = math.sqrt(sum((r - m) ** 2 for r in rets) / (len(rets) - 1)) * math.sqrt(365)
        return {'up': cl[-1] > sma, 'close': cl[-1], 'sma': sma, 'dist': cl[-1] / sma - 1, 'vol': vol}

    async def book(self, sym): return await self.c['rest'](f'/api/v3/depth?symbol={sym}USDT&limit=1000')
    async def bt(self, sym):
        b = await self.c['rest'](f'/api/v3/ticker/bookTicker?symbol={sym}USDT'); return float(b['bidPrice']), float(b['askPrice'])
    async def mid(self, sym):
        b, a = await self.bt(sym); return (a + b) / 2

    async def buy(self, sym, usd):
        bk = await self.book(sym); m = (float(bk['bids'][0][0]) + float(bk['asks'][0][0])) / 2
        f = walk(bk['asks'], usd=usd * (1 - FEE))
        if not f: raise RuntimeError('دفتر الطلبات رفيع على هالمبلغ')
        return f[0], f[1], m

    async def sell(self, sym, qty):
        bk = await self.book(sym); m = (float(bk['bids'][0][0]) + float(bk['asks'][0][0])) / 2
        f = walk(bk['bids'], qty=qty)
        if not f: raise RuntimeError('دفتر الطلبات رفيع')
        return qty * f[1] * (1 - FEE), f[1], m

    def open_rows(self, pf=None, kind=None):
        q = "SELECT id, pf, kind, sym, qty, cost, entry_px, exit_due, entry_t FROM pp_pos WHERE status='open'"; a = []
        if pf: q += ' AND pf=?'; a.append(pf)
        if kind: q += ' AND kind=?'; a.append(kind)
        return self.db.execute(q, a).fetchall()

    async def equity(self, pf):
        eq = self.cash(pf)
        for _, _, _, sym, qty, cost, epx, _, _ in self.open_rows(pf):
            try: eq += qty * await self.mid(sym)
            except Exception: eq += qty * epx
        return eq

    async def close_row(self, rid, pf, kind, sym, qty, cost, why, note=''):
        proceeds, px, m = await self.sell(sym, qty)
        pnl = (proceeds / cost - 1) * 100
        self.db.execute("UPDATE pp_pos SET exit_t=?, exit_px=?, proceeds=?, pnl_pct=?, status='closed', why=?, note=? WHERE id=?",
                        (int(time.time()), px, proceeds, pnl, why, note, rid))
        if kind != 'shadow': self.add_cash(pf, proceeds)
        return proceeds, px, pnl

    # ---------------------------------------------------------------- exits: 72h and +20% target (checked every minute)
    async def do_exits(self):
        nowt = time.time()
        for rid, pf, kind, sym, qty, cost, epx, due, et in self.open_rows():
            if kind == 'core': continue
            try:
                why = None
                if due <= nowt: why = 'انتهت 72 ساعة'
                else:
                    b, _ = await self.bt(sym)
                    if b >= epx * (1 + TP): why = 'وصل الهدف +20%'
                if not why: continue
                late = int((nowt - due) / 60) if due <= nowt else 0
                proceeds, px, pnl = await self.close_row(rid, pf, kind, sym, qty, cost, why, f'خروج متأخر {late} دقيقة' if late > 10 else '')
                if kind == 'alt':
                    eq = await self.equity(pf)
                    self.tg(f'🧪 {PF[pf]["emoji"]} {PF[pf]["name"]} · بيع {sym} ({why})\nسعر التنفيذ {px:g} من الأوردر بوك الحقيقي\n'
                            f'النتيجة بعد العمولة: {pnl:+.2f}% ({proceeds-cost:+.2f}$)\nرصيد المحفظة: {eq:,.2f}$ (البداية {self.start_usd:,.0f}$)', sym)
            except Exception as e:
                self.status['error'] = f'بيع {sym}: {e}'; self.log.warning('paper exit %s: %s', sym, e)

    # ---------------------------------------------------------------- daily run
    async def run_day(self, d):
        open_t = day_start(d) + DAY; late = time.time() - open_t
        await self.do_exits()
        btc = await self.trend('BTC', d)
        if not btc: raise RuntimeError('ما في بيانات كافية لـ BTC')
        uni = self.universe(); sigs = []; errs = []
        for sym in uni:
            try:
                vals, keys = await self.funding_days(sym, d)
                if not keys or keys[-1] != d or len(vals) < MIN_DAYS: continue
                ql = quantile(vals, Q)
                if vals[-1] < ql: sigs.append((vals[-1], sym, ql))
            except Exception as e: errs.append(f'{sym}: {e}')
            await asyncio.sleep(0.25)
        if len(errs) > len(uni) // 2: raise RuntimeError('ما قدرت أجيب الفاندنج من Binance Futures: ' + errs[0])
        sigs.sort()
        coin_up = {}
        for f, sym, ql in sigs:
            try: t = await self.trend(sym, d); coin_up[sym] = bool(t and t['up'])
            except Exception: coin_up[sym] = False
        summary = {}
        for pf in PF:
            held = {r[3] for r in self.open_rows(pf, 'alt')}; bought = []
            size_mult = 1.0
            if pf == 'S': size_mult = 0.5 + min(max(btc['dist'], 0), 0.10) * 5
            for f, sym, ql in sigs:
                if not btc['up']: dec, why = 'reject', f'BTC تحت متوسط 50 يوم ({btc["close"]:g} < {btc["sma"]:g})'
                elif late > LATE_MAX: dec, why = 'reject', f'السيرفر تأخر {late/3600:.1f} ساعة عن الافتتاح'
                elif pf == 'S' and not coin_up.get(sym): dec, why = 'reject', f'{sym} نفسها تحت متوسط 50 يوم'
                elif sym in held: dec, why = 'reject', 'العملة مفتوحة أصلًا'
                elif len(held) >= SLOTS: dec, why = 'reject', f'الخانات الـ{SLOTS} مليانة'
                else:
                    try:
                        eq = await self.equity(pf); amt = eq / SLOTS * size_mult
                        if self.cash(pf) < amt and pf == 'H': await self.free_core(pf, amt - self.cash(pf))
                        amt = min(amt, self.cash(pf))
                        if amt < 5: raise RuntimeError('ما في كاش كافي')
                        qty, px, m = await self.buy(sym, amt)
                        self.db.execute("INSERT INTO pp_pos(pf,kind,sym,signal_day,funding,entry_t,entry_mid,entry_px,qty,cost,exit_due,status,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,'open',?)",
                                        (pf, 'alt', sym, d, f, int(time.time()), m, px, qty, amt, open_t + HOLD_SEC, f'حجم {size_mult:.0%}' if pf == 'S' else ''))
                        self.add_cash(pf, -amt); held.add(sym); bought.append(sym); dec, why = 'accept', 'شراء'
                        self.tg(f'🧪 {PF[pf]["emoji"]} {PF[pf]["name"]} · شراء {sym}\nفاندنج يوم {d} = {f*100:.4f}% (أدنى 2% لآخر 90 يوم: {ql*100:.4f}%) وBTC فوق متوسطه\n'
                                f'سعر التنفيذ {px:g} من الأوردر بوك الحقيقي · انزلاق {(px/m-1)*100:.3f}% · المبلغ {amt:,.2f}$\n'
                                f'الخروج: عند +20% ({px*1.2:g}) أو {amman(open_t + HOLD_SEC)} بتوقيت عمّان', sym)
                    except Exception as e: dec, why = 'reject', f'خطأ تنفيذ: {e}'
                self.db.execute('INSERT INTO pp_sig VALUES(?,?,?,?,?,?,?)', (d, sym, f, ql, pf, dec, why))
            if pf == 'H': await self.rebalance_core(pf, d)
            eq = await self.equity(pf); self.db.execute('INSERT INTO pp_eq VALUES(?,?,?,?)', (int(time.time()), pf, eq, self.cash(pf)))
            summary[pf] = (bought, eq)
        if not sigs: self.db.execute('INSERT INTO pp_sig VALUES(?,?,?,?,?,?,?)', (d, '-', None, None, '*', 'none', 'ما في ولا عملة فاندنجها ضمن أدنى 2%'))
        # shadow trades: what the rejected signals would have done without the BTC filter
        if sigs and not btc['up'] and late <= LATE_MAX:
            for f, sym, ql in sigs[:SLOTS]:
                try:
                    qty, px, m = await self.buy(sym, 1000 / SLOTS)
                    self.db.execute("INSERT INTO pp_pos(pf,kind,sym,signal_day,funding,entry_t,entry_mid,entry_px,qty,cost,exit_due,status) VALUES('X','shadow',?,?,?,?,?,?,?,?,?,'open')",
                                    (sym, d, f, int(time.time()), m, px, qty, 1000 / SLOTS, open_t + HOLD_SEC))
                except Exception as e: self.log.warning('shadow %s: %s', sym, e)
        if sigs and not any(b for b, _ in summary.values()):
            self.tg(f'🧪 ورقي · يوم {d}: {len(sigs)} إشارة فاندنج ({", ".join(s for _, s, _ in sigs[:8])})، وما انشرى شي.\n'
                    f'السبب: {"BTC تحت متوسط 50 يوم" if not btc["up"] else "شوف الصفحة"}.\n'
                    + ' · '.join(f'{PF[p]["name"]} {e:,.2f}$' for p, (_, e) in summary.items())
                    + ('\n(بنتابع الإشارات المرفوضة كصفقات "ظل" حتى تشوف شو وفّر عليك الفلتر)' if not btc['up'] else ''))
        self.status.update(last_run=int(time.time()), error=None, day=d, btc_up=btc['up'], btc_dist=round(btc['dist'] * 100, 2),
                           signals=len(sigs), bought={p: b for p, (b, _) in summary.items()})

    # ---------------------------------------------------------------- hybrid core (BTC/ETH with half of the idle cash)
    async def free_core(self, pf, need):
        rows = self.open_rows(pf, 'core'); cv = 0; px = {}
        for r in rows: px[r[3]] = await self.mid(r[3]); cv += r[4] * px[r[3]]
        if cv <= 0: return
        frac = min(1.0, need / (cv * (1 - FEE)))
        for rid, _, _, sym, qty, cost, epx, _, _ in rows:
            q = qty * frac
            proceeds, p, m = await self.sell(sym, q); self.add_cash(pf, proceeds)
            if frac >= 0.999: self.db.execute("UPDATE pp_pos SET status='closed', exit_t=?, exit_px=?, proceeds=?, why='تمويل صفقة فاندنج' WHERE id=?", (int(time.time()), p, proceeds, rid))
            else: self.db.execute('UPDATE pp_pos SET qty=?, cost=? WHERE id=?', (qty - q, cost * (1 - frac), rid))

    async def rebalance_core(self, pf, d):
        eq = await self.equity(pf)
        altv = 0
        for r in self.open_rows(pf, 'alt'):
            try: altv += r[4] * await self.mid(r[3])
            except Exception: altv += r[4] * r[6]
        free = eq - altv
        for a in ('BTC', 'ETH'):
            t = await self.trend(a, d)
            rows = self.open_rows(pf, 'core'); row = next((r for r in rows if r[3] == a), None)
            pa = await self.mid(a); cur = row[4] * pa if row else 0
            tgt = 0.25 * min(1.0, 0.5 / t['vol']) * free if t and t['up'] else 0
            if tgt == 0 and row:
                proceeds, p, m = await self.sell(a, row[4]); self.add_cash(pf, proceeds)
                self.db.execute("UPDATE pp_pos SET status='closed', exit_t=?, exit_px=?, proceeds=?, pnl_pct=?, why=? WHERE id=?",
                                (int(time.time()), p, proceeds, (proceeds / row[5] - 1) * 100, f'{a} تحت متوسط 50 يوم', row[0]))
                self.tg(f'🧪 🔴 الهجومية · بيع كل {a} لأنه سكّر تحت متوسط 50 يوم ({proceeds-row[5]:+.2f}$)', a)
            elif abs(tgt - cur) > 0.05 * eq:
                if tgt > cur:
                    amt = min(tgt - cur, self.cash(pf))
                    if amt < 5: continue
                    qty, p, m = await self.buy(a, amt); self.add_cash(pf, -amt)
                    if row: self.db.execute('UPDATE pp_pos SET qty=qty+?, cost=cost+? WHERE id=?', (qty, amt, row[0]))
                    else: self.db.execute("INSERT INTO pp_pos(pf,kind,sym,signal_day,entry_t,entry_mid,entry_px,qty,cost,exit_due,status) VALUES(?,?,?,?,?,?,?,?,?,?,'open')",
                                          (pf, 'core', a, d, int(time.time()), m, p, qty, amt, 0))
                else:
                    q = (cur - tgt) / pa; proceeds, p, m = await self.sell(a, q); self.add_cash(pf, proceeds)
                    self.db.execute('UPDATE pp_pos SET qty=qty-?, cost=cost*? WHERE id=?', (q, 1 - q / row[4], row[0]))

    async def loop(self):
        await asyncio.sleep(20)
        while True:
            try:
                await self.do_exits()
                nowt = time.time(); d = utc_day(nowt - DAY)
                if nowt % DAY >= 120 and self.kv('pp_lastday') != d:
                    await self.run_day(d); self.kvset('pp_lastday', d)
            except Exception as e:
                self.status['error'] = str(e)[:300]; self.log.warning('paper: %s', e)
                await asyncio.sleep(900)
            await asyncio.sleep(60)

    # ---------------------------------------------------------------- page data
    async def api(self):
        out = []
        for pf in PF:
            pos = []
            for rid, _, kind, sym, qty, cost, epx, due, et in self.open_rows(pf):
                try: m = await self.mid(sym)
                except Exception: m = None
                pos.append({'kind': kind, 'sym': sym, 'entry_t': et, 'entry_px': epx, 'cost': round(cost, 2), 'mid': m, 'exit_due': due,
                            'pnl_pct': round((qty * m * (1 - FEE) / cost - 1) * 100, 2) if m and cost else None})
            closed = [dict(zip(['kind', 'sym', 'signal_day', 'funding', 'entry_t', 'entry_px', 'exit_t', 'exit_px', 'cost', 'proceeds', 'pnl_pct', 'why', 'note'], r))
                      for r in self.db.execute("SELECT kind, sym, signal_day, funding, entry_t, entry_px, exit_t, exit_px, cost, proceeds, pnl_pct, why, note FROM pp_pos WHERE pf=? AND status='closed' ORDER BY exit_t DESC LIMIT 200", (pf,))]
            alts = [c for c in closed if c['kind'] == 'alt']
            eq = await self.equity(pf)
            out.append({'pf': pf, 'name': PF[pf]['name'], 'emoji': PF[pf]['emoji'], 'equity': round(eq, 2), 'cash': round(self.cash(pf), 2),
                        'ret_pct': round((eq / self.start_usd - 1) * 100, 2), 'trades': len(alts),
                        'win_pct': round(100 * sum(1 for c in alts if (c['pnl_pct'] or 0) > 0) / len(alts)) if alts else None,
                        'open': pos, 'closed': closed, 'started': int(float(self.kv(f'pp_start_{pf}') or 0))})
        shadow_open = [{'sym': r[3], 'entry_t': r[8], 'entry_px': r[6], 'exit_due': r[7]} for r in self.open_rows('X', 'shadow')]
        shadow = [dict(zip(['sym', 'signal_day', 'funding', 'entry_px', 'exit_px', 'pnl_pct', 'why'], r))
                  for r in self.db.execute("SELECT sym, signal_day, funding, entry_px, exit_px, pnl_pct, why FROM pp_pos WHERE kind='shadow' AND status='closed' ORDER BY exit_t DESC LIMIT 100")]
        sig = [dict(zip(['day', 'sym', 'funding', 'qline', 'pf', 'decision', 'reason'], r))
               for r in self.db.execute('SELECT * FROM pp_sig ORDER BY day DESC, funding, pf LIMIT 400')]
        return {'start_usd': self.start_usd, 'portfolios': out, 'shadow': shadow, 'shadow_open': shadow_open, 'signals': sig, 'status': self.status}
