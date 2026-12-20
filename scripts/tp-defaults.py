"""Screen one comparable replay cohort at a time. Pass one JSON file per market."""
import argparse
import collections
import csv
import json
import re
import sys

def screen(paths, floor=1.10, minimum=30):
    totals = collections.defaultdict(collections.Counter)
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
            if row['post']:
                markets[group].add(run['symbol'])
    for group, row in sorted(totals.items()):
        ret = row['g']/row['l'] if row['l'] else None
        cash = row['cg']/row['cl'] if row['cl'] else None
        decision = 'collect'
        if row['post'] >= minimum and len(markets[group]) >= 2 and cash is not None and ret is not None:
            decision = 'candidate' if cash >= floor else 'review' if cash >= 1 or ret >= floor else 'hold'
        yield [*group,row['post'],len(markets[group]),ret,cash,decision]

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('paths',nargs='+')
    parser.add_argument('--floor',type=float,default=1.10)
    parser.add_argument('--minimum',type=int,default=30)
    args = parser.parse_args()
    writer = csv.writer(sys.stdout)
    writer.writerow(['Indication','Range','TP','SL','Exact geometry','Later closes','Markets','Return PF','Cash PF','Default review'])
    writer.writerows(screen(args.paths,args.floor,args.minimum))
