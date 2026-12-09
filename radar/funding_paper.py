# Paper trading of the "negative funding + BTC uptrend" strategy (spot, long only, permitted coins).
# Tested 2022-2026: buy coins whose daily funding is in their lowest 2% of the last 90 days, only while
# BTC closed above its 50-day average; 3 slots; hold 72h. Fills are simulated on the REAL Binance spot
# order book at that moment (walking the levels), with the real 0.1% taker fee each side.
import asyncio, json, math, time, datetime as dt

UNIVERSE = ['ADA', 'ALGO', 'APT', 'AR', 'ARB', 'ATOM', 'AVAX', 'BCH', 'BIO', 'BTC', 'CHZ', 'DASH', 'DOGE', 'DOT', 'EIGEN',
            'ETC', 'ETH', 'FET', 'FIL', 'HBAR', 'ICP', 'KITE', 'LINK', 'LTC', 'NEAR', 'OP', 'ORDI', 'POL', 'RENDER', 'SEI',
            'SOL', 'SUI', 'TAO', 'TIA', 'TON', 'TRX', 'VIRTUAL', 'WLD', 'XLM', 'XPL', 'XRP', 'ZAMA', 'ZEC', 'ZEN', 'ZK', 'ZRO']
FAPI_HOSTS = ['https://fapi.binance.com', 'https://fapi1.binance.com', 'https://fapi2.binance.com', 'https://fapi3.binance.com']  # global Binance (not binance.us)
SLOTS = 3; FEE = 0.001; Q = 0.02; LOOKBACK = 90; MIN_DAYS = 60; SMA = 50
HOLD_SEC = 3 * 86400          # entry at day open (00:00 UTC) -> exit at 00:00 UTC three days later (= close of 3rd daily candle)
LATE_MAX = 2 * 3600           # if the server was down at the open, still enter up to 2h late, never later
DAY = 86400

SCHEMA = '''
CREATE TABLE IF NOT EXISTS paper_pos(id INTEGER PRIMARY KEY AUTOINCREMENT, sym TEXT, signal_day TEXT, funding REAL, qline REAL,
  entry_t INTEGER, entry_mid REAL, entry_px REAL, qty REAL, cost REAL, exit_due INTEGER,
  exit_t INTEGER, exit_mid REAL, exit_px REAL, proceeds REAL, pnl_pct REAL, status TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS paper_sig(day TEXT, sym TEXT, funding REAL, qline REAL, decision TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS paper_eq(t INTEGER, equity REAL, cash REAL, open INTEGER);
'''

