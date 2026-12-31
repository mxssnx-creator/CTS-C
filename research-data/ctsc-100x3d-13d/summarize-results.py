#!/usr/bin/env python3
"""Summarize the two synchronized 100-symbol replay cohorts."""
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path


def pf(profit, loss):
    if loss > 0:
        return profit / loss
    return 999.0 if profit > 0 else 1.0


def stats(row):
    return [row.get(k, 0) for k in ("closes", "wins", "profit", "loss", "fees", "pnl", "cashProfit", "cashLoss")]


def write_rows(path, header, rows):
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)


root = Path(__file__).resolve().parent
paths = {
    "broad-tp1-30": root / "results.json",
    "tp1-4-coordination": root / "tp1-4-coordination-results.json",
}
docs = {name: json.loads(path.read_text(encoding="utf-8")) for name, path in paths.items()}

stage_rows = []
for cohort, data in docs.items():
    for kind in ("stages", "postStages"):
        for stage, periods in data.get(kind, {}).items():
            holdout = periods.get("holdout", {})
            values = stats(holdout)
            stage_rows.append([cohort, kind, stage, *values, pf(holdout.get("cashProfit", 0), holdout.get("cashLoss", 0))])
write_rows(root / "stage-summary.csv", ["cohort", "scope", "stage", "closes", "wins", "gross_profit", "gross_loss", "fees", "net_pnl", "cash_profit", "cash_loss", "cash_pf"], stage_rows)

tp_rows = []
for cohort, data in docs.items():
    agg = defaultdict(lambda: {"setIds": set(), "gateProofs": 0, "gatePfWeighted": 0.0, "floorWeighted": 0.0,
                               "gatePfMin": 999.0, "gatePfMax": 0.0, "closes": 0, "wins": 0,
                               "profit": 0.0, "loss": 0.0, "fees": 0.0, "pnl": 0.0,
                               "cashProfit": 0.0, "cashLoss": 0.0})
    for item in data.get("setOutcomes", {}).values():
        key = (item.get("gateStage", ""), item.get("resultStage", ""), item.get("source", ""),
               item.get("range", ""), item.get("tpStep", ""), item.get("slRatio", item.get("slStep", "")),
               item.get("side", ""), item.get("coordination", ""))
        out = agg[key]
        out["setIds"].add(item.get("setId", ""))
        weight = item.get("gateProofs", 1)
        out["gateProofs"] += weight
        out["gatePfWeighted"] += item.get("gatePf", 0) * weight
        out["floorWeighted"] += item.get("minPF", 0) * weight
        out["gatePfMin"] = min(out["gatePfMin"], item.get("gatePfMin", item.get("gatePf", 0)))
        out["gatePfMax"] = max(out["gatePfMax"], item.get("gatePfMax", item.get("gatePf", 0)))
        for field in ("closes", "wins", "profit", "loss", "fees", "pnl", "cashProfit", "cashLoss"):
            out[field] += item.get(field, 0)
    for key, out in sorted(agg.items()):
        gate, result, source, range_name, tp, sl, side, coordination = key
        tp_rows.append([cohort, gate, result, source, range_name, tp, sl, side, coordination,
                        len(out["setIds"]), out["gateProofs"],
                        out["gatePfWeighted"] / out["gateProofs"] if out["gateProofs"] else "",
                        out["floorWeighted"] / out["gateProofs"] if out["gateProofs"] else "",
                        out["gatePfMin"] if out["gateProofs"] else "", out["gatePfMax"] if out["gateProofs"] else "",
                        out["closes"], out["wins"], out["profit"], out["loss"], out["fees"], out["pnl"],
                        out["cashProfit"], out["cashLoss"], pf(out["cashProfit"], out["cashLoss"])])
write_rows(root / "tp-stage-summary.csv", ["cohort", "gate_stage", "result_stage", "source", "range", "tp_step", "sl_ratio", "side", "coordination",
                                                    "set_count", "gate_proofs", "weighted_gate_pf", "weighted_floor", "gate_pf_min", "gate_pf_max",
                                                    "closes", "wins", "gross_profit", "gross_loss", "fees", "net_pnl", "cash_profit", "cash_loss", "cash_pf"], tp_rows)

setup_rows = []
for cohort, data in docs.items():
    for key, holdout in data.get("groups", {}).items():
        if not key.startswith("setup/"):
            continue
        parts = key.split("/")
        row = holdout.get("holdout", {})
        values = stats(row)
        setup_rows.append([cohort, *parts[1:], *values, pf(row.get("cashProfit", 0), row.get("cashLoss", 0))])
write_rows(root / "executed-setup-summary.csv", ["cohort", "source", "range", "tp_step", "sl_ratio", "exit_mode", "coordination",
                                                        "closes", "wins", "gross_profit", "gross_loss", "fees", "net_pnl", "cash_profit", "cash_loss", "cash_pf"], setup_rows)

if len(sys.argv) > 1:
    for item in sys.argv[1:]:
        print(item)
print(f"Wrote {len(stage_rows)} stage rows, {len(tp_rows)} set-outcome groups and {len(setup_rows)} executed setup rows to {root}")
