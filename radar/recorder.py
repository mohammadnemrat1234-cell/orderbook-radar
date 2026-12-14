"""Order-book radar recorder + web API (single asyncio process).

- Watches Binance SPOT order books (diff depth @100ms) for coins in coins.txt (permitted list only).
- Detects walls and classifies them: new -> real (>= REAL_SEC) ; ends as spoof / eaten / out.
- Records every wall (>= 5s life) to SQLite with price outcomes after 5/15/60 min.
- Stores 1m candles (reusable data).
- Watch set = pinned (search) + crash coins (24h <= -CRASH_PCT) + top volume, max MAX_WATCH.
- Telegram: SEND-ONLY alerts (never getUpdates -> never conflicts with another bot using the same token).
- Optional CoinGlass levels proxy/log from the user's own bot API (COINGLASS_URL).
"""
import asyncio, json, math, os, sqlite3, time, logging, statistics, signal
from pathlib import Path
import aiohttp
from aiohttp import web

BASE = Path(__file__).resolve().parent.parent

def load_env():
    f = BASE / '.env'
    if f.exists():
        for line in f.read_text(encoding='utf-8').splitlines():
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
load_env()
E = os.environ.get
PORT = int(E('PORT', '8765')); HOST = E('HOST', '127.0.0.1')
MAX_WATCH = int(E('MAX_WATCH', '10'))          # order books watched normally (top 24h volume)
MAX_EXTRA = int(E('MAX_EXTRA', '5'))            # extra room for crash coins / searched coins
DEPTH_STREAM = E('DEPTH_STREAM', 'depth')       # 'depth' = 1s updates (light), 'depth@100ms' = heavy
ANALYSE_SEC = float(E('ANALYSE_SEC', '1'))
GUARD = E('GUARD', '1') == '1'   # give way to other bots on the shared server
REAL_SEC = int(E('REAL_SEC', '120'))
WALL_MULT = float(E('WALL_MULT', '5'))
MIN_WALL_USD = float(E('MIN_WALL_USD', '3000'))
SPOOF_MIN_SEC = int(E('SPOOF_MIN_SEC', '30'))
LOCAL_WIN = int(E('LOCAL_WIN', '10'))   # buckets each side (0.1% each) for local median
CRASH_PCT = float(E('CRASH_PCT', '7'))
TG_TOKEN = E('TG_TOKEN', ''); TG_CHAT = E('TG_CHAT', '')
TG_CRASH = E('TG_CRASH', '1') == '1'; TG_SPOOF = E('TG_SPOOF', '0') == '1'   # off: 6-month test found no edge in spoofs
TG_SPOOF_MIN_USD = float(E('TG_SPOOF_MIN_USD', '50000'))
TG_TREND = E('TG_TREND', '1') == '1'   # alert when BTC/ETH cross the 50-day average (the only edge that held 3 years)
VOL_DROP = float(E('VOL_DROP', '0.4'))  # liquidity within 1% falls this much in 2 min -> big-move warning
TG_MENU = E('TG_MENU', '1') == '1'   # Telegram menu button (only in TG_CHAT) that opens the site
COINGLASS_URL = E('COINGLASS_URL', '').rstrip('/')
CG_LOG_MIN = int(E('CG_LOG_MIN', '0'))
ADMIN_TOKEN = E('ADMIN_TOKEN', '')
PORTAL_USER = E('PORTAL_USER', ''); PORTAL_PASS = E('PORTAL_PASS', '')
DATA = BASE / 'data'; DATA.mkdir(exist_ok=True)
WS_URLS = ['wss://data-stream.binance.vision/stream', 'wss://stream.binance.com:9443/stream']
REST_URLS = ['https://data-api.binance.vision', 'https://api.binance.com']
BUCKET = 0.001; RANGE = 0.05

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger('radar')
import collections as _col
LOG_RING = _col.deque(maxlen=400)
class _Ring(logging.Handler):
    def emit(self, r): LOG_RING.append(self.format(r))
_rh = _Ring(); _rh.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s')); logging.getLogger().addHandler(_rh)
now = time.time

# ---------------------------------------------------------------- storage
db = sqlite3.connect(DATA / 'radar.db', isolation_level=None, check_same_thread=False)
db.execute('PRAGMA journal_mode=WAL'); db.execute('PRAGMA synchronous=NORMAL')
db.executescript('''
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, sym TEXT, side TEXT, px REAL, usd_max REAL,
  t_first INTEGER, t_real INTEGER, t_end INTEGER, state TEXT, dist_end REAL, px_end REAL, thr REAL,
  p5 REAL, p15 REAL, p60 REAL, hi60 REAL, lo60 REAL, done INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ev_sym_t ON events(sym, t_first);
CREATE INDEX IF NOT EXISTS ev_done ON events(done, t_end);
CREATE TABLE IF NOT EXISTS candles(sym TEXT, t INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL, PRIMARY KEY(sym, t));
CREATE TABLE IF NOT EXISTS alerts(t INTEGER, kind TEXT, sym TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS cg_levels(sym TEXT, t INTEGER, price REAL, below TEXT, above TEXT, ratio REAL);
CREATE TABLE IF NOT EXISTS crashes(sym TEXT, t INTEGER, price REAL, chg REAL);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS vol(sym TEXT, t INTEGER, side TEXT, px REAL, dpct REAL, absmove60 REAL);
''')
db.execute("UPDATE events SET t_end=?, state='restart' WHERE t_end IS NULL", (int(now()),))

# ---------------------------------------------------------------- permitted list
COINS_FILE = BASE / 'coins.txt'
def read_coins():
    out = []
    if COINS_FILE.exists():
        for line in COINS_FILE.read_text(encoding='utf-8').splitlines():
            s = line.split('#')[0].strip().upper()
            if s.endswith('USDT'): s = s[:-4]
            if s and s.isalnum() and s not in out: out.append(s)
    return out
HALAL = read_coins()

# ---------------------------------------------------------------- state
class Wall:
    __slots__ = ('wid', 'side', 'px', 'usd', 'max', 'first', 't_real', 'state', 'touched', 'db_id', 'thr')
    def __init__(s, wid, side, px, usd, t, thr):
        s.wid, s.side, s.px, s.usd, s.max, s.first, s.thr = wid, side, px, usd, usd, t, thr
        s.t_real = None; s.state = 'new'; s.touched = 0; s.db_id = None

class Coin:
    def __init__(s, sym):
        s.sym = sym; s.bids = {}; s.asks = {}; s.last_u = None; s.synced = False; s.buf = []
        s.price = 0.0; s.tick_lo = math.inf; s.tick_hi = 0.0; s.k = None
        s.walls = {}; s.thr = 0.0; s.imb = (0.0, 0.0); s.last_prune = 0; s.snap_pending = False
        s.d1 = _col.deque(maxlen=400); s.vol = None; s.vol_db = 0

coins = {}            # sym -> Coin (watched)
tick = {}             # sym -> dict(c, o, q, chg)
pinned = {}           # sym -> expiry
crash = {}            # sym -> dict(t, price, chg)
snap_q = asyncio.Queue()
tg_q = asyncio.Queue()
ws_cmd = asyncio.Queue()
wake = asyncio.Event()
cg_cache = {}
last_spoof_alert = {}
crash_sent = []; crash_pending = []
eff_watch = MAX_WATCH; guard_state = {'mode': 'normal', 'load_per_core': None, 'mem_avail_mb': None}
STARTED = now()
http = None
PUBLIC_URL = ''

