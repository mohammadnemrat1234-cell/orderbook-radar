#!/usr/bin/env python3
"""Harmonic Trading Strategy Indicator [Suhaib AlMashhadani] — Python V55, bullish and bearish, visual only.

Native Python port of the V55 JavaScript (local tests; platform parity unverified), not an exchange execution bot.
Python 3.10+; standard library for scanning; optional matplotlib for charts.
Input: one chronological OHLCV CSV (timestamp,open,high,low,close,volume),
all on one timeframe. By default all candles are closed. Use --last-open if
last candle is still forming. Supply --tick-size to match the exchange tick.
Examples:
    python HTSI_Python_V55.py candles.csv --tick-size 0.0001
    python HTSI_Python_V55.py candles.csv --chart chart.png
    python HTSI_Python_V55.py --self-test
As a module: scan(candles, Settings(...)) returns active patterns and OBs.
No alerts, orders, network access, multi-timeframe search, or ideal-bar filter.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import re
from dataclasses import dataclass, field, replace, asdict
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Optional
try:
    import numpy as _np
except Exception:
    _np = None

NAMES = ('Gartley', 'Bat', 'Alt Bat', 'Butterfly', 'Shark', 'Crab', 'Deep Crab', 'Lightning Bolt')
B_LO = (.588,.382,.352,.755,.382,.382,.886)
B_HI = (.648,.55,.382,.816,.618,.618,.936)
C_LO = (.382,.382,.382,.382,1.13,.382,.382)
C_HI = (.999,.999,.999,.999,1.618,.999,.999)
E1_R = (.786,.886,1.13,1.272,.886,1.618,1.618)
E2_R = (1.,1.,1.272,1.414,1.,1.902,1.902)
BOLT_FIB = (.382,.5,.618,.707,.786,.886,1.,1.13,1.272,1.414,1.618,2.,2.24,2.618,3.14,3.618)
NORMAL_TP = (.236,.382,.5,.618,.786,1.,1.272)
GARTLEY_TP = (.382,.5,.618,.786,1.,1.272,1.618)
EXTENDED_TP = (.382,.618,.886,1.272,1.618,2.,2.618)
TARGET_TYPES = ('Default','First Target: 0.236','First Target: 0.382','Extended Targets')
ALTERNATIVE_X_MODES = ('Show Both','Show Main','Show Alternative')
BOLT_OVERLAP_MODES = ('Show All','Hide Shared BC')
INVALIDATION_MODES = ('Off',)+tuple(f'{i}-Target Rebound' for i in range(1,5))
CRAB_THRESHOLDS = ('Same as PDT','1 XA','1.13 XA','1.272 XA','1.414 XA')

@dataclass(frozen=True)
class Candle:
    timestamp: str
    open: float
    high: float
    low: float
    close: float
    volume: float
    closed: bool = True
    def __post_init__(self):
        if not all(math.isfinite(x) for x in (self.open,self.high,self.low,self.close,self.volume)):
            raise ValueError('Non-finite OHLCV value')
        if not 0 < self.low <= min(self.open,self.close) <= max(self.open,self.close) <= self.high or self.volume < 0:
            raise ValueError(f'Invalid OHLCV at {self.timestamp}')

@dataclass
class Settings:
    calculated_bars: int = 400
    lookback: int = 140
    major: int = 8
    minor: int = 2
    max_a: int = 16
    rsi_length: int = 14
    macd_fast: int = 12
    macd_slow: int = 26
    macd_signal: int = 9
    ob_length: int = 5
    ob_keep: int = 25
    mitigation: str = 'Wick'
    max_active: int = 120
    max_draw: int = 30
    tick_size: Optional[float] = None
    visible: tuple[str,...] = NAMES
    overlap_mode: str = "Don't Repeat Same Pattern"
    alternative_x_mode: str = 'Show Main'
    lightning_bolt_overlap: str = 'Hide Shared BC'
    targets_type: str = 'Default'
    crab_threshold: str = '1.272 XA'
    prospective_invalidation: str = '2-Target Rebound'
    intermediate_fib_level: bool = False
    lightning_bolt_prz: str = 'Both'
    crab_entry: str = '1.618'
    patterns_type: str = 'Bullish Patterns'
    minimum_rrr: str = 'All Ratios'
    min_stop_loss: float = 1.
    max_stop_loss: float = 4.
    stop_loss_method: str = 'Classic'
    stop_loss_type: str = 'Candle Close'
    trailing_type: str = '2-Target Trailing'
    entry1_as_target: bool = True
    harmonic_patterns: str = 'Show'
    potential_reversal_zone: str = 'Show'
    targets_visibility: str = 'Show'
    stop_loss: str = 'Show'
    pattern_label: str = 'Show'
    min_strength: int = 0
    prospective_threshold: float = 1.
    statuses: tuple[str,...] = ("Prospective","Active (Entry Valid)","Active (Targets Hit)")
    show_ratios: bool = True
    show_ob: bool = True
    show_fvg: bool = True
    show_tl: bool = False
    high_precision_only: bool = False
    percentages: bool = False
    strength_details: str = 'Show Compact' 
    show_other_ob: bool = False
    harmonic_color: str = '#2962FF'
    bolt_color: str = '#00BFA5'
    price_color: str = '#00BCD4'
    sl_color: str = '#FF4545'
    bull_color: str = '#169B75'
    bear_color: str = '#EF4444'
    text_color: str = '#FFFFFF'
    pattern_opacity: float = 0.04
    prz_opacity: float = 0.06
    def __post_init__(self):
        for name in ('calculated_bars','lookback','major','minor','max_a','rsi_length','macd_fast','macd_slow','macd_signal','ob_length','ob_keep','max_active','max_draw'):
            if getattr(self,name) < 1: raise ValueError(f'{name} must be positive')
        if not (0 <= self.pattern_opacity <= 1 and 0 <= self.prz_opacity <= 1): raise ValueError('Opacity must be in [0,1]')
        if self.overlap_mode not in ('Show All Patterns',"Don't Repeat Same Pattern",'One Pattern Only','Two Patterns','Three Patterns','Four Patterns'): raise ValueError('Invalid overlap mode')
        if self.patterns_type not in ('Bullish Patterns','Bearish Patterns','Both'): raise ValueError('Invalid direction')
        if self.lightning_bolt_prz not in ('PRZ Only','PRZ 2 Only','Both'): raise ValueError('Invalid Bolt PRZ mode')
        if self.crab_entry not in ('1.618','1.902'): raise ValueError('Invalid Crab entry')
        if self.minimum_rrr not in ('All Ratios','1:1','1.5:1','2:1','2.5:1','3:1'): raise ValueError('Invalid minimum RRR')
        for name, default in (('min_stop_loss',1.),('max_stop_loss',4.)):
            try: v=float(getattr(self,name))
            except (ValueError,TypeError): v=default
            setattr(self,name,max(0.,v) if math.isfinite(v) else default)
        if self.min_stop_loss>self.max_stop_loss: self.min_stop_loss,self.max_stop_loss=self.max_stop_loss,self.min_stop_loss
        if self.stop_loss not in ('Show','Hide') or self.pattern_label not in ('Show','Hide'): raise ValueError('Invalid drawing visibility')
        if self.min_strength not in range(0,9): raise ValueError('min_strength must be 0..8')
        if self.stop_loss_method not in ('Classic','Below OBs','Adaptive ATR','Fibonacci','E2 as SL'): raise ValueError('Invalid stop method')
        if self.stop_loss_type not in ('Candle Close','Touch') or self.trailing_type not in ('1-Target Trailing','2-Target Trailing','3-Target Trailing'): raise ValueError('Invalid trade management mode')
        if self.potential_reversal_zone not in ('Show','Show Entry 1 Only','Show Entry 2 Only','Hide') or any(v not in ('Show','Hide') for v in (self.harmonic_patterns,self.targets_visibility)): raise ValueError('Invalid harmonic visibility')
        if self.prospective_threshold not in (.382,.5,.618,.886,1.,1.13): raise ValueError('Invalid prospective threshold')
        for val, choices in ((self.alternative_x_mode,ALTERNATIVE_X_MODES),(self.lightning_bolt_overlap,BOLT_OVERLAP_MODES),(self.targets_type,TARGET_TYPES),(self.crab_threshold,CRAB_THRESHOLDS),(self.prospective_invalidation,INVALIDATION_MODES)):
            if val not in choices: raise ValueError(f'Invalid option: {val}')
        if not 1<=self.max_draw<=100: raise ValueError('max_draw must be 1..100')
        if self.mitigation not in ('Wick','Close'): raise ValueError('Invalid mitigation')
        if self.tick_size is not None and (not math.isfinite(self.tick_size) or self.tick_size <= 0): raise ValueError('Invalid tick size')
        if any(name not in NAMES for name in self.visible): raise ValueError('Unknown pattern')
        if any(s not in ('Prospective','Active (Entry Valid)','Active (Targets Hit)','Closed (Profit)','Closed (Loss)','Closed (Break-even)') for s in self.statuses): raise ValueError('Unknown status')
    @property
    def crab_follow_bc(self): return self.crab_threshold=='Same as PDT'
    @property
    def rebound_distance(self): return INVALIDATION_MODES.index(self.prospective_invalidation)
    def price(self, p: float) -> float:
        if self.tick_size is None: return p
        tick=Decimal(str(self.tick_size))
        return float((Decimal(str(p))/tick).quantize(Decimal('1'),rounding=ROUND_HALF_UP)*tick)

@dataclass
class Seed:
    ai: int
    a: float
    bi: int
    b: float
    rb: Optional[float]
    max_seen: float
    before_b: float
    ci: Optional[int] = None
    c: Optional[float] = None
    scanned_early: bool = False

@dataclass(frozen=True)
class Block:
    i: int
    top: float
    bot: float
    bull: bool
    bearish: bool = False

@dataclass
class Pattern:
    kind: int
    xi: Optional[int]
    ai: int
    bi: int
    ci: int
    born: int
    x: Optional[float]
    a: float
    b: float
    c: float
    rx: Optional[float]
    rb: Optional[float]
    ratio_b: Optional[float]
    ratio_c: float
    ratio_d: float
    e1: float
    e2: float
    sl: float
    gate: float
    ready: bool
    targets: tuple[float,...]
    local_rsi: bool = False
    rebound_floor: int = 7
    early_rebound_floor: int = 7
    early_targets: Optional[tuple[float,...]] = None
    hit: bool = False
    di: Optional[int] = None
    dl: Optional[float] = None
    xd: bool = False
    bd: bool = False
    mac: bool = False
    xb: bool = False
    fib_accurate: bool = False
    trend: bool = False
    trend_line: Optional[tuple] = None
    early_trend_line: Optional[tuple] = None
    early_trend: bool = False
    strength_window_ended: bool = False
    fvg_zone: Optional[tuple] = None
    early_fvg_zone: Optional[tuple] = None
    reversal: bool = False
    reversal_bar: Optional[int] = None
    reversal_low: Optional[float] = None
    tlb: bool = False
    breakout_broken: bool = False
    tlb_break_bar: Optional[int] = None
    tlb_renew_from: Optional[int] = None
    tlb_required_peak: Optional[int] = None
    tlb_required_peak_price: Optional[float] = None
    tlb_before_entry: bool = False
    tlb_close: Optional[float] = None
    tlb_window_ended: bool = False
    breakout_line: Optional[tuple] = None
    best_tp: int = 0
    support: Optional[Block] = None
    primary1: Optional[float] = None
    primary2: Optional[float] = None
    early1: Optional[float] = None
    early2: Optional[float] = None
    early_sl: Optional[float] = None
    fixed_d: Optional[int] = None
    time_end: Optional[int] = None
    chosen: int = 0
    second: bool = False
    recovery: bool = False
    closed_bar: Optional[int] = None
    final_status: str = ''
    formed_bar: Optional[int] = None
    bearish: bool = False
    prz_freeze_bar: Optional[int] = None
    single: bool = False
    @property
    def name(self): return NAMES[self.kind]
    @property
    def score(self): return sum(ok for _,ok in self.strength_items)
    @property
    def strength_items(self): return [('RSI',self.xd or self.bd or self.xb or self.local_rsi),('MACD',self.mac),('OB',self.support is not None),('FVG',self.fvg_zone is not None),('FIB',self.fib_accurate),('TL',self.trend),('TLB',self.tlb),('REV',self.reversal)]
    @property
    def closed(self): return self.closed_bar is not None
    @property
    def category(self): return ('Closed (Break-even)' if self.final_status=='Closed after entry 1 target (0%)' else 'Closed (Loss)' if self.final_status.startswith('SL hit') else 'Closed (Profit)') if self.closed else ('Active (Targets Hit)' if self.best_tp or self.recovery else 'Active (Entry Valid)') if self.hit else 'Prospective'
    def gain(self,price):
        base=(self.e1+self.e2)/2 if self.second else self.e1
        return (-1 if self.bearish else 1)*100*(price-base)/abs(base)
    @property
    def target_prefix(self): return "T" if self.bearish else "TP"
    @property
    def status(self):
        if self.closed: return self.final_status
        if not self.hit: return 'Prospective'
        if self.best_tp: return f'{self.target_prefix} {self.best_tp} hit ({percent(self.gain(self.targets[self.best_tp-1]))})'
        if self.recovery: return f'Entry 1 target hit ({percent(self.gain(self.e1))})'
        return 'Reached (Entry 2)' if self.second else 'Reached (Entry 1)'
    def trail(self,cfg=None):
        lag=int(cfg.trailing_type[0]) if cfg is not None else 2
        if self.best_tp > lag: return self.targets[self.best_tp-lag-1]
        if self.best_tp >= 1: return self.e1
        return self.e2 if self.recovery else None
    @property
    def status_color(self):
        return '#FFFF00' if self.status=='Closed after entry 1 target (0%)' else ('#22C55E' if self.bearish else '#FF4545') if self.status.startswith('SL hit') else ('#FF4545' if self.bearish else '#22C55E') if self.best_tp or self.recovery else '#4D9FFF' if self.hit else '#FFFFFF'
    @property
    def display_label(self):
        return f"{self.name} ({self.score}) | {self.status}"
    def finish(self,i,status):
        self.closed_bar=i; self.final_status=status
    def finish_tp(self,i):
        self.finish(i,f'Closed after {self.target_prefix} {self.best_tp} ({percent(self.gain(self.targets[self.best_tp-1]))})')
    def drawing_bounds(self,last):
        now=self.closed_bar if self.closed else last
        d=self.fixed_d if self.kind==7 else self.di if self.hit else now
        left=self.ci if self.kind==7 and self.chosen==2 else d
        span=self.ci-self.ai
        projection=15 if self.kind==7 else max(15,math.floor(1.382*span+.5)+4-span)
        right=(self.fixed_d if self.chosen==2 else self.time_end) if self.kind==7 else now+projection
        ts=self.di if self.hit else max(d,now+3) if self.kind==7 else now+3
        if self.kind==7 and self.hit: right=max(right,(self.prz_freeze_bar if self.prz_freeze_bar is not None else now)+5)
        te=max(ts,now+projection) if self.hit else max(self.time_end,ts+1) if self.kind==7 else ts+max(0,right-left)
        return d,left,right,ts,te

def percent(value):
    return ('+' if value>0 else '')+f'{value:.2f}%' 

@dataclass
class Result:
    candles: list[Candle]
    active: list[Pattern]
    blocks: list[Block]
    settings: Settings
    rebound_cancelled: dict = field(default_factory=dict)
    @property
    def displayed(self):
        cfg=self.settings
        eligible=[(i,p,shape(p)) for i,p in enumerate(alternative_x_selection(self.active,cfg.alternative_x_mode)) if p.ready and p.name in cfg.visible and status_visible(p,cfg) and any(display_zones(p,cfg)) and display_pattern(p,cfg).score>=cfg.min_strength]
        mode=cfg.overlap_mode
        eligible=sorted((item for item in eligible if not cfg.high_precision_only or item[1].fib_accurate),key=lambda o:o[0],reverse=True)
        if cfg.lightning_bolt_overlap=='Hide Shared BC':
            keys={(p.bearish,p.bi,p.ci,p.b,p.c) for _,p,_ in eligible if p.kind!=7}
            eligible=[item for item in eligible if item[1].kind!=7 or (item[1].bearish,item[1].bi,item[1].ci,item[1].b,item[1].c) not in keys]
        if mode=='Show All Patterns': return [p for _,p,_ in eligible[:cfg.max_draw]]
        if mode=="Don't Repeat Same Pattern":
            keep=[]
            for item in sorted(eligible,key=strength_rank,reverse=True):
                if not overlap_limit(item[2],[o for o in keep if o[1].kind==item[1].kind],1): keep.append(item)
                if len(keep)>=cfg.max_draw: break
            return [p for _,p,_ in sorted(keep,key=lambda o:o[0],reverse=True)]
        limit={'One Pattern Only':1,'Two Patterns':2,'Three Patterns':3,'Four Patterns':4}[mode]
        keep=[]
        for item in sorted(eligible,key=strength_rank,reverse=True):
            if not overlap_limit(item[2],keep,limit): keep.append(item)
            if len(keep)>=cfg.max_draw: break
        return [p for _,p,_ in sorted(keep,key=lambda o:o[0],reverse=True)]
    def records(self):
        records=[]
        for original in self.displayed:
            p=display_pattern(original,self.settings)
            r=asdict(p)
            r["preview_only"]=p is not original
            if p.bearish:
                for k in ('x','a','b','c','e1','e2','sl','gate','primary1','primary2','early1','early2','early_sl','dl'):
                    if r[k] is not None: r[k]=-r[k]
                r['targets']=[-v for v in p.targets]
                if p.early_targets: r['early_targets']=[-v for v in p.early_targets]
                if p.support: r['support'].update(top=-p.support.bot,bot=-p.support.top,bull=not p.support.bull)
            r['direction']='Bearish' if p.bearish else 'Bullish' 
            r.update(name=p.name,strength=p.score,status=p.status,display_label=p.display_label,status_color=p.status_color,category=p.category,trail_price=(-p.trail(self.settings) if p.bearish and p.trail(self.settings) is not None else p.trail(self.settings)),drawing_bounds=display_bounds(original,self.settings,len(self.candles)-1),
                     x_time=self.candles[p.xi].timestamp if p.xi is not None else None,
                     a_time=self.candles[p.ai].timestamp,b_time=self.candles[p.bi].timestamp,
                     c_time=self.candles[p.ci].timestamp,
                     entry_time=self.candles[p.di].timestamp if p.di is not None else None,
                     d_time=self.candles[p.fixed_d if p.kind==7 else p.di if p.hit else len(self.candles)-1].timestamp if 0 <= (p.fixed_d if p.kind==7 else p.di if p.hit else len(self.candles)-1) < len(self.candles) else None,
                     discovered_time=self.candles[p.born].timestamp)
            records.append(r)
        return records


# V46 display-only rules: price normalization mirrors the exact JS engine.
FIT_REFS=(
 ((.618,),(1.272,1.618),(1,),None,1),
 ((.5,),(1.618,2),(1.272,),None,1),
 ((.382,),(2,2.24,2.618,3.14,3.618),(1.618,),None,1),
 ((.786,),(1.618,),(1,1.272),None,1),
 ((.382,.5,.618),(1.618,2,2.24),None,(1.13,1.272,1.414,1.618),1),
 ((.382,.5,.618),(2.618,3.14,3.618),(1.272,1.618),None,.5),
 ((.886,),(2.24,2.618,3.14,3.618),(1,1.272),None,1),
)
def zone_eligible(e1,e2,sl,tp1,cfg,single=False):
    # Prices are in bullish coordinates, mirrored for bearish. Planned equal quantities.
    if not all(v is not None and math.isfinite(v) for v in (e1,e2,sl,tp1)): return False
    avg=e1 if single else (e1+e2)/2; base=abs(avg); risk=avg-sl; reward=tp1-avg
    if not (base>0 and e1>=e2 and sl<=e2 and tp1>e1 and risk>0 and reward>0): return False
    pct=100*risk/base
    tol=math.ulp(1.)*32*max(map(abs,(e1,e2,sl,tp1)))
    pct_tol=100*tol/base
    if pct<cfg.min_stop_loss-pct_tol or pct>cfg.max_stop_loss+pct_tol: return False
    r=0 if cfg.minimum_rrr=='All Ratios' else float(cfg.minimum_rrr.split(':')[0])
    return r==0 or reward+tol*max(1,r)>=r*risk
def display_zones(p,cfg):
    main=zone_eligible(p.e1,p.e2,p.sl,p.targets[0] if p.targets else None,cfg,p.single)
    if p.kind!=7: return main,False
    primary=cfg.lightning_bolt_prz!='PRZ 2 Only'; early=cfg.lightning_bolt_prz!='PRZ Only'
    if p.chosen: return main and (early if p.chosen==2 else primary),False
    return main and primary, early and zone_eligible(p.early1,p.early2,p.early_sl,p.primary1,cfg,p.single)
def display_pattern(p,cfg):
    from dataclasses import replace
    main,alt=display_zones(p,cfg)
    if p.kind==7 and p.chosen==0 and not main and alt:
        return replace(p,chosen=2,e1=p.early1,e2=p.early2,sl=p.early_sl,targets=p.early_targets,trend_line=p.early_trend_line,trend=p.early_trend,fvg_zone=p.early_fvg_zone)
    return p
def display_bounds(p,cfg,last):
    d=display_pattern(p,cfg)
    a,l,r,ts,te=d.drawing_bounds(last)
    return a,l,r,ts,te
def alternative_x_selection(active,mode):
    if mode=='Show Both': return active
    groups={}
    for p in active:
        if p.ready and p.kind!=7 and p.xi is not None and p.x is not None:
            groups.setdefault((p.bearish,p.kind,p.ai,p.bi),[]).append(p)
    main={}
    for key,group in groups.items():
        if len({p.xi for p in group})>1:
            main[key]=min(group,key=lambda p:(p.x,p.xi)).xi
    return [p for p in active if not p.ready or p.kind==7 or (p.bearish,p.kind,p.ai,p.bi) not in main or (p.xi==main[(p.bearish,p.kind,p.ai,p.bi)])==(mode=='Show Main')]

def status_visible(p,cfg):
    return p.category in cfg.statuses
def same_d(a,b): return abs(a-b)<=math.ulp(1.)*16*max(abs(a),abs(b))
def shape(p):
    v=[p.a,p.b,p.c]+([p.x] if p.xi is not None else [])
    if p.bearish: v=[-x for x in v]
    return p.ai if p.xi is None else p.xi,p.born,min(v),max(v)
def strength_rank(item):
    i,p,(_,_,lo,hi)=item
    return p.score,hi-lo,p.formed_bar if p.formed_bar is not None else p.born,p.born,i
RETRACEMENT_REFS=(.382,.5,.618,.707,.786,.886)
def ratio_precise(value,refs):
    return value>0 and math.isfinite(value) and any(abs(value-r)<.05*r-math.ulp(1.)*8*max(value,r) for r in refs)
def fibonacci_accurate(p):
    ab,bc=p.a-p.b,p.c-p.b
    if min(ab,bc)<=0: return False
    if p.kind==7: return ratio_precise(bc/ab,RETRACEMENT_REFS)
    if p.xi is None: return False
    xa,cd=p.a-p.x,p.c-p.e1
    if min(xa,cd)<=0: return False
    br,cr,ar,ir,w=FIT_REFS[p.kind]
    return ratio_precise(ab/xa,br) and ratio_precise(bc/ab,ir or RETRACEMENT_REFS) and ratio_precise((p.a-p.e1)/xa,(p.ratio_d,)) and ratio_precise(cd/bc,cr)
def original_stop_hit(p,c,cfg):
    return c.low<=p.sl if cfg.stop_loss_type=='Touch' else c.closed and c.close<p.sl
def overlap_limit(s,keep,limit):
    a,b,lo,hi=s; clips=[]
    for _,_,(c,d,l,h) in keep:
        r=max(a,c),min(b,d),max(lo,l),min(hi,h)
        if r[0]<r[1] and r[2]<r[3]: clips.append(r)
    if len(clips)<limit: return False
    if limit==1: return True
    edges=sorted({v for r in clips for v in r[:2]})
    for x,y in zip(edges,edges[1:]):
        events=sorted((v,delta) for c,d,l,h in clips if c<y and d>x for v,delta in ((l,1),(h,-1)))
        n=0
        for _,delta in events:
            n+=delta
            if n>=limit: return True
    return False


def divergence(p,r,d,dr):
    return p is not None and r is not None and dr is not None and ((d<p and dr>r) or (d>p and dr<r))


def stop_price(e1,e2,support_low=None,settings=None,kind=1,origin=None,span=None,r2=1.,atr=None):
    cfg=settings or Settings()
    def down(v): return math.floor(v/cfg.tick_size+math.ulp(1.)*8*max(1,abs(v/cfg.tick_size)))*cfg.tick_size if cfg.tick_size else v
    def up(v): return math.ceil(v/cfg.tick_size-math.ulp(1.)*8*max(1,abs(v/cfg.tick_size)))*cfg.tick_size if cfg.tick_size else v
    if cfg.stop_loss_method=='Adaptive ATR': return down(e2-.5*atr) if atr is not None and atr>0 else math.nan
    if kind not in (5,6) and cfg.stop_loss_method=='E2 as SL': return e2
    if kind not in (5,6) and cfg.stop_loss_method=='Fibonacci':
        ratio=next((v for v in BOLT_FIB if v>r2+1e-10),None)
        return origin-ratio*span if ratio is not None and origin is not None and span is not None else math.nan
    w=e1-e2; pct=round(100*w/abs(e2),10); floor=e2-.01*abs(e2)
    base=cfg.price(e2-w) if pct<=1 else cfg.price(min(e2-w*(.5 if pct<=4 else .4 if pct<10 else .333),floor))
    if pct>1 and base>floor: base=down(floor)
    if kind in (5,6): base=cfg.price(origin-2*span)
    if cfg.stop_loss_method!='Below OBs' or support_low is None or support_low>=base or origin is None: return base
    if kind==7:
        j=next((i for i,r in enumerate(BOLT_FIB) if abs(r-r2)<1e-10),-1)
        ratio=BOLT_FIB[j+1] if 0<=j<len(BOLT_FIB)-1 else None
    elif kind==1 or kind in (0,4) and r2==1: ratio=1.13
    elif kind==2 or kind in (0,4) and r2==1.272: ratio=1.414
    elif kind==3: ratio=1.618
    elif kind in (5,6): ratio=2.24
    else: ratio=None
    if ratio is None: return base
    cap=origin-ratio*span
    if cap>=base: return base
    edge=down(support_low)
    if cfg.tick_size and edge>=support_low: edge-=cfg.tick_size
    return min(base,up(max(cap,edge)))

def atr_series(bars,n=14):
    out=[]; acc=0.; prev=None
    for i,b in enumerate(bars):
        tr=max(b.high-b.low,abs(b.high-bars[i-1].close),abs(b.low-bars[i-1].close)) if i else b.high-b.low
        if b.closed:
            if prev is None:
                acc+=tr
                if i==n-1: prev=acc/n
            else: prev=(prev*(n-1)+tr)/n
        out.append(prev)
    return out

# V46: confirmed wick pivots, persistent breakout state and dynamic replacement.
TLB_MIN_TOUCHES, TLB_MIN_LENGTH, TLB_MIN_SPACING, TLB_TOUCH_TOL = 2, 30, 4, .002
# tuple: first index, second index, first price, slope, touches, error, last touch, second price

def tl_level(t,i): return t[7]+t[3]*(i-t[1])
def above(c,t,i): return c.closed and min(c.open,c.close)>tl_level(t,i)
def below(c,t,i): return c.closed and max(c.open,c.close)<tl_level(t,i)
def contact_error(t,h,j):
    level=tl_level(t,j)
    return abs(h[j]-level)/max(abs(level),1e-30)
def trend_color(bearish,positive): return '#22C55E' if bool(positive)!=bool(bearish) else '#FF4545'

class BreakoutTracker:
    def __init__(self,bars,h,cfg): self.bars=bars; self.h=h; self.cfg=cfg; self.pivots=[]; self.lines=[]; self.peak=None
    def advance(self,i):
        q=self.cfg; n=max(1,q.minor); h=self.h; bars=self.bars; floor=max(0,i-q.lookback)
        self.peak=None
        if not bars[i].closed: return self.lines
        lines=[t for t in self.lines if t[0]>=floor and not above(bars[i],t,i)]
        pivots=[j for j in self.pivots if j>=floor]; j=i-n
        if j>=floor and _pivot(h,j,n,n):
            self.peak=(j,h[j])
            updated=[]
            for t in lines:
                err=contact_error(t,h,j)
                updated.append(t[:4]+(t[4]+1,t[5]+err,j,t[7],h[j]) if j-t[6]>=TLB_MIN_SPACING and err<=TLB_TOUCH_TOL else t)
            lines=updated
            for a in pivots:
                if j-a<TLB_MIN_SPACING or h[j]>=h[a]: continue
                t=(a,j,h[a],(h[j]-h[a])/(j-a),2,0.,j,h[j],h[j])
                if any((bars[k].close>tl_level(t,k)+math.ulp(1.)*32*max(abs(tl_level(t,k)),abs(bars[k].close))) if k<=j else above(bars[k],t,k) for k in range(a+1,i+1)): continue
                last=a; count=2; err=0.
                for k in pivots:
                    if k<=a or k>=j or k-last<TLB_MIN_SPACING or j-k<TLB_MIN_SPACING: continue
                    d=contact_error(t,h,k)
                    if d<=TLB_TOUCH_TOL: count+=1; err+=d; last=k
                if count>=TLB_MIN_TOUCHES: lines.append(t[:4]+(count,err,j,h[j],h[j]))
            pivots.append(j)
        self.lines=lines; self.pivots=pivots
        return lines

def breakout_geometry(p,i,q):
    early=p.kind==7 and (p.chosen==2 or (not p.hit and not display_zones(p,q)[0] and display_zones(p,q)[1]))
    d=p.fixed_d if p.kind==7 and not early else p.di if p.di is not None else i
    dp=p.early1 if early and not p.hit else p.e1
    if d is None or d<=p.ci or dp is None or not math.isfinite(dp) or dp>=p.c: return None
    return (dp-p.c)/(d-p.ci),max(TLB_MIN_SPACING,math.ceil((max(p.ai+1,p.di if p.di is not None else i)-p.ai)*TLB_MIN_LENGTH/100))
def eligible_tlb(t,p,i,g,renew_from=None,required_peak=None):
    return bool(t and g and t[0]>=p.ci and t[1]<i and t[1]-t[0]>=g[1] and t[3]<0 and t[4]>=TLB_MIN_TOUCHES and (renew_from is None or t[1]>=renew_from) and (required_peak is None or required_peak in t[:2]) and .5<=t[3]/g[0]<=1.5)
def compare_tlb(a,b,g):
    diff=abs(a[3]-g[0])-abs(b[3]-g[0]); tol=math.ulp(1.)*32*max(abs(g[0]),abs(a[3]),abs(b[3]))
    return b[4]-a[4] or (diff if abs(diff)>tol else 0) or (b[1]-b[0])-(a[1]-a[0]) or a[5]-b[5] or b[1]-a[1]
def choose_tlb(lines,p,i,q,renew_from=None,required_peak=None):
    g=breakout_geometry(p,i,q); best=None
    for t in lines:
        if eligible_tlb(t,p,i,g,renew_from,required_peak) and (best is None or compare_tlb(t,best,g)<0): best=t
    return best
def same_tlb(a,b): return bool(a and b and (a[:3],a[7])==(b[:3],b[7]))
def set_breakout(p,t):
    if not same_tlb(p.breakout_line,t):
        p.tlb=False; p.tlb_before_entry=False; p.tlb_close=None; p.breakout_broken=False; p.tlb_break_bar=None
    p.breakout_line=t
def refresh_tlb(p,lines,i,q):
    g=breakout_geometry(p,i,q); old=p.breakout_line; req=p.tlb_required_peak
    best=choose_tlb(lines,p,i,q,p.tlb_renew_from,req)
    if not eligible_tlb(old,p,i,g,None,req): set_breakout(p,best); return
    if best is None: return
    if same_tlb(old,best) or (p.tlb_renew_from is not None and old[1]<p.tlb_renew_from) or compare_tlb(best,old,g)<0: set_breakout(p,best)
def update_tlb(p,bars,i,previous,current,q,peak=None):
    if p.tlb_window_ended: return
    c=bars[i]
    if p.hit and (p.best_tp>0 or p.closed or c.high>=p.targets[0] or original_stop_hit(p,c,q)):
        p.tlb_window_ended=True; return
    if p.hit and p.di==i and p.tlb and p.tlb_before_entry and p.tlb_close>=p.targets[1]: p.tlb=False; p.tlb_before_entry=False
    prior,prior_broken,prior_bar=p.breakout_line,p.breakout_broken,p.tlb_break_bar
    if p.hit: p.tlb_required_peak=None; p.tlb_required_peak_price=None
    refresh_tlb(p,previous,i,q); t=p.breakout_line
    if t and c.closed:
        if p.breakout_broken and below(c,t,i):
            p.tlb=False; p.tlb_before_entry=False; p.tlb_close=None; p.breakout_broken=False
            p.tlb_renew_from=max(p.tlb_renew_from or 0,p.tlb_break_bar if p.tlb_break_bar is not None else i); p.tlb_break_bar=None
        elif above(c,t,i):
            if not p.breakout_broken: p.breakout_broken=True; p.tlb_break_bar=i
            if not p.tlb and (c.close<p.targets[1] if not p.hit else i>p.di):
                p.tlb=True; p.tlb_before_entry=not p.hit; p.tlb_close=c.close
    if c.closed:
        if not p.hit and peak:
            j,v=peak; after=p.tlb_break_bar if p.tlb_break_bar is not None else p.tlb_renew_from if p.tlb_renew_from is not None else i
            def last_price(t): return t[8] if len(t)>8 else bars[t[6]].high
            higher=bool(t and (p.breakout_broken or p.tlb_renew_from is not None) and j>=after and j>t[6] and v>last_price(t)) or bool(prior_broken and prior and j>=(prior_bar if prior_bar is not None else i) and j>prior[6] and v>last_price(prior))
            pending=p.tlb_required_peak is not None and j>p.tlb_required_peak and v>p.tlb_required_peak_price
            if higher or pending:
                p.tlb_required_peak=j; p.tlb_required_peak_price=v; p.tlb_renew_from=None; set_breakout(p,None)
        refresh_tlb(p,current,i+1,q)

def support_level(t,i): return t[1]+(t[3]-t[1])*(i-t[0])/(t[2]-t[0])
def support_in_band(t,d,e1,sl):
    if not t or not t[4] or t[6]>=d: return False
    v=support_level(t,d); tol=math.ulp(1.)*32*max(abs(v),abs(e1),abs(sl))
    return sl-tol<=v<=e1+tol

def support_point(point,c,t,i):
    if not t: return False
    if not c.closed: return bool(point)
    v=support_level(t,i)
    return True if c.close>v else False if c.close<v else bool(point)

def update_macd(p,c,up,down):
    if not p.strength_window_ended and c.closed:
        if down: p.mac=False
        elif up: p.mac=True

def targets(kind,r1,c,e1,cfg):
    original=GARTLEY_TP if (kind==0 and r1==.786) else NORMAL_TP
    mode='Default' if kind in (5,6) and cfg.crab_entry=='1.902' else cfg.targets_type
    ratios={'Default':original,'First Target: 0.236':NORMAL_TP,'First Target: 0.382':GARTLEY_TP,'Extended Targets':EXTENDED_TP}[mode]
    return tuple(cfg.price(e1+(c-e1)*r) for r in ratios)

def bolt_early_targets(c,d,cfg):
    ratios=EXTENDED_TP if cfg.targets_type=='Extended Targets' else NORMAL_TP
    return (d,)+tuple(cfg.price(d+(c-d)*r) for r in ratios[:6])

def rebound_step(levels,prior,c,distance):
    if not distance or not levels or len(levels)!=7: return prior,False
    def crossed(k): return k+distance<7 and levels[k+distance]>levels[k]
    if crossed(prior) and c.high>=levels[prior+distance]: return prior,True
    floor=next((k for k in range(prior) if c.low<=levels[k]),prior)
    return floor,floor<prior and crossed(floor) and c.close>=levels[floor+distance]

def rebound_key(p): return p.kind,None if p.kind==7 else p.xi,p.ai,p.bi,p.ci

def prospective_rebound(p,c,cfg):
    if not cfg.rebound_distance or p.hit or not p.ready: return False
    if p.kind!=7 or cfg.lightning_bolt_prz!='PRZ 2 Only':
        p.rebound_floor,cancel=rebound_step(p.targets,p.rebound_floor,c,cfg.rebound_distance)
        if cancel: return True
    if p.kind==7 and cfg.lightning_bolt_prz!='PRZ Only' and p.early1 is not None and p.early_targets:
        p.early_rebound_floor,cancel=rebound_step(p.early_targets,p.early_rebound_floor,c,cfg.rebound_distance)
        if cancel: return True
    return False

def update_local_rsi(p,pair):
    if not pair or not p.hit or p.local_rsi or p.strength_window_ended or p.closed or p.best_tp: return
    (i1,v1,r1),(i2,v2,r2)=pair
    bottom=p.sl if p.kind in (5,6) and p.single else p.e2
    if i1>p.ci and i2>=p.di and bottom<=v2<=p.e1 and r1 is not None and r2 is not None and v2<v1 and r2>r1: p.local_rsi=True

def intermediate_fib_price(p,early,e1,e2,cfg):
    if not cfg.intermediate_fib_level or cfg.potential_reversal_zone!='Show': return None
    if p.kind==0 and p.ratio_d==.786: val=p.a-.886*(p.a-p.x)
    elif p.kind==7 and early: val=p.c-1.414*(p.a-p.b)
    elif p.kind==7:
        idx=next((i for i,v in enumerate(BOLT_FIB) if abs(v-p.ratio_d)<1e-10),-1)
        if idx<0 or idx+2>=len(BOLT_FIB): return None
        val=p.c-BOLT_FIB[idx+1]*(p.c-p.b)
    else: return None
    val=cfg.price(val)
    return val if e2<val<e1 else None


def bolt_entries(ab,bc):
    j=min(range(len(BOLT_FIB)),key=lambda k:abs(ab/bc-BOLT_FIB[k]))
    return (BOLT_FIB[j],BOLT_FIB[j+2]) if j+2<len(BOLT_FIB) else None


def _ema(values,length):
    a=2/(length+1); out=[]; prev=None
    for v in values:
        prev=v if prev is None else a*v+(1-a)*prev
        out.append(prev)
    return out


def _rsi(values,length):
    out=[None]*len(values); gain=loss=0.
    for i in range(1,len(values)):
        delta=values[i]-values[i-1]; g=max(delta,0); l=max(-delta,0)
        if i<=length:
            gain+=g/length; loss+=l/length
        else:
            gain=(gain*(length-1)+g)/length; loss=(loss*(length-1)+l)/length
        if i>=length:
            out[i]=100. if loss==0 else 0. if gain==0 else 100-100/(1+gain/loss)
    return out


def _pivot(values,j,left,right,high=True):
    # Most recent of equal extrema, matching common Pine pivot semantics.
    if j-left<0 or j+right>=len(values): return False
    v=values[j]; a=values[j-left:j]; b=values[j+1:j+right+1]
    return (all(v>=x for x in a) and all(v>x for x in b)) if high else (all(v<=x for x in a) and all(v<x for x in b))


class Engine:
    def __init__(self,candles,cfg,bearish=False,extended_bolt=False,extended_harmonics=False):
        from types import SimpleNamespace
        self.bearish=bearish; self.cfg=cfg
        self.original=list(candles)[-cfg.calculated_bars:]
        self.candles=[SimpleNamespace(timestamp=c.timestamp,open=-c.open,high=-c.low,low=-c.high,close=-c.close,volume=c.volume,closed=c.closed) for c in self.original] if bearish else self.original
        self.h=[c.high for c in self.candles]; self.l=[c.low for c in self.candles]; self._la=None
        self.v=[c.volume for c in self.candles]; cl=[c.close for c in self.candles]
        self.rsi=_rsi(cl,cfg.rsi_length)
        m=[a-b for a,b in zip(_ema(cl,cfg.macd_fast),_ema(cl,cfg.macd_slow))]; sig=_ema(m,cfg.macd_signal)
        self.mac=[False]+[m[i]>sig[i] and m[i-1]<=sig[i-1] for i in range(1,len(m))] if m else []
        self.mac_opposite=[False]+[m[i]<sig[i] and m[i-1]>=sig[i-1] for i in range(1,len(m))] if m else []
        self.seeds=[]; self.late_seeds=[]; self.blocks=[]; self.active=[]; self.extra_x=[]; self.gaps=[]; self.previous_gaps=[]; self.trend_cache={}; self.direction=0
        self.atr=atr_series(self.candles) if cfg.stop_loss_method=='Adaptive ATR' else None
        self.breakout_tracker=BreakoutTracker(self.candles,self.h,cfg); self.previous_breakout=[]; self.current_breakout=[]
        self.rebound_cancelled={}; self.previous_local_pivot=None; self.local_rsi_pair=None
        self.major_lows=set(); self.major_highs=set(); self.extended_bolt=extended_bolt; self.extended_harmonics=extended_harmonics

    def positive(self,p): return p<0 if self.bearish else p>0

    def support(self,e1,e2):
        center=e2-(e1-e2)*5/12
        eligible=[o for o in self.blocks if o.bull and o.top>=e2 and o.bot<=e1]
        return min(eligible,key=lambda o:abs(o.bot-center),default=None)

    def stop_support(self,e1,e2):
        return min((o.bot for o in self.blocks if o.bull and o.top>=e2 and o.bot<=e1),default=None) if self.cfg.stop_loss_method=='Below OBs' else None

    def trend_between(self,e1,sl,d,i):
        cutoff=min(d,i); n=self.cfg.minor; start=max(0,cutoff-self.cfg.lookback)
        if cutoff not in self.trend_cache:
            pc=self.__dict__.setdefault('_pv',{})        # a pivot low at j depends only on l[j-n..j+n]: computed once per bar
            pivots=[]
            for j in range(start+n,cutoff-n+1):
                q=pc.get((j,n))
                if q is None: q=pc[(j,n)]=_pivot(self.l,j,n,n,False)
                if q: pivots.append(j)
            lines=[]
            for ai,j in enumerate(pivots[:-1]):
                v=self.l[j]
                if _np is not None and cutoff-j>2:      # same IEEE subtraction/division element by element, only faster (Mohammad 28/12: scan delay)
                    if self._la is None or len(self._la)!=len(self.l): self._la=_np.asarray(self.l,dtype=_np.float64)
                    m=float(((self._la[j+1:cutoff]-v)/_np.arange(1,cutoff-j,dtype=_np.float64)).min())
                else: m=min(((self.l[k]-v)/(k-j) for k in range(j+1,cutoff)),default=math.inf)
                if m<=0: continue
                for k in pivots[ai+1:]:
                    slope=(self.l[k]-v)/(k-j)
                    if 0<slope<=m+math.ulp(1.)*32*max(abs(v),abs(self.l[k]))/(k-j): lines.append((j,k,v,self.l[k],slope))
            self.trend_cache[cutoff]=lines
            if len(self.trend_cache)>64: self.trend_cache.pop(next(iter(self.trend_cache)))
        best=None; rank=None
        for j,k,v,v2,slope in self.trend_cache[cutoff]:
            if k>=d: continue
            price=v2+slope*(d-k); tol=math.ulp(1.)*32*max(abs(price),abs(e1),abs(sl))
            if price>e1+tol or price<sl-tol: continue
            key=(abs(price-(e1+sl)/2),-k,-j)
            if rank is None or key<rank: rank=key; best=(j,v,d,price,True,'#22C55E',k)
        return best
    def update_trend(self,p,i,was_hit):
        c=self.candles[i]
        if not was_hit and p.hit and p.kind==7 and p.chosen==2:
            p.trend_line,p.trend=p.early_trend_line,p.early_trend
        if p.strength_window_ended: return
        d=p.fixed_d if p.kind==7 and p.chosen!=2 else p.di if p.hit else i
        def zone(line,point,e1,sl,anchor,can_select):
            if can_select and not support_in_band(line,anchor,e1,sl):
                line=self.trend_between(e1,sl,anchor,i); point=bool(line)
                j=i if c.closed else i-1
                if line and j>=0: point=support_point(point,self.candles[j],line,j)
            return line,support_point(point,c,line,i)
        p.trend_line,p.trend=zone(p.trend_line,p.trend,p.e1,p.sl,d,not was_hit)
        if p.kind==7 and not p.hit and p.early1 is not None:
            p.early_trend_line,p.early_trend=zone(p.early_trend_line,p.early_trend,p.early1,p.early_sl,i,True)
        else: p.early_trend_line,p.early_trend=None,False
    def update_gaps(self,i):
        c=self.candles[i]; self.previous_gaps=self.gaps
        self.gaps=[(j,min(top,c.low),bot) for j,top,bot in self.gaps if j>=i-self.cfg.lookback and c.low>bot]
        if i>=2 and c.closed and self.l[i]>self.h[i-2]: self.gaps.append((i,self.l[i],self.h[i-2]))
    def matching_gap(self,e1,e2,source):
        matches=[(min(top,e1)-max(bot,e2),j,top,bot) for j,top,bot in source if min(top,e1)>max(bot,e2)]
        return max(matches)[1:] if matches else None
    def reversal(self,i):
        c=self.candles[i]; body=abs(c.close-c.open); rg=c.high-c.low
        if not c.closed or rg<=0: return False
        if i>=2:
            group=self.candles[i-2:i+1]
            if all(b.closed and b.high>b.low and b.close>b.open and b.close-b.open>=.6*(b.high-b.low) and b.high-b.close<=.2*(b.high-b.low) and (j==0 or group[j-1].open<=b.open<=group[j-1].close<b.close) for j,b in enumerate(group)): return True
        if rg*.05<=body<=rg/3 and min(c.open,c.close)-c.low>=2*body and c.high-max(c.open,c.close)<=body*.5: return True
        if i>=1:
            p=self.candles[i-1]
            if p.close<p.open and c.close>c.open and c.open<=p.close and c.close>=p.open: return True
            if i>=2:
                a=self.candles[i-2]; ab=a.open-a.close
                if ab>0 and c.close>c.open and ab>=(a.high-a.low)*.6 and abs(p.close-p.open)<=ab*.35 and max(p.open,p.close)<=a.close+ab*.2 and c.close>(a.open+a.close)/2: return True
        n=self.cfg.minor
        return any(_pivot(self.l,k,n,n,False) and min(self.l[k+1:i],default=math.inf)>=self.l[k] and c.low<self.l[k]<c.close for k in range(i-n-1,max(n,i-self.cfg.lookback)-1,-1))

    def update_blocks(self,i):
        n=self.cfg.ob_length; j=i-n; c=self.candles[i]
        if j>=0:
            after_h=max(self.h[j+1:i+1]); after_l=min(self.l[j+1:i+1])
            if self.h[j]>after_h: self.direction=0
            elif self.l[j]<after_l: self.direction=1
            if _pivot(self.v,j,n,n) and self.v[j]>0:
                mid=(self.h[j]+self.l[j])/2
                if self.direction==1 and after_l>=self.l[j]: self.blocks.append(Block(j,mid,self.l[j],True,self.bearish))
                elif self.direction==0 and after_h<=self.h[j]: self.blocks.append(Block(j,self.h[j],mid,False,self.bearish))
        kept=[]; counts={True:0,False:0}
        for o in reversed(self.blocks):
            invalid=(c.low<o.bot if o.bull else c.high>o.top) if self.cfg.mitigation=='Wick' else c.closed and (c.close<o.bot if o.bull else c.close>o.top)
            if not invalid and counts[o.bull]<self.cfg.ob_keep:
                kept.append(o); counts[o.bull]+=1
        self.blocks=list(reversed(kept))

    def update(self,p,i):
        if p.closed: return True
        c=self.candles[i]
        if p.kind==7 and not p.hit and i>=p.fixed_d: p.early1=p.early2=p.early_sl=None
        if not p.hit and (c.high>=p.c or (p.kind==7 and i>p.time_end)): return False
        newly_ready=not p.ready
        if newly_ready:
            if c.low>p.gate+math.ulp(1.0)*8*max(abs(c.low),abs(p.gate)): return True
            p.ready=True; p.formed_bar=i
        if p.kind in (5,6) and not self.cfg.crab_follow_bc and not p.hit and (c.close if newly_ready else c.high)>=p.b: return False
        was_hit=p.hit
        if not p.hit:
            enter=p.kind!=7 and c.low<=p.e1
            if p.kind==7:
                if p.ci<=i<p.fixed_d and p.early1 is not None and c.low<=p.early1 and c.high>=p.early2:
                    p.chosen=2; p.e1,p.e2,p.sl=p.early1,p.early2,p.early_sl
                    p.targets=p.early_targets
                    enter=True
                elif p.fixed_d<=i<=p.time_end and c.low<=p.primary1 and c.high>=p.primary2:
                    p.chosen=1; enter=True
            if enter: p.hit=True; p.di=i
            elif prospective_rebound(p,c,self.cfg):
                self.rebound_cancelled.setdefault(rebound_key(p),i)
                return False
        if p.hit and (p.best_tp>0 or c.high>=p.targets[0] or original_stop_hit(p,c,self.cfg)): p.strength_window_ended=True
        if not was_hit or not p.strength_window_ended: self.update_trend(p,i,was_hit)
        update_macd(p,c,self.mac[i],self.mac_opposite[i])
        if not was_hit:
            p.fvg_zone=self.matching_gap(p.primary1 if p.kind in (5,6) else p.e1,p.e2,self.previous_gaps if p.hit else self.gaps)
            p.early_fvg_zone=self.matching_gap(p.early1,p.early2,self.gaps) if not p.hit and p.early1 is not None else None
        p.support=self.support(p.primary1 if p.kind in (5,6) else p.e1,p.e2)
        if p.hit:
            later=was_hit and i>p.di; prev=p.best_tp
            prior_recovery=p.recovery; prior_second=p.second
            trail=p.trail(self.cfg) if prev else None
            if original_stop_hit(p,c,self.cfg):
                p.second=not p.single
                p.finish(i,f'SL hit ({percent(p.gain(p.sl if self.cfg.stop_loss_type=="Touch" else c.close))})')
            elif later and trail is not None and c.low<=trail:
                p.finish_tp(i)
            elif later and self.cfg.entry1_as_target and prior_recovery and prev==0 and c.low<=p.e2:
                p.finish(i,'Closed after entry 1 target (0%)')
            else:
                if not p.single and c.low<=p.e2: p.second=True
                if p.e2<=c.low<=(p.primary1 if p.kind in (5,6) else p.e1) and (p.dl is None or c.low<=p.dl):
                    p.dl=c.low
                    p.xd=p.kind!=7 and divergence(p.x,p.rx,c.low,self.rsi[i])
                    p.bd=divergence(p.b,p.rb,c.low,self.rsi[i])
                progress=c.high if later and (prior_second or not p.second) else c.close
                if self.cfg.entry1_as_target and p.second and progress>=p.e1: p.recovery=True
                for k in range(7,0,-1):
                    if progress>=p.targets[k-1]:
                        p.best_tp=max(p.best_tp,k); break
                if p.best_tp==7: p.finish_tp(i)
                elif later and p.best_tp>prev and p.best_tp>=1:
                    if c.close<=p.trail(self.cfg): p.finish_tp(i)
                elif later and self.cfg.entry1_as_target and not prior_recovery and p.recovery and p.best_tp==0 and c.close<=p.e2:
                    p.finish(i,'Closed after entry 1 target (0%)')
            update_local_rsi(p,self.local_rsi_pair)
            if c.closed and p.best_tp==0:
                if p.reversal and i>p.reversal_bar and c.close<p.reversal_low:
                    p.reversal=False; p.reversal_bar=p.reversal_low=None
                elif not p.reversal and not p.closed and c.high<p.targets[0] and c.close>=p.sl and self.reversal(i):
                    p.reversal=True; p.reversal_bar=i; p.reversal_low=c.low
        update_tlb(p,self.candles,i,self.previous_breakout,self.current_breakout,self.cfg,self.breakout_tracker.peak)
        if p.kind==7 and p.hit and p.prz_freeze_bar is None and (p.best_tp>=1 or p.closed): p.prz_freeze_bar=i
        return True

    def register(self,s,i,kind,xi,x,rx,r_b,r_c,r1,r2,alternative=False):
        if (kind,None if kind==7 else xi,s.ai,s.bi,s.ci) in self.rebound_cancelled: return
        span=s.c-s.b if kind==7 else s.a-x
        origin=s.c if kind==7 else s.a
        e1=self.cfg.price(origin-r1*span); e2=self.cfg.price(origin-r2*span)
        if not (e1>e2 and self.positive(e1) and self.positive(e2) and e1<s.b): return
        ob=self.support(e1,e2); sl=stop_price(e1,e2,self.stop_support(e1,e2),self.cfg,kind,origin,span,r2,self.atr[i-1] if self.atr and i else None)
        gate=s.a-float(self.cfg.crab_threshold.split()[0])*(s.a-x) if kind in (5,6) and not self.cfg.crab_follow_bc else s.c-self.cfg.prospective_threshold*(s.c-s.b)
        if not (self.positive(sl) and sl<=e2): return
        # One valid candidate per type/B/C swing, highest A wins; ties use
        # earliest X then earliest A. Do not replace previously tracked trades.
        pool=self.extra_x if alternative else self.active
        duplicate=next((p for p in pool if (p.kind,p.bi,p.ci)==(kind,s.bi,s.ci) and (not alternative or p.xi==xi)),None)
        if duplicate is not None:
            rank=(s.a,-(s.ai if xi is None else xi),-s.ai)
            old_rank=(duplicate.a,-(duplicate.ai if duplicate.xi is None else duplicate.xi),-duplicate.ai)
            if duplicate.born!=i or rank<=old_rank: return
        p=Pattern(kind,xi,s.ai,s.bi,s.ci,i,x,s.a,s.b,s.c,rx,s.rb,r_b,r_c,r1,e1,e2,sl,gate,kind not in (5,6) or self.cfg.crab_follow_bc,targets(kind,r1,s.c,e1,self.cfg),support=ob,formed_bar=None if kind in (5,6) and not self.cfg.crab_follow_bc else i,bearish=self.bearish)
        p.primary1,p.primary2=e1,e2
        p.xb=kind!=7 and xi is not None and divergence(x,rx,s.b,s.rb)
        p.fib_accurate=fibonacci_accurate(p)
        p.single=kind not in (5,6) and self.cfg.stop_loss_method=='E2 as SL'
        if kind in (5,6) and self.cfg.crab_entry=='1.902':
            p.single=True; p.targets=(e1,)+p.targets[:6]; p.e1=e2
        if kind==7:
            span_t=s.ci-s.ai
            p.fixed_d=s.bi+span_t; p.time_end=s.bi+math.floor(1.382*span_t+.5)+4
            alt1=self.cfg.price(s.c-1.272*(s.a-s.b)); alt2=self.cfg.price(s.c-1.618*(s.a-s.b))
            if alt1>alt2 and self.positive(alt1) and self.positive(alt2) and alt1<e1:
                ob2=self.support(alt1,alt2)
                sl2=stop_price(alt1,alt2,self.stop_support(alt1,alt2),self.cfg,7,s.c,s.a-s.b,1.618,self.atr[i-1] if self.atr and i else None)
                if self.positive(sl2) and sl2<=alt2:
                    p.early1,p.early2,p.early_sl=alt1,alt2,sl2
                    p.early_targets=bolt_early_targets(s.c,e1,self.cfg)
        if self.h[i]<p.c and self.update(p,i):
            if duplicate is not None: pool.remove(duplicate)
            pool.append(p)

    def scan_seed(self,s,i,early=True,crabs=True):
        ab=s.a-s.b; bc=s.c-s.b
        if not ab>0 or not bc>0 or s.ci<=s.bi: return
        rc=bc/ab; ordinary=max(s.before_b,s.c)<=s.a
        floor=max(0,i-self.cfg.lookback)
        # Canonical Bolt A: search back to prior B-level low or major trough.
        if early and not self.extended_harmonics and floor<=s.ai<s.bi<s.ci<i:
            start=s.ai
            for j in range(s.ai-1,floor-1,-1):
                if self.l[j]<=s.b or j in self.major_lows: break
                start=j
            ai=max(range(start,s.bi),key=lambda j:self.h[j])
            a=self.h[ai]
            if a>s.b and s.c<=a and min(self.l[ai:s.ci+1])>=s.b and max(self.h[s.bi:i+1])<=s.c and self.h[i]<s.c:
                bolt_rc=bc/(a-s.b)
                if .382<=bolt_rc<=.886:
                    rr=bolt_entries(a-s.b,bc)
                    if rr:
                        from dataclasses import replace
                        self.register(replace(s,ai=ai,a=a),i,7,None,None,None,None,bolt_rc,*rr)
        if self.extended_bolt and not self.extended_harmonics: return
        if s.before_b>s.a or self.h[s.bi]>s.c: return
        if s.ai<=floor: return
        # Canonical X before Fibonacci tests; no fallback to a smaller trough.
        start=floor
        for j in range(s.ai-1,floor-1,-1):
            if self.h[j]>=s.a: start=j+1; break
        if start>=s.ai: return
        xi=min(range(start,s.ai),key=lambda j:self.l[j]); x=self.l[xi]
        if not x<s.b or not x<s.a or max(self.h[xi:s.bi+1])>s.a: return
        core=xi; xs=[core]; suffix=math.inf
        for j in range(s.ai-1,core,-1):
            value=self.l[j]; leg=value<suffix; suffix=min(suffix,value)
            if leg and x<value<s.b and j in self.major_lows and j+self.cfg.major<=i: xs.append(j)
        for xi in xs:
            x=self.l[xi]; rb=ab/(s.a-x)
            for k in range(7):
                if not ((early if self.cfg.crab_follow_bc else crabs) if k in (5,6) else early): continue
                if not (B_LO[k]<=rb<=B_HI[k] and C_LO[k]<=rc<=C_HI[k] and (k==4 or ordinary)): continue
                r1,r2=E1_R[k],E2_R[k]
                if (k==4 and s.c-1.618*bc<x) or (k==0 and s.c-ab<x): r1,r2=1.13,1.272
                self.register(s,i,k,xi,x,self.rsi[xi],rb,rc,r1,r2,xi!=core)

    def run(self):
        for i,c in enumerate(self.candles):
            self.local_rsi_pair=None
            j=i-2
            if c.closed and _pivot(self.l,j,2,2,False):
                current=(j,self.l[j],self.rsi[j])
                if self.previous_local_pivot is not None: self.local_rsi_pair=(self.previous_local_pivot,current)
                self.previous_local_pivot=current
            j=i-self.cfg.major
            if _pivot(self.l,j,self.cfg.major,self.cfg.major,False): self.major_lows.add(j)
            if self.extended_bolt and _pivot(self.h,j,self.cfg.major,self.cfg.major,True): self.major_highs.add(j)
            self.previous_breakout=self.current_breakout; self.current_breakout=self.breakout_tracker.advance(i)
            self.update_blocks(i); self.update_gaps(i)
            self.active=[p for p in self.active if self.update(p,i)]
            self.extra_x=[p for p in self.extra_x if self.update(p,i)]
            if self.cfg.prospective_threshold>1:
                pending=[]
                for s in self.late_seeds:
                    if i-s.ai>=self.cfg.lookback or c.high>=s.c: continue
                    gate=s.c-self.cfg.prospective_threshold*(s.c-s.b)
                    if c.low<=gate+math.ulp(1.)*8*max(abs(c.low),abs(gate)): self.scan_seed(s,i,True,False)
                    else: pending.append(s)
                self.late_seeds=pending
            for s in reversed(self.seeds):
                if i-s.ai>self.cfg.lookback: continue
                breaks=c.low<s.b
                if s.ci is not None and s.ci>s.bi and c.high<s.c:
                    gate=s.c-self.cfg.prospective_threshold*(s.c-s.b)
                    early=not s.scanned_early and c.low<=gate+math.ulp(1.)*8*max(abs(c.low),abs(gate))
                    if early or breaks: self.scan_seed(s,i,early,breaks)
                    if early: s.scanned_early=True
                    elif breaks and not s.scanned_early and self.cfg.prospective_threshold>1: self.late_seeds.append(replace(s))
                if breaks:
                    s.bi=i; s.b=c.low; s.rb=self.rsi[i]; s.before_b=max(s.max_seen,c.high); s.ci=None; s.c=None; s.scanned_early=False
                elif i>s.bi and (s.c is None or c.high>s.c): s.ci=i; s.c=c.high; s.scanned_early=False
                s.max_seen=max(s.max_seen,c.high)
            self.seeds=[s for s in self.seeds if i-s.ai<=self.cfg.lookback]
            if _pivot(self.h,i-1,self.cfg.minor,1) and c.low<self.h[i-1]:
                self.seeds.append(Seed(i-1,self.h[i-1],i,c.low,self.rsi[i],c.high,c.high))
            if len(self.seeds)>self.cfg.max_a:
                if not self.extended_bolt: self.seeds=self.seeds[-self.cfg.max_a:]
                else:
                    recent=len(self.seeds)-self.cfg.max_a
                    self.seeds=[seed for k,seed in enumerate(self.seeds) if k>=recent or seed.ai in self.major_highs or i-seed.ai<self.cfg.major]
            live=0; keep=[]
            for p in reversed(self.active):
                if not p.closed: live+=1
                if p.closed or live<=self.cfg.max_active: keep.append(p)
            self.active=list(reversed(keep))
            extra_live=0; extra_keep=[]
            for p in reversed(self.extra_x):
                if not p.closed: extra_live+=1
                if p.closed or extra_live<=self.cfg.max_active: extra_keep.append(p)
            self.extra_x=list(reversed(extra_keep))
        have={(p.kind,p.xi,p.bi,p.ci) for p in self.active if p.kind!=7}; merged=list(self.active)
        for p in self.extra_x:
            k=(p.kind,p.xi,p.bi,p.ci)
            if k not in have: merged.append(p); have.add(k)
        return Result(self.original,sorted(merged,key=lambda p:p.born),self.blocks,self.cfg,self.rebound_cancelled)


def scan(candles, settings=None):
    cfg=settings or Settings(); candles=list(candles)
    results=[]
    for bearish in (False,True):
        if cfg.patterns_type==('Bullish Patterns' if bearish else 'Bearish Patterns'): continue
        original=Engine(candles,cfg,bearish).run()
        extra=Engine(candles,cfg,bearish,extended_bolt=True).run()
        classical=Engine(candles,cfg,bearish,extended_bolt=True,extended_harmonics=True).run()
        cancelled={}
        for run in (original,extra,classical):
            for key,bar in run.rebound_cancelled.items(): cancelled[key]=min(bar,cancelled.get(key,bar))
        for run in (original,extra,classical):
            run.active=[p for p in run.active if rebound_key(p) not in cancelled or p.hit and p.di<=cancelled[rebound_key(p)]]
        seen={(p.bi,p.ci) for p in original.active if p.kind==7}
        for p in extra.active:
            key=(p.bi,p.ci)
            if p.kind==7 and key not in seen:
                original.active.append(p); seen.add(key)
        # Independent major-A replay for classical models, preserving original states.
        existing={(p.kind,p.xi,p.bi,p.ci) for p in original.active if p.kind!=7}
        for p in classical.active:
            key=(p.kind,p.xi,p.bi,p.ci)
            if p.kind!=7 and key not in existing:
                original.active.append(p); existing.add(key)
        results.append(original)
    return Result(results[0].candles,sorted([p for r in results for p in r.active],key=lambda p:p.born),[o for r in results for o in r.blocks],cfg)


def read_csv(path,last_open=False):
    with open(path,newline='',encoding='utf-8-sig') as f:
        reader=csv.DictReader(f)
        if not reader.fieldnames: raise ValueError('CSV header required')
        keys={k.strip().lower():k for k in reader.fieldnames}
        stamp=next((keys[k] for k in ('timestamp','time','date','datetime','open_time') if k in keys),None)
        if stamp is None or any(k not in keys for k in ('open','high','low','close','volume')): raise ValueError('CSV requires timestamp,open,high,low,close,volume')
        candles=[Candle(row[stamp],*(float(row[keys[k]]) for k in ('open','high','low','close','volume'))) for row in reader]
    if last_open and candles:
        from dataclasses import replace
        candles[-1]=replace(candles[-1],closed=False)
    return candles


def render_chart(result,path,bars=180):
    """Optional static snapshot using matplotlib; no GUI or broker required."""
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle, Polygon, FancyBboxPatch
    from matplotlib.lines import Line2D
    from matplotlib.offsetbox import TextArea, HPacker, VPacker, AnnotationBbox, DrawingArea
    cfg=result.settings; candles=result.candles; last=len(candles)-1
    if last<0: raise ValueError('No candles to plot')
    shown=result.displayed
    start=max(0,min([last-bars+1]+[p.xi if p.xi is not None else p.ai for p in shown]))
    bg='#101B30'; fig,ax=plt.subplots(figsize=(15,8),facecolor=bg); ax.set_facecolor(bg)
    for i in range(start,last+1):
        c=candles[i]; col='#20B69A' if c.close>=c.open else '#F05252'
        ax.vlines(i,c.low,c.high,color=col,lw=.85,zorder=3)
        height=max(abs(c.close-c.open),c.high*1e-6)
        ax.add_patch(Rectangle((i-.32,min(c.open,c.close)),.64,height,facecolor=col,edgecolor=col,zorder=3))
    def block(o):
        col=cfg.bull_color if o.bull!=o.bearish else cfg.bear_color
        bottom=-o.top if o.bearish else o.bot
        ax.add_patch(Rectangle((max(start,o.i),bottom),last+15-max(start,o.i),o.top-o.bot,facecolor=col,edgecolor=col,alpha=.17,zorder=1))
    if cfg.show_ob and cfg.show_other_ob:
        for bull in (True,False):
            for o in [o for o in result.blocks if o.bull==bull][-20:]: block(o)
    elif cfg.show_ob:
        for o in {p.support for p in shown if p.support is not None}: block(o)
    bearish=False
    def real(p): return -p if bearish else p
    def text(x,y,s,col,**kw):
        if bearish and kw.get("va") in ("top","bottom"): kw["va"]="bottom" if kw["va"]=="top" else "top"
        ax.text(x,real(y),s,color=col,fontsize=8,zorder=7,**kw)
    def line(x1,y1,x2,y2,col,style='-',lw=1.15):
        ax.plot([x1,x2],[real(y1),real(y2)],color=col,ls=style,lw=lw,zorder=4)
    def ratio(x1,y1,x2,y2,r):
        if cfg.show_ratios: text((x1+x2)/2,(y1+y2)/2,f'{r:.3f}',cfg.text_color,ha='center',va='center')
    def fmt(p):
        p=real(p)
        if cfg.tick_size is not None:
            decimals=max(0,-Decimal(str(cfg.tick_size)).normalize().as_tuple().exponent)
            return f'{p:.{decimals}f}'
        return f'{p:.8g}'
    for original in reversed(shown):
        p=display_pattern(original,cfg)
        bearish=p.bearish
        pc=cfg.sl_color if bearish else cfg.price_color; sc=cfg.price_color if bearish else cfg.sl_color
        main,alt=display_zones(original,cfg)
        if p is not original: main,alt=True,False
        col=cfg.bolt_color if p.kind==7 else cfg.harmonic_color
        d,left,right,ts,te=display_bounds(original,cfg,last)
        early=p.kind==7 and p.chosen==2
        dp=p.primary1 if p.kind in (5,6,7) else p.e1
        if cfg.harmonic_patterns=='Show':
            if p.xi is not None:
                ax.add_patch(Polygon([(p.xi,real(p.x)),(p.ai,real(p.a)),(p.bi,real(p.b))],facecolor=col,edgecolor='none',alpha=cfg.pattern_opacity,zorder=2))
                line(p.xi,p.x,p.ai,p.a,col); line(p.xi,p.x,p.bi,p.b,col,':'); line(p.xi,p.x,d,dp,col,':')
                ratio(p.xi,p.x,p.bi,p.b,p.ratio_b); ratio(p.xi,p.x,d,dp,p.ratio_d)
                text(p.xi,p.x,'(X)',cfg.text_color,ha='center',va='top')
            if not early:
                ax.add_patch(Polygon([(p.bi,real(p.b)),(p.ci,real(p.c)),(d,real(dp))],facecolor=col,edgecolor='none',alpha=cfg.pattern_opacity,zorder=2))
                line(p.ci,p.c,d,dp,col,'-' if p.hit else '--')
            else:
                end=p.di if p.hit else last
                line(p.ci,p.c,end,p.e1,col,'--'); ratio(p.ci,p.c,end,p.e1,1.272)
            line(p.ai,p.a,p.bi,p.b,col); line(p.bi,p.b,p.ci,p.c,col); line(p.ai,p.a,p.ci,p.c,col,':')
            ratio(p.ai,p.a,p.ci,p.c,p.ratio_c)
            labels=[(p.ai,p.a,'(A)','bottom'),(p.bi,p.b,'(B)','top'),(p.ci,p.c,'(C)','bottom')]
            if not early:
                line(p.bi,p.b,d,dp,col,':'); ratio(p.bi,p.b,d,dp,(p.c-dp)/(p.c-p.b)); labels.append((d,dp,'(D)','bottom'))
            for x,y,s,va in labels: text(x,y,s,cfg.text_color,ha='center',va=va)
        def zone(l,r,e1,e2,sl,is_early,secondary=False):
            if cfg.potential_reversal_zone=='Show':
                ax.add_patch(Rectangle((l,min(real(e1),real(e2))),r-l,e1-e2,facecolor=pc,alpha=cfg.prz_opacity,zorder=2))
                mid=intermediate_fib_price(p,is_early,e1,e2,cfg)
                if mid is not None:
                    line(l,mid,r,mid,pc,'--',.8)
                    text(l-.5 if secondary else r+.5,mid,fmt(mid),pc,ha='right' if secondary else 'left',va='center')
                text((l+r)/2,(e1+(sl if p.kind in (5,6) and p.single else e2))/2,'PRZ 2' if is_early else 'PRZ',pc,ha='center',va='center',bbox=dict(facecolor=bg,edgecolor='none',pad=1) if mid is not None else None)
            for price,s,color in ((e1,'E1',pc),(e2,'E2',pc),(sl,'SL',sc)):
                if (p.single and s=='E2') or (s=='SL' and cfg.stop_loss=='Hide') or (s=='E1' and cfg.potential_reversal_zone not in ('Show','Show Entry 1 Only')) or (s=='E2' and cfg.potential_reversal_zone not in ('Show','Show Entry 2 Only')): continue
                left_labels=secondary
                line(l,price,r,price,color); text(l-.5 if left_labels else r+.5,price,f'{s} ({fmt(price)})'+((' ('+percent(((-1 if bearish else 1)*100*(price-(e2 if s=='E1' else e1 if s=='E2' or not p.second else (e1+e2)/2))/abs(e2 if s=='E1' else e1 if s=='E2' or not p.second else (e1+e2)/2)))+')') if cfg.percentages and not (s=='E1' and (p.single or not p.second) or s=='E2' and p.second) else ''),color,va='center',ha='right' if left_labels else 'left')
        if main: zone(left,right,p.e1,p.e2,p.sl,early)
        if alt: zone(p.ci,d,p.early1,p.early2,p.early_sl,True,True)
        if main and cfg.targets_visibility=='Show':
            # Static matplotlib chart: estimate label width in candle units; no pixel-exact canvas parity.
            extra=max(len('E1 ('+fmt(p.e1)+')') if cfg.potential_reversal_zone in ('Show','Show Entry 1 Only') else 0,len('E2 ('+fmt(p.e2)+')') if not p.single and cfg.potential_reversal_zone in ('Show','Show Entry 2 Only') else 0,len('SL ('+fmt(p.sl)+')') if cfg.stop_loss=='Show' else 0)*(max(1,last-start)/160)
            for k,tp in enumerate(p.targets,1):
                line(ts,tp,te+extra,tp,pc)
                text((ts+te+extra)/2,tp,f'{p.target_prefix} {k} ({fmt(tp)})'+(' ('+percent(p.gain(tp))+')' if cfg.percentages else ''),pc,ha='center',va='center',bbox=dict(facecolor=bg,edgecolor='none',pad=1.5))
        label_y=min(p.sl,p.early_sl) if alt and main else p.early_sl if alt else p.sl
        width=max(p.e1-p.e2,p.e1-p.sl if p.single else 0) if main else p.early1-p.early2
        if cfg.show_fvg and p.fvg_zone:
            # V55: reuse the displayed PRZ boundary, including its frozen historical edge.
            j,top,bot=p.fvg_zone
            if right>=j:
                ax.add_patch(Rectangle((j,min(real(top),real(bot))),right-j,top-bot,facecolor='#F59E0B',alpha=.15,zorder=1))
                line(j,top,right,top,'#F59E0B','--',.9)
                line(j,bot,right,bot,'#F59E0B','--',.9)
                text((j+right)/2,(top+bot)/2,'FVG','#F59E0B',ha='center',va='center')
        if cfg.show_tl and original.trend_line and original.trend_line[4]:
            j,v,end,price,ok,color,k=original.trend_line if original.trend_line else p.trend_line
            if end>j: line(j,v,right,v+(price-v)*(right-j)/(end-j),trend_color(p.bearish,original.trend))
        if cfg.show_tl and p.breakout_line:
            t=p.breakout_line; line(t[0],t[2],right,tl_level(t,right),trend_color(p.bearish,p.breakout_broken))
        if cfg.pattern_label=='Show': text(p.ci if early or not main else d,label_y-width*.25,p.display_label,p.status_color,ha='center',va='top')
        if cfg.strength_details!='Hide':
            full=['RSI Divergence','MACD Crossover','Order Block','Fair Value Gap','Fibonacci Accuracy','Trendline','Trendline Breakout','Reversal Confirmation']
            compact=cfg.strength_details=='Show Compact'; rows=[]
            # Vector equivalents of ✅ / ❌ keep the marks visible even on
            # installations without a color-emoji font.
            def strength_mark(ok):
                da=DrawingArea(10,10,0,0)
                if ok:
                    da.add_artist(FancyBboxPatch((.3,.3),9.4,9.4,boxstyle='round,pad=0,rounding_size=1.3',facecolor='#22C55E',edgecolor='none'))
                    da.add_artist(Line2D([2.1,4.1,8],[5,2.8,7.5],color='white',lw=1.25,solid_capstyle='round'))
                else:
                    for xx,yy in [([2,8],[2,8]),([2,8],[8,2])]:
                        da.add_artist(Line2D(xx,yy,color='#EF4444',lw=1.7,solid_capstyle='round'))
                return da
            for k,(short,ok) in enumerate(p.strength_items):
                color='#22C55E' if ok else '#EF4444'
                label=TextArea(short if compact else full[k].ljust(23),textprops=dict(color=color if compact else '#E2E8F0',fontsize=7,**({} if compact else {'family':'monospace'})))
                parts=[label,strength_mark(ok)]
                if not compact: parts.append(TextArea('+1' if ok else '+0',textprops=dict(color=color,fontsize=7)))
                rows.append(HPacker(children=parts,align='center',pad=0,sep=2 if compact else 5))
            content=HPacker(children=rows,align='center',pad=0,sep=3) if compact else VPacker(children=rows,align='left',pad=0,sep=3)
            panel=AnnotationBbox(content,(p.ci if early or not main else d,real(label_y-width*.25)),xybox=(0,16 if bearish else -16),boxcoords='offset points',box_alignment=(.5,0 if bearish else 1),frameon=True,bboxprops=dict(boxstyle='round,pad=.5',facecolor='#111727',edgecolor='#354153'),zorder=8)
            ax.add_artist(panel)
    ax.set_xlim(start-3,max([last+32]+[max(display_bounds(p,cfg,last)[2:])+8 for p in shown])); ax.autoscale(axis='y'); ax.grid(color='#8090A0',alpha=.15); ax.tick_params(colors='#C1CAD9'); ax.yaxis.tick_right()
    ticks=list(range(start,last+1,max(1,(last-start)//7)))
    ax.set_xticks(ticks, [candles[i].timestamp[:19] for i in ticks],rotation=20,ha='right')
    for s in ax.spines.values(): s.set_color('#344057')
    ax.set_title('Harmonic Trading Strategy Indicator [Suhaib AlMashhadani]',color='white',loc='left',fontsize=14)
    fig.tight_layout(); fig.savefig(path,dpi=150,facecolor=bg); plt.close(fig)


def self_test():
    from dataclasses import replace
    cfg=Settings()
    assert cfg.max_draw==30 and cfg.min_stop_loss==1 and cfg.max_stop_loss==4 and cfg.minimum_rrr=='All Ratios' and cfg.prospective_threshold==1 and cfg.calculated_bars==400 and cfg.lookback==140
    cfg=replace(cfg,min_stop_loss=1,max_stop_loss=4,minimum_rrr='1:1')
    assert cfg.overlap_mode=="Don't Repeat Same Pattern" and 'Lightning Bolt' in cfg.visible and 'Closed' not in cfg.statuses
    for pct,factor in [(.5,1),(1,1),(3,.5),(4,.5),(4.5,.4),(5,.4),(6,.4),(10,.333)]: assert math.isclose(stop_price(100+pct,100),100-pct*factor)
    assert math.isclose(stop_price(101.1,100),99)
    assert stop_price(110,100,settings=Settings(stop_loss_method='E2 as SL'))==100
    assert math.isclose(stop_price(110,100,settings=Settings(stop_loss_method='Fibonacci'),origin=200,span=100,r2=1),87)
    assert math.isclose(stop_price(110,100,settings=Settings(stop_loss_method='Fibonacci'),origin=200,span=100,r2=1.618,kind=7),0)
    assert math.isclose(stop_price(110,100,settings=Settings(stop_loss_method='E2 as SL'),kind=5,origin=300,span=100),100)
    assert zone_eligible(100,95,95,110,Settings(max_stop_loss=30),True)
    assert zone_eligible(100,100,95,110,Settings(max_stop_loss=30),True)
    for a in (100.,-100.):
        for pct in (1.,4.): assert zone_eligible(a+.4,a-.4,a-pct,a+pct,cfg)
        for pct in (.99999,4.00001): assert not zone_eligible(a+.4,a-.4,a-pct,a+2*pct,cfg)
        for rr in (1.,1.5,2.):
            q=replace(cfg,minimum_rrr=f'{rr:g}:1')
            assert zone_eligible(a+.4,a-.4,a-2,a+2*rr,q)
            assert not zone_eligible(a+.4,a-.4,a-2,a+2*rr-.00001,q)
        assert zone_eligible(a+.4,a-.4,a-2,a+1,replace(cfg,minimum_rrr='All Ratios'))
    assert replace(cfg,min_stop_loss=5,max_stop_loss=2).min_stop_loss==2
    seq=[105,103,100,104,110,120,116,112,114,118,122,119,115,111]
    cs=[Candle(str(i),v,v,v,v,10) for i,v in enumerate(seq)]
    out=scan(cs,Settings(major=2,minor=2,prospective_threshold=.5,prospective_invalidation="Off"))
    sharks=[p for p in out.active if p.kind==4]
    assert sharks and math.isclose(sharks[0].ratio_b,.4) and sharks[0].ci==10
    assert math.isclose(sharks[0].e1,102.28)
    p=sharks[0]; p.finish(14,'SL hit (-1.00%)')
    assert Engine(cs,cfg).update(p,1000)
    assert not Result(cs,[p],[],cfg).displayed
    assert Result(cs,[p],[],replace(cfg,statuses=('Closed (Loss)',),min_stop_loss=0,max_stop_loss=100,minimum_rrr='All Ratios')).displayed
    p=replace(p,closed_bar=None,final_status='',bearish=True,e1=-100,e2=-105,sl=-108,targets=(-96.,-94.,-90.,-88.,-86.,-84.,-82.),hit=True,best_tp=1)
    assert p.status.startswith('T 1 hit (-4.00%)') and p.gain(-108)>0
    assert GARTLEY_TP==(.382,.5,.618,.786,1.,1.272,1.618)
    assert Settings(min_strength=6,stop_loss='Hide',pattern_label='Hide',overlap_mode="Don't Repeat Same Pattern").min_strength==6
    cs2=[Candle(str(i),v,v,v,v,10) for i,v in enumerate([200,300,240,270,145,109,135,139])]
    seed=Seed(1,300,2,240,50,300,300,3,270)
    standard=Engine(cs2,Settings())
    standard.register(seed,4,5,0,200,40,.6,.5,1.618,1.902)
    late=Engine(cs2,Settings(crab_entry='1.902'))
    late.register(seed,4,5,0,200,40,.6,.5,1.618,1.902)
    assert standard.active and late.active
    a,b=standard.active[0],late.active[0]
    assert b.single and b.e1==a.e2 and b.sl==a.sl and b.targets==(a.e1,)+a.targets[:6]
    late.update(b,5); assert b.hit and b.di==5 and not b.second and not b.recovery
    late.update(b,7); assert b.best_tp>=1 and not b.recovery
    cs3=[Candle(str(i),v,v,v,v,10) for i,v in enumerate([200,300,240,270,220,205,185])]
    for method in ('Fibonacci','E2 as SL'):
        engine=Engine(cs3,Settings(stop_loss_method=method,stop_loss_type='Touch'))
        engine.register(seed,4,1,0,200,40,.6,.5,.886,1.)
        assert engine.active
        trial=engine.active[0]
        assert trial.single==(method=='E2 as SL')
        assert math.isclose(trial.sl,200 if trial.single else 187)
        engine.update(trial,5); assert trial.hit and not trial.second
        engine.update(trial,6); assert trial.closed and trial.second==(method=='Fibonacci')
    assert targets(1,.886,200,100,Settings(targets_type='Extended Targets'))==(138.2,161.8,188.6,227.2,261.8,300.,361.8)
    ext=bolt_early_targets(200,100,Settings(targets_type='Extended Targets'))
    assert ext==(100,138.2,161.8,188.6,227.2,261.8,300.)
    assert targets(5,1.618,200,100,Settings(crab_entry='1.902',targets_type='Extended Targets'))==targets(5,1.618,200,100,Settings())
    from types import SimpleNamespace
    levels=(101,102,103,104,105,106,107)
    assert rebound_step(levels,7,SimpleNamespace(low=102,high=104,close=103),2)==(1,False)
    assert rebound_step(levels,1,SimpleNamespace(low=103,high=104,close=103),2)==(1,True)
    assert rebound_step(levels,7,SimpleNamespace(low=103,high=105,close=105),2)==(2,True)
    assert rebound_step(levels,7,SimpleNamespace(low=103,high=105,close=105),0)==(7,False)
    assert math.isclose(stop_price(150,120,90,Settings(stop_loss_method='Below OBs'),5,300,100,1.902),90)
    print('V55 self-test passed: defaults, risk and RRR boundaries, stop buffers, Shark scan, retained closed records and bearish percentages.')

def main():
    parser=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('csv',nargs='?',help='Chronological OHLCV CSV for one timeframe')
    parser.add_argument('--tick-size',type=float)
    parser.add_argument('--history',type=int,default=400)
    parser.add_argument('--lookback',type=int,default=140)
    parser.add_argument('--last-open',action='store_true')
    parser.add_argument('--show',nargs='+',choices=NAMES,default=list(Settings().visible),help='Visible patterns; scanning always checks all eight')
    parser.add_argument('--overlap',choices=('Show All Patterns',"Don't Repeat Same Pattern",'One Pattern Only','Two Patterns','Three Patterns','Four Patterns'),default=Settings().overlap_mode)
    parser.add_argument('--status',nargs='+',choices=('Prospective','Active (Entry Valid)','Active (Targets Hit)','Closed (Profit)','Closed (Loss)','Closed (Break-even)'),default=list(Settings().statuses),help='Visible trade states only')
    parser.add_argument('--direction',choices=('Bearish Patterns','Bullish Patterns','Both'),default='Bullish Patterns')
    parser.add_argument('--lightning-bolt-prz',choices=('PRZ Only','PRZ 2 Only','Both'),default='Both')
    parser.add_argument('--crab-entry',choices=('1.618','1.902'),default='1.618')
    parser.add_argument('--minimum-rrr',choices=('All Ratios','1:1','1.5:1','2:1','2.5:1','3:1'),default='All Ratios')
    parser.add_argument('--min-stop-loss',type=float,default=1.,help='Minimum planned loss percentage from average entry or single E1')
    parser.add_argument('--max-stop-loss',type=float,default=4.,help='Maximum planned loss percentage from average entry or single E1')
    parser.add_argument('--stop-loss-method',choices=('Classic','Below OBs','Adaptive ATR','Fibonacci','E2 as SL'),default='Classic')
    parser.add_argument('--stop-loss-type',choices=('Candle Close','Touch'),default='Candle Close')
    parser.add_argument('--trailing-type',choices=('1-Target Trailing','2-Target Trailing','3-Target Trailing'),default='2-Target Trailing')
    parser.add_argument('--entry1-as-target',choices=('On','Off'),default='On')
    parser.add_argument('--harmonic-patterns',choices=('Show','Hide'),default='Show')
    parser.add_argument('--potential-reversal-zone',choices=('Show','Show Entry 1 Only','Show Entry 2 Only','Hide'),default='Show')
    parser.add_argument('--targets-visibility',choices=('Show','Hide'),default='Show')
    parser.add_argument('--stop-loss',choices=('Show','Hide'),default='Show',help='Chart visibility only')
    parser.add_argument('--pattern-label',choices=('Show','Hide'),default='Show',help='Chart visibility only')
    parser.add_argument('--pattern-strength',choices=tuple(', '.join(map(str,range(i,9))) for i in range(9)),help='Cumulative strength filter, overrides --min-strength')
    parser.add_argument('--min-strength',type=int,choices=range(0,9),default=0)
    parser.add_argument('--prospective-threshold',type=float,choices=(.382,.5,.618,.886,1.,1.13),default=1.)
    parser.add_argument('--crab-threshold',choices=CRAB_THRESHOLDS,default='1.272 XA')
    parser.add_argument('--prospective-invalidation',choices=INVALIDATION_MODES,default='2-Target Rebound')
    parser.add_argument('--alternative-x-mode',choices=ALTERNATIVE_X_MODES,default='Show Main')
    parser.add_argument('--lightning-bolt-overlap',choices=BOLT_OVERLAP_MODES,default='Hide Shared BC')
    parser.add_argument('--targets-type',choices=TARGET_TYPES,default='Default')
    parser.add_argument('--intermediate-fib-level',action='store_true')
    parser.add_argument('--max-draw',type=int,default=30)
    parser.add_argument('--high-precision-only',action='store_true')
    parser.add_argument('--show-ob',action=argparse.BooleanOptionalAction,default=True)
    parser.add_argument('--show-fvg',action=argparse.BooleanOptionalAction,default=True)
    parser.add_argument('--show-tl',action='store_true')
    parser.add_argument('--percentages',action='store_true')
    parser.add_argument('--strength-details',choices=('Show Details','Show Compact','Hide'),default='Show Compact')
    parser.add_argument('--major',type=int,default=8)
    parser.add_argument('--minor',type=int,default=2)
    parser.add_argument('--max-a',type=int,default=16)
    parser.add_argument('--rsi-length',type=int,default=14)
    parser.add_argument('--macd-fast',type=int,default=12)
    parser.add_argument('--macd-slow',type=int,default=26)
    parser.add_argument('--macd-signal',type=int,default=9)
    parser.add_argument('--ob-length',type=int,default=5)
    parser.add_argument('--ob-keep',type=int,default=25)
    parser.add_argument('--mitigation',choices=('Wick','Close'),default='Wick')
    parser.add_argument('--hide-ratios',action='store_true')
    parser.add_argument('--show-other-ob',action='store_true')
    parser.add_argument('--output',help='Optional JSON output path')
    parser.add_argument('--chart',help='Optional PNG chart; requires matplotlib')
    parser.add_argument('--self-test',action='store_true')
    args=parser.parse_args()
    if args.self_test: self_test(); return
    if not args.csv: parser.error('CSV file required (or use --self-test)')
    cfg=Settings(major=args.major,minor=args.minor,max_a=args.max_a,rsi_length=args.rsi_length,macd_fast=args.macd_fast,macd_slow=args.macd_slow,macd_signal=args.macd_signal,ob_length=args.ob_length,ob_keep=args.ob_keep,mitigation=args.mitigation,show_ratios=not args.hide_ratios,show_other_ob=args.show_other_ob,calculated_bars=args.history,lookback=args.lookback,tick_size=args.tick_size,visible=tuple(args.show),statuses=tuple(args.status),overlap_mode=args.overlap,patterns_type=args.direction,minimum_rrr=args.minimum_rrr,min_stop_loss=args.min_stop_loss,max_stop_loss=args.max_stop_loss,lightning_bolt_prz=args.lightning_bolt_prz,crab_entry=args.crab_entry,crab_threshold=args.crab_threshold,prospective_invalidation=args.prospective_invalidation,alternative_x_mode=args.alternative_x_mode,lightning_bolt_overlap=args.lightning_bolt_overlap,targets_type=args.targets_type,intermediate_fib_level=args.intermediate_fib_level,prospective_threshold=args.prospective_threshold,max_draw=args.max_draw,potential_reversal_zone=args.potential_reversal_zone,targets_visibility=args.targets_visibility,stop_loss=args.stop_loss,stop_loss_method=args.stop_loss_method,stop_loss_type=args.stop_loss_type,trailing_type=args.trailing_type,entry1_as_target=args.entry1_as_target=="On",harmonic_patterns=args.harmonic_patterns,pattern_label=args.pattern_label,min_strength=int(args.pattern_strength[0]) if args.pattern_strength else args.min_strength,high_precision_only=args.high_precision_only,show_ob=args.show_ob,show_fvg=args.show_fvg,show_tl=args.show_tl,percentages=args.percentages,strength_details=args.strength_details)
    candles=read_csv(args.csv,args.last_open)
    if not candles: parser.error('CSV contains no candles')
    result=scan(candles,cfg)
    payload={'indicator':'Harmonic Trading Strategy Indicator [Suhaib AlMashhadani]','candles_processed':len(result.candles),'active_internal':len(result.active),'displayed_patterns':result.records()}
    output=json.dumps(payload,ensure_ascii=False,indent=2,allow_nan=False)
    if args.output: Path(args.output).write_text(output+'\n',encoding='utf-8')
    else: print(output)
    if args.chart: render_chart(result,args.chart)


# =====================================================================
#  Telegram notifier — Suhaib Harmonic Strategy Indicator V50 (Scanner / Tracker spec of 20-12-2026)
#  (1) New pattern on a CLOSED candle (30m/1h/2h/4h, permitted coins, bullish, strength 0-8, SL 1-4%):
#      APEX message first (no buttons), then the details/strength message as a reply (buttons only there).
#  (2) Strength (8 V50 items) edited live; a short reply when the total goes up or down.
#  (3) Near-entry APEX (ENTRY 1 < price <= ENTRY 1 x 1.006), again only after a new cycle through a target.
#      Suhaib 28/12 + 31/12: no repeats; one 'Entry 1' message (strength >= MIN_STRENGTH) when price is 0.3% above ENTRY 1.
#  (4) Tracker: Entry 1/2, Entry Target 1, TP1..TP7, moved stops (touch), original SL (candle close),
#      cancel (C / B break, Bolt time) with the APEX PAIR line marked '❌ ملغية'. Daily report after midnight.
#  (5) Self-healing restarts; missed signals of the last 3 hours on every (re)start.
#  The V55 engine above (25-12-2026) is Suhaib's file unchanged, except Engine.run merges extra-X like the JS.
# =====================================================================
import os, time, socket, threading, traceback, urllib.request, urllib.parse, urllib.error
from datetime import datetime, timezone, timedelta
try:
    from zoneinfo import ZoneInfo
    TZ_JO, TZ_EG, TZ_IQ = ZoneInfo('Asia/Amman'), ZoneInfo('Africa/Cairo'), ZoneInfo('Asia/Baghdad')
except Exception:                                     # fallback without tz database
    TZ_JO, TZ_EG, TZ_IQ = timezone(timedelta(hours=3)), timezone(timedelta(hours=2)), timezone(timedelta(hours=3))

# ---------------- Settings you may change ----------------
BOT_TOKEN = os.environ.get('TG_TOKEN', '')
CHAT_ID = os.environ.get('TG_CHAT') or '-1005889053996'
CHANNEL_LINK = 'https://t.me/Suhaib_HSI_Signals_bot'
SITE_URL = 'https://mohammadnemrat1234-cell.github.io/orderbook-radar/'   # signal page (GitHub Pages)
FREECHART_LAYOUT = 'l_73991f5a-8616-4896-a6bf-72edab07eeeb'
TIMEFRAMES = ['30m', '1h', '2h', '4h']   # can be changed from the website settings page
ALLOWED_TFS = ('5m', '15m', '30m', '1h', '2h', '4h', '1d')   # Suhaib 28/12: 5m/15m/1d selectable, current ones unchanged
DIRECTION = 'Bullish Patterns'       # bullish (spot) patterns only
PROSPECTIVE_THRESHOLD = 1.0
CRAB_THRESHOLD = '1.272 XA'          # V55: Crab / Deep Crab detection gate
PROSPECTIVE_INVALIDATION = '2-Target Rebound'   # Suhaib 29/12: backtest 2022-26 + Sep-Nov: 2 targets beat 3 (changeable in the bot)
TARGETS_TYPE = 'Default'             # V55: target ladder
MIN_STRENGTH = 3                     # Suhaib 28/12: APEX goes out at ANY strength; this is the strength needed for the Entry 1 message
MIN_STOP_LOSS, MAX_STOP_LOSS = 1.5, 5.0   # Suhaib 28/12; % from the average entry (or the single entry), both inclusive
MINIMUM_RRR = '1.5:1'
APEX_NEAR_PCT = 0.6                  # near-entry APEX zone: ENTRY 1 < price <= ENTRY 1 * 1.006
APEX_STOP_TARGET = 4                 # no more APEX once price reaches T4 before entry
CALCULATED_BARS, LOOKBACK = 800, 400   # Historical Calculation / Historical Search (Suhaib, 21-12-2026)
GMT3 = timezone(timedelta(hours=3))  # every time in the channel is GMT+3
POLL_SEC = 5                         # live price check interval: ONE request for all coins' prices (Suhaib 29/12)
ENTRY_ALERT_PCT = 0.3                # Suhaib 31/12: 'Entry 1' goes out when price comes down to this % ABOVE ENTRY 1 (before the touch)
NEAR_ENTRY_PCT = 0.8                 # a pattern whose price is within this % of ENTRY 1 (or below it) is checked at once
VIP_CHECK_SEC, LOW_CHECK_SEC = 60, 120   # otherwise: strength >= MIN_STRENGTH every minute, the rest every 2 minutes
ENTRY_STALE_MIN = 15                 # Entry 1 only if price reached ENTRY 1 at most this many minutes before the APEX was sent
MAX_TRACK_DAYS = 30                  # a pattern that never fills is dropped silently after this (open trades never)
SEND_TEST_MESSAGE_ON_START = True    # 'bot started' notice — in your PRIVATE chat only, never in the channel
CATCHUP_BARS = 1                     # normal hourly run: only patterns formed on the candle that just closed
CATCHUP_HOURS_ON_START = 3           # on every (re)start: also send still-valid signals formed in the last 3 hours
USE_GOOGLE_DRIVE = True              # Colab: keep candles + state in Google Drive so a Colab restart loses nothing
REQUEST_PAUSE = 0.12

# Permitted (halal) list dated 13/11/2026. Stablecoins are skipped (they are the quote asset).
COINS = """0G 2Z A2Z ACH ACT ADA AEUR AGLD AIXBT AKT ALGO ALPINE ALT AMP ANKR APE API3 APT AR ARB ARDR ARK ARKM ARPA ASTR AT ATA ATOM AVA AVAX AWE AXL BANANA BAND BAT BCH BEAMX BICO BIO BMT BREV BSV BTC BTTC C CELO CELR CFX CGPT CHR CHZ CKB COOKIE COS CQT CTK CTSI CVC CYBER DASH DCR DENT DEXE DGB DIA DOGE DOT DUSK EDU EGLD EIGEN ENJ ENS ENSO EPIC ERA ESP ETC ETH EURI FDUSD FET FIDA FIL FIO FLUX FORT G GALA GAS GLM GLMR GMT GPS GRAM GRASS GRT GTC HBAR HIGH HIVE HNT HOLO HOOK HOT HYPER ICP ICX ID IMX INIT IO IOST IOTA IOTX IQ JASMY KAIA KAITO KAS KGST KITE KMD KSM LA LINEA LINK LOOM LPT LRC LSK LTC LUMIA LUNA MAGIC MANA MANTA MASK MDT ME MEGA METIS MINA MIRA MOB MOVE MOVR MTL NEAR NEWT NFP NIGHT NIL NKN OCEAN OMG ONE ONG OP OPEN OXT PARTI PHA PHB PIVX POL POLYX POND PORTAL POWR PROM PROVE PUNDIX PYTH QKC QNT QTUM RAD RARE RENDER REQ RLC RLUSD RONIN ROSE RSR RVN S SAGA SAHARA SAND SAPIEN SC SCR SCRT SEI SENT SFP SHELL SIGN SKL SLF SOL SOMI SOPH SSV STEEM STMX STORJ STRAX STX SUI SXP SXT SYS TAO TFUEL THETA TIA TNSR TON TOWNS TRB TRX TUSD TWT USDC USDP USDT UTK VANA VANRY VET VIRTUAL VTHO W WAL WAVES WAXP WCT WLD WMTX XAI XCH XEC XLM XMR XNO XPL XRP XTZ XUSD XVG ZAMA ZEC ZEN ZENT ZIL ZK ZKC ZKP ZRO""".split()
STABLES = {'USDT','USDC','FDUSD','TUSD','USDP','AEUR','EURI','RLUSD','XUSD'}

DATA_DIR = CANDLE_DIR = STATE_FILE = LOG_FILE = None   # set by setup_paths() at start

def setup_paths():
    """Colab: Google Drive (survives Colab restarts) or /content; server: HSI_DATA_DIR or ./harmonic_bot."""
    global DATA_DIR, CANDLE_DIR, STATE_FILE, LOG_FILE
    d = os.environ.get('HSI_DATA_DIR')
    if not d and os.path.isdir('/content'):
        d = '/content/harmonic_bot'
        if USE_GOOGLE_DRIVE:
            try:
                if not os.path.isdir('/content/drive/MyDrive'):
                    from google.colab import drive
                    drive.mount('/content/drive')
                d = '/content/drive/MyDrive/harmonic_bot'
            except Exception as e:
                print('Google Drive not mounted, using /content (data is lost when Colab resets):', e)
    d = d or os.path.abspath('harmonic_bot')
    DATA_DIR = d; CANDLE_DIR = os.path.join(d, 'candles'); STATE_FILE = os.path.join(d, 'state.json'); LOG_FILE = os.path.join(d, 'alerts_log.csv')
    os.makedirs(CANDLE_DIR, exist_ok=True)
    return d
BINANCE = ('https://data-api.binance.vision', 'https://api.binance.com')
TF_MS = {'1m':60_000,'3m':180_000,'5m':300_000,'15m':900_000,'30m':1_800_000,'1h':3_600_000,'2h':7_200_000,
         '4h':14_400_000,'6h':21_600_000,'8h':28_800_000,'12h':43_200_000,'1d':86_400_000}
TV_INTERVAL = {'1m':'1','3m':'3','5m':'5','15m':'15','30m':'30','1h':'60','2h':'120','4h':'240','6h':'360',
               '8h':'480','12h':'720','1d':'D'}
AR_DIR = {'Bullish':'صاعد 🟢', 'Bearish':'هابط 🔴'}
LOCK = threading.RLock()
SITE_OK = False


def log(msg):
    print(datetime.now(TZ_JO).strftime('%Y-%m-%d %H:%M:%S'), msg, flush=True)


def http_json(url, data=None, timeout=20, headers=None):
    h = {'User-Agent': 'harmonic-bot'}; h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def binance(path, params):
    q = urllib.parse.urlencode(params)
    last = None
    for base in BINANCE:
        for attempt in range(3):
            try:
                return http_json(f'{base}{path}?{q}')
            except urllib.error.HTTPError as e:
                last = e
                if e.code in (418, 429):
                    wait = int(e.headers.get('Retry-After', 60)); log(f'Binance rate limit, sleeping {wait}s'); time.sleep(wait)
                elif e.code in (400, 451): break
                else: time.sleep(2)
            except Exception as e:
                last = e; time.sleep(2)
    raise RuntimeError(f'Binance request failed {path} {params}: {last}')


# ---------------- Telegram ----------------
STATE_REF = None          # the bot's state (so the message guard survives restarts)

# ---- one bot at a time: a newer copy (another Colab cell/tab/session on the same Drive) retires the older one ----
import uuid
INSTANCE_ID = uuid.uuid4().hex[:12]; STALE = False; _inst_checked = 0

def claim_instance():
    try:
        with open(os.path.join(DATA_DIR, 'instance.json'), 'w') as f: json.dump({'id': INSTANCE_ID, 't': time.time()}, f)
    except Exception as e: log(f'instance file not written: {e}')

def is_current():
    """False once another, newer copy of the bot has started: this copy then sends nothing and stops."""
    global STALE, _inst_checked
    if STALE: return False
    if time.time() - _inst_checked < 20: return True
    _inst_checked = time.time()
    try:
        with open(os.path.join(DATA_DIR, 'instance.json')) as f: cur = json.load(f).get('id')
        if cur and cur != INSTANCE_ID:
            STALE = True; log('A newer copy of the bot is running — this old copy stops now (no messages from it).')
    except Exception: pass
    return not STALE

def tg_send(text, buttons=None, reply_to=None, silent=False, dedupe=True):
    """Returns the message_id (int) or None.
    Guard against repeats: the same text as a reply to the same message is never posted twice within 24 h
    (only APEX re-alerts, which are meant to repeat, pass dedupe=False)."""
    import hashlib
    if not is_current(): return None
    h = hashlib.sha1(f'{reply_to}|{text}'.encode()).hexdigest()[:16]
    guard = STATE_REF.setdefault('msg_guard', {}) if STATE_REF is not None else _MSG_GUARD
    if dedupe:
        with LOCK:
            old = guard.get(h)
            if old and time.time() - old[0] < 86400:
                log(f'Duplicate message blocked: {text[:60]!r}'); return old[1] or -1
    if reply_to is not None and int(reply_to) <= 0: reply_to = None
    mid = _tg_post(text, buttons, reply_to, silent)
    if mid and dedupe:
        with LOCK:
            guard[h] = (time.time(), mid if mid > 0 else None)
            if len(guard) > 5000:
                for kk in sorted(guard, key=lambda x: guard[x][0])[:1000]: guard.pop(kk, None)
    return mid

_MSG_GUARD = {}

def _tg_post(text, buttons=None, reply_to=None, silent=False):
    payload = {'chat_id': CHAT_ID, 'text': text, 'disable_web_page_preview': True}
    if silent: payload['disable_notification'] = True
    if buttons: payload['reply_markup'] = {'inline_keyboard': buttons}
    if reply_to: payload['reply_parameters'] = {'message_id': int(reply_to), 'allow_sending_without_reply': True}
    url = f'https://api.telegram.org/bot{BOT_TOKEN}/sendMessage'
    for attempt in range(5):
        try:
            r = http_json(url, json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
            if r.get('ok'): return r['result']['message_id']
            log(f'Telegram error: {r}'); return None
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors='ignore')
            if e.code == 429:
                try: wait = json.loads(body)['parameters']['retry_after']
                except Exception: wait = 5
                time.sleep(wait + 1); continue
            if e.code == 400 and 'style' in body and payload.get('reply_markup'):
                for row in payload['reply_markup']['inline_keyboard']:   # API without button colours
                    for b in row: b.pop('style', None)
                continue
            log(f'Telegram HTTP {e.code}: {body}'); return None
        except (TimeoutError, socket.timeout) as e:
            # the request reached Telegram but the answer was lost: it was most likely posted -> do NOT post again
            log(f'Telegram timeout (assumed delivered, not re-sent): {e}'); return -1
        except Exception as e:
            if isinstance(getattr(e, 'reason', None), (TimeoutError, socket.timeout)):
                log(f'Telegram timeout (assumed delivered, not re-sent): {e}'); return -1
            log(f'Telegram network error: {e}'); time.sleep(3)
    return None



def tg_edit(mid, text, buttons=None):
    """Edit one of the bot's own channel messages (keeps its buttons). True if Telegram accepted it."""
    if not mid or int(mid) <= 0 or not is_current(): return False
    payload = {'chat_id': CHAT_ID, 'message_id': int(mid), 'text': text, 'disable_web_page_preview': True}
    if buttons: payload['reply_markup'] = {'inline_keyboard': buttons}
    url = f'https://api.telegram.org/bot{BOT_TOKEN}/editMessageText'
    for attempt in range(3):
        try:
            r = http_json(url, json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
            return bool(r.get('ok'))
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors='ignore')
            if e.code == 429:
                try: wait = json.loads(body)['parameters']['retry_after']
                except Exception: wait = 5
                time.sleep(wait + 1); continue
            if e.code == 400 and 'not modified' in body: return True
            if e.code == 400 and 'style' in body and payload.get('reply_markup'):
                for row in payload['reply_markup']['inline_keyboard']:
                    for b in row: b.pop('style', None)
                continue
            log(f'Telegram edit HTTP {e.code}: {body}'); return False
        except Exception as e:
            log(f'Telegram edit error: {e}'); time.sleep(2)
    return False

