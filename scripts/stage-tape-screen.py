"""Project signed windows on CTS_STAGE_TAPES=1 thin-engine JSON files.

Usage: python scripts/stage-tape-screen.py SCREEN DIRECTORY CANDLES > scores.csv
SCREEN is the compiled window-screen.cpp. Freeze parent entries, prices and
position sizes, vary one stage at a time, and confirm candidates in the engine.
"""
import argparse
import csv
import json
from pathlib import Path
import re
import subprocess
import sys
from collections import defaultdict

def project(binary, directory, finish, by_step=False):
    groups = defaultdict(list)
    seen = set()
    cohort = None
    for path in sorted(Path(directory).glob('*.json')):
        data = json.loads(path.read_text())
        coord = data['coord']
        if int(finish) != data.get('candleCount', int(finish)):
            raise ValueError(f'Invalid candle count {path}')
        identity = (coord, data['symbol'])
        current = tuple(data[k] for k in ('warmup', 'split', 'endWindow', 'plan', 'lookbacks', 'autoPf')) + (data.get('firstClose'),)
        if identity in seen or cohort is not None and current != cohort:
            raise ValueError(f'Duplicate or incompatible replay {path}')
        seen.add(identity)
        cohort = current
        for stage in ('main', 'real', 'exec'):
            if by_step:
                for config in data['geometries']:
                    step = int(re.search(r'_tp(\d+)', config)[1])
                    groups[coord,stage,step]
            else:
                groups[coord,stage]
        for lane, trades in data['tapes'].items():
            stage, config, side = json.loads(lane)
            depth = ('base','main','real','exec').index(stage)
            step = int(re.search(r'_tp(\d+)', config)[1])
            # Static progressive floor only. Exact Auto PF requires a fresh replay.
            floor = 1 + step * .02 * 1.1**depth
            lines = groups[coord,stage,step] if by_step else groups[coord,stage]
            lines.append(f'{len(trades)} {floor}')
            lines.extend(' '.join(map(str,row)) for row in trades)
    if not seen:
        raise ValueError('No stage tapes')
    out = csv.writer(sys.stdout)
    out.writerow(['coord','stage'] + (['tpStep','minPF'] if by_step else []) + 'long short last pause fold lanes own skips post gain loss cashGain cashLoss'.split())
    for key,lines in sorted(groups.items()):
        coord,stage = key[:2]
        prefix = list(key)
        if by_step:
            depth = ('base','main','real','exec').index(stage)
            prefix.append(round(1 + key[2] * .02 * 1.1**depth, 10))
        header = f'{cohort[0]} {cohort[1]} {finish}'
        result = subprocess.run([binary,'--tapes'], input='\n'.join([header,*lines])+'\n',
                                text=True,capture_output=True,check=True)
        for row in csv.reader(result.stdout.splitlines()):
            out.writerow([*prefix,*row])

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary')
    parser.add_argument('directory')
    parser.add_argument('finish', type=int)
    parser.add_argument('--by-step',action='store_true',help='Keep separate TP-step results and progressive floors')
    project(**vars(parser.parse_args()))