# ---------------------------------------------------------------- REST helper
async def rest(path):
    last = None
    for b in REST_URLS:
        try:
            async with http.get(b + path, timeout=aiohttp.ClientTimeout(total=20)) as r:
                if r.status == 200: return await r.json()
                last = f'{b} {r.status}'
        except Exception as e:
            last = f'{b} {type(e).__name__}'
    raise RuntimeError(last)

# ---------------------------------------------------------------- order book
def apply(c, d):
    for p, q in d['b']:
        p = float(p); q = float(q)
        if q == 0: c.bids.pop(p, None)
        else: c.bids[p] = q
    for p, q in d['a']:
        p = float(p); q = float(q)
        if q == 0: c.asks.pop(p, None)
        else: c.asks[p] = q
    c.last_u = d['u']

def on_depth(c, d):
    if not c.synced:
        c.buf.append(d)
        if len(c.buf) > 3000: c.buf = c.buf[-1500:]
        return
    if d['u'] <= c.last_u: return
    if not (d['U'] <= c.last_u + 1 <= d['u']):
        log.warning('%s gap -> resync', c.sym); resync(c); c.buf.append(d); return
    apply(c, d)

def resync(c):
    c.synced = False; c.buf = []
    if not c.snap_pending: c.snap_pending = True; snap_q.put_nowait(c.sym)

async def snapshot_worker():
    while True:
        sym = await snap_q.get()
        c = coins.get(sym)
        if not c: continue
        c.snap_pending = False
        try:
            s = await rest(f'/api/v3/depth?symbol={sym}USDT&limit=1000')
            L = s['lastUpdateId']
            c.bids = {float(p): float(q) for p, q in s['bids']}
            c.asks = {float(p): float(q) for p, q in s['asks']}
            c.last_u = L
            buf = [d for d in c.buf if d['u'] > L]; c.buf = []
            if buf and buf[0]['U'] > L + 1:
                log.warning('%s snapshot too old, retry', sym); resync(c)
            else:
                for d in buf:
                    if d['U'] <= c.last_u + 1 <= d['u'] or d['U'] == c.last_u + 1: apply(c, d)
                c.synced = True
                log.info('%s synced (%d bids, %d asks)', sym, len(c.bids), len(c.asks))
        except Exception as e:
            log.warning('snapshot %s failed: %s', sym, e); await asyncio.sleep(5); resync(c)
        await asyncio.sleep(1.5)       # spread REST weight (50 per call)

def prune(c):
    if not c.price: return
    lo, hi = c.price * 0.92, c.price * 1.08
    c.bids = {p: q for p, q in c.bids.items() if p >= lo}
    c.asks = {p: q for p, q in c.asks.items() if p <= hi}

# ---------------------------------------------------------------- candles
def on_kline(c, k):
    t = k['t'] // 1000; o, h, l, cl, v = float(k['o']), float(k['h']), float(k['l']), float(k['c']), float(k['v'])
    if c.k and c.k[0] == t:
        if l < c.k[3]: c.tick_lo = min(c.tick_lo, l)
        if h > c.k[2]: c.tick_hi = max(c.tick_hi, h)
    else:
        c.tick_lo = min(c.tick_lo, l); c.tick_hi = max(c.tick_hi, h)
    c.tick_lo = min(c.tick_lo, cl); c.tick_hi = max(c.tick_hi, cl)
    c.k = (t, o, h, l, cl, v); c.price = cl
    if k['x']:
        db.execute('INSERT OR REPLACE INTO candles VALUES(?,?,?,?,?,?,?)', (c.sym, t, o, h, l, cl, v))

