#!/usr/bin/env python3
"""Builds docs/data/deriv.json: futures positioning for the permitted coins (spot trading only — this is information).
Source: Binance public archive data.binance.vision (open interest, top-trader long/short, taker buy/sell from the
daily 'metrics' files; premium index 1h klines as the funding driver). Raw hourly data is cached in RAW_DIR so a
daily run only downloads the new day. Stdlib only."""
import csv, io, json, os, re, sys, time, zipfile, urllib.request, concurrent.futures as cf
from datetime import datetime, timedelta, timezone
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW_DIR = os.environ.get('DERIV_RAW', os.path.join(ROOT, '.deriv_raw'))
OUT = os.path.join(ROOT, 'docs', 'data', 'deriv.json')
BASE = 'https://data.binance.vision/data/futures/um/daily'
START = datetime(2026, 8, 12, tzinfo=timezone.utc)            # 4 days before the learner's fixed start
MAX_DAYS = 400
H = 3600 * 1000; STEP = 4 * H

def coins():
    src = open(os.path.join(ROOT, 'docs', 'assets', 'core.js'), encoding='utf8').read()
    return [s + 'USDT' for s in re.search(r"const COINS = \('([^']+)'\)", src).group(1).split()]

def get_zip(url):
    for k in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as r: data = r.read()
            z = zipfile.ZipFile(io.BytesIO(data)); return z.read(z.namelist()[0]).decode()
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            time.sleep(1 + k)
        except Exception: time.sleep(1 + k)
    return None

def day_rows(fsym, day):
    """hour -> [oi_value(last), top_ls(last), taker(mean), premium(close)]"""
    out = {}
    m = get_zip(f'{BASE}/metrics/{fsym}/{fsym}-metrics-{day}.zip')
    if m:
        acc = {}
        for r in csv.DictReader(io.StringIO(m)):
            try:
                t = int(datetime.strptime(r['create_time'], '%Y-%m-%d %H:%M:%S').replace(tzinfo=timezone.utc).timestamp() * 1000)
            except Exception: continue
            h = t // H * H
            a = acc.setdefault(h, [None, None, [], None])
            def f(k):
                try: return float(r[k])
                except Exception: return None
            if f('sum_open_interest_value'): a[0] = f('sum_open_interest_value')
            if f('sum_toptrader_long_short_ratio'): a[1] = f('sum_toptrader_long_short_ratio')
            if f('sum_taker_long_short_vol_ratio') is not None: a[2].append(f('sum_taker_long_short_vol_ratio'))
        for h, a in acc.items(): out[h] = [a[0], a[1], (sum(a[2]) / len(a[2])) if a[2] else None, None]
    p = get_zip(f'{BASE}/premiumIndexKlines/{fsym}/1h/{fsym}-1h-{day}.zip')
    if p:
        for line in p.splitlines():
            parts = line.split(',')
            if not parts or not parts[0].isdigit(): continue
            h = int(parts[0]) // H * H
            out.setdefault(h, [None, None, None, None])[3] = float(parts[4])
    return out if (m or p) else None

def update(sym, days):
    path = os.path.join(RAW_DIR, sym + '.json')
    raw = json.load(open(path)) if os.path.exists(path) else {'fsym': None, 'days': {}, 'h': {}}
    if raw['fsym'] is None:
        for fs in (sym, '1000' + sym):
            if get_zip(f'{BASE}/premiumIndexKlines/{fs}/1h/{fs}-1h-{days[-1]}.zip') is not None or get_zip(f'{BASE}/premiumIndexKlines/{fs}/1h/{fs}-1h-{days[-2]}.zip') is not None:
                raw['fsym'] = fs; break
        if raw['fsym'] is None: raw['fsym'] = ''
    if not raw['fsym']: json.dump(raw, open(path, 'w')); return sym, 0
    new = 0
    for d in days:
        if d in raw['days']: continue
        r = day_rows(raw['fsym'], d)
        if r is None:
            if d >= days[-2]: continue                       # not published yet: try again next run
            raw['days'][d] = 0; continue
        for h, v in r.items(): raw['h'][str(h)] = v
        raw['days'][d] = 1; new += 1
    json.dump(raw, open(path, 'w'))
    return sym, new

def features(raw, t0, n):
    hs = {int(k): v for k, v in raw['h'].items()}
    def at(h, i):
        v = hs.get(h); return v[i] if v else None
    out = [[], [], [], [], []]
    for k in range(n):
        t = t0 + k * STEP                                         # bucket END time: only data before it
        last = t - H
        oi, oi4, oi24 = at(last, 0), at(last - 4 * H, 0), at(last - 24 * H, 0)
        ls = at(last, 1)
        tk = [at(last - j * H, 2) for j in range(4)]; tk = [x for x in tk if x is not None]
        pr = [at(last - j * H, 3) for j in range(8)]; pr = [x for x in pr if x is not None]
        out[0].append(round(1000 * (oi / oi4 - 1)) if oi and oi4 else None)        # 0.1% units
        out[1].append(round(1000 * (oi / oi24 - 1)) if oi and oi24 else None)
        out[2].append(round(100 * ls) if ls else None)
        out[3].append(round(100 * sum(tk) / len(tk)) if tk else None)
        out[4].append(round(1e5 * sum(pr) / len(pr)) if pr else None)               # 0.1 bps units
    return out

def main():
    os.makedirs(RAW_DIR, exist_ok=True)
    today = datetime.now(timezone.utc).date()
    first = max(START.date(), today - timedelta(days=MAX_DAYS))
    days = [(first + timedelta(days=k)).isoformat() for k in range((today - first).days)]
    cs = coins()
    t_start = time.time()
    with cf.ThreadPoolExecutor(int(os.environ.get('DERIV_THREADS', '12'))) as ex:
        res = list(ex.map(lambda s: update(s, days), cs))
    print('downloaded day-files:', sum(r[1] for r in res), 'in', round(time.time() - t_start), 's')
    t0 = int(datetime.combine(first, datetime.min.time(), tzinfo=timezone.utc).timestamp() * 1000) + STEP
    end = 0
    raws = {}
    for s in cs:
        raw = json.load(open(os.path.join(RAW_DIR, s + '.json')))
        if raw.get('fsym') and raw['h']: raws[s] = raw; end = max(end, max(int(k) for k in raw['h']))
    n = max(0, (end + H - t0) // STEP + 1)
    data = {'v': 1, 'step': STEP, 't0': t0, 'n': n, 'built': int(time.time() * 1000), 'fields': ['oi4', 'oi24', 'ls', 'taker', 'prem'],
            'c': {s: features(raw, t0, n) for s, raw in raws.items()}}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(data, open(OUT, 'w'), separators=(',', ':'))
    print('coins with futures data:', len(raws), 'of', len(cs), '· buckets', n, '· size', os.path.getsize(OUT) // 1024, 'KB')

if __name__ == '__main__': main()
