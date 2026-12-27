"""Screen one comparable replay cohort while preserving each Base lane identity."""
import argparse
import collections
import csv
import json
import re
import sys

GEOMETRY = re.compile(r"v[45]_(.+)_([^_]+)_tp(\d+)_sl(\d+)_(.+)")


def screen(paths):
    totals = collections.defaultdict(collections.Counter)
    passed = collections.defaultdict(list)
    seen = set()
    sources = {}
    reviewed = set()
    cohort = None
    inputs = []
    for path in paths:
        with open(path, encoding="utf-8") as stream:
            document = json.load(stream)
        if isinstance(document.get('results'), list):
            inputs.extend((run, document) for run in document['results'])
        else:
            inputs.append((document, document))
    for run, envelope in inputs:
        signature = [envelope.get(k) for k in ('coord', 'plan', 'lookbacks', 'endWindow', 'autoPf',
                                          'minStageSamples', 'warmup', 'split', 'control', 'end', 'firstClose',
                                          'widthGate', 'gateStages', 'tpEndWindows', 'tp15Steps', 'windowBook', 'axisReference', 'candleCount')]
        if cohort is not None and cohort != signature:
            raise ValueError('Separate runs with different replay settings')
        cohort = signature
        if run['symbol'] in seen:
            raise ValueError('Duplicate market. Compare window books and End settings separately.')
        seen.add(run['symbol'])
        if 'baseSets' not in run:
            raise ValueError('Replay lacks validated Base sets. Rerun thin-engine.mjs.')

        for geometry, source in run.get('sources', {}).items():
            if sources.setdefault(geometry, source) != source:
                raise ValueError('Inconsistent signal source')
        def coord(item):
            return item.get('coordination', run.get('coord') or 'normal')

        for item in run['baseSets']:
            identity = (run['symbol'], item['config'], item['side'], coord(item))
            if identity in passed and any(row['id'] == item['id'] for row in passed[identity]):
                raise ValueError('Duplicate Base evidence')
            gate_pf = item.get('pf')
            exact_totals = 'profit' in item and 'loss' in item
            valid_pf = (item['profit'] > 0 and item['loss'] >= 0 and item['profit'] >= item['floor'] * item['loss']) if exact_totals else (
                isinstance(gate_pf, (int, float)) and gate_pf >= item['floor'])
            if not (item['count'] > 0 and item['floor'] > 0 and item.get('qualified', True) and valid_pf):
                raise ValueError('Invalid Base evidence')
            if not GEOMETRY.fullmatch(item['config'].split('.branch2.')[0]):
                raise ValueError(item['config'])
            passed[identity].append(item)

        # laneRows retains exact signed Last-N branch and direction. Older replay
        # files still work, but are labeled direction=all because they lack this detail.
        rows = run.get('laneRows')
        if rows is None:
            rows = {key + '|all': value for key, value in run['rows'].items()}
            for item in run['baseSets']:
                legacy_identity = (run['symbol'], item['config'], 'all', coord(item))
                passed[legacy_identity].append(item)
        for key, row in rows.items():
            parts = key.split('|')
            if len(parts) not in (4, 5):
                raise ValueError('Expected fold, stage, exact lane config, and direction')
            fold, stage, config, direction = parts[:4]
            coordination = parts[4] if len(parts) == 5 else run.get('coord') or 'normal'
            if stage != 'base':
                continue
            identity = (run['symbol'], config, direction, coordination, int(fold))
            geometry = config.split('.branch2.')[0]
            if not GEOMETRY.fullmatch(geometry):
                raise ValueError(geometry)
            totals[identity].update(row)
            reviewed.add(identity[:-1])
        # A newly validated Set might have no later closes in the reporting period.
        for item in run['baseSets']:
            key = (run['symbol'], item['config'], item['side'] if 'laneRows' in run else 'all', coord(item))
            if key not in reviewed:
                totals.setdefault((*key, 1), collections.Counter())

    for (symbol, config, direction, coordination, fold), row in sorted(totals.items()):
        geometry = config.split('.branch2.')[0]
        match = GEOMETRY.fullmatch(geometry)
        indication, step_range, tp, sl, _ = match.groups()
        sets = passed[(symbol, config, direction, coordination)]
        stop = sets[0].get('slRatio', sl) if sets else sl
        if sets and all('pf' in x for x in sets):
            weight = sum(max(1, int(x.get('count', 1))) for x in sets)
            gate = sum(x['pf'] * max(1, int(x.get('count', 1))) for x in sets) / weight
        else:
            gain = sum(x['profit'] for x in sets)
            loss = sum(x['loss'] for x in sets)
            gate = gain / loss if loss else 'no losses' if gain else ''
        yield [indication, step_range, tp, stop, geometry, config, direction,
               'first' if fold == 0 else 'second', symbol, len(sets), gate,
               min((x['floor'] for x in sets), default=''), max((x['floor'] for x in sets), default=''),
               row['post'], row['g'] / row['l'] if row['l'] else None,
               row['cg'] / row['cl'] if row['cl'] else None,
               'review' if sets else 'collect', coordination, sources.get(geometry, indication)]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('paths', nargs='+')
    args = parser.parse_args()
    writer = csv.writer(sys.stdout)
    writer.writerow(['Indication', 'Range', 'TP', 'SL step / ratio', 'Geometry', 'Exact branch config', 'Direction', 'Fold', 'Symbol',
                     'Valid Base sets', 'Base PF', 'Floor min', 'Floor max',
                     'Later closes', 'Later PF', 'Later cash PF', 'Default review', 'Coordination', 'Source'])
    writer.writerows(screen(args.paths))
