"""Screen one comparable replay cohort at a time. Pass one JSON file per market."""
import argparse
import collections
import csv
import json
import re
import sys

def screen(paths):
    totals = collections.defaultdict(collections.Counter)
    passed = collections.defaultdict(list)
    markets = collections.defaultdict(set)
    seen = set()
    cohort = None
    for path in paths:
        with open(path) as stream:
            run = json.load(stream)
        signature = [run.get(k) for k in ('coord','plan','lookbacks','endWindow','autoPf','warmup','split')]
        if cohort is not None and cohort != signature:
            raise ValueError('Separate runs with different replay settings')
        cohort = signature
        if run['symbol'] in seen:
            raise ValueError('Duplicate market. Compare window books and End settings separately.')
        seen.add(run['symbol'])
        if 'baseSets' not in run:
            raise ValueError('Replay lacks validated Base sets. Rerun thin-engine.mjs.')
        for geometry in run.get('geometries', []):
            match = re.fullmatch(r'v5_(.+)_([^_]+)_tp(\d+)_sl(\d+)_(.+)',geometry)
            if not match:
                raise ValueError(geometry)
            totals[(*match.groups()[:4],geometry)].update({})
        ids = set()
        for item in run['baseSets']:
            if item['id'] in ids or not (item['count'] > 0 and item['profit'] > 0 and
                    item['loss'] >= 0 and item['floor'] >= 1 and
                    item['profit'] >= item['floor'] * item['loss']):
                raise ValueError('Duplicate or invalid Base evidence')
            ids.add(item['id'])
            geometry = item['config'].split('.branch2.')[0]
            passed[geometry].append(item)
            markets[geometry].add(run['symbol'])
            match = re.fullmatch(r'v5_(.+)_([^_]+)_tp(\d+)_sl(\d+)_(.+)',geometry)
            if not match:
                raise ValueError(geometry)
            totals[(*match.groups()[:4],geometry)].update({})
        for key, row in run['rows'].items():
            _, stage, config = key.split('|')
            if stage != 'base':
                continue
            geometry = config.split('.branch2.')[0]
            match = re.fullmatch(r'v5_(.+)_([^_]+)_tp(\d+)_sl(\d+)_(.+)',geometry)
            if not match:
                raise ValueError('Expected static TP and SL steps in '+geometry)
            group = (*match.groups()[:4],geometry)
            totals[group].update(row)
    for group, row in sorted(totals.items()):
        ret = row['g']/row['l'] if row['l'] else None
        cash = row['cg']/row['cl'] if row['cl'] else None
        sets = passed[group[-1]]
        gain = sum(x['profit'] for x in sets)
        loss = sum(x['loss'] for x in sets)
        gate = gain/loss if loss else 'no losses' if gain else ''
        yield [*group,len(sets),len(markets[group[-1]]),gate,
               min((x['floor'] for x in sets),default=''),max((x['floor'] for x in sets),default=''),
               row['post'],ret,cash,'accept' if sets else 'collect']

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('paths',nargs='+')
    args = parser.parse_args()
    writer = csv.writer(sys.stdout)
    writer.writerow(['Indication','Range','TP','SL','Exact geometry','Valid Base sets','Valid markets','Base PF','Floor min','Floor max','Later closes','Later PF','Later cash PF','Default review'])
    writer.writerows(screen(args.paths))