async def backfill(sym):
    r = db.execute('SELECT MAX(t) FROM candles WHERE sym=?', (sym,)).fetchone()[0]
    start = max((r + 60) if r else 0, int(now()) - 3 * 86400)
    n = 0
    while start < now() - 60 and n < 5:
        try:
            ks = await rest(f'/api/v3/klines?symbol={sym}USDT&interval=1m&startTime={start*1000}&limit=1000')
        except Exception as e:
            log.warning('backfill %s: %s', sym, e); return
        if not ks: break
        rows = [(sym, k[0] // 1000, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5])) for k in ks if k[6] < now() * 1000]
        db.executemany('INSERT OR REPLACE INTO candles VALUES(?,?,?,?,?,?,?)', rows)
        start = ks[-1][0] // 1000 + 60; n += 1
        await asyncio.sleep(1)

# ---------------------------------------------------------------- walls
def buckets(levels, lo, hi):
    out = {}
    for p, q in levels.items():
        if p < lo or p > hi: continue
        k = round(math.log(p) / BUCKET); usd = p * q
        b = out.get(k)
        if b is None: out[k] = [usd, p, usd]
        else:
            b[0] += usd
            if usd > b[2]: b[1] = p; b[2] = usd
    return out

def end_wall(c, w, state, t):
    w.state = state
    dist = (w.px / c.price - 1) * 100 if c.price else None
    if w.db_id:
        db.execute('UPDATE events SET usd_max=?, t_end=?, state=?, dist_end=?, px_end=?, t_real=? WHERE id=?',
                   (w.max, int(t), state, dist, c.price, int(w.t_real) if w.t_real else None, w.db_id))
    if state == 'spoof' and TG_SPOOF and w.max >= max(TG_SPOOF_MIN_USD, 3 * c.thr) and dist is not None \
            and abs(dist) <= 1.5 and t - w.first >= 60 and t - last_spoof_alert.get(c.sym, 0) > 900:
        last_spoof_alert[c.sym] = t
        side = 'شراء' if w.side == 'b' else 'بيع'
        tg(f'🟣 أوردر كذاب كبير على {c.sym}\nجدار {side} بحجم {fmt_usd(w.max)} عند {w.px:g} انسحب قبل ما يوصله السعر\n'
           f'عاش {int((t - w.first) // 60)} دقيقة · بعده عن السعر {dist:+.2f}% · السعر الآن {c.price:g}\n'
           f'(معلومة للمراقبة، مش إشارة تداول)', 'spoof', c.sym)

def analyse(c, t):
    if not (c.synced and c.price): return
    if t - c.last_prune > 30: prune(c); c.last_prune = t
    lo, hi = c.price * (1 - RANGE), c.price * (1 + RANGE)
    bb = buckets(c.bids, lo, hi); ab = buckets(c.asks, lo, hi)
    tot = [b[0] for b in bb.values()] + [b[0] for b in ab.values()]
    if len(tot) < 10: return
    gmed = statistics.median(tot)
    c.thr = thr = max(MIN_WALL_USD, WALL_MULT * gmed)       # reference size (shown on page)
    def local_thr(bk):
        ks = sorted(bk); vals = [bk[k][0] for k in ks]; out = {}
        for i, k in enumerate(ks):
            win = vals[max(0, i - LOCAL_WIN):i] + vals[i + 1:i + 1 + LOCAL_WIN]
            lm = statistics.median(win) if win else gmed
            out[k] = max(MIN_WALL_USD, WALL_MULT * max(lm, gmed * 0.5))
        return out
    lt = {'b': local_thr(bb), 'a': local_thr(ab)}
    bid2 = sum(b[0] for b in bb.values() if b[1] >= c.price * 0.98)
    ask2 = sum(b[0] for b in ab.values() if b[1] <= c.price * 1.02)
    c.imb = (bid2, ask2)
    # liquidity within ±1% (same measure Binance archives as bookDepth); a fast pull = big move coming, direction unknown
    b1 = sum(b[0] for b in bb.values() if b[1] >= c.price * 0.99); a1 = sum(b[0] for b in ab.values() if b[1] <= c.price * 1.01)
    c.d1.append((t, b1, a1))
    old = next((x for x in c.d1 if x[0] >= t - 125), None)
    if old and t - old[0] >= 100:
        for side, cur_, prev in (('b', b1, old[1]), ('a', a1, old[2])):
            if prev > 20 * MIN_WALL_USD and cur_ < (1 - VOL_DROP) * prev:
                c.vol = {'until': int(t + 3600), 'side': side, 't': int(t), 'drop': round((1 - cur_ / prev) * 100)}
                if t - c.vol_db > 3600:
                    c.vol_db = t; db.execute('INSERT INTO vol(sym,t,side,px,dpct) VALUES(?,?,?,?,?)', (c.sym, int(t), side, c.price, c.vol['drop']))
                break
    seen = set()
    for side, bk in (('b', bb), ('a', ab)):
        for k, (usd, px, _) in bk.items():
            if usd < lt[side][k]: continue
            wid = f'{side}{k}'; seen.add(wid)
            w = c.walls.get(wid)
            if w is None:
                w = c.walls[wid] = Wall(wid, side, px, usd, t, thr)
            w.usd = usd; w.px = px; w.max = max(w.max, usd)
            if w.state == 'new' and t - w.first >= REAL_SEC:
                w.state = 'real'; w.t_real = t
                if w.db_id: db.execute("UPDATE events SET t_real=?, state='real' WHERE id=?", (int(t), w.db_id))
            if w.db_id is None and t - w.first >= 5:
                cur = db.execute('INSERT INTO events(sym,side,px,usd_max,t_first,state,thr) VALUES(?,?,?,?,?,?,?)',
                                 (c.sym, side, px, w.max, int(w.first), w.state, thr))
                w.db_id = cur.lastrowid
    # touches since last pass
    for w in c.walls.values():
        if (w.side == 'b' and c.tick_lo <= w.px * 1.0005) or (w.side == 'a' and c.tick_hi >= w.px * 0.9995):
            w.touched = t
    c.tick_lo = c.tick_hi = c.price
    for wid, w in list(c.walls.items()):
        if wid in seen: continue
        if abs(w.px / c.price - 1) > RANGE:
            end_wall(c, w, 'out', t); del c.walls[wid]; continue
        b = (bb if w.side == 'b' else ab).get(int(wid[1:]))
        cur = b[0] if b else 0.0
        if cur >= 0.3 * w.max:
            w.usd = cur; continue
        if t - w.touched < 15: end_wall(c, w, 'eaten', t)
        elif t - w.first < 5: pass
        elif t - w.first < SPOOF_MIN_SEC: end_wall(c, w, 'flash', t)
        else: end_wall(c, w, 'spoof', t)
        del c.walls[wid]

async def analyse_loop():
    while True:
        t = now()
        for c in list(coins.values()):
            try: analyse(c, t)
            except Exception as e: log.exception('analyse %s: %s', c.sym, e)
        await asyncio.sleep(ANALYSE_SEC)

# ---------------------------------------------------------------- outcomes
def price_at(sym, t):
    r = db.execute('SELECT c FROM candles WHERE sym=? AND t<=? AND t>? ORDER BY t DESC LIMIT 1', (sym, t, t - 180)).fetchone()
    return r[0] if r else None

async def outcome_loop():
    while True:
        await asyncio.sleep(60)
        try:
            rows = db.execute('SELECT id, sym, t_end FROM events WHERE done=0 AND t_end IS NOT NULL AND t_end < ? LIMIT 500',
                              (int(now()) - 3720,)).fetchall()
            for i, sym, te in rows:
                hl = db.execute('SELECT MAX(h), MIN(l) FROM candles WHERE sym=? AND t>=? AND t<?', (sym, te - 60, te + 3600)).fetchone()
                p5, p15, p60 = price_at(sym, te + 300), price_at(sym, te + 900), price_at(sym, te + 3600)
                done = 1 if p60 else -1
                db.execute('UPDATE events SET p5=?, p15=?, p60=?, hi60=?, lo60=?, done=? WHERE id=?', (p5, p15, p60, hl[0], hl[1], done, i))
            for rid, sym, t0, px in db.execute('SELECT rowid, sym, t, px FROM vol WHERE absmove60 IS NULL AND t < ?', (int(now()) - 3720,)).fetchall():
                p = price_at(sym, t0 + 3600)
                db.execute('UPDATE vol SET absmove60=? WHERE rowid=?', (abs(p / px - 1) * 100 if p and px else -1, rid))
        except Exception as e:
            log.warning('outcome: %s', e)

# ---------------------------------------------------------------- watch set
def desired_set():
    t = now()
    for s in [s for s, e in pinned.items() if e < t]: pinned.pop(s)
    for s in [s for s, v in crash.items() if t - v['t'] > 86400 and tick.get(s, {}).get('chg', 0) > -CRASH_PCT]: crash.pop(s)
    known = (lambda s: s in tick) if tick else (lambda s: True)
    special = [s for s in HALAL if (s in pinned or s in crash) and known(s)]
    special.sort(key=lambda s: (s not in pinned, tick.get(s, {}).get('chg', 0)))   # searched first, then deepest crash
    pins = [s for s in special if s in pinned][:2]                  # what the user is looking at always works
    if eff_watch <= 0: return pins
    special = special[:eff_watch + (MAX_EXTRA if eff_watch == MAX_WATCH else 0)]
    for s in pins:
        if s not in special: special.insert(0, s)
    rest_ = sorted([s for s in HALAL if s not in special and known(s)], key=lambda s: -tick.get(s, {}).get('q', 0))
    return (special + rest_)[:max(eff_watch, len(special))]

async def guard_loop():
    """Shared server: shrink or pause our order books when the machine is busy or short of RAM."""
    global eff_watch
    cores = os.cpu_count() or 1
    streak = 0; last_new = None
    while True:
        try:
            l1 = float(open('/proc/loadavg').read().split()[1])           # 5-minute average (less jumpy)
            avail = next(int(x.split()[1]) for x in open('/proc/meminfo') if x.startswith('MemAvailable')) / 1024
            per = l1 / cores
            if not GUARD: new, mode = MAX_WATCH, 'off'
            elif per > 3 or avail < 90: new, mode = 0, 'paused'
            elif per > 1.5 or avail < 180: new, mode = max(2, MAX_WATCH // 3), 'reduced'
            else: new, mode = MAX_WATCH, 'normal'
            guard_state.update(mode=mode, load_per_core=round(per, 2), mem_avail_mb=round(avail), cores=cores, books=new)
            streak = streak + 1 if new == last_new else 1; last_new = new
            if new != eff_watch and (streak >= 3 or eff_watch == MAX_WATCH and new == 0 and per > 6):
                log.warning('guard: %s (load5/core %.2f, free RAM %dMB) -> order books %d', mode, per, avail, new)
                eff_watch = new
        except Exception as e:
            log.warning('guard: %s', e)
        await asyncio.sleep(30)

async def watch_loop():
    global HALAL
    last_file = 0
    t0 = now()
    while len(tick) < 20 and now() - t0 < 60: await asyncio.sleep(2)   # let the ticker show which coins exist
    await asyncio.sleep(8)
    while guard_state.get('books') is None and GUARD: await asyncio.sleep(1)
    while True:
        if now() - last_file > 300:
            new = read_coins()
            if new != HALAL: log.info('coins.txt changed: %d coins', len(new)); HALAL = new
            last_file = now()
        want = desired_set(); cur = set(coins)
        add = [s for s in want if s not in cur]; drop = [s for s in cur if s not in want]
        for s in drop:
            c = coins.pop(s)
            for w in c.walls.values(): end_wall(c, w, 'unwatched', now())
        for s in add:
            coins[s] = Coin(s); asyncio.create_task(backfill(s))
        if add or drop:
            log.info('watch +%s -%s', add, drop)
            await ws_cmd.put(('UNSUBSCRIBE', [x for s in drop for x in (f'{s.lower()}usdt@{DEPTH_STREAM}', f'{s.lower()}usdt@kline_1m')]))
            await ws_cmd.put(('SUBSCRIBE', [x for s in add for x in (f'{s.lower()}usdt@{DEPTH_STREAM}', f'{s.lower()}usdt@kline_1m')]))
            for s in add: resync(coins[s])
        wake.clear()
        try: await asyncio.wait_for(wake.wait(), 20)
        except asyncio.TimeoutError: pass

# ---------------------------------------------------------------- websockets
async def depth_ws():
    i = 0
    while True:
        url = WS_URLS[i % len(WS_URLS)]
        try:
            async with http.ws_connect(url, heartbeat=30, max_msg_size=0) as ws:
                log.info('depth ws connected %s', url)
                streams = [x for s in coins for x in (f'{s.lower()}usdt@{DEPTH_STREAM}', f'{s.lower()}usdt@kline_1m')]
                mid = 1
                for j in range(0, len(streams), 100):
                    await ws.send_json({'method': 'SUBSCRIBE', 'params': streams[j:j + 100], 'id': mid}); mid += 1
                    await asyncio.sleep(0.3)
                for c in coins.values(): resync(c)
                async def sender():
                    nonlocal mid
                    while True:
                        m, params = await ws_cmd.get()
                        for j in range(0, len(params), 100):
                            await ws.send_json({'method': m, 'params': params[j:j + 100], 'id': mid}); mid += 1
                            await asyncio.sleep(0.3)
                st = asyncio.create_task(sender())
                try:
                    async for msg in ws:
                        if msg.type != aiohttp.WSMsgType.TEXT: break
                        m = json.loads(msg.data)
                        s = m.get('stream'); d = m.get('data')
                        if not s: continue
                        sym = s.split('usdt@')[0].upper(); c = coins.get(sym)
                        if not c: continue
                        if '@depth' in s: on_depth(c, d)
                        else: on_kline(c, d['k'])
                finally:
                    st.cancel()
        except Exception as e:
            log.warning('depth ws error (%s): %s', url, e)
        i += 1
        for c in coins.values(): c.synced = False
        await asyncio.sleep(5)

async def ticker_ws():
    i = 0
    while True:
        url = WS_URLS[i % len(WS_URLS)] + '?streams=!miniTicker@arr'
        try:
            async with http.ws_connect(url, heartbeat=30, max_msg_size=0) as ws:
                log.info('ticker ws connected')
                async for msg in ws:
                    if msg.type != aiohttp.WSMsgType.TEXT: break
                    hs = set(HALAL)
                    for x in json.loads(msg.data).get('data', []):
                        s = x['s']
                        if not s.endswith('USDT') or s[:-4] not in hs: continue
                        sym = s[:-4]; c, o = float(x['c']), float(x['o'])
                        chg = (c / o - 1) * 100 if o else 0
                        tick[sym] = {'c': c, 'o': o, 'q': float(x['q']), 'chg': chg}
                        if chg <= -CRASH_PCT and sym not in crash:
                            crash[sym] = {'t': now(), 'price': c, 'chg': chg}
                            db.execute('INSERT INTO crashes VALUES(?,?,?,?)', (sym, int(now()), c, chg))
                            recent = [x for x in crash_sent if now() - x < 1800]
                            if TG_CRASH and len(recent) >= 5:
                                crash_pending.append((sym, chg, c))
                            elif TG_CRASH:
                                crash_sent.append(now())
                                tg(f'🔻 انهيار على {sym}: {chg:.1f}% خلال 24 ساعة\nالسعر {c:g}\n'
                                   f'تنبيه مراقبة فقط: شراء الانهيارات فشل باختبار 3 سنوات، فما في سعر شراء مقترح.', 'crash', sym)
        except Exception as e:
            log.warning('ticker ws error: %s', e)
        i += 1
        await asyncio.sleep(5)

# ---------------------------------------------------------------- telegram (send only)
def fmt_usd(v):
    return f'{v/1e6:.2f}M$' if v >= 1e6 else f'{v/1e3:.0f}K$' if v >= 1e3 else f'{v:.0f}$'

def site_buttons(sym=None):
    if not PUBLIC_URL: return None
    rows = []
    if sym: rows.append([{'text': f'📈 افتح {sym} على الرادار', 'url': f'{PUBLIC_URL}/radar#{sym}'}])
    rows.append([{'text': '🧭 الرادار', 'url': f'{PUBLIC_URL}/radar'}, {'text': '🎯 CoinGlass', 'url': f'{PUBLIC_URL}/cg'},
                 {'text': '🔻 الانهيار', 'url': f'{PUBLIC_URL}/crash/'}])
    rows.append([{'text': '🧪 المحفظة الورقية', 'url': f'{PUBLIC_URL}/paper'}])
    return {'inline_keyboard': rows}

def tg(text, kind='info', sym='', buttons=None):
    db.execute('INSERT INTO alerts VALUES(?,?,?,?)', (int(now()), kind, sym, text))
    if TG_TOKEN and TG_CHAT: tg_q.put_nowait(('sendMessage', {'text': text, 'reply_markup': buttons or site_buttons(sym or None)}))

def tg_menu(url):
    # menu button next to the message box, ONLY in this chat; opens the site inside Telegram
    if TG_TOKEN and TG_CHAT and TG_MENU and url:
        tg_q.put_nowait(('setChatMenuButton', {'menu_button': {'type': 'web_app', 'text': '🧭 الموقع', 'web_app': {'url': url + '/radar'}}}))

async def tg_worker():
    while True:
        method, payload = await tg_q.get()
        body = {'chat_id': TG_CHAT, **{k: v for k, v in payload.items() if v is not None}}
        if method == 'sendMessage': body['disable_web_page_preview'] = True
        try:
            async with http.post(f'https://api.telegram.org/bot{TG_TOKEN}/{method}', json=body,
                                 timeout=aiohttp.ClientTimeout(total=20)) as r:
                if r.status != 200: log.warning('telegram %s %s', r.status, (await r.text())[:200])
        except Exception as e:
            log.warning('telegram: %s', e)
        await asyncio.sleep(3)

# ---------------------------------------------------------------- CoinGlass (user's own bot API)
async def coinglass(sym, store=True):
    if not COINGLASS_URL: return None
    hit = cg_cache.get(sym)
    if hit and now() - hit[0] < 120: return hit[1]
    try:
        async with http.get(f'{COINGLASS_URL}/api/inspect_coin?symbol={sym}', timeout=aiohttp.ClientTimeout(total=25)) as r:
            d = await r.json(content_type=None)
    except Exception as e:
        return {'error': str(e)}
    out = {'below': d.get('below_levels') or [], 'above': d.get('above_levels') or [], 'ratio': d.get('overhead_ratio'), 'price': d.get('price')}
    cg_cache[sym] = (now(), out)
    if store and not d.get('error'):
        db.execute('INSERT INTO cg_levels VALUES(?,?,?,?,?,?)', (sym, int(now()), out['price'], json.dumps(out['below']), json.dumps(out['above']), out['ratio']))
    return out

async def cg_log_loop():
    if not (COINGLASS_URL and CG_LOG_MIN > 0): return
    while True:
        for s in list(coins):
            await coinglass(s); await asyncio.sleep(10)
        await asyncio.sleep(CG_LOG_MIN * 60)

# ---------------------------------------------------------------- HTTP API
TFS = {'1m': 60, '5m': 300, '15m': 900, '1h': 3600}
def agg_candles(sym, tf, limit):
    step = TFS.get(tf, 900)
    since = int(now()) - step * limit
    rows = db.execute('SELECT t,o,h,l,c FROM candles WHERE sym=? AND t>=? ORDER BY t', (sym, since - step)).fetchall()
    c = coins.get(sym)
    if c and c.k and (not rows or c.k[0] > rows[-1][0]): rows.append(c.k[:5])
    out = []
    for t, o, h, l, cl in rows:
        b = t // step * step
        if out and out[-1]['time'] == b:
            x = out[-1]; x['high'] = max(x['high'], h); x['low'] = min(x['low'], l); x['close'] = cl
        else:
            out.append({'time': b, 'open': o, 'high': h, 'low': l, 'close': cl})
    return out[-limit:]

def j(data): return web.json_response(data, dumps=lambda x: json.dumps(x, ensure_ascii=False))
def sym_arg(req):
    s = req.query.get('sym', '').upper().replace('USDT', '')
    return s if s in HALAL else None


async def h_coins(req):
    out = []
    for s in coins:
        c = coins[s]; tk = tick.get(s, {})
        spo = db.execute("SELECT COUNT(*) FROM events WHERE sym=? AND state='spoof' AND t_end>? AND ABS(dist_end)<=2", (s, int(now()) - 3600)).fetchone()[0]
        out.append({'sym': s, 'price': c.price or tk.get('c'), 'chg': round(tk.get('chg', 0), 2), 'qvol': tk.get('q', 0),
                    'synced': c.synced, 'crash': s in crash, 'pinned': s in pinned,
                    'real': sum(1 for w in c.walls.values() if w.state == 'real'), 'spoofs1h': spo})
    out.sort(key=lambda x: (not x['crash'], not x['pinned'], -x['qvol']))
    return j(out)

async def h_search(req):
    q = req.query.get('q', '').upper()
    return j([{'sym': s, 'watched': s in coins, 'chg': round(tick.get(s, {}).get('chg', 0), 2)} for s in HALAL if s.startswith(q) and (s in tick or not tick)][:30])

async def h_watch(req):
    s = sym_arg(req)
    if not s: return j({'error': 'العملة مش ضمن القائمة المباحة'})
    if tick and s not in tick: return j({'error': 'العملة مش موجودة كزوج USDT على Binance Spot'})
    pinned[s] = now() + 7200; wake.set()
    return j({'ok': True, 'sym': s})

async def h_candles(req):
    s = sym_arg(req)
    if not s: return j({'error': 'not permitted'})
    tf = req.query.get('tf', '15m'); lim = min(int(req.query.get('limit', '500')), 1500)
    return j(agg_candles(s, tf, lim))

async def h_state(req):
    s = sym_arg(req)
    if not s or s not in coins: return j({'error': 'not watched', 'watched': False})
    c = coins[s]; t = now()
    hours = min(float(req.query.get('hours', '12')), 72)
    ended = db.execute("SELECT side,px,usd_max,t_first,t_real,t_end,state,dist_end FROM events WHERE sym=? AND t_end>? "
                       "AND state IN ('spoof','eaten') ORDER BY usd_max DESC LIMIT 80", (s, int(t - hours * 3600))).fetchall()
    tf = req.query.get('tf', '15m')
    last = agg_candles(s, tf, 2)
    cr = crash.get(s)
    return j({'sym': s, 'synced': c.synced, 'price': c.price, 'thr': c.thr, 'bid2': c.imb[0], 'ask2': c.imb[1],
              'chg': round(tick.get(s, {}).get('chg', 0), 2), 'last': last,
              'walls': [{'id': w.wid, 'side': w.side, 'px': w.px, 'usd': w.usd, 'max': w.max, 'first': int(w.first), 'state': w.state}
                        for w in c.walls.values() if t - w.first >= 5],
              'ended': [dict(zip(('side', 'px', 'max', 'first', 't_real', 'end', 'state', 'dist'), r)) for r in ended],
              'crash': {'t': int(cr['t']), 'price': cr['price'], 'chg': cr['chg']} if cr else None,
              'vol': c.vol if c.vol and c.vol['until'] > t else None})

async def h_events(req):
    s = sym_arg(req)
    q = "SELECT sym,side,px,usd_max,t_first,t_real,t_end,state,dist_end,p5,p15,p60 FROM events WHERE state IN ('spoof','eaten') AND ABS(dist_end)<=?"
    args = [float(req.query.get('maxdist', '2'))]
    if s: q += ' AND sym=?'; args.append(s)
    q += ' ORDER BY t_end DESC LIMIT ?'; args.append(min(int(req.query.get('limit', '50')), 500))
    cols = ('sym', 'side', 'px', 'max', 'first', 't_real', 'end', 'state', 'dist', 'p5', 'p15', 'p60')
    return j([dict(zip(cols, r)) for r in db.execute(q, args).fetchall()])

async def h_cg(req):
    s = sym_arg(req)
    if not s: return j({'error': 'not permitted'})
    if not COINGLASS_URL: return j({'disabled': True})
    return j(await coinglass(s))

async def h_stats(req):
    rows = db.execute("SELECT state, side, COUNT(*), AVG(usd_max) FROM events GROUP BY state, side").fetchall()
    first = db.execute('SELECT MIN(t_first) FROM events').fetchone()[0]
    done = db.execute("SELECT state, side, COUNT(*), AVG((p15/px_end-1)*100), AVG((p60/px_end-1)*100) FROM events "
                      "WHERE done=1 AND state IN ('spoof','eaten') GROUP BY state, side").fetchall()
    return j({'since': first, 'counts': [dict(zip(('state', 'side', 'n', 'avg_usd'), r)) for r in rows],
              'outcomes': [dict(zip(('state', 'side', 'n', 'avg_ret15', 'avg_ret60'), r)) for r in done]})

# ---------------------------------------------------------------- trend compass (the one rule that held 3 years: BTC/ETH above the 50-day average)
trend_cache = {}
async def trend(sym):
    hit = trend_cache.get(sym)
    if hit and now() - hit[0] < 1800: return hit[1]
    ks = await rest(f'/api/v3/klines?symbol={sym}USDT&interval=1d&limit=120')
    closed = [k for k in ks if k[6] < now() * 1000]
    cl = [float(k[4]) for k in closed]
    if len(cl) < 51:
        data = {'sym': sym, 'error': 'تاريخ أقل من 50 يوم'}
    else:
        sma = lambda i: sum(cl[i - 49:i + 1]) / 50
        up = cl[-1] > sma(len(cl) - 1); n = 0
        for i in range(len(cl) - 1, 48, -1):
            if (cl[i] > sma(i)) == up: n += 1
            else: break
        data = {'sym': sym, 'up': up, 'close': cl[-1], 'sma50': round(sma(len(cl) - 1), 8), 'dist': round((cl[-1] / sma(len(cl) - 1) - 1) * 100, 2),
                'days': n, 'days_capped': n >= len(cl) - 49, 'day': closed[-1][0] // 1000}
    trend_cache[sym] = (now(), data)
    return data

def kv_get(k):
    r = db.execute('SELECT v FROM kv WHERE k=?', (k,)).fetchone(); return r[0] if r else None
def kv_set(k, v): db.execute('INSERT OR REPLACE INTO kv VALUES(?,?)', (k, v))

async def trend_loop():
    await asyncio.sleep(30)
    while True:
        for sym in ('BTC', 'ETH'):
            try:
                d = await trend(sym)
                if 'up' not in d: continue
                st = 'up' if d['up'] else 'down'; prev = kv_get('trend_' + sym)
                if prev and prev != st and TG_TREND:
                    if d['up']:
                        tg(f'🟢 {sym} أغلق يومي فوق متوسط 50 يوم\nالإغلاق {d["close"]:g} · المتوسط {d["sma50"]:g} ({d["dist"]:+.2f}%)\n'
                           f'هاي القاعدة الوحيدة اللي صمدت باختبار 3 سنوات: الاحتفاظ بـ {sym} طول ما هو فوق المتوسط.\n(تنبيه ورقي، القرار إلك)', 'trend', sym)
                    else:
                        tg(f'🔴 {sym} أغلق يومي تحت متوسط 50 يوم\nالإغلاق {d["close"]:g} · المتوسط {d["sma50"]:g} ({d["dist"]:+.2f}%)\n'
                           f'حسب القاعدة المختبرة: وقت الخروج والانتظار لحد ما يرجع فوق.\n(تنبيه ورقي، القرار إلك)', 'trend', sym)
                kv_set('trend_' + sym, st)
            except Exception as e:
                log.warning('trend %s: %s', sym, e)
            await asyncio.sleep(2)
        await asyncio.sleep(1800)

async def h_trend(req):
    s = sym_arg(req); out = []
    for sym in dict.fromkeys(['BTC', 'ETH'] + ([s] if s else [])):
        try: out.append(await trend(sym))
        except Exception as e: out.append({'sym': sym, 'error': type(e).__name__})
    return j(out)

# ---------------------------------------------------------------- honest self-check of the radar's own signals
verdict_cache = [0, None]
def compute_verdict(days=30):
    db = sqlite3.connect(DATA / 'radar.db', timeout=30)   # own connection: runs in a thread, never blocks the radar
    t0 = int(now()) - days * 86400
    ev = db.execute("SELECT sym, side, state, t_end, px_end, p60 FROM events WHERE done=1 AND state IN ('spoof','eaten') AND t_end>? "
                    "AND ABS(dist_end)<=2 AND p60>0 AND px_end>0 ORDER BY t_end", (t0,)).fetchall()
    last, groups = {}, {}
    for sym, side, st, te, pe, p60 in ev:            # one event per coin/type/side per hour (no double counting)
        k = (sym, st, side)
        if te - last.get(k, -1e18) < 3600: continue
        last[k] = te; groups.setdefault((st, side), []).append((sym, (p60 / pe - 1) * 100))
    base = {}
    for sym in {e[0] for e in ev}:                   # what an ordinary hour did on the same coin (baseline)
        rows = db.execute('SELECT t, c FROM candles WHERE sym=? AND t>? AND t%3600=0 ORDER BY t', (sym, t0)).fetchall()
        r = [(rows[i + 1][1] / rows[i][1] - 1) * 100 for i in range(len(rows) - 1) if rows[i + 1][0] - rows[i][0] == 3600]
        if len(r) > 24: base[sym] = sum(r) / len(r)
    names = {('eaten', 'a'): 'جدار بيع اتأكل (اختراق لفوق)', ('eaten', 'b'): 'جدار شراء اتأكل (كسر لتحت)',
             ('spoof', 'a'): 'جدار بيع كذاب انسحب', ('spoof', 'b'): 'جدار شراء كذاب انسحب'}
    out = []
    for key, L in sorted(groups.items()):
        ex = [r - base[sym] for sym, r in L if sym in base]
        if len(ex) < 10: continue
        n = len(ex); m = sum(ex) / n; se = statistics.pstdev(ex) / math.sqrt(n)
        if abs(m) > 2 * se and abs(m) > 0.2: v = 'في أفضلية حقيقية' + (' للصعود' if m > 0 else ' للهبوط')
        elif abs(m) > 2 * se: v = 'أثر حقيقي بس أصغر من العمولة'
        else: v = 'لا أفضلية (صدفة)'
        out.append({'name': names.get(key, '/'.join(key)), 'n': n, 'excess60': round(m, 3), 'se': round(se, 3),
                    'win': round(100 * sum(x > 0 for x in ex) / n), 'verdict': v})
    vr = db.execute('SELECT COUNT(*), AVG(absmove60) FROM vol WHERE absmove60>=0 AND t>?', (t0,)).fetchone()
    return {'days': days, 'rows': out, 'vol': {'n': vr[0], 'absmove60': round(vr[1], 3) if vr[1] else None},
            'note': 'الفرق = حركة السعر بعد ساعة من الحدث ناقص حركة ساعة عادية لنفس العملة. العمولة ذهاب وإياب 0.2%.'}

async def h_verdict(req):
    if now() - verdict_cache[0] > 3600 or verdict_cache[1] is None:
        verdict_cache[0] = now(); verdict_cache[1] = await asyncio.get_running_loop().run_in_executor(None, compute_verdict)
    return j(verdict_cache[1])

# ---------------------------------------------------------------- read-only scan of the paper bots' trade logs on this server
# Lists files and their STRUCTURE only (table/column names, row counts). Never returns values, never touches config/secret files.
BOT_DIRS = ['rocket_15m_engine', 'dual_champion_engine', 'unified_pool_engine', 'inverted_catcher_engine', 'lrc65_engine',
            'demark_delta_engine', 'zps_v6', 'zps_volume_radar', 'avs_watch']
SECRET_HINT = ('env', 'secret', 'key', 'token', 'cred', 'config', 'cfg', 'auth', 'pass', 'wallet', 'session')
def _scan_bots():
    import os, sqlite3 as _sq, json as _js, csv as _csv
    out = {}
    for d in BOT_DIRS:
        root = Path('/root') / d; files = []
        if not root.is_dir(): out[d] = 'missing'; continue
        for dp, dns, fns in os.walk(root):
            dns[:] = [x for x in dns if x not in ('venv', '.venv', 'node_modules', '.git', '__pycache__')]
            if dp.count(os.sep) - str(root).count(os.sep) > 3: dns[:] = []
            for fn in fns:
                low = fn.lower()
                if any(h in low for h in SECRET_HINT): continue
                if not low.endswith(('.db', '.sqlite', '.sqlite3', '.json', '.jsonl', '.csv')): continue
                fp = Path(dp) / fn; st = fp.stat()
                if st.st_size < 1024: continue
                info = {'file': str(fp.relative_to(root)), 'kb': st.st_size // 1024, 'mtime': int(st.st_mtime)}
                try:
                    if low.endswith(('.db', '.sqlite', '.sqlite3')):
                        c = _sq.connect(f'file:{fp}?mode=ro', uri=True, timeout=2)
                        info['tables'] = {t: {'rows': c.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0],
                                              'cols': [r[1] for r in c.execute(f'PRAGMA table_info("{t}")')]}
                                          for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                        c.close()
                    elif low.endswith('.csv'):
                        with open(fp, newline='', encoding='utf-8', errors='ignore') as f:
                            r = _csv.reader(f); info['cols'] = next(r, []); info['rows'] = sum(1 for _ in r)
                    elif low.endswith('.jsonl'):
                        with open(fp, encoding='utf-8', errors='ignore') as f:
                            first = f.readline(); n = 1 + sum(1 for _ in f)
                        info['rows'] = n; info['keys'] = list(_js.loads(first).keys())[:40] if first.strip().startswith('{') else []
                    elif st.st_size < 30_000_000:
                        j = _js.load(open(fp, encoding='utf-8', errors='ignore'))
                        def shape(x, depth=0):
                            if isinstance(x, dict): return {k: shape(v, depth + 1) for k, v in list(x.items())[:30]} if depth < 2 else f'dict[{len(x)}]'
                            if isinstance(x, list): return [f'list[{len(x)}]', shape(x[0], depth + 1) if x else None] if depth < 2 else f'list[{len(x)}]'
                            return type(x).__name__
                        info['shape'] = shape(j)
                except Exception as e:
                    info['err'] = type(e).__name__
                files.append(info)
        out[d] = sorted(files, key=lambda x: -x['mtime'])[:25]
    return out

async def h_botscan(req):
    return j(await asyncio.get_running_loop().run_in_executor(None, _scan_bots))

def rss_mb():
    try:
        for line in open('/proc/self/status'):
            if line.startswith('VmRSS'): return round(int(line.split()[1]) / 1024, 1)
    except Exception: return None

async def h_health(req):
    return j({'uptime_min': round((now() - STARTED) / 60, 1), 'rss_mb': rss_mb(), 'watched': len(coins),
              'synced': sum(c.synced for c in coins.values()), 'halal': len(HALAL),
              'events': db.execute('SELECT COUNT(*) FROM events').fetchone()[0],
              'telegram': bool(TG_TOKEN and TG_CHAT), 'coinglass': bool(COINGLASS_URL), 'guard': guard_state})

NAV = ('<div id="zpsnav" style="position:sticky;top:0;z-index:9999;display:flex;gap:6px;overflow-x:auto;padding:8px 10px;'
       'background:#020617;border-bottom:1px solid #1e293b;font:600 15px system-ui;direction:rtl">'
       '<a href="/radar" style="{a1}">🧭 رادار الأوردر بوك</a><a href="/cg" style="{a2}">🎯 مركز CoinGlass</a>'
       '<a href="/crash/" style="{a3}">🔻 استراتيجية الانهيار</a><a href="/paper" style="{a4}">🧪 الورقي: فاندنج</a></div>')
def nav(active):
    on = 'flex:none;padding:8px 12px;border-radius:9px;text-decoration:none;color:#04101f;background:#38bdf8'
    off = 'flex:none;padding:8px 12px;border-radius:9px;text-decoration:none;color:#cbd5e1;background:#0f172a;border:1px solid #1e293b'
    return NAV.format(a1=on if active == 1 else off, a2=on if active == 2 else off, a3=on if active == 3 else off, a4=on if active == 4 else off)

def with_nav(html, active):
    k = html.find('<body')
    if k < 0: return nav(active) + html
    k = html.find('>', k) + 1
    return html[:k] + nav(active) + html[k:]

async def h_radar(req):
    return web.Response(text=with_nav((BASE / 'web' / 'index.html').read_text(encoding='utf-8'), 1), content_type='text/html')

async def h_crash(req):
    name = req.match_info.get('f') or 'index.html'
    f = (BASE / 'web' / 'crash' / name).resolve()
    if not str(f).startswith(str((BASE / 'web' / 'crash').resolve())) or not f.exists(): raise web.HTTPNotFound()
    if f.suffix == '.html': return web.Response(text=with_nav(f.read_text(encoding='utf-8'), 3), content_type='text/html')
    return web.FileResponse(f)

CG_MSG = ('<!DOCTYPE html><html lang="ar" dir="rtl"><body style="background:#070b14;color:#e2e8f0;font:16px system-ui;padding:20px">'
          '<h2>مركز CoinGlass مش مربوط</h2><p>{m}</p></body></html>')
async def h_cg_page(req):
    if not COINGLASS_URL: return web.Response(text=with_nav(CG_MSG.format(m='ما لقيت عنوان بوت CoinGlass على السيرفر. ضيفه بـ COINGLASS_URL في ملف .env'), 2), content_type='text/html')
    try:
        async with http.get(COINGLASS_URL + '/', timeout=aiohttp.ClientTimeout(total=20)) as r:
            html = await r.text()
        return web.Response(text=with_nav(html, 2), content_type='text/html')
    except Exception as e:
        return web.Response(text=with_nav(CG_MSG.format(m='بوت CoinGlass مش راد الآن: ' + type(e).__name__), 2), content_type='text/html')

HOP = {'host', 'content-length', 'transfer-encoding', 'connection', 'accept-encoding', 'authorization', 'cookie'}
async def h_cg_proxy(req):
    """Pass-through of the CoinGlass bot's own /api/* (its page calls absolute /api/...). Nothing is changed in that bot."""
    if not COINGLASS_URL: return web.json_response({'error': 'CoinGlass غير مربوط'}, status=503)
    url = COINGLASS_URL + req.rel_url.path_qs
    body = await req.read() if req.can_read_body else None
    hdr = {k: v for k, v in req.headers.items() if k.lower() not in HOP}
    try:
        async with http.request(req.method, url, data=body, headers=hdr, timeout=aiohttp.ClientTimeout(total=90)) as r:
            data = await r.read()
            return web.Response(body=data, status=r.status, content_type=r.content_type or 'application/json')
    except Exception as e:
        return web.json_response({'error': 'CoinGlass: ' + type(e).__name__}, status=502)

def admin_ok(req):
    tok = req.headers.get('X-Admin-Token') or req.query.get('token', '')
    return bool(ADMIN_TOKEN) and tok == ADMIN_TOKEN

async def run(*cmd):
    p = await asyncio.create_subprocess_exec(*cmd, cwd=str(BASE), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    out, _ = await asyncio.wait_for(p.communicate(), 300)
    return p.returncode, out.decode(errors='replace')[-3000:]

async def h_admin_update(req):
    """git pull (this repo only) + pip install, then exit so systemd restarts THIS service only."""
    if not admin_ok(req): raise web.HTTPForbidden()
    before = (BASE / 'requirements.txt').read_text()
    rc, out = await run('git', 'pull', '--ff-only')
    rc2, out2 = 0, 'skipped (requirements unchanged)'
    if rc == 0 and (BASE / 'requirements.txt').read_text() != before and (BASE / '.venv').exists():
        rc2, out2 = await run(str(BASE / '.venv' / 'bin' / 'pip'), 'install', '-q', '-r', 'requirements.txt')
    changed = 'Already up to date' not in out
    if rc == 0 and changed:
        asyncio.get_running_loop().call_later(1.5, lambda: os._exit(0))
    return j({'git_rc': rc, 'git': out, 'pip_rc': rc2, 'pip': out2[-500:], 'restarting': rc == 0 and changed})

async def h_admin_export(req):
    """gzip CSV of a table for offline analysis (events | candles), admin only."""
    if not admin_ok(req): raise web.HTTPForbidden()
    import gzip, csv, io
    tbl = req.query.get('table', 'events')
    if tbl not in ('events', 'candles', 'alerts', 'crashes'): raise web.HTTPBadRequest()
    q = f'SELECT * FROM {tbl}'
    if tbl == 'events': q += " WHERE state IN ('eaten','spoof') AND done=1"
    cur = db.execute(q); buf = io.StringIO(); w = csv.writer(buf)
    w.writerow([d[0] for d in cur.description]); w.writerows(cur.fetchall())
    return web.Response(body=gzip.compress(buf.getvalue().encode()), content_type='application/gzip')

async def h_admin_logs(req):
    if not admin_ok(req): raise web.HTTPForbidden()
    n = min(int(req.query.get('n', '200')), 400)
    return web.Response(text='\n'.join(list(LOG_RING)[-n:]))

@web.middleware
async def auth_mw(req, handler):
    if PORTAL_USER and PORTAL_PASS and not req.path.startswith('/r/api/admin/') and req.path != '/r/api/health':
        import base64
        a = req.headers.get('Authorization', '')
        ok = False
        if a.startswith('Basic '):
            try:
                u, _, pw = base64.b64decode(a[6:]).decode().partition(':'); ok = (u == PORTAL_USER and pw == PORTAL_PASS)
            except Exception: ok = False
        if not ok: return web.Response(status=401, headers={'WWW-Authenticate': 'Basic realm="ZPS"'}, text='login')
    return await handler(req)

async def crash_summary_loop():
    while True:
        await asyncio.sleep(600)
        if crash_pending:
            L = sorted(crash_pending, key=lambda x: x[1])[:25]; crash_pending.clear()
            tg('🔻 انهيار جماعي — عملات مباحة نازلة 7%+ خلال 24 ساعة:\n' + '\n'.join(f'{s}: {chg:.1f}%' for s, chg, c in L)
               + '\n(تنبيه مراقبة فقط: شراء الانهيارات فشل باختبار 3 سنوات)', 'crash_summary')

async def url_watch_loop():
    """The tunnel wrapper writes data/url.txt; announce a new public link on Telegram (with buttons) and update the menu button."""
    global PUBLIC_URL
    f = DATA / 'url.txt'; last = None
    while True:
        try:
            u = f.read_text().strip() if f.exists() else ''
            if u and 'api.trycloudflare' in u: u = ''
            if u and u != last:
                PUBLIC_URL = u
                tg(f'🔗 الموقع الموحد جاهز (الرادار + مركز CoinGlass + استراتيجية الانهيار)\n{u}/radar\nأو اضغط زر «🧭 الموقع» جنب خانة الكتابة.', 'url')
                tg_menu(u)
                last = u
        except Exception as e: log.warning('url watch: %s', e)
        await asyncio.sleep(20)

PAPER = None
async def h_paper_page(req):
    return web.Response(text=with_nav((BASE / 'web' / 'paper.html').read_text(encoding='utf-8'), 4), content_type='text/html')
async def h_paper(req):
    return j(await PAPER.api())

async def go_radar(req): raise web.HTTPFound('/radar')
async def go_crash(req): raise web.HTTPFound('/crash/')

async def main():
    global http, PAPER
    http = aiohttp.ClientSession(trust_env=True)
    app = web.Application(middlewares=[auth_mw], client_max_size=2 * 1024 * 1024)
    app.add_routes([
        web.get('/', go_radar), web.get('/radar', h_radar),
        web.get('/crash', go_crash), web.get('/crash/', h_crash), web.get('/crash/{f}', h_crash),
        web.get('/cg', h_cg_page), web.get('/paper', h_paper_page), web.get('/r/api/paper', h_paper),
        web.get('/r/api/coins', h_coins), web.get('/r/api/search', h_search), web.post('/r/api/watch', h_watch),
        web.get('/r/api/candles', h_candles), web.get('/r/api/state', h_state), web.get('/r/api/events', h_events),
        web.get('/r/api/coinglass', h_cg), web.get('/r/api/trend', h_trend), web.get('/r/api/botscan', h_botscan), web.get('/r/api/verdict', h_verdict), web.get('/r/api/stats', h_stats), web.get('/r/api/health', h_health),
        web.post('/r/api/admin/update', h_admin_update), web.get('/r/api/admin/logs', h_admin_logs), web.get('/r/api/admin/export', h_admin_export),
        web.route('*', '/api/{tail:.*}', h_cg_proxy)])
    import sys, importlib.util   # service runs with python -I (script dir not on sys.path): load our own module by path
    _sp = importlib.util.spec_from_file_location('funding_paper', str(BASE / 'radar' / 'funding_paper.py'))
    funding_paper = importlib.util.module_from_spec(_sp); _sp.loader.exec_module(funding_paper)
    PAPER = funding_paper.Paper({'db': db, 'log': log, 'E': E, 'HALAL': lambda: HALAL, 'rest': rest, 'tg': tg, 'http': lambda: http})
    runner = web.AppRunner(app, access_log=None); await runner.setup()
    await web.TCPSite(runner, HOST, PORT).start()
    log.info('web on http://%s:%d  | %d permitted coins | telegram=%s coinglass=%s', HOST, PORT, len(HALAL), bool(TG_TOKEN and TG_CHAT), bool(COINGLASS_URL))
    tg(f'✅ رادار الأوردر بوك اشتغل · كشف الانهيار على {len(HALAL)} عملة مباحة · أوردر بوك لأعلى {MAX_WATCH} عملة فوليوم', 'start')
    tasks = [snapshot_worker(), analyse_loop(), outcome_loop(), watch_loop(), depth_ws(), ticker_ws(), tg_worker(), cg_log_loop(), url_watch_loop(), crash_summary_loop(), guard_loop(), trend_loop(), PAPER.loop()]
    await asyncio.gather(*tasks)

if __name__ == '__main__':
    try: asyncio.run(main())
    except KeyboardInterrupt: pass
