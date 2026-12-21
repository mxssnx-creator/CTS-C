"""Project signed windows on CTS_STAGE_TAPES=1 thin-engine JSON files.

Usage: python scripts/stage-tape-screen.py SCREEN DIRECTORY CANDLES > scores.csv
SCREEN is the compiled window-screen.cpp. Freeze parent entries, prices and
position sizes, vary one stage at a time, and confirm candidates in the engine.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import csv
import json
from pathlib import Path
import re
import subprocess
import sys
from collections import defaultdict

def distance_floor(data, config, stage):
    """Match the v5 fixed-step policy used for the projection, before Auto PF."""
    plan = data['plan'] if isinstance(data['plan'], dict) else {}
    if data.get('control') == 'fixed-1.10':
        return 1.10
    match = re.search(r'_([^_]+)_tp(\d+)_sl', config)
    if not match:
        raise ValueError(f'Expected a fixed-step geometry: {config}')
    strategy_range, step = match.groups()
    factor = plan.get('tpStepPfMultipliers', {}).get(step, plan.get('tpStepMinPfMultiplier', 2))
    growth = plan.get('stageMinPfGrowthFactor', 1) / 10
    floor = max(1 + int(step) * factor / 100, plan.get('rangeMinPF', {}).get(strategy_range, 1),
                plan.get('baseProfitFactor', 1))
    depth = ('base', 'main', 'real', 'exec').index(stage)
    for key in ('mainProfitFactor', 'realProfitFactor', 'execMinPF')[:depth]:
        floor = max(floor + (floor - 1) * growth, plan.get(key, 1))
    return floor


def project(binary, directory, finish, by_step=False, extended=False, include_next=False, all_modes=False, jobs=1):
    if not 1 <= jobs <= 16:
        raise ValueError("Expected 1–16 workers")
    groups = defaultdict(io.StringIO)
    floors = defaultdict(set)
    seen = set()
    cohort = None
    minimum = None
    for path in sorted(Path(directory).glob('*.json')):
        data = json.loads(path.read_text())
        coord = data['coord']
        width = data.get('minStageSamples') or 1
        if minimum is not None and minimum != width:
            raise ValueError('Different minimum sample requirements')
        minimum = width
        if int(finish) != data.get('candleCount', int(finish)):
            raise ValueError(f'Invalid candle count {path}')
        identity = (coord, data['symbol'])
        current = tuple(data[k] for k in ('warmup', 'split', 'endWindow', 'plan', 'lookbacks', 'autoPf')) + (data.get('firstClose'), data.get('control'))
        if identity in seen or cohort is not None and current != cohort:
            raise ValueError(f'Duplicate or incompatible replay {path}')
        seen.add(identity)
        cohort = current
        for stage in ('base', 'main', 'real', 'exec'):
            if by_step:
                for config in data['geometries']:
                    step = int(re.search(r'_tp(\d+)', config)[1])
                    groups[coord,stage,step]
                    floors[coord,stage,step].add(distance_floor(data, config, stage))
            else:
                groups[coord,stage]
        for lane, trades in data['tapes'].items():
            stage, config, side = json.loads(lane)
            step = int(re.search(r'_tp(\d+)', config)[1])
            # Static progressive floor only. Exact Auto PF requires a fresh replay.
            floor = distance_floor(data, config, stage)
            floors[coord,stage,step].add(floor)
            lines = groups[coord,stage,step] if by_step else groups[coord,stage]
            lines.write(f'{len(trades)} {floor}\n')
            lines.writelines(' '.join(map(str,row))+'\n' for row in trades)
    if not seen:
        raise ValueError('No stage tapes')
    out = csv.writer(sys.stdout)
    out.writerow(['coord','stage'] + (['tpStep','minPF'] if by_step else []) + ['long','short','last','pause'] + (['next'] if include_next or all_modes else []) + 'fold lanes own skips post gain loss cashGain cashLoss'.split())
    def run(key):
        lines = groups[key]
        coord,stage = key[:2]
        prefix = list(key)
        if by_step:
            distinct = floors[key]
            prefix.append(round(next(iter(distinct)), 10) if len(distinct) == 1 else 'mixed')
        header = f'{cohort[0]} {cohort[1]} {finish}'
        result = subprocess.run([binary,'--tapes',str(minimum),stage] + (['--all'] if all_modes else ['--next'] if include_next else ['--extended'] if extended else []), input=header+'\n'+lines.getvalue(),
                                text=True,capture_output=True,check=True)
        lines.close()
        return prefix, result.stdout

    # Only the main thread writes rows. Preserve deterministic order across jobs.
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for prefix, rows in pool.map(run, sorted(groups)):
            for row in csv.reader(rows.splitlines()):
                out.writerow([*prefix,*row])

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary')
    parser.add_argument('directory')
    parser.add_argument('finish', type=int)
    parser.add_argument('--by-step',action='store_true',help='Keep separate TP-step results and progressive floors')
    parser.add_argument("--jobs",type=int,default=1)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--all',dest='all_modes',action='store_true',help='Direct, signed Last 1–5, Pause and Next on the same input')
    modes.add_argument('--next',dest='include_next',action='store_true',help='Test signed Last 1–5 with Next 1–5 instead of Pause')
    modes.add_argument('--extended',action='store_true',help='Include Base Long 60, child Long 30/40, Short -12 and Last -4/-5')
    project(**vars(parser.parse_args()))
