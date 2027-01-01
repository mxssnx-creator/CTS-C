#!/usr/bin/env python3
"""Summarize replay NDJSON one market at a time to keep memory bounded."""
import csv
import json
import math
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
COHORTS = {
    "broad-tp1-30-daytrace": ROOT / "daytrace-results.json.ndjson",
    "tp1-4-daytrace-baseline": ROOT / "tp1-4-coordination-daytrace-results.json.ndjson",
    "tp1-4-daytrace-tuned": ROOT / "tp1-4-coordination-tuned-results.json.ndjson",
    "tp1-4-selective": ROOT / "tp1-4-coordination-selective-results.json.ndjson",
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
daily_rows = []
setup_day_rows = []
coordination_rows = []
manifest = json.loads((ROOT / "tapes/manifest.json").read_text(encoding="utf-8"))
plan = json.loads((ROOT / "plan.json").read_text(encoding="utf-8"))
scored_start = manifest["firstClose"] + plan["warmupMinutes"] * 60_000
fit_minutes = plan.get("fitMinutes", 0)
holdout_start = scored_start + fit_minutes * 60_000
holdout_minutes = plan["tapeMinutes"] - plan["warmupMinutes"] - fit_minutes
scored_end = holdout_start + holdout_minutes * 60_000
day_ms = 24 * 60 * 60_000


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


for cohort, path in COHORTS.items():
    stages = defaultdict(blank)
    days = defaultdict(blank)
    outcomes = defaultdict(lambda: {
        "setIds": set(), "gateProofs": 0, "gatePfWeighted": 0.0, "floorWeighted": 0.0,
        "gatePfMin": 999.0, "gatePfMax": 0.0, **blank(),
    })
    setups = defaultdict(blank)
    coordinations = defaultdict(blank)
    setup_days = defaultdict(blank)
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
                    coordination = key.rsplit("/", 1)[-1]
                    add(coordinations[coordination], cohort_stats.get("holdout", {}))
            if run.get("executedByDay") is not None:
                for key, periods in run["executedByDay"].items():
                    setup = tuple(json.loads(key))
                    day = int(setup[-1])
                    add(days[day], periods.get("holdout", {}))
                    add(setup_days[setup], periods.get("holdout", {}))
            else:
                # Legacy replay files only retain hourly aggregates. The midpoint
                # fallback is approximate near a scored-day boundary.
                for key, periods in run.get("hourly", {}).items():
                    if not key.startswith("executed/"):
                        continue
                    hour = int(key.split("/", 1)[1])
                    day_count = math.ceil(holdout_minutes / 1440)
                    day = max(0, min(day_count - 1, math.floor((hour + 30 * 60_000 - scored_start) / day_ms)))
                    add(days[day], periods.get("holdout", {}))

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
    for coordination in ("normal", "axis", "block", "dca", "relate"):
        row = coordinations[coordination]
        coordination_rows.append([cohort, coordination, *(row[field] for field in FIELDS), pf(row["cashProfit"], row["cashLoss"])])
    for day, row in sorted(days.items()):
        start = holdout_start + day * day_ms
        end = min(scored_end, start + day_ms)
        daily_rows.append([cohort, day + 1, iso(start), iso(end), *(row[field] for field in FIELDS),
                           pf(row["profit"], row["loss"]), pf(row["cashProfit"], row["cashLoss"])])
    for (source, range_name, tp, sl_ratio, exit_mode, coordination, side, day), row in sorted(setup_days.items()):
        start = holdout_start + day * day_ms
        end = min(scored_end, start + day_ms)
        setup_day_rows.append([cohort, source, range_name, tp, sl_ratio, exit_mode, coordination, side, day + 1,
                               iso(start), iso(end), *(row[field] for field in FIELDS), pf(row["profit"], row["loss"]),
                               pf(row["cashProfit"], row["cashLoss"])])
    print(f"Read {markets} symbol rows from {path.name}")

write_rows(ROOT / "stage-summary.csv", ["cohort", "scope", "stage", *FIELDS, "cash_pf"], stage_rows)
write_rows(ROOT / "tp-stage-summary.csv", ["cohort", "gate_stage", "result_stage", "source", "range", "tp_step", "sl_ratio", "side", "coordination",
                                            "set_count", "gate_proofs", "weighted_gate_pf", "weighted_floor", "gate_pf_min", "gate_pf_max",
                                            *FIELDS, "cash_pf"], tp_rows)
write_rows(ROOT / "executed-setup-summary.csv", ["cohort", "source", "range", "tp_step", "sl_ratio", "exit_mode", "coordination",
                                                   *FIELDS, "cash_pf"], setup_rows)
write_rows(ROOT / "daily-summary.csv", ["cohort", "day", "start_utc", "end_utc", *FIELDS, "return_pf", "cash_pf"], daily_rows)
write_rows(ROOT / "executed-setup-day-summary.csv", ["cohort", "source", "range", "tp_step", "sl_ratio", "exit_mode", "coordination", "side", "day",
                                                     "start_utc", "end_utc", *FIELDS, "return_pf", "cash_pf"], setup_day_rows)
write_rows(ROOT / "coordination-summary.csv", ["cohort", "coordination", *FIELDS, "cash_pf"], coordination_rows)
print(f"Wrote {len(stage_rows)} stage rows, {len(tp_rows)} set-outcome groups, {len(setup_rows)} executed setup rows, {len(daily_rows)} daily rows, {len(setup_day_rows)} setup-day rows and {len(coordination_rows)} coordination rows")
