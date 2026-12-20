"""Compact the merged default-book report for the research dashboard."""
import json
from pathlib import Path

src = Path("/tmp/CTS-C/.data/reports/default-book/book.json")
out = Path("/workspace/src/data/default-book.ts")
report = json.loads(src.read_text())

def r3(value):
    if value is None:
        return None
    if not isinstance(value, (int, float)) or value != value or value in (float("inf"), float("-inf")):
        return None
    return round(float(value), 3)

def stage_row(row):
    return {
        "stage": row["stage"],
        "lanes": row.get("lanes") or 0,
        "closed": row.get("closed") or 0,
        "ownPF": r3(row.get("profitFactor", row.get("ownPF"))),
        "laterClosed": row.get("laterClosed") or 0,
        "laterPF": r3(row.get("laterPF")),
    }

runs = []
for file in report["files"]:
    runs.append({
        "symbol": file["symbol"].replace("-USDT", ""),
        "bars": file["bars"],
        "complete": bool(file["complete"]),
        "processSec": round((file.get("processMs") or 0) / 1000),
        "heapMB": file.get("heapMB") or 0,
        "stages": [stage_row(row) for row in file.get("stages") or []],
    })

windows = []
for row in report["policies"]:
    windows.append({
        "stage": row["stage"],
        "coordination": row["coordination"],
        "long": row["long"],
        "short": row["short"],
        "shortPolarity": row["shortPolarity"],
        "last": row["last"],
        "minimalPolarity": row["minimalPolarity"],
        "pause": row["pause"] or 0,
        "symbols": row["symbols"],
        "lanes": row["lanes"],
        "closed": row["closed"],
        "ownPF": r3(row.get("ownPF")),
        "qualifiedLanes": row.get("qualifiedLanes") or 0,
        "validSets": row.get("validSets") or 0,
        "laterClosed": row.get("laterClosed") or 0,
        "laterPF": r3(row.get("laterPF")),
    })

stages = [stage_row(row) | {"validSets": row.get("validSets") or 0, "symbols": row.get("symbols") or len(runs)} for row in report["stages"]]
def listed(stage):
    rows = report["windows"][stage]["selected"]
    return [{
        "long": row["long"], "short": row["short"], "last": row["last"],
        "shortPolarity": row["shortPolarity"], "minimalPolarity": row["minimalPolarity"],
        **({"pause": row["pause"]} if row.get("pause") else {}),
    } for row in rows]

payload = {
    "bars": report["bars"],
    "days": round(report["bars"] / 1440, 1),
    "paths": report["paths"],
    "symbols": [row["symbol"] for row in runs],
    "incomplete": report.get("incomplete") or [],
    "baseWindows": listed("base"),
    "childWindows": listed("main"),
    "stages": stages,
    "runs": runs,
    "windows": windows,
}
text = (
    "/* Generated from the 15-day default-book paper replay. Do not hand-edit. */\n"
    "export const defaultBook = "
    + json.dumps(payload, separators=(",", ":"))
    + " as const\n"
)
out.write_text(text)
print(json.dumps({"bytes": out.stat().st_size, "windows": len(windows), "runs": len(runs), "stages": stages}, indent=2))
