"""Report cash P&L by settled hour from one comparable thin-engine replay."""
import argparse
import collections
import csv
import datetime
import json
import sys


def report(paths):
    hours = collections.defaultdict(collections.Counter)
    markets = set()
    tp_market_count = 0
    cohort = None
    for path in paths:
        with open(path, encoding="utf-8") as stream:
            run = json.load(stream)
        signature = tuple(run.get(key) for key in (
            "firstClose", "warmup", "split", "candleCount", "plan", "coord", "endWindow",
            "tpEndWindows", "tp15Steps", "minStageSamples", "axisReference", "windowBook"
        ))
        if cohort is not None and cohort != signature:
            raise ValueError("Combine markets from a single replay cohort")
        cohort = signature
        if run["symbol"] in markets:
            raise ValueError("Duplicate market")
        markets.add(run["symbol"])
        for minute, cash in run["events"]:
            hour = (minute - 1) // 60
            hours[hour]["funded"] += 1
            hours[hour]["profit"] += max(0, cash)
            hours[hour]["loss"] += max(0, -cash)
        if "tpEvents" in run:
            tp_market_count += 1
            for tp, _, minute, cash in run["tpEvents"]:
                hour = (minute - 1) // 60
                if tp <= 6:
                    hours[hour]["low_tp_funded"] += 1
                    hours[hour]["low_tp_net"] += cash
    start, warmup, split, length, plan, coord, *_ = cohort
    for hour in range(warmup // 60, (length + 59) // 60):
        stats = hours[hour]
        timestamp = datetime.datetime.fromtimestamp((start - 60_000) / 1000 + hour * 3600, datetime.timezone.utc)
        funded, profit, loss = (stats[key] for key in ("funded", "profit", "loss"))
        yield (timestamp.isoformat(), "first" if hour * 60 < split else "second",
               plan, coord, len(markets), funded, profit, loss, profit - loss,
               profit / loss if loss else "",
               stats["low_tp_funded"] if tp_market_count == len(markets) else "",
               stats["low_tp_net"] if tp_market_count == len(markets) else "")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", nargs="+")
    writer = csv.writer(sys.stdout)
    writer.writerow(("UTC hour", "Fold", "Plan", "Coordination", "Markets", "Funded closes",
                     "Cash gains", "Cash losses", "Net cash", "Cash PF", "TP 1–6 closes", "TP 1–6 net cash"))
    writer.writerows(report(parser.parse_args().runs))