# ---------------- Settings from the website (docs/settings.json, edited from the site's settings page) ----------------
SETTINGS_API = 'https://api.github.com/repos/mohammadnemrat1234-cell/orderbook-radar/contents/docs/settings.json'
SETTINGS_RAW = 'https://raw.githubusercontent.com/mohammadnemrat1234-cell/orderbook-radar/main/docs/settings.json'
USE_REMOTE_SETTINGS = os.environ.get('HSI_REMOTE_SETTINGS', '1') == '1'
CHANNEL_ON = True; STRENGTH_ALERTS = True; TRADING_ON = True
COMPASS_TRADING = True     # Suhaib + Mohammad 1/1/2027: market compass filters the REAL trades only (never the channel)
COMPASS_ALERTS = True      # one channel message when the compass state changes (the admins decide the channel settings)
BINANCE_KEY_SET = bool(os.environ.get('BINANCE_KEY', '').strip() and os.environ.get('BINANCE_SECRET', '').strip())
VISIBLE_PATTERNS = None          # None = all eight
_remote_last = None; _remote_checked = 0; _qual_reset = False

def _validated(j):
    """Only known keys with sane values; anything wrong is ignored (the old value stays)."""
    out = {}
    def num(k, lo, hi, cast=float):
        try:
            v = cast(j[k])
            if lo <= v <= hi: out[k] = v
        except Exception: pass
    for k in ('channel_on', 'upgrade_alerts', 'trading_on', 'compass_trading', 'compass_alerts'):
        if isinstance(j.get(k), bool): out[k] = j[k]
    num('min_strength', 0, 8, int); num('min_stop_loss', 0, 50); num('max_stop_loss', 0.1, 50)
    if 'min_stop_loss' in out and 'max_stop_loss' in out and out['min_stop_loss'] >= out['max_stop_loss']:
        out.pop('min_stop_loss'); out.pop('max_stop_loss')
    if j.get('minimum_rrr') in ('All Ratios', '1:1', '1.5:1', '2:1', '2.5:1', '3:1'): out['minimum_rrr'] = j['minimum_rrr']
    if j.get('prospective_invalidation') in INVALIDATION_MODES: out['prospective_invalidation'] = j['prospective_invalidation']
    try:
        if float(j['prospective_threshold']) in (.382, .5, .618, .886, 1., 1.13): out['prospective_threshold'] = float(j['prospective_threshold'])
    except Exception: pass
    if isinstance(j.get('patterns'), list):
        pats = tuple(x for x in NAMES if x in j['patterns'])
        if pats: out['patterns'] = pats
    num('apex_near_pct', 0.05, 10); num('apex_stop_target', 1, 7, int)
    num('catchup_hours', 0, 48); num('trade_usdt', 6, 100000); num('max_open_trades', 1, 50, int)
    num('daily_max_loss_usdt', 0.5, 1000000)
    if isinstance(j.get('timeframes'), list):
        tfs = [x for x in ALLOWED_TFS if x in j['timeframes']]
        if tfs: out['timeframes'] = tfs
    if isinstance(j.get('freechart_hide'), list):
        out['freechart_hide'] = tuple(str(x).upper().replace('USDT', '').strip() for x in j['freechart_hide'] if str(x).strip())[:300]
    return out

