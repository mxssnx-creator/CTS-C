"""Aggregate exact End/Live projections, retaining empty periods and TP identities."""
import csv
import json
import math
from collections import defaultdict
from itertools import product
from pathlib import Path
import argparse

FLOORS = (1, 1.1, 1.2, 1.4, 1.6, 2)
COUNTS = (5, 10, 12, 15, 20, 30)
SHORTS = (-8, -4, 0, 4, 8)


def ratio(gain, loss):
    return gain / loss if loss else math.inf if gain else None


def summarize(directory, steps):
    rows = defaultdict(lambda: [0.] * 8)
    markets = defaultdict(set)
    cohort = None
    symbols = set()
    for path in sorted(Path(directory).glob('*.json')):
        data = json.loads(path.read_text())
        signature = tuple(data.get(key) for key in ('end', 'split', 'minimum', 'liveMinimum', 'liveFloor', 'profile'))
        if cohort is not None and cohort != signature or data['symbol'] in symbols:
            raise ValueError(f'Incompatible or duplicate replay {path}')
        cohort = signature
        symbols.add(data['symbol'])
        for key, values in data['rows'].items():
            tp, f, long, short, live, fold = key.split('|')
            params = float(f), int(long), int(short), int(live), int(fold)
            if int(tp) not in steps or params[0] not in FLOORS or params[1] not in COUNTS or params[2] not in SHORTS or params[3] not in COUNTS or params[4] not in (0, 1):
                raise ValueError(key)
            if len(values) != 8 or not all(math.isfinite(x) and x >= 0 for x in values):
                raise ValueError(f'Invalid row {key}')
            for group in (int(tp), 0):
                k = (group, *params)
                for i, value in enumerate(values):
                    rows[k][i] += value
                if values[3]:
                    markets[k].add(data['symbol'])
    if not symbols:
        raise ValueError('No market results')
    for tp, f, long, short, live in product([0, *sorted(steps)], FLOORS, COUNTS, SHORTS, COUNTS):
        keys = [(tp, f, long, short, live, half) for half in (0, 1)]
        a, b = [rows[k] for k in keys]
        total = [x + y for x, y in zip(a, b)]
        # Keep the raw sums so PF can be recalculated without rounding.
        yield [tp, f, long, short, live, len(symbols),
               *[v for k, row in zip(keys, (a, b)) for v in (int(row[0]), int(row[3]), ratio(row[4], row[5]), len(markets[k]), row[4], row[5], ratio(row[6], row[7]))],
               int(total[3]), ratio(total[4], total[5]), total[4]-total[5]]


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('directory')
    args.add_argument('preset', type=Path)
    opt = args.parse_args()
    preset = json.loads(opt.preset.read_text())
    steps = set(t for row in preset['strategyRangeTpSteps'].values() for t in row)
    import sys
    writer = csv.writer(sys.stdout)
    writer.writerow('tp floor long short live markets A_admitted A_n A_pf A_markets A_gain A_loss A_return_pf B_admitted B_n B_pf B_markets B_gain B_loss B_return_pf total_n total_pf net'.split())
    writer.writerows(summarize(opt.directory, steps))