def utc_day(ts): return dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime('%Y-%m-%d')
def day_start(day): return int(dt.datetime.strptime(day, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())

def quantile(xs, q):  # same as pandas rolling().quantile (linear interpolation)
    s = sorted(xs); k = (len(s) - 1) * q; f = math.floor(k); c = min(f + 1, len(s) - 1)
    return s[f] + (s[c] - s[f]) * (k - f)

def walk(levels, usd=None, qty=None):
    """Fill against real book levels [[price, qty], ...]. Returns (filled_qty, avg_price) or None if the book is too thin."""
    got_q = 0.0; spent = 0.0
    for p, q in levels:
        p = float(p); q = float(q)
        if usd is not None:
            take = min(q, (usd - spent) / p)
        else:
            take = min(q, qty - got_q)
        got_q += take; spent += take * p
        if (usd is not None and spent >= usd * 0.999999) or (qty is not None and got_q >= qty * 0.999999):
            return got_q, spent / got_q
    return None

class Paper:
    def __init__(self, ctx):
        self.c = ctx; self.db = ctx['db']; self.log = ctx['log']
        self.db.executescript(SCHEMA)
        self.start_usd = float(ctx['E']('PAPER_USD', '10000'))
        if self.kv('paper_cash') is None:
            self.kvset('paper_cash', str(self.start_usd)); self.kvset('paper_start', str(int(time.time())))
        self.status = {'last_run': None, 'error': None}

    def kv(self, k):
        r = self.db.execute('SELECT v FROM kv WHERE k=?', (k,)).fetchone(); return r[0] if r else None
    def kvset(self, k, v): self.db.execute('INSERT OR REPLACE INTO kv VALUES(?,?)', (k, v))
    @property
    def cash(self): return float(self.kv('paper_cash'))
    def universe(self): return [s for s in UNIVERSE if s in self.c['HALAL']()]

    async def get(self, path):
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
        """Daily sums of funding for the LOOKBACK days ending end_day (inclusive)."""
        t1 = day_start(end_day) + DAY; t0 = t1 - (LOOKBACK + 5) * DAY
        rows = await self.get(f'/fapi/v1/fundingRate?symbol={sym}USDT&startTime={t0*1000}&endTime={t1*1000-1}&limit=1000')
        days = {}
        for r in rows:
            d = utc_day(r['fundingTime'] // 1000); days[d] = days.get(d, 0.0) + float(r['fundingRate'])
        keys = sorted(days)[-LOOKBACK:]
        return [days[k] for k in keys], keys

    async def btc_up(self, end_day):
        ks = await self.c['rest'](f'/api/v3/klines?symbol=BTCUSDT&interval=1d&endTime={(day_start(end_day)+DAY)*1000-1}&limit={SMA+5}')
        cl = [float(k[4]) for k in ks if utc_day(k[0] // 1000) <= end_day]
        if len(cl) < SMA: return None, None, None
        sma = sum(cl[-SMA:]) / SMA
        return cl[-1] > sma, cl[-1], sma

    async def book(self, sym):
        return await self.c['rest'](f'/api/v3/depth?symbol={sym}USDT&limit=1000')

    async def mid(self, sym):
        b = await self.c['rest'](f'/api/v3/ticker/bookTicker?symbol={sym}USDT')
        return (float(b['bidPrice']) + float(b['askPrice'])) / 2

    def open_pos(self):
        return self.db.execute("SELECT id, sym, qty, cost, entry_px, exit_due, entry_t FROM paper_pos WHERE status='open'").fetchall()

    async def equity(self):
        eq = self.cash
        for pid, sym, qty, cost, epx, due, et in self.open_pos():
            try: eq += qty * await self.mid(sym)
            except Exception: eq += qty * epx
        return eq

    # ------------------------------------------------------------ exits
    async def do_exits(self):
        nowt = time.time()
        for pid, sym, qty, cost, epx, due, et in self.open_pos():
            if due > nowt: continue
            try:
                bk = await self.book(sym); m = (float(bk['bids'][0][0]) + float(bk['asks'][0][0])) / 2
                f = walk(bk['bids'], qty=qty)
                if not f: raise RuntimeError('دفتر الطلبات رفيع')
                _, px = f; proceeds = qty * px * (1 - FEE); pnl = (proceeds / cost - 1) * 100
                late = int((nowt - due) / 60)
                note = f'خروج متأخر {late} دقيقة' if late > 10 else ''
                self.db.execute("UPDATE paper_pos SET exit_t=?, exit_mid=?, exit_px=?, proceeds=?, pnl_pct=?, status='closed', note=COALESCE(note,'')||? WHERE id=?",
                                (int(nowt), m, px, proceeds, pnl, (' · ' + note) if note else '', pid))
                self.kvset('paper_cash', str(self.cash + proceeds))
                eq = await self.equity()
                self.c['tg'](f'🧪 ورقي · بيع {sym}\nسعر التنفيذ {px:g} (من الأوردر بوك الحقيقي) · انزلاق {(m/px-1)*100:.3f}%\n'
                             f'النتيجة بعد العمولة: {pnl:+.2f}% ({proceeds-cost:+.2f}$)\nرصيد المحفظة الورقية: {eq:,.2f}$ (البداية {self.start_usd:,.0f}$)'
                             + (f'\n{note}' if note else ''), 'paper', sym)
            except Exception as e:
                self.status['error'] = f'بيع {sym}: {e}'; self.log.warning('paper exit %s: %s', sym, e)

    # ------------------------------------------------------------ daily signal + entries
    async def run_day(self, d):
        """d = the UTC day that just closed. Signals use only data up to the end of d; entries at the open of d+1."""
        open_t = day_start(d) + DAY
        await self.do_exits()
        up, bc, bs = await self.btc_up(d)
        uni = self.universe(); sigs = []; errs = []
        for sym in uni:
            try:
                vals, keys = await self.funding_days(sym, d)
                if not keys or keys[-1] != d or len(vals) < MIN_DAYS: continue
                ql = quantile(vals, Q)
                if vals[-1] < ql: sigs.append((vals[-1], sym, ql))
            except Exception as e:
                errs.append(f'{sym}: {e}')
            await asyncio.sleep(0.25)
        if len(errs) > len(uni) // 2:
            raise RuntimeError('ما قدرت أجيب الفاندنج من Binance Futures: ' + errs[0])
        sigs.sort()
        held = {r[1] for r in self.open_pos()}
        late = time.time() - open_t
        bought = []; rejected = []
        for f, sym, ql in sigs:
            if up is None: dec, why = 'reject', 'ما في بيانات كافية لمتوسط BTC'
            elif not up: dec, why = 'reject', f'BTC تحت متوسط 50 يوم ({bc:g} < {bs:g})'
            elif late > LATE_MAX: dec, why = 'reject', f'السيرفر تأخر {late/3600:.1f} ساعة عن الافتتاح'
            elif sym in held: dec, why = 'reject', 'العملة مفتوحة أصلًا'
            elif len(held) >= SLOTS: dec, why = 'reject', f'الخانات الـ{SLOTS} مليانة'
            else:
                try:
                    eq = await self.equity(); amt = min(self.cash, eq / SLOTS)
                    if amt < 10: raise RuntimeError('ما في كاش كافي')
                    bk = await self.book(sym); m = (float(bk['bids'][0][0]) + float(bk['asks'][0][0])) / 2
                    fl = walk(bk['asks'], usd=amt * (1 - FEE))
                    if not fl: raise RuntimeError('دفتر الطلبات رفيع على هالمبلغ')
                    qty, px = fl; et = int(time.time())
                    self.db.execute("INSERT INTO paper_pos(sym,signal_day,funding,qline,entry_t,entry_mid,entry_px,qty,cost,exit_due,status,note) VALUES(?,?,?,?,?,?,?,?,?,?,'open',?)",
                                    (sym, d, f, ql, et, m, px, qty, amt, open_t + HOLD_SEC, f'متأخر {int(late/60)} دقيقة' if late > 600 else ''))
                    self.kvset('paper_cash', str(self.cash - amt)); held.add(sym)
                    dec, why = 'accept', 'شراء'; bought.append(sym)
                    self.c['tg'](f'🧪 ورقي · شراء {sym}\nالسبب: فاندنج يوم {d} = {f*100:.4f}% (أقل من أدنى 2% لآخر 90 يوم: {ql*100:.4f}%)، وBTC فوق متوسط 50 يوم.\n'
                                 f'سعر التنفيذ {px:g} (من الأوردر بوك الحقيقي) · انزلاق {(px/m-1)*100:.3f}% · المبلغ {amt:,.2f}$ + عمولة 0.1%\n'
                                 f'الخروج تلقائي: {utc_day(open_t + HOLD_SEC)} 03:00 بتوقيت عمّان', 'paper', sym)
                except Exception as e:
                    dec, why = 'reject', f'خطأ تنفيذ: {e}'
            self.db.execute('INSERT INTO paper_sig VALUES(?,?,?,?,?,?)', (d, sym, f, ql, dec, why))
            if dec == 'reject': rejected.append((sym, why))
        if not sigs:
            self.db.execute('INSERT INTO paper_sig VALUES(?,?,?,?,?,?)', (d, '-', None, None, 'none', 'ما في ولا عملة فاندنجها ضمن أدنى 2%'))
        eq = await self.equity()
        self.db.execute('INSERT INTO paper_eq VALUES(?,?,?,?)', (int(time.time()), eq, self.cash, len(held)))
        if rejected and not bought:
            why = rejected[0][1] if len({w for _, w in rejected}) == 1 else 'أسباب مختلفة (شوف الصفحة)'
            self.c['tg'](f'🧪 ورقي · يوم {d}: {len(rejected)} إشارة فاندنج سالب ({", ".join(s for s, _ in rejected[:8])}) انرفضت.\nالسبب: {why}\nرصيد المحفظة: {eq:,.2f}$', 'paper')
        self.status.update(last_run=int(time.time()), error=None, day=d, btc_up=up, signals=len(sigs), bought=bought)

    async def loop(self):
        await asyncio.sleep(20)
        while True:
            try:
                await self.do_exits()
                nowt = time.time(); d = utc_day(nowt - DAY)
                if nowt % DAY >= 120 and self.kv('paper_lastday') != d:
                    await self.run_day(d); self.kvset('paper_lastday', d)
            except Exception as e:
                self.status['error'] = str(e)[:300]; self.log.warning('paper: %s', e)
                await asyncio.sleep(900)   # back off; never hammer Binance
            await asyncio.sleep(60)

    async def api(self):
        pos = []
        for pid, sym, qty, cost, epx, due, et in self.open_pos():
            try: m = await self.mid(sym)
            except Exception: m = None
            pos.append({'sym': sym, 'entry_t': et, 'entry_px': epx, 'cost': round(cost, 2), 'mid': m, 'exit_due': due,
                        'pnl_pct': round((qty * m * (1 - FEE) / cost - 1) * 100, 2) if m else None})
        closed = [dict(zip(['sym', 'signal_day', 'funding', 'entry_t', 'entry_px', 'exit_t', 'exit_px', 'cost', 'proceeds', 'pnl_pct', 'note'], r))
                  for r in self.db.execute("SELECT sym, signal_day, funding, entry_t, entry_px, exit_t, exit_px, cost, proceeds, pnl_pct, note FROM paper_pos WHERE status='closed' ORDER BY exit_t DESC LIMIT 200")]
        sig = [dict(zip(['day', 'sym', 'funding', 'qline', 'decision', 'reason'], r))
               for r in self.db.execute('SELECT * FROM paper_sig ORDER BY day DESC, funding LIMIT 300')]
        eq = await self.equity()
        n = len(closed); wins = sum(1 for c in closed if c['pnl_pct'] > 0)
        return {'start_usd': self.start_usd, 'started': int(float(self.kv('paper_start') or 0)), 'equity': round(eq, 2), 'cash': round(self.cash, 2),
                'ret_pct': round((eq / self.start_usd - 1) * 100, 2), 'trades': n, 'win_pct': round(100 * wins / n) if n else None,
                'open': pos, 'closed': closed, 'signals': sig, 'status': self.status, 'universe': self.universe(),
                'rules': {'slots': SLOTS, 'fee_pct': FEE * 100, 'q': Q, 'lookback_days': LOOKBACK, 'hold_h': HOLD_SEC // 3600, 'sma': SMA}}