def refresh_remote_settings(force=False):
    """Read the settings saved from the website. Checked every 5 minutes; never crashes the bot."""
    global _remote_last, _remote_checked, CHANNEL_ON, STRENGTH_ALERTS, TRADING_ON, VISIBLE_PATTERNS, FREECHART_HIDE
    global COMPASS_TRADING, COMPASS_ALERTS
    global MIN_STRENGTH, MIN_STOP_LOSS, MAX_STOP_LOSS, MINIMUM_RRR, PROSPECTIVE_THRESHOLD, PROSPECTIVE_INVALIDATION
    global TIMEFRAMES, APEX_NEAR_PCT, APEX_STOP_TARGET, CATCHUP_HOURS_ON_START, TRADE_USDT, MAX_OPEN_TRADES, DAILY_MAX_LOSS_USDT
    if not USE_REMOTE_SETTINGS or (not force and time.time() - _remote_checked < 300): return
    _remote_checked = time.time()
    j = None
    try:
        import base64
        r = http_json(SETTINGS_API, headers={'Accept': 'application/vnd.github+json'}, timeout=15)
        j = json.loads(base64.b64decode(r['content']).decode())
    except Exception:
        try: j = http_json(SETTINGS_RAW + f'?t={int(time.time())}', timeout=15)
        except Exception as e: log(f'website settings not readable ({e}) — keeping current settings'); return
    v = _validated(j or {})
    if OVERRIDES: v.update(OVERRIDES)             # changed from the admin group and not yet saved on GitHub
    if v == _remote_last: return
    global _qual_reset
    first = _remote_last is None; _remote_last = v
    if not first: _qual_reset = True     # new filters: don't post every old pattern that now happens to qualify
    CHANNEL_ON = v.get('channel_on', CHANNEL_ON); STRENGTH_ALERTS = v.get('upgrade_alerts', STRENGTH_ALERTS)
    COMPASS_TRADING = v.get('compass_trading', COMPASS_TRADING); COMPASS_ALERTS = v.get('compass_alerts', COMPASS_ALERTS)
    TRADING_ON = v.get('trading_on', TRADING_ON); VISIBLE_PATTERNS = v.get('patterns', VISIBLE_PATTERNS); FREECHART_HIDE = v.get('freechart_hide', FREECHART_HIDE)
    MIN_STRENGTH = v.get('min_strength', MIN_STRENGTH); TIMEFRAMES = list(v.get('timeframes', TIMEFRAMES))
    MIN_STOP_LOSS = v.get('min_stop_loss', MIN_STOP_LOSS); MAX_STOP_LOSS = v.get('max_stop_loss', MAX_STOP_LOSS)
    MINIMUM_RRR = v.get('minimum_rrr', MINIMUM_RRR); PROSPECTIVE_THRESHOLD = v.get('prospective_threshold', PROSPECTIVE_THRESHOLD)
    PROSPECTIVE_INVALIDATION = v.get('prospective_invalidation', PROSPECTIVE_INVALIDATION)
    APEX_NEAR_PCT = v.get('apex_near_pct', APEX_NEAR_PCT); APEX_STOP_TARGET = v.get('apex_stop_target', APEX_STOP_TARGET)
    CATCHUP_HOURS_ON_START = v.get('catchup_hours', CATCHUP_HOURS_ON_START)
    if not os.environ.get('TRADE_USDT_LOCK'):
        TRADE_USDT = v.get('trade_usdt', TRADE_USDT); MAX_OPEN_TRADES = v.get('max_open_trades', MAX_OPEN_TRADES)
        DAILY_MAX_LOSS_USDT = v.get('daily_max_loss_usdt', DAILY_MAX_LOSS_USDT)
    txt = (f'القناة: {"تعمل" if CHANNEL_ON else "متوقفة"} | الفريمات: {" ".join(TIMEFRAMES)} | Entry 1 للقوة {MIN_STRENGTH}+ | {PROSPECTIVE_INVALIDATION} | الستوب {MIN_STOP_LOSS:g}%–{MAX_STOP_LOSS:g}% | RRR {MINIMUM_RRR} | '
           f'Threshold {PROSPECTIVE_THRESHOLD:g} | APEX {APEX_NEAR_PCT:g}% حتى T{APEX_STOP_TARGET} | تنبيهات تغيّر القوة: {"نعم" if STRENGTH_ALERTS else "لا"} | '
           f'النماذج: {len(VISIBLE_PATTERNS or NAMES)}/8 | التداول الحقيقي: {("يعمل " + f"{TRADE_USDT:g}$ × {MAX_OPEN_TRADES}") if (TRADING_ON and BINANCE_KEY_SET) else "لا يعمل (لا توجد مفاتيح باينانس في كولاب)" if TRADING_ON else "موقوف من الموقع"} | '
           f'بوصلة التداول: {"تعمل" if COMPASS_TRADING else "مطفية"} | تنبيه البوصلة للقناة: {"نعم" if COMPASS_ALERTS else "لا"}')
    log(('Website settings: ' if first else 'Website settings CHANGED: ') + txt)
    if not first and 'tg_private' in globals(): tg_private('⚙️ تم تطبيق إعدادات جديدة من الموقع\n' + txt.replace(' | ', '\n'))

