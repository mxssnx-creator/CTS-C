"""Generate an offline replay plan from one --by-step projection.

Use only the first fold. A selected window never enables a new indication or
approves a trade. Re-run stage-audit.mjs with the resulting plan to evaluate
fresh entries, Auto PF, costs, partials and continuation.
"""
import argparse
import csv
import json
import math
from pathlib import Path


def select(rows, minimum=30, by_mode=False):
    if minimum < 1:
        raise ValueError('Expected positive sample count')
    candidates = {}
    seen = set()
    coord = None
    for row in rows:
        if row['fold'] != '0':
            continue
        if coord is not None and coord != row['coord']:
            raise ValueError('Project one coordination at a time')
        coord = row['coord']
        stage = row['stage']
        step, long, short, last, pause, count = (int(row[k]) for k in ('tpStep', 'long', 'short', 'last', 'pause', 'post'))
        n = int(row.get('next', 0))
        if n and (pause or not 1 <= n <= 5 or not 1 <= abs(last) <= 5):
            raise ValueError('Next 1–5 requires signed Last 1–5 and no Pause')
        key = (stage, step, long, short, last, pause, n)
        if key in seen:
            raise ValueError('Duplicate projected window')
        seen.add(key)
        if not (long or short or last) or count < minimum:
            continue
        gain, loss, floor = (float(row[k]) for k in ('gain', 'loss', 'minPF'))
        if not all(map(math.isfinite, (gain, loss, floor))) or floor < 1 or loss <= 0 or gain < floor * loss:
            continue
        # Sized returns can disagree with the unit-return screen. Both must
        # qualify for review, without using any information from fold one.
        if 'cashGain' in row or 'cashLoss' in row:
            cg, cl = float(row['cashGain']), float(row['cashLoss'])
            if not math.isfinite(cg) or not math.isfinite(cl) or cl <= 0 or cg < floor * cl:
                continue
        else:
            cg, cl = gain, loss
        # Prefer an edge supported by more closes. This is a ranking score,
        # not a confidence interval. Lane returns can be correlated.
        score = min((gain - floor * loss) / (gain + loss),
                    (cg - floor * cl) / (cg + cl)) * math.sqrt(count)
        mode = "next" if n else "pause" if pause else "plain"
        group = (stage, step, mode if by_mode else "any")
        rank = (score, count, -pause, -n, -long, -short, -last)
        if group not in candidates or rank > candidates[group][0]:
            candidates[group] = (rank, key)
    return [candidates[k][1] for k in sorted(candidates)]


def replay_plan(preset, selected):
    result = dict(preset)
    book = {stage: {'selected': [dict(long=0, short=0, last=0)]}
            for stage in ('base', 'main', 'real', 'exec')}
    for stage, step, long, short, last, pause, n in selected:
        row = dict(tpStep=step, long=long, short=abs(short), last=abs(last),
                   shortPolarity='negative' if short < 0 else 'positive',
                   minimalPolarity='negative' if last < 0 else 'positive')
        if n:
            row['next'] = n
        if pause:
            row['pause'] = pause
        book[stage]['selected'].append(row)
    result['strategyExecWindows'] = book
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scores', type=Path)
    parser.add_argument('preset', type=Path)
    parser.add_argument('--minimum', type=int, default=30)
    parser.add_argument('--by-mode', action='store_true', help='Keep one independent candidate per stage, step and mode')
    args = parser.parse_args()
    with args.scores.open(encoding='utf-8-sig', newline='') as stream:
        chosen = select(csv.DictReader(stream), args.minimum, args.by_mode)
    print(json.dumps(replay_plan(json.loads(args.preset.read_text()), chosen), indent=2))
