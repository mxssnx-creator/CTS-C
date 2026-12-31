#!/usr/bin/env python3
"""Summarize replay NDJSON one market at a time to keep memory bounded."""
import csv
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
COHORTS = {
    "broad-tp1-30": ROOT / "results.json.ndjson",
    "tp1-4-coordination": ROOT / "tp1-4-coordination-results.json.ndjson",
}
FIELDS = ("closes", "wins", "profit", "loss", "fees", "pnl", "cashProfit", "cashLoss")


def blank():
    return {field: 0.0 for field in FIELDS}


def add(target, row):
    for field in FIELDS:
        target[field] += row.get(field, 0) or 0


def pf(profit, loss):
    if loss > 0:
        return profit / loss
    return 999.0 if profit > 0 else 1.0


def write_rows(path, header, rows):
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(header)
        def compact(value):
            if isinstance(value, float):
                rounded = round(value, 6)
                return int(rounded) if rounded.is_integer() else rounded
            return value
        writer.writerows([[compact(value) for value in row] for row in rows])


stage_rows = []
tp_rows = []
setup_rows = []
for cohort, path in COHORTS.items():
    stages = defaultdict(blank)
    outcomes = defaultdict(lambda: {
        "setIds": set(), "gateProofs": 0, "gatePfWeighted": 0.0, "floorWeighted": 0.0,
        "gatePfMin": 999.0, "gatePfMax": 0.0, **blank(),
    })
    setups = defaultdict(blank)
    markets = 0
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            if not line.strip():
                continue
            run = json.loads(line)
            markets += 1
            for kind in ("stages", "postStages"):
                for stage, periods in run.get(kind, {}).items():
                    add(stages[(kind, stage)], periods.get("holdout", {}))
            for item in run.get("setOutcomes", {}).values():
                key = (item.get("gateStage", ""), item.get("resultStage", ""), item.get("source", ""),
                       item.get("range", ""), item.get("tpStep", ""), item.get("slRatio", item.get("slStep", "")),
                       item.get("side", ""), item.get("coordination", ""))
                out = outcomes[key]
                out["setIds"].add(item.get("setId", ""))
                weight = item.get("gateProofs", 1)
                out["gateProofs"] += weight
                out["gatePfWeighted"] += item.get("gatePf", 0) * weight
                out["floorWeighted"] += item.get("minPF", 0) * weight
                out["gatePfMin"] = min(out["gatePfMin"], item.get("gatePfMin", item.get("gatePf", 0)))
                out["gatePfMax"] = max(out["gatePfMax"], item.get("gatePfMax", item.get("gatePf", 0)))
                add(out, item)
            for key, cohort_stats in run.get("groups", {}).items():
                if key.startswith("setup/"):
                    add(setups[key], cohort_stats.get("holdout", {}))

    for (scope, stage), row in sorted(stages.items()):
        stage_rows.append([cohort, scope, stage, *(row[field] for field in FIELDS), pf(row["cashProfit"], row["cashLoss"])])
    for key, out in sorted(outcomes.items()):
        gate, result, source, range_name, tp, sl, side, coordination = key
        proofs = out["gateProofs"]
        tp_rows.append([cohort, gate, result, source, range_name, tp, sl, side, coordination,
                        len(out["setIds"]), proofs,
                        out["gatePfWeighted"] / proofs if proofs else "",
                        out["floorWeighted"] / proofs if proofs else "",
                        out["gatePfMin"] if proofs else "", out["gatePfMax"] if proofs else "",
                        *(out[field] for field in FIELDS), pf(out["cashProfit"], out["cashLoss"])])
    for key, row in sorted(setups.items()):
        parts = key.split("/")
        setup_rows.append([cohort, *parts[1:], *(row[field] for field in FIELDS), pf(row["cashProfit"], row["cashLoss"])])
    print(f"Read {markets} symbol rows from {path.name}")

write_rows(ROOT / "stage-summary.csv", ["cohort", "scope", "stage", *FIELDS, "cash_pf"], stage_rows)
write_rows(ROOT / "tp-stage-summary.csv", ["cohort", "gate_stage", "result_stage", "source", "range", "tp_step", "sl_ratio", "side", "coordination",
                                            "set_count", "gate_proofs", "weighted_gate_pf", "weighted_floor", "gate_pf_min", "gate_pf_max",
                                            *FIELDS, "cash_pf"], tp_rows)
write_rows(ROOT / "executed-setup-summary.csv", ["cohort", "source", "range", "tp_step", "sl_ratio", "exit_mode", "coordination",
                                                   *FIELDS, "cash_pf"], setup_rows)
print(f"Wrote {len(stage_rows)} stage rows, {len(tp_rows)} set-outcome groups and {len(setup_rows)} executed setup rows")