# ---------------- Links & buttons ----------------
def clean_price(v, tick):
    """Tick-rounded price without trailing zeros (0.0980 -> 0.098), like the APEX example."""
    if v is None: return '-'
    if tick:
        d = max(0, -Decimal(str(tick)).normalize().as_tuple().exponent)
        s = f'{v:.{d}f}'
    else:
        s = f'{v:.8f}'
    return s.rstrip('0').rstrip('.') if '.' in s else s

def site_link(info, mode):
    q = {'s': info['sym'], 'tf': info['tf'], 'n': info['name'], 'st': info['strength'], 'd': info['dir'][0],
         'e1': clean_price(info['e1'], info['tick']), 'e2': clean_price(info['e2'], info['tick']),
         'sl': clean_price(info['sl'], info['tick']), 't': ','.join(clean_price(t, info['tick']) for t in info['targets']),
         'ts': int(info['formed_close_ms'] / 1000), 'm': mode}
    for k in ('x', 'a', 'b', 'c'):                     # pattern points so the page can draw X-A-B-C-D at once
        if info.get(k) is not None and info.get(k + '_time'):
            q[k + 'p'] = clean_price(info[k], info['tick']); q[k + 't'] = info[k + '_time']
    return SITE_URL + '?' + urllib.parse.urlencode(q)

def tv_web(sym, tf): return f'https://www.tradingview.com/chart/?symbol=BINANCE:{sym}&interval={TV_INTERVAL.get(tf, "60")}'
def binance_link(sym): return f'https://app.binance.com/en/trade/{sym[:-4]}_USDT?type=spot'
def freechart_link(sym): return f'https://thefreechart.com/chart?symbol=BINANCE:{sym}&layout={FREECHART_LAYOUT}'
FREECHART_HIDE = ('XPL',)   # coins with no SPOT pair on The Free Chart (futures only): no button for them, never a futures link
def chartavia_link(sym): return f'https://chartavia.com/chart?symbol={sym}'

def buttons_for(info):
    """Buttons — under the details/strength message only (never under APEX or tracker messages)."""
    sym, tf = info['sym'], info['tf']
    detail = site_link(info, 'p') if SITE_OK else tv_web(sym, tf)
    return [[{'text': '📊 Signal Details', 'url': detail, 'style': 'primary'}],
            [{'text': '📈 TradingView', 'url': tv_web(sym, tf)}, {'text': '🟡 Binance', 'url': binance_link(sym)}],
            ([{'text': '📉 The Free Chart', 'url': freechart_link(sym)}] if sym[:-4] not in FREECHART_HIDE else [])
            + [{'text': '📐 Chartavia', 'url': chartavia_link(sym)}]]


# ---------------- Market data (cached to disk) ----------------
def symbols_and_ticks():
    info = binance('/api/v3/exchangeInfo', {'permissions': 'SPOT'})
    wanted = {c + 'USDT' for c in COINS if c not in STABLES}
    out = {}
    for s in info['symbols']:
        if s['symbol'] in wanted and s['status'] == 'TRADING' and s['quoteAsset'] == 'USDT':
            tick = next((float(f['tickSize']) for f in s['filters'] if f['filterType'] == 'PRICE_FILTER'), None)
            out[s['symbol']] = tick
    missing = sorted(wanted - set(out))
    if missing: log(f'Not trading on Binance spot vs USDT (skipped): {" ".join(missing)}')
    return out


_cache = {}

def cache_path(sym, tf): return os.path.join(CANDLE_DIR, f'{sym}_{tf}.csv')

def load_cache(sym, tf):
    rows = {}
    p = cache_path(sym, tf)
    if os.path.exists(p):
        with open(p, newline='') as f:
            for r in csv.reader(f):
                if r and r[0].isdigit(): rows[int(r[0])] = r
    return rows

_saved_upto = {}
def save_cache(sym, tf, rows):
    p = cache_path(sym, tf); key = (sym, tf); upto = _saved_upto.get(key)
    if upto is not None and os.path.exists(p):
        new = [k for k in sorted(rows) if k > upto]
        if new:
            with open(p, 'a', newline='') as f:
                w = csv.writer(f)
                for k in new: w.writerow(rows[k])
    else:
        with open(p + '.tmp', 'w', newline='') as f:
            w = csv.writer(f); w.writerow(['open_time','open','high','low','close','volume'])
            for k in sorted(rows): w.writerow(rows[k])
        os.replace(p + '.tmp', p)
    if rows: _saved_upto[key] = max(rows)

def closed_candles(sym, tf, now_ms, need=1000):
    key = (sym, tf)
    if key not in _cache:
        _cache[key] = load_cache(sym, tf)
        if _cache[key]: _saved_upto[key] = max(_cache[key])
    rows = _cache[key]
    step = TF_MS[tf]
    last_closed_open = (now_ms // step) * step - step
    start = max(rows) + step if rows else last_closed_open - (need - 1) * step
    if start <= last_closed_open:
        while start <= last_closed_open:
            data = binance('/api/v3/klines', {'symbol': sym, 'interval': tf, 'startTime': start, 'limit': 1000})
            time.sleep(REQUEST_PAUSE)
            if not data: break
            for k in data:
                if int(k[6]) < now_ms:            # close_time passed -> candle is closed
                    rows[int(k[0])] = [str(k[0]), k[1], k[2], k[3], k[4], k[5]]
            nxt = int(data[-1][0]) + step
            if nxt <= start or len(data) < 1000: break
            start = nxt
        save_cache(sym, tf, rows)
    keys = sorted(k for k in rows if k <= last_closed_open)[-need:]
    candles = []
    for k in keys:
        r = rows[k]
        try: candles.append(Candle(str(k), float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])))
        except ValueError: pass
    return candles


# ---------------- State ----------------
def load_state():
    try:
        with open(STATE_FILE) as f: st = json.load(f)
    except Exception: st = {}
    st.setdefault('sent', {}); st.setdefault('track', {}); st.setdefault('trades', {}); st.setdefault('qual', {})
    return st

