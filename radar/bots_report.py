# One-shot, read-only summary of the paper bots on this server (aggregates only: trade counts, net $, win rate, dates).
# Sent privately to the owner on Telegram; never served on the public site, never writes to other bots' files.
import io, contextlib
def build_report():
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        try:
            import json, csv, sqlite3, os, statistics
            R = '/root/'
            def num(x):
                try: return float(x)
                except Exception: return None
            def summarize(name, rows, cap=None):
                if not rows: print(f'{name}: لا صفقات'); return
                k = rows[0].keys()
                pk = next((c for c in ('net_pnl_usd', 'pnl_usd', 'net', 'realized_pnl_usd', 'net_pnl', 'pnl') if c in k), None)
                pc = next((c for c in ('net_pnl_pct', 'pnl_pct', 'net_pct', 'return_pct') if c in k), None)
                tk = next((c for c in ('exit_time', 'closed', 'exit_time_str', 'exit_timestamp', 'close_time') if c in k), None)
                vals = [num(r.get(pk)) for r in rows] if pk else []
                vals = [v for v in vals if v is not None]
                pcts = [num(r.get(pc)) for r in rows] if pc else []
                pcts = [v for v in pcts if v is not None]
                ts = sorted(str(r.get(tk)) for r in rows if r.get(tk)) if tk else []
                line = f'{name}: صفقات {len(rows)}'
                if vals: line += f' | صافي {sum(vals):+.2f}$ | رابحة {sum(v > 0 for v in vals)*100//len(vals)}% | معدل {statistics.mean(vals):+.2f}$'
                if pcts: line += f' | معدل% {statistics.mean(pcts):+.2f} | وسيط% {statistics.median(pcts):+.2f}'
                if cap: line += f' | رأس المال {cap:.0f}$'
                if ts: line += f' | من {ts[0][:10]} لـ {ts[-1][:10]}'
                print(line)
            def jl(p):
                try: return json.load(open(R + p))
                except Exception as e: return None
            def cap_of(st):
                if not isinstance(st, dict): return None
                for k in ('initial_capital', 'initial_capital_usd'):
                    if k in st: return num(st[k])
                tp = st.get('total_portfolio') or {}
                return num(tp.get('initial_capital'))
            
            print('===== روكيت 15m'); summarize('rocket', jl('rocket_15m_engine/rocket_15m_trades.json') or [], cap_of(jl('rocket_15m_engine/rocket_15m_state.json')))
            print('===== دوال تشامبيون'); summarize('dual_champion', jl('dual_champion_engine/data/dual_champion_trades.json') or [], cap_of(jl('dual_champion_engine/data/dual_champion_state.json')))
            sh = jl('dual_champion_engine/data/dual_champion_shadow.json') or []
            summarize('dual_champion ظل', [r for r in sh if r.get('exit_price')])
            print('===== يونيفايد بول'); up = jl('unified_pool_engine/data/unified_pool_trades.json') or []
            summarize('unified_pool', up, cap_of(jl('unified_pool_engine/data/unified_pool_state.json')))
            for b in sorted({r.get('bot_id') for r in up}):
                summarize(f'   {b}', [r for r in up if r.get('bot_id') == b])
            print('===== إنفرتد كاتشر'); st = jl('inverted_catcher_engine/data/inverted_catcher_state.json') or {}
            print({k: v for k, v in st.items() if isinstance(v, (int, float)) and not isinstance(v, bool)})
            print('===== LRC65'); summarize('lrc65', jl('lrc65_engine/data/lrc65_trades.json') or [], None)
            fa = jl('lrc65_engine/archive_pre_full_reset/lrc65_forensic_audit.json') or {}
            print('   تدقيق قديم: مسجل', fa.get('recorded_net_pnl_usd'), '| السوق الحقيقي', fa.get('real_market_net_pnl_usd'), '| صفقات', fa.get('total_trades'))
            print('===== ديمارك')
            try:
                c = sqlite3.connect('file:' + R + 'demark_delta_engine/data/demark_delta.db?mode=ro', uri=True); c.row_factory = sqlite3.Row
                for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table'"):
                    rows = [dict(r) for r in c.execute(f'SELECT * FROM "{t}"')]
                    if rows and any('pnl' in k for k in rows[0]): summarize(f'demark/{t}', rows)
                print({k: v for k, v in dict(c.execute('SELECT * FROM system_state').fetchone()).items() if k != 'id'})
            except Exception as e: print('demark', e)
            print('===== ZPS V6')
            try:
                rows = list(csv.DictReader(open(R + 'zps_v6/data/zps_trades.csv', encoding='utf-8', errors='ignore')))
                summarize('zps_v6 كله', rows)
                for b in sorted({r['bot'] for r in rows}): summarize(f'   {b}', [r for r in rows if r['bot'] == b])
            except Exception as e: print('zps_v6', type(e).__name__)
            print('===== رادار الحجم (الاستراتيجية الأولى)')
            try:
                c = sqlite3.connect('file:' + R + 'zps_volume_radar/data/radar.sqlite?mode=ro', uri=True)
                cols = [r[1] for r in c.execute('PRAGMA table_info(signals)')]
                fc = [x for x in ('f1', 'f4', 'f12', 'f24', 'f48', 'max24') if x in cols]
                for dec, n, *avg in c.execute(f'SELECT decision, COUNT(*), {", ".join("AVG("+x+")" for x in fc)} FROM signals GROUP BY decision'):
                    print(f'   {dec}: {n} إشارة | ' + ' '.join(f'{x}={a:+.4f}' if a is not None else f'{x}=-' for x, a in zip(fc, avg)))
            except Exception as e: print('radar', e)
        except Exception as e:
            print('خطأ:', type(e).__name__, e)
    return buf.getvalue()