def save_state(state):
    with LOCK:
        cutoff = time.time() - 60 * 86400
        state['alive'] = time.time()                  # last moment the bot was running (for the restart catch-up)
        state['sent'] = {k: v for k, v in state['sent'].items() if v > cutoff}
        state['sent_sig'] = {k: v for k, v in state.get('sent_sig', {}).items() if v > cutoff}
        state['msg_guard'] = {k: v for k, v in state.get('msg_guard', {}).items() if v[0] > time.time() - 86400}
        state['track'] = {k: v for k, v in state['track'].items() if v['state'] != 'done' or v['created'] > cutoff}
        state['trades'] = {k: v for k, v in state.get('trades', {}).items() if v['state'] != 'closed' or v.get('closed_ms', 0) / 1000 > cutoff}
        state['rt_wait'] = {k: v for k, v in state.get('rt_wait', {}).items() if v.get('created', 0) > time.time() - MAX_TRACK_DAYS * 86400}
        with open(STATE_FILE + '.tmp', 'w') as f: json.dump(state, f)
        os.replace(STATE_FILE + '.tmp', STATE_FILE)

def write_log(row):
    with LOCK:
        new = not os.path.exists(LOG_FILE)
        with open(LOG_FILE, 'a', newline='') as f:
            w = csv.writer(f)
            if new: w.writerow(['logged_at','event','symbol','tf','pattern','strength','e1','e2','sl','tp1','tp4','detail'])
            w.writerow([datetime.now(TZ_JO).isoformat(timespec='seconds')] + row)

def log_track(event, tr, detail=''):
    write_log([event, tr['sym'], tr['tf'], tr['name'], tr['strength'], tr['e1'], tr['e2'], tr['sl'], tr['targets'][0], tr['targets'][3], detail])


# ---------------- Messages (V50 channel format — Suhaib's Scanner/Tracker spec) ----------------
def t_in(ms, tz): return datetime.fromtimestamp(ms / 1000, tz)
def t3(ms): return datetime.fromtimestamp(ms / 1000, GMT3)

def px_str(v, tick):
    """Indicator price as text: tick decimals, trailing zeros dropped; any price above $1 keeps one decimal (700 -> 700.0)."""
    s = clean_price(v, tick)
    if v is not None and abs(v) > 1 and '.' not in s: s += '.0'
    return s

def pct_str(x):
    """+4.22% / -7.62% / 0.00% (no sign at zero)."""
    s = f'{x:.2f}'
    if s in ('0.00', '-0.00'): return '0.00%'
    return ('+' if x > 0 else '') + s + '%'

def time_line(ms):
    """When the event really happened (not when Telegram posted it)."""
    return f'🕐 Time: {t3(ms):%Y-%m-%d %H:%M} GMT+3'

def period_str(ms):
    m = max(0, int(ms // 60000)); d, m = divmod(m, 1440); h, m = divmod(m, 60)
    return f'{d} Days {h} Hours {m} Minutes' if d else f'{h} Hours {m} Minutes'

APEX_SEP = '───────────────────'
APEX_DIGITS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣']
PAIR_LINE = '💎 PAIR: {}/USDT'

def apex_text(sym, tf, tick, e1, e2, sl, targets, single, time_ms, name=None):
    """Suhaib's APEX template, literally. TP% from ENTRY 1; SL% from the average entry (or the single entry)."""
    coin = sym[:-4]
    E1 = float(clean_price(e1, tick)); E2 = float(clean_price(e2, tick)); SL = float(clean_price(sl, tick))
    # Suhaib 29/12: the 'Trader / بسم الله' header is replaced by the pattern title
    head = f'{ptitle(name)} by Harmonic Trading Strategy Indicator [Suhaib AlMashhadani]' if name else 'Harmonic Trading Strategy Indicator [Suhaib AlMashhadani]'
    lines = [head, APEX_SEP,
             PAIR_LINE.format(coin), '🔶 ENTRY ZONE:', f'✨ ENTRY 1: {px_str(e1, tick)}']
    if not single: lines.append(f'✨ ENTRY 2: {px_str(e2, tick)}')
    lines += [APEX_SEP, '🎯 TARGETS:']
    for k, t in enumerate(targets[:7]):
        T = float(clean_price(t, tick))
        lines += [f'{APEX_DIGITS[k]} T{k+1}: {px_str(t, tick)} ({(T / E1 - 1) * 100:.2f}%)', APEX_SEP]
    avg = E1 if single else (E1 + E2) / 2
    now = t3(time_ms)
    lines += [f'🛑 SL: {px_str(sl, tick)} ({tf}) (-{abs((SL / avg - 1) * 100):.2f}%)', APEX_SEP,
              f'📅 Date: {now:%A} - {now:%Y-%m-%d}', f'⏰ Indicator Time:- {now:%H:%M} GMT+3', APEX_SEP,
              '🟠️️️️ Platform: Binance', APEX_SEP, '☪️ الحكم الشرعي: مباح ✅']
    return '\n'.join(lines)

def tr_apex(tr, time_ms=None):
    return apex_text(tr['sym'], tr['tf'], tr['tick'], tr['e1'], tr['e2'], tr['sl'], tr['targets'], tr.get('single'),
                     time_ms or tr['formed_close_ms'], tr.get('name'))

PATTERN_EMOJI = {'Shark': '🦈', 'Gartley': '🌀', 'Bat': '🦇', 'Alt Bat': '🦇', 'Crab': '🦀', 'Deep Crab': '🦀',
                 'Butterfly': '🦋', 'Lightning Bolt': '⚡'}
def pname(name):
    """Pattern name with its emoji (Suhaib): 'Shark 🦈'."""
    e = PATTERN_EMOJI.get(name); return f'{name} {e}' if e else name

def ptitle(name, prospective=True):
    """Suhaib 29/12: '🌀 Prospective Gartley 🌀 Pattern Detected'."""
    e = PATTERN_EMOJI.get(name, '🔔'); return f'{e} {"Prospective " if prospective else ""}{name} {e} Pattern Detected'

STRENGTH_NAMES = ['RSI Divergence', 'MACD Crossover', 'Order Block', 'Fair Value Gap', 'Fibonacci Accuracy',
                  'Trendline', 'Trendline Breakout', 'Reversal Confirmation']

def details_text(tr):
    """Pattern details + live strength (the message the buttons sit under). Re-rendered on every strength edit."""
    coin = tr['sym'][:-4]; bolt = tr.get('bolt'); kind = tr.get('det_kind', 'new')
    lines = []
    if tr.get('late_min') and kind == 'new': lines += [f'⏪ Missed Signal — Detected {tr["late_min"]} minutes ago', '']
    if kind == 'bolt2': head = f'{ptitle(tr["name"], False)} — Price Leads Time'
    else: head = ptitle(tr['name'])
    items = tr.get('items') or [False] * 8
    lines += [head, '', f'💎 #{coin}/USDT | {tr["tf"]}', '', f'💪 Pattern Strength: {sum(items)}/8', '']
    lines += [f'{"✅" if ok else "❌"} {n}' for ok, n in zip(items, STRENGTH_NAMES)]
    if bolt:
        lines.append('')
        if kind == 'bolt2':
            lines += ['⏳ Early Entry [PRZ 2] — Activated ✅', f'Activated at {t3(tr["det_time"]):%Y-%m-%d %H:%M} GMT+3', '']
        elif bolt.get('e1e') is not None:
            lines += ['⏳ Early Entry [PRZ 2]', f'From now until {t3(bolt["d_ms"]):%Y-%m-%d %H:%M} GMT+3', '']
        if bolt.get('main_ok', True):
            lines += ['🕐 Main Entry [PRZ]', f'From {t3(bolt["d_ms"]):%Y-%m-%d %H:%M} to {t3(bolt["end_ms"]):%Y-%m-%d %H:%M} GMT+3', '']
        lines.pop()
    lines += ['', f'🕐 Indicator Time: {t3(tr.get("det_time") or tr["formed_close_ms"]):%H:%M} GMT+3']
    return '\n'.join(lines)

def tracker_text(tr, kind, k, ev_ms):
    """Tracker notifications (replies to the active APEX). Profit = price move vs the activated entry average."""
    coin = f'#{tr["sym"][:-4]}/USDT'; tick = tr['tick']
    avg = (tr['e1'] + tr['e2']) / 2 if tr.get('e2_hit') else tr['e1']
    per = period_str(ev_ms - tr['e1_min']) if tr.get('e1_min') is not None else '0 Hours 0 Minutes'
    pc = lambda lvl: pct_str((lvl / avg - 1) * 100)
    if kind == 'e1': return f'{coin} Entry 1 ✅\nEntry Price: {px_str(tr["e1"], tick)} 💵'
    if kind == 'e2':
        return (f'{coin} Entry 2 ✅\nEntry Price: {px_str(tr["e2"], tick)} 💵\n'
                f'Average Entry Price: {px_str((tr["e1"] + tr["e2"]) / 2, tick)} 💰')
    if kind == 'e1t': return f'{coin} Entry Target 1 ✅\nProfit: {pc(tr["e1"])} 📈\nMove Stop-Loss to Entry 2 🔒'
    if kind == 'tp':
        mv = 'Entry 1' if k <= 2 else f'Target {k - 2}'
        return f'{coin} Take-Profit Target {k} ✅\nProfit: {pc(tr["targets"][k - 1])} 📈\nPeriod: {per} ⏰\nMove Stop-Loss to {mv} 🔒'
    if kind == 'all': return f'{coin} All Targets Achieved 🎯\nProfit: {pc(tr["targets"][6])} 📈\nPeriod: {per} ⏰'
    if kind == 'loss':
        return f'{coin} Stop-Loss Hit ({tr["tf"].upper()} Candle Close) ❌\nLoss: {pc(tr["sl"])} 📉\nPeriod: {per} ⏰'
    if kind == 'even': return f'{coin} Closed at Stop-Loss after reaching Entry Target 1 ⚠️\nProfit: 0.00% 📊\nPeriod: {per} ⏰'
    if kind == 'trail':
        return f'{coin} Closed at Stop-Loss after reaching Take-Profit Target {tr["best_tp"]} ⚠️\nProfit: {pc(tr["exit_px"])} 📊\nPeriod: {per} ⏰'
    return ''

CANCEL_REASONS = {'c': 'Price broke above point C before entry.',
                  'b': 'Price broke above point B before entry.',
                  'expire': 'Lightning Bolt expired. The allowed entry time has ended.',
                  'rebound': 'Price rebounded {n} before entry (Prospective Invalidation).'}


# ---------------- Prospective scan ----------------
def make_settings(tick):
    """Channel settings (Suhaib V55, 25-12-2026). Listed = channel choices; the rest = V55 defaults (crab 1.618, Bolt PRZ Both)."""
    return Settings(crab_threshold=CRAB_THRESHOLD, prospective_invalidation=PROSPECTIVE_INVALIDATION,
                    alternative_x_mode='Show Main', lightning_bolt_overlap='Hide Shared BC', targets_type=TARGETS_TYPE,
                    tick_size=tick, patterns_type=DIRECTION, prospective_threshold=PROSPECTIVE_THRESHOLD,
                    calculated_bars=CALCULATED_BARS, lookback=LOOKBACK,
                    min_strength=0, min_stop_loss=MIN_STOP_LOSS, max_stop_loss=MAX_STOP_LOSS,   # APEX at any strength (Suhaib 28/12)
                    minimum_rrr=MINIMUM_RRR, high_precision_only=False, overlap_mode="Don't Repeat Same Pattern",
                    stop_loss_method='Below OBs', stop_loss_type='Candle Close', trailing_type='2-Target Trailing',
                    entry1_as_target=True, **({'visible': VISIBLE_PATTERNS} if VISIBLE_PATTERNS else {}))

def alert_key(sym, tf, direction, name, xt, at, bt, ct):
    return '|'.join(map(str, (sym, tf, direction, name, xt, at, bt, ct)))

def level_key(sym, name, e1, e2):
    """Same pattern type + pair + same numeric ENTRY 1/2 = one signal, whatever the timeframe."""
    return f'{sym}|{name}|{float(e1):.12g}|{float(e2):.12g}'

def publish_signal(info, state):
    """APEX first (no buttons), then the details/strength message as a reply to it (buttons only there)."""
    apex = tr_apex(info)
    mid = tg_send(apex)
    if not mid: return False
    info['apex_msg'] = info['apex_ref'] = mid; info['apex_text'] = apex
    det = tg_send(details_text(info), buttons_for(info), reply_to=mid)
    info['det_msg'] = det if det and det > 0 else None
    return True

def scan_symbol(sym, tf, tick, now_ms, state, catchup=CATCHUP_BARS, cyc=None, pre=None):
    candles = closed_candles(sym, tf, now_ms)
    if len(candles) < 100: return 0
    cfg = make_settings(tick)
    res = pre if pre is not None and pre.candles and pre.candles[-1].timestamp == candles[-1].timestamp else scan(candles, cfg)
    cs = res.candles; last = len(cs) - 1
    alive = {}
    for p in res.active:
        if not p.closed and not p.bearish:
            k_ = alert_key(sym, tf, 'Bullish', p.name, cs[p.xi].timestamp if p.xi is not None else None,
                           cs[p.ai].timestamp, cs[p.bi].timestamp, cs[p.ci].timestamp)
            alive[k_] = p
    # live strength (V50 logic): edit the details message, and reply when the total changes
    for k_, tr in list(state['track'].items()):
        if tr['sym'] != sym or tr['tf'] != tf or tr.get('state') == 'done' or tr.get('frozen') or not tr.get('det_msg'): continue
        p = alive.get(k_)
        if p is None: tr['frozen'] = True; continue          # indicator no longer holds it: keep the last strength
        dp = display_pattern(p, res.settings)
        items = [bool(ok) for _, ok in dp.strength_items]
        if items != tr.get('items'):
            prev_items = tr.get('items'); old = sum(prev_items or []); new = sum(items)
            with LOCK: tr['items'] = items; tr['strength'] = new
            # Suhaib (21/12): a reply with the change, AND the details message it replies to is edited to the new strength
            if STRENGTH_ALERTS and prev_items is not None:
                # Suhaib 28/12: the message starts with the pattern name — '⬆️ Gartley 🌀 Pattern Strength Increased:'
                pn = pname(tr['name'])
                if new > old: head = [f'⬆️ {pn} Pattern Strength Increased:', f'👉 {old}/8 → {new}/8']
                elif new < old: head = [f'⬇️ {pn} Pattern Strength Decreased:', f'👉 {old}/8 → {new}/8']
                else: head = [f'🔄 {pn} Pattern Strength Updated:', f'👉 {new}/8']
                chg = [f'{"✅" if b else "❌"} {n}' for a, b, n in zip(prev_items, items, STRENGTH_NAMES) if a != b]
                ev_ms = int(cs[last].timestamp) + TF_MS[tf]
                tg_send('\n'.join(head + [f'#{sym[:-4]}/USDT | {tf}', ''] + chg + ['', time_line(ev_ms)]),
                        buttons_for(tr), reply_to=tr['det_msg'], dedupe=False)     # Suhaib 29/12: same link buttons as the details message
            if prev_items is not None:
                try: tg_edit(tr['det_msg'], details_text(tr), buttons_for(tr))
                except Exception as e: log(f'details edit {sym}: {e}')
            log(f'STRENGTH {sym} {tf} {tr["name"]}: {old} -> {new} ({"".join("1" if x else "0" for x in items)})')
            save_state(state)
        if p.strength_window_ended: tr['frozen'] = True     # V50: final strength after TP1 / stop
    sent = 0
    qk = f'{sym}|{tf}'
    with LOCK: prevq = state.setdefault('qual', {}).get(qk)
    prevq = set(prevq) if prevq is not None else None
    curq = []
    for r in res.records():
        if r['category'] != 'Prospective' or r['formed_bar'] is None or r['direction'] != 'Bullish': continue
        if r['kind'] == 7 and bolt_off(): continue          # Lightning Bolt notifications are switched off
        key = alert_key(sym, tf, r['direction'], r['name'], r['x_time'], r['a_time'], r['b_time'], r['c_time'])
        curq.append(key)
        fresh = r['formed_bar'] >= last - (catchup - 1)
        upgraded = False   # Suhaib 28/12: APEX only when the pattern appears. Old patterns that pass the filters later
                           # (a settings change, a restart with new settings) are never posted — that sent a 22-hour-old POWR.
        if not (fresh or upgraded) or not CHANNEL_ON: continue
        lv = level_key(sym, r['name'], r['e1'], r['e2'])
        with LOCK:
            if key in state['sent']: continue
        late_min = None
        if r['formed_bar'] < last and not upgraded:
            late_min = int((now_ms - (int(cs[r['formed_bar']].timestamp) + TF_MS[tf])) / 60000)
        formed_ms = (int(cs[last].timestamp) + TF_MS[tf]) if upgraded else int(cs[r['formed_bar']].timestamp) + TF_MS[tf]
        p = alive.get(key)
        if p is None: continue
        # Suhaib 29/12 — missed signals (start-up / after a settings save), whatever their age:
        #   price still above ENTRY 1 -> the APEX only (Entry 1 later, when price touches it);
        #   price took ENTRY 1 (even ENTRY 2, or bounced) but no target yet and no stop -> APEX + Entry 1 (if the strength qualifies);
        #   a target already hit -> not posted (a stopped pattern is closed by the indicator and never reaches here).
        if late_min and p.hit and p.best_tp > 0:
            with LOCK: state['sent'][key] = time.time()
            log(f'missed signal skipped (already reached T{p.best_tp}): {sym} {tf} {r["name"]}')
            continue
        items = [bool(ok) for _, ok in display_pattern(p, res.settings).strength_items]
        single = bool(r.get('single'))
        info = {'key': key, 'v50': True, 'sym': sym, 'tf': tf, 'tick': tick, 'name': r['name'], 'kind': r['kind'],
                'strength': sum(items), 'items': items, 'dir': 'Bullish', 'single': single,
                'e1': r['e1'], 'e2': r['e1'] if single else r['e2'], 'sl': r['sl'], 'targets': list(r['targets']),
                'b': r['b'], 'c': r['c'], 'formed_close_ms': formed_ms, 'late_min': late_min, 'missed_ok': bool(late_min),
                'x': r['x'], 'a': r['a'], 'x_time': r['x_time'], 'a_time': r['a_time'], 'b_time': r['b_time'], 'c_time': r['c_time']}
        if r['kind'] == 7 and r.get('fixed_d') is not None:
            t0, tfm = int(cs[last].timestamp), TF_MS[tf]
            preview = bool(r.get('preview_only'))
            src = p
            e1e, e2e, sle, p1, p2 = src.early1, src.early2, src.early_sl, src.primary1, src.primary2
            d_ms = t0 + (r['fixed_d'] - last) * tfm
            early_ok = e1e is not None and d_ms > formed_ms and zone_eligible(e1e, e2e, sle, p1, res.settings, False)
            info['bolt'] = {'d_ms': d_ms, 'end_ms': t0 + (r['time_end'] - last + 1) * tfm,
                            'p1': p1, 'p2': p2, 'main_ok': not preview,
                            'e1e': e1e if early_ok else None, 'e2e': e2e if early_ok else None, 'sle': sle if early_ok else None,
                            'tgt_e': list(src.early_targets) if early_ok and src.early_targets else None}
            if not preview: info.update(e1=p1, e2=p2, sl=src.sl, targets=list(src.targets))
        if cyc is not None:
            if r['kind'] == 7: cyc['bolts'].append((info, key, lv)); continue      # decided at the end of the cycle
            cyc['other'].add((sym, formed_ms))
        sent += publish_candidate(info, key, lv, state)
    with LOCK: state['qual'][qk] = curq
    return sent

def publish_candidate(info, key, lv, state):
    with LOCK:
        if key in state['sent']: return 0
        if lv in state.setdefault('sent_lv', {}):     # same type + pair + entries already published (any timeframe)
            state['sent'][key] = time.time(); return 0
    if not publish_signal(info, state): return 0
    log(f'SIGNAL sent: {info["sym"]} {info["tf"]} {info["name"]} strength {info["strength"]}/8' + (f' (missed, {info["late_min"]} min ago)' if info.get('late_min') else ''))
    with LOCK:
        state['sent'][key] = time.time(); state['sent_lv'][lv] = time.time()
        info.update(state='armed', last_min=info['formed_close_ms'], near_min=None, created=time.time(), events=[], birth_strength=info['strength'],
                    apex_sent_ms=int(time.time() * 1000))
        state['track'][key] = info
    save_state(state)                                 # saved at once: a restart must never re-send it
    log_track('signal', info)
    trader_on_signal(info, state)
    return 1

def _safe_fetch(sym, tf, now_ms):
    try: closed_candles(sym, tf, now_ms)
    except Exception as e: log(f'{sym} {tf}: fetch error {e}')

def _scan_only(job):
    """Runs in a forked worker process: the indicator only (candles are already in memory), no network, no messages."""
    sym, tf, tick, now_ms = job
    try:
        c = closed_candles(sym, tf, now_ms)
        return scan(c, make_settings(tick)) if len(c) >= 100 else None
    except Exception: return None

def _prescan(tf, ticks, now_ms):
    """Mohammad 28/12 (APEX sent ~8 min late): the indicator runs on all CPU cores in parallel; results come back in
    coin order, so each coin is published as soon as its turn comes. Any problem -> None (plain one-by-one scan)."""
    n = os.cpu_count() or 1
    if n < 2: return None
    try:
        import multiprocessing as mp
        ctx = mp.get_context('fork')
        pool = ctx.Pool(min(n, 4))
        it = pool.imap(_scan_only, [(s, tf, t, now_ms) for s, t in ticks.items()], chunksize=1)
        return pool, it
    except Exception as e:
        log(f'parallel scan not available ({e!r}) — scanning one by one'); return None

TF_ORDER = ['1d', '4h', '2h', '1h', '30m', '15m', '5m']     # bigger timeframe first: it wins a same-pattern duplicate

def run_cycle(tfs, ticks, state, catchup_hours=0, bars=None):
    global _qual_reset
    refresh_remote_settings(force=True)
    if _qual_reset:
        with LOCK: state['qual'] = {}
        _qual_reset = False
    now_ms = int(time.time() * 1000)
    total = 0; cyc = {'bolts': [], 'other': set()}
    from concurrent.futures import ThreadPoolExecutor
    for tf in sorted(tfs, key=lambda x: TF_ORDER.index(x) if x in TF_ORDER else 99):
        with ThreadPoolExecutor(4) as ex:
            list(ex.map(lambda s: _safe_fetch(s, tf, now_ms), list(ticks)))
        t0 = time.time(); par = _prescan(tf, ticks, now_ms)
        for sym, tick in ticks.items():
            cb = max(CATCHUP_BARS, int(round(catchup_hours * 3_600_000 / TF_MS[tf]))) if catchup_hours else CATCHUP_BARS
            if bars and bars.get(tf): cb = max(cb, bars[tf])     # candles skipped while a long cycle was running
            pre = None
            if par:
                try: pre = par[1].next(timeout=120)
                except Exception as e:
                    log(f'parallel scan stopped ({e!r}) — continuing one by one')
                    try: par[0].terminate()
                    except Exception: pass
                    par = None
            try: total += scan_symbol(sym, tf, tick, now_ms, state, cb, cyc, pre)
            except Exception as e: log(f'{sym} {tf}: error {e!r}')
        if par:
            try: par[0].close(); par[0].join()
            except Exception: pass
        log(f'{tf}: scanned {len(ticks)} coins in {time.time() - t0:.0f}s, signals this cycle: {total}')
    # Suhaib's rule: a Lightning Bolt that appears at the same time, on the same coin, as another pattern
    # (any timeframe, any strength) is dropped; only the other pattern is sent.
    for info, key, lv in cyc['bolts']:
        if (info['sym'], info['formed_close_ms']) in cyc['other']:
            with LOCK: state['sent'][key] = time.time()
            log(f'BOLT dropped (another pattern at the same time): {info["sym"]} {info["tf"]}')
            continue
        try: total += publish_candidate(info, key, lv, state)
        except Exception as e: log(f'{info["sym"]} bolt publish error {e!r}')
    save_state(state)


# ---------------- Live tracker (every 15 s, 1-minute candles) ----------------
def legacy_fix(tr):
    """Patterns published by the older version: keep following them with the new tracker messages."""
    if tr.get('v50'): return
    tr['v50'] = True; tr['legacy'] = True; tr['frozen'] = True
    tr['apex_msg'] = tr['apex_ref'] = tr.get('apex_first') or tr.get('prospective_msg')
    tr['det_msg'] = None; tr['single'] = False; tr['events'] = []
    tr.setdefault('kind', NAMES.index(tr['name']) if tr['name'] in NAMES else 0)
    for k_ in ('qty', 'left', 'cost', 'proceeds', 'pm_last', '_closes'): tr.pop(k_, None)
    b = tr.get('bolt')
    if b and 'tgt_e' not in b: b['tgt_e'] = [b['p1']] + tr['targets'][:-1] if b.get('e1e') is not None else None
    if tr['state'] == 'near':
        nr = tr['e1'] * (1 + APEX_NEAR_PCT / 100); tr['rearm'] = next((t for t in tr['targets'] if t > nr), tr['targets'][-1])
    if tr['state'] == 'intrade':
        tr.setdefault('best_tp', 0); tr.setdefault('e2_hit', False); tr.setdefault('e1t', False)
        tr.setdefault('e1_min', tr.get('last_min'))

def tr_stop(tr):
    """2-Target Trailing: TP1/TP2 -> Entry 1, TP3 -> T1, TP4 -> T2 ... Moved stops work on touch; the original SL on a candle close."""
    k, T = tr['best_tp'], tr['targets']
    if k >= 3: return T[k - 3], True
    if k >= 1: return tr['e1'], True
    if tr['e2_hit'] and tr['e1t']: return tr['e2'], True
    return tr['sl'], False

def close_trade(tr, cls, kind, px, st, ev):
    tr['state'] = 'done'; tr['cls'] = cls; tr['exit_px'] = px; tr['frozen'] = True
    avg = (tr['e1'] + tr['e2']) / 2 if tr['e2_hit'] else tr['e1']
    tr['result_pct'] = 0.0 if kind == 'even' else (px / avg - 1) * 100
    tr['reason'] = f'closed ({kind})'
    ev.append((kind, None, st))

def trade_minute(tr, st, hi, lo, close, tf_close, ev):
    """One 1m candle after ENTRY 1. close=None while the minute is still forming. Conservative order: stops before targets."""
    T = tr['targets']; new_e2 = False
    if not tr['single'] and not tr['e2_hit'] and tr['best_tp'] == 0 and lo <= tr['e2']:
        tr['e2_hit'] = True; new_e2 = True; ev.append(('e2', None, st))
    stop, touch = tr_stop(tr)
    if touch and lo <= stop:
        if tr['best_tp'] >= 1: close_trade(tr, 'win', 'trail', stop, st, ev)
        else: close_trade(tr, 'even', 'even', stop, st, ev)
        return
    if not touch and tf_close is not None and tf_close < tr['sl']:
        close_trade(tr, 'loss', 'loss', tr['sl'], st, ev); return
    # a fresh fill (entry minute / new ENTRY 2) may come after the high: only the close proves a rebound
    progress = close if (new_e2 or st == tr['e1_min']) else hi
    if progress is None: return
    if tr['e2_hit'] and not tr['e1t'] and tr['best_tp'] == 0 and progress >= tr['e1']:
        tr['e1t'] = True; ev.append(('e1t', None, st))
    prev = tr['best_tp']
    while tr['best_tp'] < 7 and progress >= T[tr['best_tp']]:
        tr['best_tp'] += 1
        if tr['best_tp'] == 7: break
        ev.append(('tp', tr['best_tp'], st))
    if tr['best_tp'] >= 1: tr['frozen'] = True                     # strength is final after TP1
    if tr['best_tp'] == 7:
        close_trade(tr, 'win', 'all', T[6], st, ev); return
    if tr['best_tp'] > prev and close is not None:
        stop, _ = tr_stop(tr)
        if close <= stop: close_trade(tr, 'win', 'trail', stop, st, ev)

def run_trade(tr, minutes, now_ms):
    tfm = TF_MS.get(tr['tf'], 3_600_000)
    for st, hi, lo, cl in minutes:
        if st < tr['e1_min'] or st <= tr.get('tk_last', -1): continue
        done_min = st + 60_000 <= now_ms
        tf_close = cl if (done_min and (st + 60_000) % tfm == 0) else None
        trade_minute(tr, st, hi, lo, cl if done_min else None, tf_close, tr['events'])
        if tr['state'] == 'done': return
        if not done_min: break                        # forming minute: looked at again next time
        tr['tk_last'] = st

def enter(tr, st):
    tr['state'] = 'intrade'; tr['e1_min'] = st; tr['best_tp'] = 0; tr['e2_hit'] = False; tr['e1t'] = False
    tr['events'].append(('e1', None, st))

def entry_alert(tr, m, now_ms):
    """Suhaib 31/12: price came down to ENTRY_ALERT_PCT above ENTRY 1 -> tr['alert'] = [entry price, minute], once per entry zone.
    Only the last ENTRY_STALE_MIN minutes count: an older approach that never filled waits for the next one."""
    st, hi, lo, cl = m
    if tr.get('alert') or st + 60_000 < now_ms - ENTRY_STALE_MIN * 60_000: return
    up = 1 + ENTRY_ALERT_PCT / 100; b = tr.get('bolt'); px = None
    if b:                                                    # Lightning Bolt: the zone that is open at this minute, price not under it
        if b.get('e1e') is not None and st < b['d_ms']:
            if lo <= b['e1e'] * up and hi >= b['e2e']: px = b['e1e']
        elif b.get('main_ok', True) and b['d_ms'] <= st < b['end_ms'] and lo <= b['p1'] * up and hi >= b['p2']: px = b['p1']
    elif lo <= tr['e1'] * up: px = tr['e1']
    if px is not None and px not in tr.get('e1_sent', []): tr['alert'] = [px, st]

def pre_step(tr, minutes, price, now_ms):
    """Before entry: PRZ 2 / PRZ fill, C or B break (cancel), Bolt expiry, T4 (stop APEX), near-entry APEX."""
    seen = [m for m in minutes if m[0] + 60_000 > tr['formed_close_ms']]
    b = tr.get('bolt')
    for m in seen:
        st, hi, lo, cl = m
        if tr.get('c') and hi >= tr['c']: tr['cancel_ms'] = st; return 'c'
        if tr.get('kind') in (5, 6) and tr.get('b') and hi >= tr['b'] and CRAB_THRESHOLD != 'Same as PDT': tr['cancel_ms'] = st; return 'b'
        entry_alert(tr, m, now_ms)
        if b:
            if b.get('e1e') is not None and st < b['d_ms'] and lo <= b['e1e'] and hi >= b['e2e']:
                tr.update(e1=b['e1e'], e2=b['e2e'], sl=b['sle'], targets=list(b['tgt_e']), early=True)
                enter(tr, st); return 'bolt2'
            if b.get('main_ok', True) and b['d_ms'] <= st < b['end_ms'] and lo <= b['p1'] and hi >= b['p2']:
                enter(tr, st); return 'entry'
            if st >= b['end_ms']: return 'expire'
        elif lo <= tr['e1']:
            enter(tr, st); return 'entry'
        dist = INVALIDATION_MODES.index(PROSPECTIVE_INVALIDATION) if PROSPECTIVE_INVALIDATION in INVALIDATION_MODES else 0
        if dist and len(tr.get('targets') or []) == 7 and not b and st > tr.get('rb_last', 0):   # V55 prospective rebound (engine rule, each 1-minute candle once)
            from types import SimpleNamespace
            tr['rb_last'] = st
            tr['rb_floor'], cancel = rebound_step(tuple(tr['targets']), tr.get('rb_floor', 7), SimpleNamespace(high=hi, low=lo, close=cl), dist)
            if cancel: tr['cancel_ms'] = st; return 'rebound'
        if hi >= tr['targets'][APEX_STOP_TARGET - 1] and tr['state'] != 'watch':
            tr['state'] = 'watch'; tr['reason'] = f'T{APEX_STOP_TARGET} reached before entry (APEX stopped)'
        if tr['state'] == 'near' and st > (tr.get('near_min') or 0) and hi >= tr.get('rearm', float('inf')):
            tr['state'] = 'armed'                                # a new approach cycle after reaching a target
    if b and now_ms >= b['end_ms']: return 'expire'
    if tr['state'] == 'watch': return None
    if b and (now_ms < b['d_ms'] or not b.get('main_ok', True)): return None   # no near alert before the PRZ window
    near = tr['e1'] * (1 + APEX_NEAR_PCT / 100)
    if tr['state'] == 'armed' and tr['e1'] < price <= near:
        tr['state'] = 'near'; tr['near_min'] = (now_ms // 60_000) * 60_000
        tr['rearm'] = next((t for t in tr['targets'] if t > near), tr['targets'][-1])
        return 'near'
    return None

def result_record(state, tr):
    with LOCK:
        state.setdefault('results', []).append({'sym': tr['sym'], 'tf': tr['tf'], 'name': tr['name'], 'cls': tr['cls'],
            'pct': round(tr['result_pct'], 4), 'best': tr['best_tp'], 'ms': int(time.time() * 1000)})
        state['results'] = state['results'][-3000:]

def daily_report(state):
    """After midnight (Asia/Amman): yesterday's closed trades, silent. Statistics only — no money management."""
    today = datetime.now(TZ_JO).strftime('%Y-%m-%d')
    if state.get('report_day') == today: return
    if state.get('report_day') is None: state['report_day'] = today; return
    y = (datetime.now(TZ_JO) - timedelta(days=1)).strftime('%Y-%m-%d')
    rows = [p for p in state.get('results', []) if datetime.fromtimestamp(p['ms'] / 1000, TZ_JO).strftime('%Y-%m-%d') == y]
    if not rows: state['report_day'] = today; return          # nothing closed (trades are followed in the VIP channel now)
    w = sum(p['cls'] == 'win' for p in rows); l = sum(p['cls'] == 'loss' for p in rows); e = sum(p['cls'] == 'even' for p in rows)
    wr = f'{100 * w / len(rows):.2f}'.rstrip('0').rstrip('.') if rows else '0'
    lines = ['📊 Daily Trading Report', f'📅 {y}', '', f'📋 Closed Trades: {len(rows)}', f'🟢 Profitable: {w}', f'🔴 Losing: {l}',
             f'⚪ Break-Even: {e}', f'📈 Win Rate: {wr}%']
    if rows:
        lines += ['', 'Trade Results:', '']
        lines += [f'{ {"win": "🟢", "loss": "🔴", "even": "⚪"}[p["cls"]] } #{p["sym"][:-4]}/USDT | {p["tf"]} | {pname(p["name"])}: '
                  f'{"0.00%" if p["cls"] == "even" else pct_str(p["pct"])}' for p in rows]
    text = '\n'.join(lines)
    while len(text) > 4000: lines.pop(); text = '\n'.join(lines)
    if tg_send(text, silent=True): state['report_day'] = today

def cancel_pattern(tr, why):
    """Reply 'Trade Cancelled' to the main APEX. The APEX itself is never edited (Mohammad: no edits, only new replies)."""
    coin = tr['sym'][:-4]
    ev_ms = tr.get('cancel_ms') or int(time.time() * 1000)
    n = INVALIDATION_MODES.index(PROSPECTIVE_INVALIDATION) if PROSPECTIVE_INVALIDATION in INVALIDATION_MODES else 2
    reason = CANCEL_REASONS[why].replace('{n}', 'one target' if n == 1 else f'{n} targets')
    tg_send(f'#{coin}/USDT Trade Cancelled ❌\nReason: {reason}\n{time_line(ev_ms)}', reply_to=tr.get('apex_msg'))
    # Suhaib 28/12: the APEX itself is marked — '💎 PAIR: GTC/USDT' becomes '💎 PAIR: GTC/USDT ❌ ملغية'
    try:
        old = tr.get('apex_text') or tr_apex(tr); pl = PAIR_LINE.format(coin)
        if pl in old and '❌ ملغية' not in old: tg_edit(tr.get('apex_msg'), old.replace(pl, pl + ' ❌ ملغية', 1))
    except Exception as e: log(f'APEX cancel edit {tr["sym"]}: {e}')
    tr['state'] = 'done'; tr['frozen'] = True; tr['reason'] = f'pattern invalidated: {reason}'
    log(f'CANCEL: {tr["sym"]} {tr["tf"]} {tr["name"]} — {reason}')
    log_track('cancel', tr, why)

def send_events(tr, state):
    for kind, num, st in tr.get('events', []):
        ev_ms = st + 60_000 if kind == 'loss' else st          # original SL = the candle's close time; others = the minute it happened
        tg_send(tracker_text(tr, kind, num, st) + '\n' + time_line(ev_ms), reply_to=tr.get('apex_ref'), dedupe=True)
        log(f'TRACKER {kind}{num or ""}: {tr["sym"]} {tr["tf"]} {tr["name"]}')
        if kind in ('trail', 'all', 'loss', 'even'): result_record(state, tr)
    tr['events'] = []

def _all_prices():
    """Every coin's last price in ONE Binance request (weight 4)."""
    try: return {d['symbol']: float(d['price']) for d in binance('/api/v3/ticker/price', {})}
    except Exception as e: log(f'prices: {e}'); return {}

def _due(tr, px, now):
    """Suhaib 29/12 + 31/12: Entry 1 as soon as price is ENTRY_ALERT_PCT above ENTRY 1. Patterns near or below it are read at once
    (1-minute candles = exact minute); the others less often. VIP-grade patterns (strength >= MIN_STRENGTH) first."""
    if tr['state'] == 'intrade': return True
    vip = tr.get('birth_strength', tr.get('strength', 0)) >= MIN_STRENGTH
    last = tr.get('chk', 0)
    lvl = tr['e1']
    b = tr.get('bolt')
    if b and b.get('e1e') is not None: lvl = max(lvl, b['e1e'])
    if px is not None and px <= lvl * (1 + NEAR_ENTRY_PCT / 100): return True
    return now - last >= (VIP_CHECK_SEC if vip else LOW_CHECK_SEC)

def monitor_once(state):
    with LOCK:
        live = {k: json.loads(json.dumps(v)) for k, v in state['track'].items() if v['state'] != 'done'}
    if not live: return
    changed = False
    prices = _all_prices(); now_s = time.time()
    order = sorted(live, key=lambda k: -(live[k].get('birth_strength', live[k].get('strength', 0)) >= MIN_STRENGTH))   # VIP-grade first
    for k in order:
        tr = live[k]
        if not _due(tr, prices.get(tr['sym']), now_s): continue
        tr['chk'] = now_s
        try:
            legacy_fix(tr); tr.setdefault('events', [])
            if bolt_off() and (tr.get('kind') == 7 or tr.get('name') == 'Lightning Bolt'):
                tr['state'] = 'done'; tr['frozen'] = True; tr['reason'] = 'Lightning Bolt notifications switched off'
            s_items, s_frozen, s_det = tr.get('items'), tr.get('frozen'), tr.get('det_msg')
            if tr['state'] == 'done': pass
            elif tr['state'] != 'intrade' and time.time() - tr['created'] > MAX_TRACK_DAYS * 86400:
                tr['state'] = 'done'; tr['reason'] = f'no entry within {MAX_TRACK_DAYS} days (tracking ended)'
            else:
                data = binance('/api/v3/klines', {'symbol': tr['sym'], 'interval': '1m', 'startTime': tr['last_min'], 'limit': 1000})
                time.sleep(REQUEST_PAUSE)
                if not data: continue
                now_ms = int(time.time() * 1000)
                minutes = [(int(d[0]), float(d[2]), float(d[3]), float(d[4])) for d in data]
                price = float(data[-1][4])
                if tr['state'] != 'intrade':
                    act = pre_step(tr, minutes, price, now_ms)
                    if act in ('c', 'b', 'expire', 'rebound'): cancel_pattern(tr, act)
                    # Suhaib 28/12: the APEX goes out once only (no near-entry repeat); one 'Entry 1' reply to the APEX if the
                    # strength is >= MIN_STRENGTH, then the bot stops following it (the VIP channel's tracker takes over).
                    # Suhaib 31/12: that message goes out when price is ENTRY_ALERT_PCT above ENTRY 1, not on the touch. Until the
                    # real touch the pattern is still 'before entry': the normal cancel rules (and message) keep working.
                    al = tr.pop('alert', None); sent1 = tr.setdefault('e1_sent', [])
                    ok1 = tr.get('birth_strength', tr.get('strength', 0)) >= MIN_STRENGTH   # strength when the pattern appeared (backtest 2022-26: later upgrades lose)
                    if tr['state'] == 'intrade':
                        tr['apex_ref'] = tr.get('apex_msg')
                        stale = not tr.get('missed_ok') and tr['e1_min'] < tr.get('apex_sent_ms', tr['e1_min']) - ENTRY_STALE_MIN * 60_000
                        if tr['e1'] in sent1:
                            tr['events'] = []
                            tr['reason'] = f'entry touched — Entry 1 was already sent at +{ENTRY_ALERT_PCT:g}% — no tracking after entry'
                        elif stale:     # price reached ENTRY 1 long before the APEX went out (missed signal): no Entry 1 (POWR 28/12)
                            tr['events'] = []
                            tr['reason'] = f'entry was reached {round((tr["apex_sent_ms"] - tr["e1_min"]) / 60000)} min before the APEX was sent — no Entry 1'
                        elif ok1:
                            t1 = al[1] if al and al[0] == tr['e1'] else tr['e1_min']      # fell through both levels between two checks: one message
                            trader_on_trigger(tr, state, t4_before='reached before entry' in (tr.get('reason') or ''))
                            tr['events'] = [('e1', None, t1) for e in tr['events'] if e[0] == 'e1']
                            tr['reason'] = f'Entry 1 sent (strength {tr.get("strength", 0)}/8) — no tracking after entry'
                        else:
                            tr['events'] = []
                            tr['reason'] = f'entry reached, strength at birth {tr.get("birth_strength", tr.get("strength", 0))}/8 < {MIN_STRENGTH} — no Entry 1'
                        send_events(tr, state)
                        tr['state'] = 'done'; tr['frozen'] = True
                    elif al and ok1 and tr['state'] != 'done':
                        if al[0] == tr['e1']:            # Mohammad + Suhaib 1/1/2027: the real buy order goes in at this same moment
                            trader_on_trigger(tr, state, t4_before=tr['state'] == 'watch')
                        if tg_send(tracker_text({**tr, 'e1': al[0]}, 'e1', None, al[1]) + '\n' + time_line(al[1]), reply_to=tr.get('apex_msg'), dedupe=True):
                            sent1.append(al[0])
                            log(f'TRACKER e1 (+{ENTRY_ALERT_PCT:g}%): {tr["sym"]} {tr["tf"]} {tr["name"]}'); log_track('entry_alert', tr, f'price within {ENTRY_ALERT_PCT:g}% above ENTRY 1')
                else:
                    tr['events'] = []; tr['state'] = 'done'; tr['frozen'] = True
                    tr['reason'] = 'tracking after entry stopped (Suhaib 28/12)'
                send_events(tr, state)
                tr['last_min'] = minutes[-1][0]          # re-read the forming minute next time
            if tr['state'] == 'done':
                log(f'Tracking ended: {tr["sym"]} {tr["tf"]} {tr["name"]} — {tr.get("reason")}')
                with LOCK: w_ = state.get('rt_wait', {}).pop(k, None)      # never reached the +0.3% trigger: no real buy
                if w_: log(f'[TRADE] {tr["sym"]}: no real buy (pattern ended before price came to ENTRY 1 + {ENTRY_ALERT_PCT:g}%)')
                log_track('track_end', tr, tr.get('reason', ''))
            with LOCK:
                if k in state['track'] and state['track'][k]['state'] != 'done':
                    cur = state['track'][k]                    # the scan thread may have changed the strength meanwhile
                    if tr.get('det_msg') == s_det:
                        if cur.get('items') != s_items: tr['items'] = cur.get('items'); tr['strength'] = cur.get('strength', tr['strength'])
                        if cur.get('frozen') and not s_frozen: tr['frozen'] = True
                    state['track'][k] = tr; changed = True
        except Exception as e:
            log(f'monitor {tr["sym"]}: {e!r}')
    if changed: save_state(state)

def monitor_loop(state):
    while True:
        if not is_current(): return
        try: refresh_remote_settings(); monitor_once(state); daily_report(state)
        except Exception as e: log(f'monitor error: {e}')
        time.sleep(POLL_SEC)



# =====================================================================
#  REAL TRADING (Binance Spot) — OFF unless BINANCE_KEY + BINANCE_SECRET are set
#  For every NEW bullish signal sent to the channel:
#    * limit BUY at ENTRY 1 (half of TRADE_USDT) and at ENTRY 2 (other half)
#    * as soon as anything fills, the coins are protected ON BINANCE by OCO orders
#      (take-profit + stop-loss), so the stop works even if the bot is offline:
#        half -> TP at T1 , other half -> TP at T7 , both with stop at SL
#    * trailing like the V26 indicator: after T1 the stop moves to ENTRY 1,
#      after T3 to T1, after T4 to T2 ... ; after T1 an unfilled ENTRY 2 is cancelled
#    * entries never filled are cancelled when price reaches T4, when the indicator
#      invalidates the pattern, or after MAX_TRACK_DAYS
#  Safety: max open trades, daily loss limit, only coins of the permitted list,
#  never sells more than the bot itself bought (your other coins are untouched).
# =====================================================================
import hmac, hashlib
TF_MS_BOT = {'5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000, '1d': 86_400_000}

BINANCE_KEY = os.environ.get('BINANCE_KEY', '').strip()
BINANCE_SECRET = os.environ.get('BINANCE_SECRET', '').strip()
TRADE_TESTNET = os.environ.get('BINANCE_TESTNET', '0') == '1'   # 1 = Binance Spot Testnet (fake money)
TRADE_USDT = float(os.environ.get('TRADE_USDT', '50'))           # USDT per signal
TRADE_PCT = float(os.environ.get('TRADE_PCT', '10'))           # Mohammad 29/12: each trade = this % of the capital (USDT + the bot's open trades); 0 = fixed TRADE_USDT
SAFETY_GAP = 4.0     # the stop is a CANDLE CLOSE below SL (checked by the bot, like the backtest); Binance only holds a safety stop this % under SL, for when the bot is offline
TRADE_MODE = 'trail1'   # Mohammad 29/12 (backtest 2022-Aug26: best of all variants): all of the size at ENTRY 1 only, NO selling before T7;
                        # 1-Target Trailing: after T1 the stop moves to ENTRY 1, after T2 to T1, after T3 to T2 ... (moved stop = TOUCH, on Binance);
                        # the original stop = a CANDLE CLOSE below SL. 'e1t1' = sell everything at T1. 'v26' = the old half E1 / half E2 plan.
TRADE_E1_T1 = TRADE_MODE in ('e1t1', 'trail1')   # one entry (E1 only)
MAX_OPEN_TRADES = int(os.environ.get('MAX_OPEN_TRADES', '10'))
DAILY_MAX_LOSS_USDT = float(os.environ.get('DAILY_MAX_LOSS_USDT', '15'))  # stop opening new trades for the day after this loss
TRADE_CHAT_ID = os.environ.get('TRADE_CHAT_ID', '')               # your private chat with the bot ('' = auto-detect after /start)
TRADE_POLL_SEC = 20
STOP_LIMIT_SLIP = 0.5        # stop-limit sell price this % below the stop trigger
EMERGENCY_GAP = 1.5          # price this % under the stop and coins still unsold -> market sell
TRADE_BASE = 'https://testnet.binance.vision' if TRADE_TESTNET else 'https://api.binance.com'
TRADING = bool(BINANCE_KEY and BINANCE_SECRET)
_time_offset = 0
_filters = {}
_trader = None


class BinanceError(Exception):
    def __init__(self, status, code, msg):
        super().__init__(f'HTTP {status} code {code}: {msg}'); self.status, self.code, self.msg = status, code, msg


def bapi(method, path, params=None, signed=True):
    """Signed (or public) request to the trading API. The only function that talks to Binance for trading."""
    params = dict(params or {})
    headers = {'X-MBX-APIKEY': BINANCE_KEY}
    for attempt in range(4):
        p = dict(params)
        if signed:
            p['timestamp'] = int(time.time() * 1000 + _time_offset); p['recvWindow'] = 10000
            q = urllib.parse.urlencode(p)
            q += '&signature=' + hmac.new(BINANCE_SECRET.encode(), q.encode(), hashlib.sha256).hexdigest()
        else:
            q = urllib.parse.urlencode(p)
        url = f'{TRADE_BASE}{path}'
        data = None
        if method == 'GET' or method == 'DELETE': url += '?' + q
        else: data = q.encode()
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors='ignore')
            try: j = json.loads(body); code, msg = j.get('code'), j.get('msg', body)
            except Exception: code, msg = None, body
            if e.code in (418, 429):
                time.sleep(int(e.headers.get('Retry-After', 30))); continue
            if code == -1021: sync_time(); continue                      # clock drift
            if e.code >= 500 and attempt < 3: time.sleep(2); continue
            raise BinanceError(e.code, code, msg)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt == 3: raise
            time.sleep(3)
    raise BinanceError(0, None, 'too many retries')


def sync_time():
    global _time_offset
    try: _time_offset = bapi('GET', '/api/v3/time', signed=False)['serverTime'] - int(time.time() * 1000)
    except Exception as e: log(f'time sync failed: {e}')


def load_filters():
    info = bapi('GET', '/api/v3/exchangeInfo', {'permissions': 'SPOT'}, signed=False)
    allowed = {c + 'USDT' for c in COINS if c not in STABLES}
    for s in info['symbols']:
        if s['symbol'] not in allowed or s['quoteAsset'] != 'USDT': continue
        f = {x['filterType']: x for x in s['filters']}
        mn = f.get('NOTIONAL', f.get('MIN_NOTIONAL', {})).get('minNotional', '5')
        _filters[s['symbol']] = {'base': s['baseAsset'], 'status': s['status'],
                                 'tick': float(f['PRICE_FILTER']['tickSize']), 'step': float(f['LOT_SIZE']['stepSize']),
                                 'min_qty': float(f['LOT_SIZE']['minQty']), 'min_notional': float(mn),
                                 'oco': s.get('ocoAllowed', True) or s.get('otoAllowed', True)}


def _dec(step):
    s = f'{step:.12f}'.rstrip('0')
    return len(s.split('.')[1]) if '.' in s else 0

def fmt_qty(sym, q):
    st = _filters[sym]['step']; q = int(q / st + 1e-9) * st          # always round DOWN
    return f'{q:.{_dec(st)}f}'

def fmt_px(sym, p, up=False):
    tk = _filters[sym]['tick']
    n = p / tk; n = int(n + (1 - 1e-9)) if up else int(n + 1e-9)
    return f'{n * tk:.{_dec(tk)}f}'

def sellable(sym, q, price):
    f = _filters[sym]; q = float(fmt_qty(sym, q))
    return q >= f['min_qty'] and q * price >= f['min_notional'] * 1.02


def tg_private(text):
    global TRADE_CHAT_ID
    if not TRADE_CHAT_ID and (_admin is None or not _admin.is_alive()):
        try:
            ups = http_json(f'https://api.telegram.org/bot{BOT_TOKEN}/getUpdates?allowed_updates=%5B%22message%22%5D')
            ids = [u['message']['chat']['id'] for u in ups.get('result', []) if u.get('message', {}).get('chat', {}).get('type') == 'private']
            if ids: TRADE_CHAT_ID = str(ids[-1]); log(f'Trade notifications go to private chat {TRADE_CHAT_ID}')
        except Exception: pass
    log('[TRADE] ' + text.replace('\n', ' | '))
    if not TRADE_CHAT_ID: return
    try:
        http_json(f'https://api.telegram.org/bot{BOT_TOKEN}/sendMessage',
                  json.dumps({'chat_id': TRADE_CHAT_ID, 'text': text}).encode(), headers={'Content-Type': 'application/json'})
    except Exception as e: log(f'private telegram failed: {e}')


def trading_startup_check():
    """Returns True when real trading can run. Explains the problem in Arabic otherwise."""
    if not TRADING: return False
    sync_time()
    try:
        acc = bapi('GET', '/api/v3/account', {'omitZeroBalances': 'true'})
    except BinanceError as e:
        if e.status == 451:
            why = 'باينانس ترفض هذا الموقع الجغرافي (غالباً كولاب يعمل من أمريكا). شغّل البوت على السيرفر.'
        elif e.code in (-2014, -2015, -1022):
            why = 'مفتاح API أو السكرت غلط، أو IP غير مسموح، أو صلاحية التداول (Spot) غير مفعّلة.'
        else: why = str(e)
        tg_private(f'⛔ التداول الحقيقي متوقف\n{why}'); return False
    except Exception as e:
        tg_private(f'⛔ التداول الحقيقي متوقف: لا يوجد اتصال بباينانس ({e})'); return False
    if not acc.get('canTrade', False):
        tg_private('⛔ التداول الحقيقي متوقف: المفتاح لا يملك صلاحية التداول.'); return False
    load_filters()
    usdt = next((float(b['free']) for b in acc['balances'] if b['asset'] == 'USDT'), 0.0)
    tg_private(f'✅ التداول الحقيقي يعمل{" (Testnet — أموال وهمية)" if TRADE_TESTNET else ""}\n'
               f'رصيد USDT المتاح: {usdt:.2f}\nلكل إشارة: {TRADE_USDT:g}$ | أقصى صفقات مفتوحة: {MAX_OPEN_TRADES} | '
               f'حد الخسارة اليومي: {DAILY_MAX_LOSS_USDT:g}$')
    return True


def _today_loss(state):
    day = datetime.now(TZ_JO).strftime('%Y-%m-%d')
    return -sum(t.get('pnl', 0) for t in state.get('trades', {}).values()
                if t.get('closed_day') == day and t.get('pnl', 0) < 0)


def trader_on_signal(info, state):
    """Called once for every new bullish signal that was posted to the channel.
    Mohammad + Suhaib 1/1/2027: NO order here any more. The signal only waits (state['rt_wait']); the real buy is placed by
    trader_on_trigger() when price comes down to ENTRY_ALERT_PCT (0.3%) above ENTRY 1 — the same moment as the channel's
    'Entry 1' message. Backtest 2022-Nov 2026, $100 per trade, 3 places: +78$ (order at appearance) -> +320$ (order at +0.3%)."""
    if not (TRADING and TRADING_READY) or info['dir'] != 'Bullish': return
    if info.get('strength', 0) < MIN_STRENGTH: return          # only VIP-grade patterns are traded (Suhaib 28/12)
    if (info.get('late_min') or 0) > ENTRY_STALE_MIN: return    # a missed (old) signal is never traded
    if not TRADING_ON: tg_private(f'⏸ {info["sym"]}: إشارة جديدة لكن التداول موقوف من الموقع — لم يتم الدخول'); return
    sym = info['sym']
    if info.get('single'):
        tg_private(f'ℹ️ {sym}: نموذج بدخول واحد — لا يُتداول آلياً حالياً'); return
    if info.get('bolt'):
        tg_private(f'ℹ️ {sym}: نموذج Lightning Bolt — دخوله مرتبط بالوقت، لا يُتداول آلياً حالياً'); return
    items = info.get('items') or []
    with LOCK:
        state.setdefault('rt_wait', {})[info['key']] = {'sym': sym, 'created': time.time(), 'strength': info.get('strength', 0),
                                                        'fvg': bool(len(items) > 3 and items[3])}   # strength / FVG when the pattern appeared
    log(f'[TRADE] {sym} {info.get("tf", "")} {info["name"]}: waiting for price {ENTRY_ALERT_PCT:g}% above ENTRY 1 before buying')


_TRIG_LOCK = threading.Lock()

def trader_on_trigger(tr, state, t4_before=False):
    """Monitor thread: price reached ENTRY 1 x (1 + ENTRY_ALERT_PCT/100) (or fell through it between two checks).
    Takes the waiting signal (once) and places the buy in a short thread, so the channel monitor never waits for Binance."""
    with LOCK:
        w = state.get('rt_wait', {}).pop(tr.get('key'), None)
    if not w: return False
    snap = json.loads(json.dumps(tr))
    threading.Thread(target=_trigger_buy, args=(snap, w, state, t4_before), daemon=True, name='trade-trigger').start()
    return True


def _trigger_buy(tr, w, state, t4_before=False):
    with _TRIG_LOCK:                                  # one at a time: the seat count is always right
        try: _trigger_buy_locked(tr, w, state, t4_before)
        except Exception as e:
            log(f'trade trigger {tr.get("sym")}: {e!r}'); tg_private(f'⚠️ {tr.get("sym")}: فشل وضع أمر الشراء: {e}')


def _trigger_buy_locked(tr, w, state, t4_before=False):
    sym = tr['sym']; key = tr['key']
    if not (TRADING and TRADING_READY): return
    if not TRADING_ON: tg_private(f'⏸ {sym}: السعر وصل منطقة الدخول لكن التداول موقوف من الموقع — لم يتم الدخول'); return
    if t4_before: tg_private(f'ℹ️ {sym}: وصل الهدف 4 قبل ما ينزل السعر للدخول — لم يتم الدخول'); return
    if sym not in _filters or _filters[sym]['status'] != 'TRADING': return
    ok, why = compass_allows(state, w.get('strength', 0), w.get('fvg', False), tr['e1'], tr['targets'][0])
    if not ok:
        tg_private(f'🧭 {sym}: لم يتم الدخول — {why}'); log_track('compass_skip', tr, why); return
    with LOCK:
        trades = state.setdefault('trades', {})
        open_n = sum(1 for t in trades.values() if t['state'] != 'closed')     # a waiting buy order holds a place too
        busy = any(t['sym'] == sym and t['state'] != 'closed' for t in trades.values())
        dup = key in trades
    if dup: return
    if busy: tg_private(f'ℹ️ {sym}: يوجد صفقة مفتوحة على نفس العملة — تم التجاهل'); return
    if open_n >= MAX_OPEN_TRADES: tg_private(f'ℹ️ {sym}: تم الوصول للحد الأقصى ({MAX_OPEN_TRADES}) من الصفقات المفتوحة — تم التجاهل'); return
    if _today_loss(state) >= DAILY_MAX_LOSS_USDT: tg_private(f'ℹ️ {sym}: حد الخسارة اليومي وصل — لا صفقات جديدة اليوم'); return
    price = float(bapi('GET', '/api/v3/ticker/price', {'symbol': sym}, signed=False)['price'])
    if price <= tr['sl'] or price >= tr['targets'][3]:
        tg_private(f'ℹ️ {sym}: السعر الحالي ({price:g}) خارج منطقة الصفقة — تم التجاهل'); return
    acc = bapi('GET', '/api/v3/account', {'omitZeroBalances': 'true'})
    usdt = next((float(b['free']) for b in acc['balances'] if b['asset'] == 'USDT'), 0.0)
    size = TRADE_USDT
    if TRADE_PCT > 0:                                               # 10% of the capital: free+locked USDT + what the bot's open trades cost
        tot = next((float(b['free']) + float(b['locked']) for b in acc['balances'] if b['asset'] == 'USDT'), 0.0)
        with LOCK: inv = sum(t0.get('cost', 0.0) for t0 in state.get('trades', {}).values() if t0['state'] == 'open')
        size = round((tot + inv) * TRADE_PCT / 100, 2)
    if usdt < size: tg_private(f'⚠️ {sym}: رصيد USDT ({usdt:.2f}) أقل من {size:g}$ — لم يتم الدخول'); return
    t = {'key': key, 'sym': sym, 'name': tr['name'], 'e1': tr['e1'], 'e2': tr['e2'], 'sl': tr['sl'],
         'targets': list(tr['targets']), 'opened': int(time.time() * 1000), 'state': 'pending',
         'entries': {}, 'order_ids': [], 'oco': [], 'best_tp': 0, 'recovery': False, 'filled_any': False,
         'last_min': int(time.time() * 1000) - 60_000, 'plan_sig': None, 'mode': TRADE_MODE,
         'tf': tr.get('tf', '1h'), 'size': size, 'cost': 0.0}
    try:
        legs = (('e1', tr['e1'], size),) if TRADE_E1_T1 else (('e1', tr['e1'], size / 2), ('e2', tr['e2'], size / 2))
        for leg, px, usd in legs:
            qty = fmt_qty(sym, usd / px)
            if float(qty) * px < _filters[sym]['min_notional'] * 1.02:
                raise RuntimeError('المبلغ صغير جداً لهذه العملة — زد رأس المال')
            o = bapi('POST', '/api/v3/order', {'symbol': sym, 'side': 'BUY', 'type': 'LIMIT', 'timeInForce': 'GTC',
                                               'quantity': qty, 'price': fmt_px(sym, px), 'newOrderRespType': 'RESULT'})
            t['entries'][leg] = {'id': o['orderId'], 'status': o['status']}; t['order_ids'].append(o['orderId'])
    except Exception:
        try: _cancel_entries(t)                                        # never leave half a setup behind
        except Exception as ex: tg_private(f'⚠️ {sym}: ألغِ أمر الشراء يدوياً من باينانس ({ex})')
        if t['order_ids']:
            with LOCK: state['trades'][key] = t                         # keep watching whatever might have filled
        raise
    with LOCK: state['trades'][key] = t
    save_state(state)
    cp = state.get('compass') or {}
    ctext = f'\nالبوصلة: {COMPASS_NAMES.get(cp.get("state"), "-")} ({cp.get("ts", 0):+.1f})' if COMPASS_TRADING and cp else ''
    if TRADE_MODE == 'trail1':
        tg_private(f'🟦 أمر شراء جديد: {sym} ({tr["name"]}) فريم {tr.get("tf", "")}\nالسعر صار فوق الدخول 1 بـ {ENTRY_ALERT_PCT:g}% — أمر شراء محدد عند الدخول 1: {fmt_px(sym, tr["e1"])} بمبلغ {size:g}$\n'
                   f'الستوب: إغلاق شمعة {tr.get("tf", "")} تحت {fmt_px(sym, tr["sl"])}\n'
                   f'بعد كل هدف يرتفع الستوب (1-Target Trailing) — البيع كاملاً عند لمس ستوب التأمين أو عند الهدف 7: {fmt_px(sym, tr["targets"][6])}' + ctext)
    elif TRADE_E1_T1:
        tg_private(f'🟦 أمر شراء جديد: {sym} ({tr["name"]}) فريم {tr.get("tf", "")}\nدخول 1 فقط: {fmt_px(sym, tr["e1"])} بمبلغ {size:g}$\n'
                   f'بيع كامل عند الهدف 1: {fmt_px(sym, tr["targets"][0])} | الستوب: إغلاق شمعة {tr.get("tf", "")} تحت {fmt_px(sym, tr["sl"])}' + ctext)
    else:
        tg_private(f'🟦 أوامر شراء جديدة: {sym} ({tr["name"]})\nدخول 1: {fmt_px(sym, tr["e1"])} | دخول 2: {fmt_px(sym, tr["e2"])}\n'
                   f'الستوب: {fmt_px(sym, tr["sl"])} | المبلغ: {size:g}$' + ctext)


# ---------------- Market compass (Suhaib + Mohammad 1/1/2027; research: crypto-data other/harmonic_research 31/12 + 1/1) ----------------
# compass = BTC % above its EMA200 (1h, last closed hour) + BTC (last closed hour close) % above its EMA20 (1d, last closed day)
#   >= COMPASS_UP                                              -> 'all'   : every pattern
#   <  COMPASS_DOWN and median 24h change of the coins <= COMPASS_MEDIAN -> 'panic' : only FVG or strength >= 3
#   otherwise                                                  -> 'off'   : no new real trade
# and target 1 at least COMPASS_T1_MIN % above ENTRY 1. REAL trades only: the channel signals are never filtered.
# Backtest 2022-Nov 2026 (capital in 3 parts): +2844$, worst drop 334$ (no compass: +1237$, drop 758$). Limits found on the same years.
COMPASS_UP, COMPASS_DOWN, COMPASS_MEDIAN, COMPASS_T1_MIN = 8.0, -6.0, -3.0, 3.0
COMPASS_NAMES = {'all': '🟢 كل النماذج', 'panic': '🟠 هبوط قوي (FVG أو قوة 3+ فقط)', 'off': '⛔ توقف'}
COMPASS_EN = {'all': '🟢 ALL PATTERNS', 'panic': '🟠 STRONG DROP (FVG or strength 3+ only)', 'off': '⛔ PAUSE'}
COMPASS_MEANS = {'all': 'التداول الآلي: يدخل كل النماذج (بشرط الهدف الأول 3% أو أكثر عن الدخول).',
                 'panic': 'التداول الآلي: يدخل نماذج FVG أو القوة 3 وفوق فقط (بشرط الهدف الأول 3% أو أكثر عن الدخول).',
                 'off': 'التداول الآلي: لا صفقات جديدة. الصفقات المفتوحة تكمل عادي.'}
HR_MS, DAY_MS = 3_600_000, 86_400_000
COMPASS_SYMS = []            # the bot's coins (set at start): the median 24h change is taken over them
_compass = None


def _ema_last(values, n):
    """EMA seeded with the simple average of the first n values (same as the backtest). None if too short."""
    if len(values) < n: return None
    a = 2 / (n + 1); v = sum(values[:n]) / n
    for x in values[n:]: v = v + a * (x - v)
    return v


def compass_state(ts, m24):
    if ts is None: return None
    if ts >= COMPASS_UP: return 'all'
    if ts < COMPASS_DOWN:
        if m24 is None: return None                       # unknown: no trade
        return 'panic' if m24 <= COMPASS_MEDIAN else 'off'
    return 'off'


def compass_values(h1_closes, d1_closes, r24s):
    """h1_closes: BTC 1h closes up to the last closed hour; d1_closes: BTC 1d closes up to the last closed day;
    r24s: 24h % change of each coin (last closed hour vs 24 hours before)."""
    e200 = _ema_last(h1_closes, 200); e20 = _ema_last(d1_closes, 20)
    if not e200 or not e20: return None
    c = h1_closes[-1]; e200h = 100 * (c / e200 - 1); e20d = 100 * (c / e20 - 1); ts = e200h + e20d
    r = sorted(x for x in r24s if x is not None and math.isfinite(x))
    m24 = None
    if len(r) >= 20: m24 = r[len(r) // 2] if len(r) % 2 else (r[len(r) // 2 - 1] + r[len(r) // 2]) / 2
    return {'ts': round(ts, 3), 'e200h': round(e200h, 3), 'e20d': round(e20d, 3), 'm24': None if m24 is None else round(m24, 3),
            'coins': len(r), 'state': compass_state(ts, m24)}


def _closed_closes(sym, interval, step, now_ms, **kw):
    data = binance('/api/v3/klines', dict(symbol=sym, interval=interval, **kw))
    return [(int(k[0]), float(k[4])) for k in data if int(k[0]) + step <= now_ms]


def _coin_r24(sym, last_open, now_ms):
    try:
        rows = dict(_closed_closes(sym, '1h', HR_MS, now_ms, startTime=last_open - 24 * HR_MS, limit=25))
        a, b = rows.get(last_open), rows.get(last_open - 24 * HR_MS)
        return 100 * (a / b - 1) if a and b else None
    except Exception: return None


def compass_fetch(now_ms, syms):
    """One Binance read per hour: BTC 1h x1000, BTC 1d x500, and 25 hourly candles per coin (public data only)."""
    last_open = (now_ms // HR_MS) * HR_MS - HR_MS
    h1 = _closed_closes('BTCUSDT', '1h', HR_MS, now_ms, limit=1000)
    if not h1 or h1[-1][0] != last_open: raise RuntimeError('BTC last closed hour not available yet')
    d1 = _closed_closes('BTCUSDT', '1d', DAY_MS, now_ms, limit=500)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as ex: r24 = list(ex.map(lambda s: _coin_r24(s, last_open, now_ms), list(syms)))
    v = compass_values([c for _, c in h1], [c for _, c in d1], r24)
    if v is None: raise RuntimeError('not enough BTC candles for the EMAs')
    v['hour'] = last_open; v['at'] = now_ms
    return v


def compass_allows(state, strength, fvg, e1, t1):
    """(True, '') when the compass lets a REAL trade in. Compass switched off from the settings -> always True."""
    if not COMPASS_TRADING: return True, ''
    cp = state.get('compass') or {}
    now = int(time.time() * 1000)
    if not cp.get('state') or now - cp.get('hour', 0) > 3 * HR_MS:
        return False, 'البوصلة غير محسوبة الآن (ما قدرت أقرأ بيانات السوق) — لا دخول'
    if 100 * (t1 / e1 - 1) < COMPASS_T1_MIN:
        return False, f'الهدف الأول أقرب من {COMPASS_T1_MIN:g}% عن الدخول ({100 * (t1 / e1 - 1):.2f}%)'
    s = cp['state']
    if s == 'all': return True, ''
    if s == 'panic' and (fvg or strength >= 3): return True, ''
    if s == 'panic': return False, f'البوصلة {COMPASS_NAMES[s]} والنموذج بدون FVG وقوته {strength}'
    return False, f'البوصلة {COMPASS_NAMES[s]} (المؤشر {cp.get("ts", 0):+.1f})'


def compass_alert_text(cp, prev):
    m24 = '-' if cp.get('m24') is None else f'{cp["m24"]:+.2f}%'
    head = f'🧭 Market Compass: {COMPASS_EN[cp["state"]]}'
    line2 = (f'بوصلة السوق تغيّرت: {COMPASS_NAMES[cp["state"]]} (كانت: {COMPASS_NAMES[prev]})' if prev in COMPASS_NAMES
             else f'بوصلة السوق الآن: {COMPASS_NAMES[cp["state"]]}')
    return '\n'.join([head, line2, '',
                      f'المؤشر: {cp["ts"]:+.1f} (BTC عن EMA200 ساعة {cp["e200h"]:+.2f}% + عن EMA20 يومي {cp["e20d"]:+.2f}%)',
                      f'وسيط تغيّر العملات خلال 24 ساعة: {m24}', '',
                      COMPASS_MEANS[cp['state']], 'إشارات القناة ما تتأثر بالبوصلة — إعدادات القناة قراركم.', '',
                      time_line(cp['hour'] + HR_MS)])


def compass_tick(state, now_ms=None, fetch=None):
    """Once per closed hour: compute the compass, keep it in state['compass'], and post ONE channel message when its
    state changes (first ever reading: one message with the current state). Returns the new reading or None."""
    now_ms = now_ms or int(time.time() * 1000)
    last_open = (now_ms // HR_MS) * HR_MS - HR_MS
    old = state.get('compass') or {}
    if old.get('hour') == last_open: return None
    cp = (fetch or compass_fetch)(now_ms, COMPASS_SYMS)
    if not cp.get('state'): log(f'compass {cp} — unknown (median not available)'); return None
    prev = old.get('state')
    with LOCK: state['compass'] = cp
    log(f'COMPASS {cp["state"]} ts {cp["ts"]:+.2f} (EMA200h {cp["e200h"]:+.2f} EMA20d {cp["e20d"]:+.2f}) median24 {cp["m24"]} over {cp["coins"]} coins')
    if cp['state'] != prev:
        if COMPASS_ALERTS:
            mid = tg_send(compass_alert_text(cp, prev), dedupe=True)
            log(f'COMPASS alert {prev} -> {cp["state"]}: {"sent" if mid else "NOT sent"}')
        with LOCK: state.setdefault('compass_log', []).append([cp['hour'], prev, cp['state'], cp['ts'], cp['m24']])
        state['compass_log'] = state['compass_log'][-500:]
    save_state(state)
    return cp


def compass_loop(state):
    while True:
        if not is_current(): return
        try:
            if (time.time() * 1000) % HR_MS > 20_000 and (COMPASS_TRADING or COMPASS_ALERTS): compass_tick(state)
        except Exception as e: log(f'compass: {e!r} (trying again in a minute)')
        time.sleep(60)


def ensure_compass(state):
    global _compass
    if _compass is None or not _compass.is_alive():
        _compass = threading.Thread(target=compass_loop, args=(state,), daemon=True, name='compass')
        _compass.start(); log('Market compass running')


def _cancel_entries(t):
    for leg, e in t['entries'].items():
        if e['status'] in ('NEW', 'PARTIALLY_FILLED'):
            try: bapi('DELETE', '/api/v3/order', {'symbol': t['sym'], 'orderId': e['id']})
            except BinanceError as ex:
                if ex.code != -2011: raise                                  # -2011 = already gone
            e['status'] = 'CANCELED'

def _cancel_ocos(t):
    for lid in t['oco']:
        try: bapi('DELETE', '/api/v3/orderList', {'symbol': t['sym'], 'orderListId': lid})
        except BinanceError as ex:
            if ex.code != -2011: raise
    t['oco'] = []; t['plan_sig'] = None


def _ledger(t):
    """What THIS trade bought and sold, from Binance's own fills (never touches the user's other coins)."""
    fills = bapi('GET', '/api/v3/myTrades', {'symbol': t['sym'], 'startTime': t['opened'] - 5000, 'limit': 1000})
    ids = set(t['order_ids']); base = _filters[t['sym']]['base']
    bq = bc = sq = sc = fee_usdt = fee_base = 0.0; first = 10 ** 15; times = {}
    for f in fills:
        if f['orderId'] not in ids: continue
        q, qq = float(f['qty']), float(f['quoteQty'])
        if f['commissionAsset'] == base: fee_base += float(f['commission'])
        elif f['commissionAsset'] == 'USDT': fee_usdt += float(f['commission'])
        if f['isBuyer']:
            bq += q; bc += qq; ft = int(f.get('time', 0)) or first; first = min(first, ft)
            times[f['orderId']] = min(times.get(f['orderId'], ft), ft)
        else: sq += q; sc += qq
    return {'held': max(0.0, bq - sq - fee_base), 'bought_qty': bq, 'cost': bc, 'sold_qty': sq, 'proceeds': sc, 'fee_usdt': fee_usdt, 'first_fill': first if bq else None, 'fill_times': times}


def _market_sell(t, qty):
    o = bapi('POST', '/api/v3/order', {'symbol': t['sym'], 'side': 'SELL', 'type': 'MARKET', 'quantity': fmt_qty(t['sym'], qty),
                                       'newOrderRespType': 'RESULT'})
    t['order_ids'].append(o['orderId'])


def _place_oco(t, qty, tp, stop, price):
    sym = t['sym']
    if price >= tp: _market_sell(t, qty); return                      # already above the target
    if price <= stop: _market_sell(t, qty); return                    # already below the stop
    r = bapi('POST', '/api/v3/orderList/oco', {
        'symbol': sym, 'side': 'SELL', 'quantity': fmt_qty(sym, qty),
        'aboveType': 'LIMIT_MAKER', 'abovePrice': fmt_px(sym, tp, up=True),
        'belowType': 'STOP_LOSS_LIMIT', 'belowStopPrice': fmt_px(sym, stop),
        'belowPrice': fmt_px(sym, stop * (1 - STOP_LIMIT_SLIP / 100)), 'belowTimeInForce': 'GTC'})
    t['oco'].append(r['orderListId']); t['order_ids'] += [o['orderId'] for o in r['orders']]


def _stop_level(t):
    if t.get('mode') == 'e1t1': return t['sl']                         # no trailing / break-even in the E1 -> T1 plan
    if t.get('mode') == 'trail1':                                        # 1-Target Trailing: T1 -> E1, T2 -> T1, T3 -> T2 ...
        k = t['best_tp']
        return t['targets'][k - 2] if k >= 2 else t['e1'] if k == 1 else t['sl']
    T, k = t['targets'], t['best_tp']
    if k >= 3: return T[k - 3]
    if k >= 1: return t['e1']
    if t['recovery']: return t['e2']
    return t['sl']


def _plan(t, held, price):
    """Wanted protection orders: list of (qty, take_profit, stop)."""
    stop = _stop_level(t); T = t['targets']
    if t.get('mode') == 'e1t1': return [(held, T[0], stop * (1 - SAFETY_GAP / 100))]   # everything at T1; Binance stop = safety net only
    if t.get('mode') == 'trail1':                                        # everything at T7; before T1 Binance holds only the safety stop
        return [(held, T[6], stop if t['best_tp'] >= 1 else stop * (1 - SAFETY_GAP / 100))]
    if t['best_tp'] == 0 and not t['recovery'] and sellable(t['sym'], held / 2, min(price, stop)) \
            and sellable(t['sym'], held - float(fmt_qty(t['sym'], held / 2)), min(price, stop)):
        h1 = float(fmt_qty(t['sym'], held / 2))
        return [(h1, T[0], stop), (held - h1, T[6], stop)]
    tp = T[0] if (t['best_tp'] == 0 and not t['recovery']) else T[6]
    return [(held, tp, stop)]


def _close(t, state, why):
    _cancel_entries(t); _cancel_ocos(t)
    L = _ledger(t)
    pnl = L['proceeds'] - L['cost'] - L['fee_usdt'] if t['filled_any'] else 0.0
    t.update(state='closed', reason=why, pnl=round(pnl, 4), closed_day=datetime.now(TZ_JO).strftime('%Y-%m-%d'),
             closed_ms=int(time.time() * 1000))
    if t['filled_any']:
        pct = 100 * pnl / L['cost'] if L['cost'] else 0
        tg_private(f'{"✅" if pnl >= 0 else "🔻"} صفقة مغلقة: {t["sym"]}\nالسبب: {why}\nالربح/الخسارة: {pnl:+.2f}$ ({pct:+.2f}%)')
    else:
        tg_private(f'⚪️ ألغيت أوامر الشراء: {t["sym"]} — {why}')


def trade_step(t, state):
    sym = t['sym']; T = t['targets']
    for e in t['entries'].values():
        if e['status'] in ('NEW', 'PARTIALLY_FILLED'):
            e['status'] = bapi('GET', '/api/v3/order', {'symbol': sym, 'orderId': e['id']})['status']
    kl = bapi('GET', '/api/v3/klines', {'symbol': sym, 'interval': '1m', 'startTime': t['last_min'], 'limit': 1000}, signed=False)
    if not kl: return
    price = float(kl[-1][4]); hi = max(float(k[2]) for k in kl); t['last_min'] = int(kl[-1][0])
    L = _ledger(t); held = L['held']
    entries_open = any(e['status'] in ('NEW', 'PARTIALLY_FILLED') for e in t['entries'].values())
    if L['bought_qty'] > 0 and not t['filled_any']:
        t['filled_any'] = True; t['state'] = 'open'
        t['fill_min'] = (L['first_fill'] // 60_000) * 60_000 + 60_000 if L['first_fill'] and L['first_fill'] < 10 ** 15 else int(kl[-1][0])
        tg_private(f'🟢 تم الشراء: {sym} الكمية {L["bought_qty"]:g} بمتوسط {L["cost"] / L["bought_qty"]:g}')
    track = state['track'].get(t['key'], {})
    if not t['filled_any']:
        if hi >= T[3]: _close(t, state, 'وصل السعر الهدف 4 قبل الدخول'); return
        if 'invalidated' in track.get('reason', ''): _close(t, state, 'المؤشر ألغى النموذج'); return
        if time.time() * 1000 - t['opened'] > MAX_TRACK_DAYS * 86_400_000: _close(t, state, 'انتهت مدة الانتظار'); return
        if not entries_open: _close(t, state, 'أوامر الشراء لم تعد موجودة'); return
        return
    if not sellable(sym, held, price):
        if entries_open and t['best_tp'] == 0 and price > t['sl']: return   # tiny leftover, still waiting for E2
        _close(t, state, 'تم بيع الكمية بالكامل'); return
    # targets reached since the first fill (V26: best target + trailing)
    prev = t['best_tp']
    # only prices AFTER the first fill count (minute of the fill excluded: its high may be before the fill)
    hi = max([float(k[2]) for k in kl if int(k[0]) >= t.get('fill_min', 0)] + [price])
    for k in range(7, 0, -1):
        if hi >= T[k - 1]: t['best_tp'] = max(t['best_tp'], k); break
    e2t = L['fill_times'].get(t['entries'].get('e2', {}).get('id'))
    if e2t and t['best_tp'] == 0 and not t['recovery']:            # V26 "recovery": back up to E1 AFTER entry 2 filled
        after = [float(k[2]) for k in kl if int(k[0]) >= (e2t // 60_000) * 60_000 + 60_000] + [price]
        if max(after) >= t['e1']: t['recovery'] = True
    if t.get('mode') in ('e1t1', 'trail1') and prev == 0:              # before T1 the stop is the CANDLE CLOSE below SL
        t['cost'] = L['cost']
        tfm = TF_MS_BOT[t['tf']]; now = int(time.time() * 1000)
        ck = bapi('GET', '/api/v3/klines', {'symbol': sym, 'interval': t['tf'], 'limit': 3}, signed=False)
        closed = [k for k in ck if int(k[0]) + tfm <= now and int(k[0]) + tfm > t.get('fill_min', 0)]
        if closed and float(closed[-1][4]) < t['sl']:                    # STOP = a closed candle of the pattern's timeframe below SL
            _cancel_ocos(t); L = _ledger(t)
            if sellable(sym, L['held'], price): _market_sell(t, L['held'])
            _close(t, state, f'ستوب: إغلاق شمعة {t["tf"]} تحت {fmt_px(sym, t["sl"])}'); return
    if t['best_tp'] > prev: tg_private(f'🎯 {sym}: وصل الهدف {t["best_tp"]} — الستوب الآن عند {fmt_px(sym, _stop_level(t))}')
    if t['best_tp'] >= 1 and entries_open: _cancel_entries(t); entries_open = False
    stop = _stop_level(t) * (1 - SAFETY_GAP / 100) if (t.get('mode') == 'e1t1' or (t.get('mode') == 'trail1' and t['best_tp'] == 0)) else _stop_level(t)
    if price <= stop * (1 - EMERGENCY_GAP / 100):                       # price jumped through the stop-limit
        _cancel_ocos(t); L = _ledger(t)
        if sellable(sym, L['held'], price): _market_sell(t, L['held'])
        if not entries_open: _close(t, state, 'ستوب (بيع فوري بسعر السوق بعد قفزة سعرية)')
        return
    plan = _plan(t, held, price)
    sig = json.dumps([[fmt_qty(sym, q), fmt_px(sym, tp), fmt_px(sym, s)] for q, tp, s in plan])
    if sig != t['plan_sig']:
        _cancel_ocos(t)
        L = _ledger(t); held = L['held']                               # re-read: something may have filled meanwhile
        if not sellable(sym, held, price):
            if not entries_open: _close(t, state, 'تم بيع الكمية بالكامل')
            return
        acc = bapi('GET', '/api/v3/account', {'omitZeroBalances': 'true'})
        free = next((float(b['free']) for b in acc['balances'] if b['asset'] == _filters[sym]['base']), 0.0)
        held = min(held, free)
        plan = _plan(t, held, price)
        for q, tp, s in plan: _place_oco(t, q, tp, s, price)
        t['plan_sig'] = json.dumps([[fmt_qty(sym, q), fmt_px(sym, tp), fmt_px(sym, s)] for q, tp, s in plan])


def trader_loop(state):
    while True:
        if not is_current(): return
        with LOCK:
            live = [k for k, t in state.get('trades', {}).items() if t['state'] != 'closed']
        for k in live:
            with LOCK: t = json.loads(json.dumps(state['trades'][k]))
            try:
                trade_step(t, state)
            except Exception as e:
                log(f'trade {t["sym"]}: {e!r}')
                if isinstance(e, BinanceError) and e.status == 400 and e.code not in (-2011, -2013):
                    tg_private(f'⚠️ {t["sym"]}: خطأ من باينانس: {e.msg}')
            with LOCK: state['trades'][k] = t
            time.sleep(0.3)
        if live: save_state(state)
        time.sleep(TRADE_POLL_SEC)


TRADING_READY = False

def ensure_trader(state):
    global _trader
    if TRADING_READY and (_trader is None or not _trader.is_alive()):
        _trader = threading.Thread(target=trader_loop, args=(state,), daemon=True, name='trader')
        _trader.start(); log('Real-trading manager running')


# ---------------- Admin group: edit the channel settings from a private Telegram group ----------------
# The owner (the private chat that gets the bot's notices) adds the bot to a private group and sends /admin there.
# Everyone in that group can then open /settings and change the filters with buttons; every change is announced
# in the group (who, what, old -> new, time). Changes take effect at once; with GH_TOKEN in Colab they are also
# saved to docs/settings.json so the website shows the same values.
GH_TOKEN = os.environ.get('GH_TOKEN', '')
OVERRIDES = {}          # settings changed from the admin group (kept until they are saved on GitHub)
_admin = None

def tg_api(method, payload, timeout=20):
    return http_json(f'https://api.telegram.org/bot{BOT_TOKEN}/{method}', json.dumps(payload).encode(),
                     headers={'Content-Type': 'application/json'}, timeout=timeout)

def admin_values():
    return {'channel_on': CHANNEL_ON, 'min_strength': MIN_STRENGTH, 'minimum_rrr': MINIMUM_RRR, 'min_stop_loss': MIN_STOP_LOSS,
            'max_stop_loss': MAX_STOP_LOSS, 'timeframes': list(TIMEFRAMES), 'patterns': list(VISIBLE_PATTERNS or NAMES),
            'prospective_threshold': PROSPECTIVE_THRESHOLD, 'upgrade_alerts': STRENGTH_ALERTS, 'apex_near_pct': APEX_NEAR_PCT,
            'apex_stop_target': APEX_STOP_TARGET, 'catchup_hours': CATCHUP_HOURS_ON_START, 'prospective_invalidation': PROSPECTIVE_INVALIDATION}

DRAFT = {}; DRAFT_LAB = {}      # Suhaib 29/12: panel changes wait here until '✅ حفظ الإعدادات'
RESCAN_REQ = [0.0]              # hours of missed signals to search again after a save (main loop picks it up)
def admin_view():
    v = admin_values(); v.update(DRAFT); return v

def bolt_off():
    return 'Lightning Bolt' not in (VISIBLE_PATTERNS or NAMES)

PANEL = {'open': False, 'at': 0, 'hist': []}
def admin_text(op=None):
    v = admin_view()
    if not (PANEL['open'] if op is None else op):
        return (f'⚙️ إعدادات القناة (للمشرفين) — Entry 1 للقوة {v["min_strength"]}+ · RRR {v["minimum_rrr"]} · الستوب {v["min_stop_loss"]:g}–{v["max_stop_loss"]:g}% · '
                f'{" ".join(v["timeframes"])} · {"تعمل ✅" if v["channel_on"] else "متوقفة ⛔"}'
                + (f'\n✏️ آخر تعديل: {PANEL["hist"][-1]}' if PANEL['hist'] else ''))
    return ('⚙️ لوحة إعدادات القناة — للمشرفين فقط\n'
            '(اضغط أي زر للتغيير، ويطبَّق فوراً على الإشارات الجديدة)\n\n'
            f'📡 القناة: {"تعمل ✅" if v["channel_on"] else "متوقفة ⛔"}\n'
            f'💪 أقل قوة لرسالة Entry 1: {v["min_strength"]}/8 (النماذج الاستباقية تنزل بأي قوة)\n'
            f'⚖️ أقل عائد/مخاطرة: {"أي نسبة" if v["minimum_rrr"] == "All Ratios" else v["minimum_rrr"]}\n'
            f'🛑 الستوب: {v["min_stop_loss"]:g}% – {v["max_stop_loss"]:g}%\n'
            f'↩️ إلغاء قبل الدخول: {v["prospective_invalidation"]}\n'
            f'⏱️ الفريمات: {" ".join(v["timeframes"])}\n'
            f'🧩 النماذج: {len(v["patterns"])}/8\n'
            f'🎯 Threshold: {v["prospective_threshold"]:g}\n'
            f'📈 تنبيهات تغيّر القوة: {"نعم" if v["upgrade_alerts"] else "لا"}\n'
            f'⏪ البحث عن الإشارات الفائتة (عند التشغيل وبعد الحفظ): آخر {v["catchup_hours"]:g} ساعة\n'
            + (('\n📝 تغييرات لم تُحفظ بعد:\n' + '\n'.join(f'• {k}: {a} ← {b}' for k, (a, b) in DRAFT_LAB.items()) + '\nاضغط ✅ حفظ الإعدادات لاعتمادها، أو ↩️ إلغاء ورجوع') if DRAFT_LAB else '')
            + ('\n\n✏️ آخر التعديلات:\n' + '\n'.join(PANEL['hist'][-3:]) if PANEL['hist'] else ''))

def admin_kb(op=None):
    if not (PANEL['open'] if op is None else op):
        return {'inline_keyboard': [[{'text': '⚙️ الإعدادات', 'callback_data': 's:op'}, {'text': '🌐 الموقع', 'url': SITE_URL}]]}
    v = admin_view(); ck = lambda on: '✅ ' if on else ''
    H = lambda t: [{'text': f'━━ {t} ━━', 'callback_data': 's:nop'}]
    kb = [[{'text': ('⛔ أوقف إرسال الإشارات' if v['channel_on'] else '▶️ شغّل إرسال الإشارات'), 'callback_data': 's:ch'}]]
    kb.append(H('💪 أقل قوة لرسالة Entry 1'))
    kb.append([{'text': ck(v['min_strength'] == k) + str(k), 'callback_data': f's:ms:{k}'} for k in range(0, 5)])
    kb.append([{'text': ck(v['min_strength'] == k) + str(k), 'callback_data': f's:ms:{k}'} for k in range(5, 9)])
    kb.append(H('⚖️ أقل عائد/مخاطرة'))
    kb.append([{'text': ck(v['minimum_rrr'] == r) + ('أي' if r == 'All Ratios' else r), 'callback_data': f's:rr:{r}'} for r in ('All Ratios', '1:1', '1.5:1')])
    kb.append([{'text': ck(v['minimum_rrr'] == r) + r, 'callback_data': f's:rr:{r}'} for r in ('2:1', '2.5:1', '3:1')])
    kb.append(H('🛑 أقل ستوب'))
    kb.append([{'text': ck(v['min_stop_loss'] == a) + f'{a:g}%', 'callback_data': f's:sn:{a:g}'} for a in (1, 1.5, 2, 2.5)])
    kb.append(H('🛑 أعلى ستوب'))
    kb.append([{'text': ck(v['max_stop_loss'] == b) + f'{b:g}%', 'callback_data': f's:sx:{b:g}'} for b in (4, 5, 6, 7)])
    kb.append(H('↩️ Target Rebound (إلغاء قبل الدخول)'))
    kb.append([{'text': ck(v['prospective_invalidation'] == m) + ('Off' if m == 'Off' else m.split('-')[0] + ' T'), 'callback_data': f's:iv:{i}'} for i, m in enumerate(INVALIDATION_MODES)])
    kb.append(H('⏱️ الفريمات'))
    kb.append([{'text': ('✅ ' if tf in v['timeframes'] else '⬜ ') + tf, 'callback_data': f's:tf:{tf}'} for tf in ALLOWED_TFS[:4]])
    kb.append([{'text': ('✅ ' if tf in v['timeframes'] else '⬜ ') + tf, 'callback_data': f's:tf:{tf}'} for tf in ALLOWED_TFS[4:]])
    kb.append(H('🧩 النماذج'))
    kb.append([{'text': ('✅ ' if n in v['patterns'] else '⬜ ') + n, 'callback_data': f's:pt:{n}'} for n in NAMES[:4]])
    kb.append([{'text': ('✅ ' if n in v['patterns'] else '⬜ ') + n, 'callback_data': f's:pt:{n}'} for n in NAMES[4:]])
    kb.append(H('🎯 Threshold (متى يظهر النموذج)'))
    kb.append([{'text': ck(v['prospective_threshold'] == t) + f'{t:g}', 'callback_data': f's:th:{t:g}'} for t in (0.618, 0.886, 1.0, 1.13)])
    kb.append(H('📈 تنبيهات وإعادة تشغيل'))
    kb.append([{'text': ('✅ ' if v['upgrade_alerts'] else '⬜ ') + 'تنبيهات تغيّر القوة', 'callback_data': 's:ua'}])
    kb.append([{'text': ck(v['catchup_hours'] == h) + f'فائتة {h:g} س', 'callback_data': f's:cu:{h:g}'} for h in (0, 1, 3, 6)])
    kb.append([{'text': '✅ حفظ الإعدادات', 'callback_data': 's:sv'}, {'text': '↩️ إلغاء ورجوع', 'callback_data': 's:cx'}])
    kb.append([{'text': '🌐 افتح الموقع', 'url': SITE_URL}])
    return {'inline_keyboard': kb}

def gh_save_settings(changes, who):
    """Write the changed keys into docs/settings.json on GitHub (needs GH_TOKEN). Returns True on success."""
    if not GH_TOKEN: return False
    import base64
    h = {'Authorization': f'Bearer {GH_TOKEN}', 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json'}
    for _ in range(3):
        try:
            cur = http_json(SETTINGS_API, headers=h, timeout=15)
            j = json.loads(base64.b64decode(cur['content']).decode())
            j.update(changes); j['updated'] = datetime.now(GMT3).strftime('%Y-%m-%dT%H:%M:%S+03:00')
            body = {'message': f'settings from Telegram ({who})', 'sha': cur['sha'],
                    'content': base64.b64encode((json.dumps(j, ensure_ascii=False, indent=2) + '\n').encode()).decode()}
            req = urllib.request.Request(SETTINGS_API, data=json.dumps(body).encode(), headers=dict(h, **{'User-Agent': 'harmonic-bot'}), method='PUT')
            urllib.request.urlopen(req, timeout=20).read()
            return True
        except Exception as e:
            log(f'settings.json save failed ({e})'); time.sleep(2)
    return False

def admin_apply(state, data, who):
    """data = callback payload. Returns (label, old, new) or None."""
    v = admin_view(); kind, _, arg = data[2:].partition(':')
    yn = lambda b: 'نعم' if b else 'لا'
    if kind == 'ch': ch = {'channel_on': not v['channel_on']}; lab = ('إرسال الإشارات', 'يعمل' if v['channel_on'] else 'متوقف', 'متوقف' if v['channel_on'] else 'يعمل')
    elif kind == 'ms': ch = {'min_strength': int(arg)}; lab = ('أقل قوة لـ Entry 1', f'{v["min_strength"]}/8', f'{arg}/8')
    elif kind == 'rr': ch = {'minimum_rrr': arg}; lab = ('أقل عائد/مخاطرة', v['minimum_rrr'], arg)
    elif kind == 'sl':
        a, b = (float(x) for x in arg.split('-')); ch = {'min_stop_loss': a, 'max_stop_loss': b}
        lab = ('الستوب', f'{v["min_stop_loss"]:g}-{v["max_stop_loss"]:g}%', f'{a:g}-{b:g}%')
    elif kind == 'sn':
        a = float(arg)
        if a >= v['max_stop_loss']: return None
        ch = {'min_stop_loss': a}; lab = ('أقل ستوب', f'{v["min_stop_loss"]:g}%', f'{a:g}%')
    elif kind == 'sx':
        b = float(arg)
        if b <= v['min_stop_loss']: return None
        ch = {'max_stop_loss': b}; lab = ('أعلى ستوب', f'{v["max_stop_loss"]:g}%', f'{b:g}%')
    elif kind == 'iv':
        m = INVALIDATION_MODES[int(arg)]; ch = {'prospective_invalidation': m}; lab = ('Target Rebound', v['prospective_invalidation'], m)
    elif kind == 'tf':
        tfs = [t for t in ALLOWED_TFS if (t in v['timeframes']) != (t == arg)]
        if not tfs: return None
        ch = {'timeframes': tfs}; lab = ('الفريمات', ' '.join(v['timeframes']), ' '.join(tfs))
    elif kind == 'pt':
        pats = [n for n in NAMES if (n in v['patterns']) != (n == arg)]
        if not pats: return None
        ch = {'patterns': pats}; lab = (f'نموذج {arg}', 'مفعّل' if arg in v['patterns'] else 'موقوف', 'موقوف' if arg in v['patterns'] else 'مفعّل')
    elif kind == 'th': ch = {'prospective_threshold': float(arg)}; lab = ('Threshold', f'{v["prospective_threshold"]:g}', arg)
    elif kind == 'an': ch = {'apex_near_pct': float(arg)}; lab = ('مسافة APEX', f'{v["apex_near_pct"]:g}%', f'{arg}%')
    elif kind == 'at': ch = {'apex_stop_target': int(arg)}; lab = ('توقف APEX', f'T{v["apex_stop_target"]}', f'T{arg}')
    elif kind == 'ua': ch = {'upgrade_alerts': not v['upgrade_alerts']}; lab = ('تنبيهات تغيّر القوة', yn(v['upgrade_alerts']), yn(not v['upgrade_alerts']))
    elif kind == 'cu': ch = {'catchup_hours': float(arg)}; lab = ('الإشارات الفائتة', f'{v["catchup_hours"]:g} س', f'{arg} س')
    else: return None
    if lab[1] == lab[2]: return None
    # Suhaib 29/12: nothing is applied yet — it waits in the draft until '✅ حفظ الإعدادات'
    base = admin_values()
    DRAFT.update(ch)
    for k in list(DRAFT):
        if DRAFT[k] == base.get(k) or (isinstance(DRAFT[k], list) and set(DRAFT[k]) == set(base.get(k) or [])): DRAFT.pop(k)
    first_old = DRAFT_LAB.get(lab[0], (lab[1], None))[0]
    if first_old == lab[2]: DRAFT_LAB.pop(lab[0], None)
    else: DRAFT_LAB[lab[0]] = (first_old, lab[2])
    return lab

def admin_save(state, who):
    """'✅ حفظ الإعدادات': apply every draft change at once, then search the missed-signal window again."""
    ch, labs = dict(DRAFT), dict(DRAFT_LAB)
    DRAFT.clear(); DRAFT_LAB.clear()
    if not ch: return []
    apply_changes(state, ch, who)
    if CATCHUP_HOURS_ON_START > 0: RESCAN_REQ[0] = CATCHUP_HOURS_ON_START
    return [f'{k}: كان {a} ← صار {b}' for k, (a, b) in labs.items()]

RRR_LIST = ('All Ratios', '1:1', '1.5:1', '2:1', '2.5:1', '3:1')
TH_LIST = (0.382, 0.5, 0.618, 0.886, 1.0, 1.13)
def site_payload(p):
    """Settings sent from the website through a t.me/<bot>?start=set... link. Returns (changes, [lines]) or (None, error)."""
    d = {k: int(n) for k, n in re.findall(r'([a-z])(\d+)', p[3:])}       # only the fields the person changed on the website
    if not d: return None, 'رابط ناقص'
    v0 = admin_values()
    conv = {'c': ('channel_on', lambda x: bool(x)), 'm': ('min_strength', lambda x: min(8, x)), 'r': ('minimum_rrr', lambda x: RRR_LIST[min(5, x)]),
            'l': ('min_stop_loss', lambda x: x / 10), 'h': ('max_stop_loss', lambda x: x / 10),
            't': ('timeframes', lambda x: [t for i, t in enumerate(ALLOWED_TFS) if x >> i & 1]), 'p': ('patterns', lambda x: [n for i, n in enumerate(NAMES) if x >> i & 1]),
            'd': ('prospective_threshold', lambda x: TH_LIST[min(5, x)]), 'u': ('upgrade_alerts', lambda x: bool(x)), 'k': ('catchup_hours', lambda x: float(min(48, x))),
            'a': ('apex_near_pct', lambda x: max(0.05, min(10, x / 100))), 'x': ('apex_stop_target', lambda x: max(1, min(7, x))),
            'i': ('prospective_invalidation', lambda x: INVALIDATION_MODES[min(len(INVALIDATION_MODES) - 1, x)])}
    ch = {conv[k][0]: conv[k][1](n) for k, n in d.items() if k in conv}
    lo, hi = ch.get('min_stop_loss', v0['min_stop_loss']), ch.get('max_stop_loss', v0['max_stop_loss'])
    if ch.get('timeframes') == [] or ch.get('patterns') == [] or lo >= hi or hi > 50:
        return None, 'قيم غير صالحة'
    v = admin_values(); yn = lambda b: 'نعم' if b else 'لا'
    L = {'channel_on': ('إرسال الإشارات', lambda x: 'يعمل' if x else 'متوقف'), 'min_strength': ('أقل قوة لـ Entry 1', lambda x: f'{x}/8'),
         'prospective_invalidation': ('Target Rebound', str),
         'minimum_rrr': ('أقل عائد/مخاطرة', str), 'min_stop_loss': ('أقل ستوب', lambda x: f'{x:g}%'), 'max_stop_loss': ('أعلى ستوب', lambda x: f'{x:g}%'),
         'timeframes': ('الفريمات', ' '.join), 'prospective_threshold': ('Threshold', lambda x: f'{x:g}'), 'upgrade_alerts': ('تنبيهات تغيّر القوة', yn),
         'catchup_hours': ('الإشارات الفائتة', lambda x: f'{x:g} س'), 'apex_near_pct': ('مسافة APEX', lambda x: f'{x:g}%'), 'apex_stop_target': ('توقف APEX', lambda x: f'T{x}')}
    out, lines = {}, []
    for k, nv in ch.items():
        ov = v[k]
        if k == 'patterns':
            if set(nv) != set(ov):
                out[k] = nv
                lines += [f'نموذج {n}: كان مفعّل ← صار موقوف' for n in NAMES if n in ov and n not in nv] + [f'نموذج {n}: كان موقوف ← صار مفعّل' for n in NAMES if n not in ov and n in nv]
        elif (set(nv) != set(ov)) if k == 'timeframes' else (nv != ov):
            out[k] = nv; lab, fm = L[k]; lines.append(f'{lab}: كان {fm(ov)} ← صار {fm(nv)}')
    return out, lines

def settings_notice(state, who, src, lines):
    """Message in the channel after every settings change: who, from where, and each item before → after."""
    txt = (f'⚙️ تم تعديل الإعدادات\n👤 بواسطة: {who}\n📍 من: {src}\n\n'
           + '\n'.join(f'• {l}' for l in lines) + f'\n\n{time_line(int(time.time() * 1000))}')
    try: tg_api('sendMessage', {'chat_id': state.get('admin_chat') or CHAT_ID, 'text': txt})
    except Exception as e: log(f'settings notice: {e}')
    return txt

def apply_changes(state, ch, who):
    with LOCK:
        OVERRIDES.update(ch); state['overrides'] = dict(OVERRIDES)
    save_state(state)
    refresh_remote_settings(force=True)
    if gh_save_settings(ch, who):
        with LOCK:
            for k in ch: OVERRIDES.pop(k, None)
            state['overrides'] = dict(OVERRIDES)
        save_state(state)

_chan_admins = {'at': 0, 'ids': set()}
def channel_admin_ids():
    """User ids of the channel's admins (only they may press the settings buttons). Cached 10 minutes."""
    if time.time() - _chan_admins['at'] > 600:
        try:
            r = tg_api('getChatAdministrators', {'chat_id': CHAT_ID})
            _chan_admins['ids'] = {a['user']['id'] for a in r.get('result', []) if not a['user'].get('is_bot')}; _chan_admins['at'] = time.time()
        except Exception as e: log(f'channel admins: {e}')
    return _chan_admins['ids']

PANEL_V = 3
def post_panel(state, chat_id):
    r = tg_api('sendMessage', {'chat_id': chat_id, 'text': admin_text(), 'reply_markup': admin_kb(), 'disable_notification': True})
    mid = r['result']['message_id']
    try: tg_api('pinChatMessage', {'chat_id': chat_id, 'message_id': mid, 'disable_notification': True})
    except Exception as e: log(f'pin failed: {e}')
    state['panel_msg'] = mid; state['panel_v'] = PANEL_V; state['panel_chat'] = chat_id; save_state(state)
    log(f'Settings panel posted in {chat_id} (message {mid})')

PRIV_KB = {'keyboard': [[{'text': '⚙️ الإعدادات'}, {'text': '🌐 الموقع', 'web_app': {'url': SITE_URL}}]], 'resize_keyboard': True, 'is_persistent': True}
def private_panel(chat_id, uid):
    if uid not in channel_admin_ids():
        tg_api('sendMessage', {'chat_id': chat_id, 'text': '⛔ الإعدادات للمشرفين فقط.', 'reply_markup': PRIV_KB}); return
    tg_api('sendMessage', {'chat_id': chat_id, 'text': admin_text(True), 'reply_markup': admin_kb(True)})

def admin_loop(state):
    global TRADE_CHAT_ID
    off = state.get('upd_offset', 0)
    try:      # "Open" button bottom-left in the bot's private chat + command menu
        tg_api('setChatMenuButton', {'menu_button': {'type': 'web_app', 'text': 'الموقع', 'web_app': {'url': SITE_URL}}})
        tg_api('setMyCommands', {'commands': [{'command': 'settings', 'description': '⚙️ إعدادات القناة'}, {'command': 'start', 'description': 'البداية'}],
                                 'scope': {'type': 'all_private_chats'}})
    except Exception as e: log(f'menu button: {e}')
    try:
        chan = tg_api('getChat', {'chat_id': CHAT_ID})['result']['id']
        state['admin_chat'] = chan
        PANEL['hist'] = list(state.get('panel_hist') or [])
        ok = False
        if state.get('panel_chat') == chan and state.get('panel_msg'):
            try: tg_api('editMessageText', {'chat_id': chan, 'message_id': state['panel_msg'], 'text': admin_text(), 'reply_markup': admin_kb()}); ok = True
            except Exception as e:
                body = ''
                try: body = e.read().decode()
                except Exception: pass
                ok = 'not modified' in body or '400' not in str(e)
        if not ok: post_panel(state, chan)
        state['panel_v'] = PANEL_V
    except Exception as e:
        log(f'settings panel: {e}')
    while True:
        if not is_current(): return
        # Suhaib 29/12: no auto-hide — the panel stays open until '✅ حفظ الإعدادات' or '↩️ إلغاء ورجوع'
        try:
            ups = http_json(f'https://api.telegram.org/bot{BOT_TOKEN}/getUpdates?timeout=25&offset={off}&allowed_updates='
                            + urllib.parse.quote(json.dumps(['message', 'channel_post', 'callback_query'])), timeout=40).get('result', [])
        except Exception as e:
            log(f'admin updates: {e}'); time.sleep(5); continue
        for u in ups:
            off = u['update_id'] + 1; state['upd_offset'] = off
            try:
                m = u.get('message') or u.get('channel_post')
                if m:
                    chat, txt = m['chat'], (m.get('text') or '').strip()
                    if chat['type'] == 'private' and not TRADE_CHAT_ID:
                        TRADE_CHAT_ID = str(chat['id']); log(f'Owner private chat: {TRADE_CHAT_ID}')
                    cmd = txt.split('@')[0].split()[0].lower() if txt.startswith('/') else ''
                    if cmd in ('/settings', '/panel') and chat['id'] == state.get('admin_chat'):
                        try: tg_api('deleteMessage', {'chat_id': chat['id'], 'message_id': m['message_id']})
                        except Exception: pass
                        post_panel(state, chat['id'])
                    elif chat['type'] == 'private' and (cmd in ('/settings', '/panel') or txt == '⚙️ الإعدادات'):
                        private_panel(chat['id'], (m.get('from') or {}).get('id'))
                    elif cmd == '/start' and chat['type'] == 'private' and len(txt.split()) > 1 and txt.split()[1].startswith('set'):
                        frm = m.get('from') or {}
                        who = (frm.get('first_name', '') + ' ' + frm.get('last_name', '')).strip() or frm.get('username', '?')
                        ch, lines = site_payload(txt.split()[1])
                        if ch is None:
                            tg_api('sendMessage', {'chat_id': chat['id'], 'text': f'❌ لم يتم الحفظ: {lines}', 'reply_markup': PRIV_KB})
                        elif not ch:
                            tg_api('sendMessage', {'chat_id': chat['id'], 'text': 'ℹ️ لا يوجد أي تغيير — الإعدادات كما هي.', 'reply_markup': PRIV_KB})
                        else:
                            apply_changes(state, ch, who)
                            stamp = f'({t3(int(time.time() * 1000)):%m-%d %H:%M})'
                            PANEL['hist'] = (PANEL['hist'] + [f'{who} (الموقع): {l} {stamp}' for l in lines])[-10:]; state['panel_hist'] = PANEL['hist']
                            tg_api('sendMessage', {'chat_id': chat['id'], 'text': '✅ تم الحفظ وتطبيقه على القناة فوراً.\n\n' + '\n'.join('• ' + l for l in lines), 'reply_markup': PRIV_KB})
                            note = settings_notice(state, who, 'صفحة الإعدادات بالموقع', lines)
                            try:
                                if state.get('panel_msg'):
                                    tg_api('editMessageText', {'chat_id': state['panel_chat'], 'message_id': state['panel_msg'], 'text': admin_text(), 'reply_markup': admin_kb()})
                            except Exception as e: log(f'site settings notice: {e}')
                            if str(chat['id']) != str(TRADE_CHAT_ID): tg_private(note)
                            log(f'SITE SETTINGS {who}: ' + ' | '.join(lines))
                    elif cmd == '/start' and chat['type'] == 'private':
                        tg_api('sendMessage', {'chat_id': chat['id'], 'reply_markup': PRIV_KB,
                                               'text': '👋 أهلاً — هذا بوت قناة إشارات الهارمونيك.\n⚙️ الإعدادات: الزر تحت (للمشرفين)\n🌐 الموقع: زر Open أو الزر تحت'})
                q = u.get('callback_query')
                if q:
                    msg = q.get('message') or {}; chat_id = msg.get('chat', {}).get('id'); frm = q.get('from', {})
                    data = str(q.get('data', ''))
                    priv = msg.get('chat', {}).get('type') == 'private'
                    if (chat_id != state.get('admin_chat') and not priv) or not data.startswith('s:'):
                        tg_api('answerCallbackQuery', {'callback_query_id': q['id'], 'text': 'غير مسموح'}); continue
                    if frm.get('id') not in channel_admin_ids():
                        tg_api('answerCallbackQuery', {'callback_query_id': q['id'], 'text': '⛔ للمشرفين فقط', 'show_alert': True}); continue
                    if data == 's:nop':
                        tg_api('answerCallbackQuery', {'callback_query_id': q['id']}); continue
                    who = (frm.get('first_name', '') + ' ' + frm.get('last_name', '')).strip() or frm.get('username', '?')
                    if data == 's:cx':                                  # discard the unsaved changes and go back
                        had = bool(DRAFT_LAB); DRAFT.clear(); DRAFT_LAB.clear()
                        tg_api('answerCallbackQuery', {'callback_query_id': q['id'], 'text': '↩️ تم إلغاء التغييرات' if had else ''})
                        try:
                            if priv: tg_api('deleteMessage', {'chat_id': chat_id, 'message_id': msg['message_id']})
                            else:
                                PANEL['open'] = False
                                tg_api('editMessageText', {'chat_id': chat_id, 'message_id': msg['message_id'], 'text': admin_text(False), 'reply_markup': admin_kb(False)})
                            if priv and state.get('panel_msg'):
                                tg_api('editMessageText', {'chat_id': state['panel_chat'], 'message_id': state['panel_msg'], 'text': admin_text(), 'reply_markup': admin_kb()})
                        except Exception: pass
                        continue
                    if data == 's:sv':
                        lines = admin_save(state, who)
                        tg_api('answerCallbackQuery', {'callback_query_id': q['id'], 'text': '✅ تم اعتماد الإعدادات الجديدة' if lines else 'لا يوجد تغيير'})
                        if not priv: PANEL['open'] = False
                        done = ('✅ تم اعتماد الإعدادات الجديدة\n\n' + '\n'.join('• ' + l for l in lines)) if lines else 'ℹ️ لا يوجد أي تغيير — الإعدادات كما هي.'
                        try:
                            if priv: tg_api('editMessageText', {'chat_id': chat_id, 'message_id': msg['message_id'], 'text': done})
                            else: tg_api('editMessageText', {'chat_id': chat_id, 'message_id': msg['message_id'], 'text': done + '\n\n' + admin_text(False), 'reply_markup': admin_kb(False)})
                            if priv and state.get('panel_msg'):
                                tg_api('editMessageText', {'chat_id': state['panel_chat'], 'message_id': state['panel_msg'], 'text': admin_text(), 'reply_markup': admin_kb()})
                        except Exception: pass
                        if lines:
                            stamp = f'({t3(int(time.time() * 1000)):%m-%d %H:%M})'
                            PANEL['hist'] = (PANEL['hist'] + [f'{who}: {l} {stamp}' for l in lines])[-10:]; state['panel_hist'] = PANEL['hist']
                            note = settings_notice(state, who, 'بوت الإعدادات (الخاص)' if priv else 'لوحة الإعدادات بالقناة', lines)
                            if not priv: tg_private(note)
                            log(f'ADMIN SAVE {who}: ' + ' | '.join(lines))
                        continue
                    if priv and data == 's:cl':
                        tg_api('answerCallbackQuery', {'callback_query_id': q['id']})
                        try: tg_api('deleteMessage', {'chat_id': chat_id, 'message_id': msg['message_id']})
                        except Exception: pass
                        continue
                    if not priv: PANEL['at'] = time.time()
                    if data in ('s:op', 's:cl'):
                        lab = None
                        if not priv: PANEL['open'] = data == 's:op'
                    else: lab = None if data == 's:rf' else admin_apply(state, data, who)
                    tg_api('answerCallbackQuery', {'callback_query_id': q['id'], 'text': (f'📝 {lab[0]}: {lab[2]} — اضغط ✅ حفظ الإعدادات' if lab else '')})
                    try: tg_api('editMessageText', {'chat_id': chat_id, 'message_id': msg['message_id'], 'text': admin_text(True if priv else None), 'reply_markup': admin_kb(True if priv else None)})
                    except Exception: pass
                    if lab: log(f'ADMIN draft {who}: {lab[0]} {lab[1]} -> {lab[2]}')
            except Exception as e:
                log(f'admin update error: {e!r}')
        if ups: save_state(state)

def ensure_admin(state):
    global _admin
    if _admin is None or not _admin.is_alive():
        _admin = threading.Thread(target=admin_loop, args=(state,), daemon=True, name='admin-group')
        _admin.start()

# ---------------- Main (self-healing) ----------------
_monitor = None
def ensure_monitor(state):
    """(Re)start the APEX monitor thread if it is not running."""
    global _monitor
    if _monitor is None or not _monitor.is_alive():
        _monitor = threading.Thread(target=monitor_loop, args=(state,), daemon=True, name='apex-monitor')
        _monitor.start()
        log('APEX monitor running')

def run_bot(first=True):
    global SITE_OK, TRADING_READY
    for tf in TIMEFRAMES:
        if tf not in TF_MS: raise ValueError(f'Unsupported timeframe {tf}')
    log(f'Data folder: {setup_paths()}')
    me = http_json(f'https://api.telegram.org/bot{BOT_TOKEN}/getMe')
    log(f'Telegram bot: @{me["result"]["username"]}')
    try:
        urllib.request.urlopen(urllib.request.Request(SITE_URL, headers={'User-Agent': 'harmonic-bot'}), timeout=15)
        SITE_OK = True
    except Exception as e:
        log(f'Signal page not reachable yet ({e}) — buttons will link to the apps directly.')
    refresh_remote_settings(force=True)
    ticks = symbols_and_ticks()
    log(f'Coins: {len(ticks)} | TF: {TIMEFRAMES} | strength>={MIN_STRENGTH} | SL {MIN_STOP_LOSS}-{MAX_STOP_LOSS}% | RRR {MINIMUM_RRR} | site: {SITE_OK}')
    global STATE_REF
    state = load_state(); STATE_REF = state
    claim_instance()
    # check the bot can post to the channel (admin) before anything else
    try:
        cm = http_json(f'https://api.telegram.org/bot{BOT_TOKEN}/getChatMember?chat_id={urllib.parse.quote(str(CHAT_ID))}&user_id={me["result"]["id"]}')
        if cm.get('result', {}).get('status') not in ('administrator', 'creator'): raise RuntimeError('not admin')
    except Exception as e:
        raise RuntimeError(f'The bot cannot post to the channel ({e}): make sure it is an ADMIN of the channel and CHAT_ID is right.')
    if first and SEND_TEST_MESSAGE_ON_START:
        tg_private(f'✅ بوت الهارمونيك V55 يعمل الآن\nالفريمات: {", ".join(TIMEFRAMES)} | عدد العملات: {len(ticks)}\n'
                   f'النماذج الاستباقية بأي قوة | Entry 1 للقوة {MIN_STRENGTH}+ ثم بدون متابعة | الستوب {MIN_STOP_LOSS:g}%–{MAX_STOP_LOSS:g}% | RRR {MINIMUM_RRR} | {PROSPECTIVE_INVALIDATION} | Threshold {PROSPECTIVE_THRESHOLD:g}')
    TRADING_READY = trading_startup_check()
    COMPASS_SYMS[:] = list(ticks)
    ensure_trader(state)
    ensure_monitor(state)
    ensure_compass(state)
    OVERRIDES.update(state.get('overrides') or {})
    if OVERRIDES: refresh_remote_settings(force=True)
    ensure_admin(state)
    log(f'Start-up scan: also sending still-valid signals from the last {CATCHUP_HOURS_ON_START} hours (missed while down)')
    now_ms = int(time.time() * 1000)
    last_done = {tf: ((now_ms - 4000) // TF_MS[tf]) * TF_MS[tf] for tf in TIMEFRAMES}   # before the (long) start-up scan
    down_h = (time.time() - state['alive']) / 3600 if state.get('alive') else CATCHUP_HOURS_ON_START
    ch = min(CATCHUP_HOURS_ON_START, max(0.0, down_h + 5 / 60))   # only the time the bot was really off
    log(f'Bot was off for {down_h * 60:.0f} min -> catch-up window {ch * 60:.0f} min')
    if CHANNEL_ON:   # Mohammad: say it in the channel, so a burst of missed signals right after is understood
        tg_send('🟢 البوت يعمل الآن — Signal Bot is Online\n'
                + (f'⏪ Signals missed during the last {round(ch * 60)} minutes are being sent now (marked "Missed Signal").\n' if ch > 0 else '')
                + time_line(int(time.time() * 1000)),
                [[{'text': '🌐 ادخل الموقع', 'url': SITE_URL, 'style': 'primary'}]], silent=True, dedupe=False)
    run_cycle(TIMEFRAMES, ticks, state, catchup_hours=ch)
    last_info = time.time()
    while True:
        if not is_current(): return
        now_ms = int(time.time() * 1000)
        tfs = [tf for tf in TIMEFRAMES if tf in TF_MS]
        bound = {tf: ((now_ms - 4000) // TF_MS[tf]) * TF_MS[tf] for tf in tfs}
        due = [tf for tf in tfs if bound[tf] > last_done.get(tf, bound[tf] - TF_MS[tf] - 1)]
        if not due:                                            # sleep in short steps and keep the monitor alive
            step = min(TF_MS[tf] for tf in tfs)
            wake = (now_ms // step + 1) * step + 4000
            while time.time() * 1000 < wake:
                ensure_monitor(state); ensure_trader(state); ensure_admin(state); ensure_compass(state)
                if RESCAN_REQ[0] > 0:                          # settings saved: search the missed-signal window again
                    h = RESCAN_REQ[0]; RESCAN_REQ[0] = 0
                    log(f'Settings saved: searching missed signals of the last {h:g} h')
                    try: run_cycle(TIMEFRAMES, ticks, state, catchup_hours=h)
                    except Exception as e: log(f'rescan error: {e!r}')
                time.sleep(max(1, min(30, (wake - time.time() * 1000) / 1000)))
            continue
        if time.time() - last_info > 12 * 3600:
            try: ticks = symbols_and_ticks(); last_info = time.time(); COMPASS_SYMS[:] = list(ticks)
            except Exception as e: log(f'exchangeInfo refresh failed: {e}')
        bars = {tf: max(1, min(12, int((bound[tf] - last_done[tf]) // TF_MS[tf]))) if tf in last_done else 1 for tf in due}
        try: run_cycle(due, ticks, state, bars=bars)
        except Exception as e: log(f'cycle error (continuing): {e!r}')
        for tf in due: last_done[tf] = bound[tf]

def main():
    """Supervisor: if anything fails (internet, Binance, Telegram, a bug), wait and start again by itself."""
    attempt = 0
    while True:
        try:
            run_bot(first=(attempt == 0))
            if STALE: break
        except KeyboardInterrupt:
            log('Stopped by user.'); break
        except Exception as e:
            attempt += 1
            wait = min(300, 15 * attempt)
            log(f'BOT ERROR: {e!r} — restarting by itself in {wait}s (restart #{attempt})')
            traceback.print_exc()
            time.sleep(wait)
            if attempt > 3 and attempt % 4 == 0: attempt = 1   # keep retrying forever, without growing the wait


if __name__ == '__main__':
    main()
