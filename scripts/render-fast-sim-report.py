#!/usr/bin/env python3
"""Render a scripts/fast-sim.ts report (--out file.json) into one self-contained HTML page.

Stages with PF and order counts, then per stage: coordinations, indication types, types by coordination, ranges and exit
families, take-profit and stop steps, side, and the winning and losing symbols. Standard library only; no network, no assets.
Usage: render-fast-sim-report.py <fast-sim.json> <output.html> [title]
"""
import html
import json
import sys

STAGES = ["base", "main", "real", "exec", "live"]


def pf_class(pf, closes):
    if not closes:
        return ""
    return "good" if pf >= 1.1 else "ok" if pf >= 1.0 else "bad"


def num(value, digits=3):
    return "-" if value is None else f"{value:,.{digits}f}"


def row_cells(key_cells, row):
    closes = row.get("closes", 0)
    orders = row.get("entries", 0) + row.get("adds", 0) + closes
    pf = row.get("pf", 0)
    cells = [f"<td>{html.escape(str(c))}</td>" for c in key_cells]
    cells += [
        f"<td class='n'>{closes:,}</td>", f"<td class='n'>{num(row.get('winPct'), 1)}</td>",
        f"<td class='n {pf_class(pf, closes)}'>{num(pf)}</td>", f"<td class='n'>{num(row.get('cashPf'))}</td>",
        f"<td class='n {'good' if row.get('avgRetPct', 0) > 0 else 'bad'}'>{num(row.get('avgRetPct'), 4)}</td>",
        f"<td class='n'>{num(row.get('net'), 3)}</td>", f"<td class='n'>{num(row.get('avgHoldMin'), 1)}</td>",
        f"<td class='n'>{row.get('entries', 0):,}</td>", f"<td class='n'>{row.get('adds', 0):,}</td>", f"<td class='n'>{orders:,}</td>",
    ]
    return "<tr>" + "".join(cells) + "</tr>"


HEAD = ["closes", "win %", "PF", "cash PF", "avg ret %", "net", "hold min", "entries", "adds", "orders"]


def table(title, key_heads, rows, note=""):
    head = "".join(f"<th>{html.escape(h)}</th>" for h in key_heads + HEAD)
    body = "".join(rows)
    return f"<section><h3>{html.escape(title)}</h3>{('<p class=note>' + html.escape(note) + '</p>') if note else ''}<table class=sortable><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></section>"


def detail_table(title, headers, rows):
    head = "".join(f"<th>{html.escape(str(h))}</th>" for h in headers)
    body = "".join("<tr>" + "".join(f"<td>{html.escape(str(v if v is not None else '—'))}</td>" for v in row) + "</tr>" for row in rows)
    return f"<section><h3>{html.escape(title)}</h3><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></section>"


def tp_floor_rows(settings):
    strategy = settings.get("strategy") or {}
    steps = sorted({int(x) for x in strategy.get("tpSteps", []) if isinstance(x, (int, float)) and int(x) > 0})
    ranges = strategy.get("enabledRanges") or strategy.get("ranges") or []
    stage_min = settings.get("stageMinPF") or {}
    range_min = settings.get("rangeMinPF") or {}
    multipliers = settings.get("tpStepPfMultipliers") or {}
    stage_overrides = settings.get("tpStepStagePfFloors") or {}
    global_multiplier = float(settings.get("tpStepMinPfMultiplier", 2))
    growth = float(settings.get("stageMinPfGrowthFactor", 1)) / 10
    unit = float(settings.get("stepUnitPct", .1))
    exec_min = float(settings.get("execMinPF", 1))
    rows = []
    for range_name in ranges:
        range_floor = float(range_min.get(range_name, 1))
        for step in steps:
            multiplier = float(multipliers.get(str(step), global_multiplier))
            tp_lift = step * unit * multiplier / 10
            override = stage_overrides.get(str(step), {})
            effective_range_floor = max(1.0, float(range_min.get(range_name, 1)))
            if "base" in override:
                base = max(1.0, float(override["base"]), effective_range_floor)
            else:
                configured_base = float(stage_min.get("base", 1))
                base = max(1.0, configured_base, effective_range_floor, min(10, 1 + tp_lift))

            def later(configured, previous, exact=None):
                return max(float(configured if exact is None else exact), effective_range_floor, previous,
                           min(10, previous + max(0, previous - 1) * growth))

            main = later(stage_min.get("main", 1), base, override.get("main"))
            real = later(stage_min.get("real", 1), main, override.get("real"))
            execution = later(exec_min, real, override.get("exec"))
            rows.append([range_name, step, f"{multiplier:g}", f"{base:.4f}", f"{main:.4f}", f"{real:.4f}", f"{execution:.4f}"])
    return rows


def split_stage(table_data, stage):
    out = []
    prefix = stage + "/"
    for key, row in table_data.items():
        if key.startswith(prefix):
            out.append((key[len(prefix):], row))
    return out


def main():
    src, dest = sys.argv[1], sys.argv[2]
    title = sys.argv[3] if len(sys.argv) > 3 else "CTS-C fast simulation"
    d = json.load(open(src))
    T, S, O = d["tables"], d["summary"], d["options"]
    windows = d.get("windows") or []
    guard = (windows[-1].get("laneGuard") if windows else None) or {}
    inv = d.get("invariants")
    failed = S.get("failedInvariants", 0)
    parts = []
    parts.append(f"<h1>{html.escape(title)}</h1>")
    parts.append("<p>" + html.escape(
        f"{len(S['symbols'])} symbols, {O['prehistBars'] // 60} h of prehistory, {O['simBars'] // 60} h of trading, {S['configsPerSymbol']} configurations per symbol, "
        f"{S['simCandles']:,} candles at {S['candlesPerSecond']:.0f} per second, peak heap {S['peakHeapMB']:.0f} MB, chunk p50/p95 {S['chunkP50Ms']:.0f}/{S['chunkP95Ms']:.0f} ms, "
        f"invariants failed: {failed}.") + "</p>")
    if guard:
        parts.append("<p class=" + ("bad" if guard.get("engaged") or guard.get("blockedSpawns") else "good") + ">" + html.escape(
            f"Memory guard: engaged={guard.get('engaged')}, refused lane spawns={guard.get('blockedSpawns')}, heap {guard.get('heapMB')} of {guard.get('limitMB')} MB.") + "</p>")
    parts.append("<p class=note>Every close is net of the modeled round-trip cost. PF = profit / loss of the net returns of the closes; cash PF weights by position size. "
                 "Orders = entries + additions + closes. Symbols: " + html.escape(", ".join(S["symbols"])) + "</p>")
    parts.append("<p class=note>Gate validation is per independent Set and lane. The lowest and highest PF columns show the actual validated-set range; the floor columns show each set's effective required PF range. Pooled gate PF is descriptive and is not compared with one shared floor. After a child Set has a full closed-outcome window, new entries pause until its own PF passes again. Funded Exec and Live DCA/Block pairs also pause additions together when this continuation window fails, while protective exits stay active. Post-stage PF measures realized continuation after admission and can move after a trade closes.</p>")
    if d.get("settings"):
        settings_text = html.escape(json.dumps(d["settings"], indent=2, ensure_ascii=False, sort_keys=True))
        parts.append(f"<details><summary>Exact effective simulation settings</summary><pre class=settings>{settings_text}</pre></details>")
        floors = tp_floor_rows(d["settings"])
        if floors:
            parts.append(detail_table("Effective TP-specific minimum PF by stage (before each Set’s Auto PF raise)",
                                      ["range", "TP step", "step multiplier", "Base min PF", "Main min PF", "Real min PF", "Exec min PF"], floors))
    for window in windows:
        counters = window.get("counters", {})
        parts.append(f"<h2>Run window {window.get('window', '?')} · {html.escape(str(window.get('simStart', '')))} — {html.escape(str(window.get('simEnd', '')))}</h2>")
        parts.append("<p>" + html.escape(
            f"Events: {counters.get('events', 0):,}; opens {counters.get('opened', 0):,}; adds {counters.get('added', 0):,}; closes {counters.get('closed', 0):,}; "
            f"intents {window.get('intents', 0):,}; Live net {window.get('liveNet', 0):,.4f} USDT; Live max drawdown {window.get('liveMaxDrawdownUsdt', 0):,.4f} USDT; "
            f"engine max drawdown {window.get('engineMaxDrawdownPct', 0):,.3f}%.") + "</p>")
        end_count = (d.get("settings") or {}).get("execEndWindow", 20)
        end_floor = (d.get("settings") or {}).get("execEndMinPF")
        end_scope = (d.get("settings") or {}).get("stageWindowScope", "context")
        exec_stage = next((row for row in window.get("allAvailableStages", []) if row.get("stage") == "exec"), {})
        end_policy = "disabled" if not end_count else f"Short {end_count} only (Long 0, Last 0); {end_scope} evidence scope; configured floor {num(end_floor)}, raised by any higher Exec-stage or Auto PF floor"
        parts.append("<p class=note>" + html.escape(
            f"Exec End, evaluated immediately before Live eligibility: {end_policy}. "
            f"This offline paper replay produced {window.get('intents', 0):,} execution intents; "
            f"Exec accepted closes {exec_stage.get('executedClosed', 0) or 0:,} (PF {num(exec_stage.get('executedProfitFactor'))}). No exchange orders are sent by this simulator.") + "</p>")
        stage_rows = []
        for stage, row in window.get("stages", {}).items():
            stage_rows.append([stage, row.get("lanes"), row.get("enoughSamples"), row.get("enoughPct"), row.get("qualified"), row.get("qualifiedPct"),
                               row.get("closedInWindow"), row.get("pfInWindow", row.get("pfStateInWindow"))])
        if stage_rows:
            parts.append(detail_table("Current gate state at end of window", ["stage", "current lanes", "enough samples", "enough %", "qualified", "qualified %", "closes in window", "PF in window"], stage_rows))
        stage_rows = [[row.get("stage"), row.get("closed"), row.get("profitFactor", row.get("pfState")),
                       (row.get("validatedWindow") or {}).get("profitFactor"), (row.get("validatedWindow") or {}).get("minPF"),
                       (row.get("validatedWindow") or {}).get("maxPF"), (row.get("validatedWindow") or {}).get("minSetPF"),
                       (row.get("validatedWindow") or {}).get("maxSetPF"), (row.get("validatedWindow") or {}).get("meetsMinPF"), row.get("netPnl"),
                       row.get("postClosed"), row.get("postProfitFactor", row.get("postPfState")), row.get("executedClosed"), row.get("executedProfitFactor", row.get("executedPfState"))]
                      for row in window.get("allAvailableStages", [])]
        if stage_rows:
            parts.append(detail_table("All available outcomes, including prehistory and post-stage children", ["stage", "closes", "lifetime PF", "pooled validated PF", "minimum set floor", "maximum set floor", "minimum set PF", "maximum set PF", "all validated sets pass", "net PnL", "post closes", "post PF", "executed closes", "executed PF"], stage_rows))
        last_n_rows = [[row.get("stage"), row.get("long"), row.get("short"), row.get("minimal"), row.get("shortPolarity"), row.get("minimalPolarity"),
                        row.get("shortMinWins"), row.get("pause",0), row.get("lanes"), row.get("closed"), row.get("profitFactor"), row.get("gateProfitFactor"),
                        row.get("validSets"), row.get("minSetPF"), row.get("maxSetPF"), row.get("minPF"), row.get("maxPF"), row.get("meetsMinPF"),
                        row.get("configGateProfitFactor"), row.get("configMinSetPF"), row.get("configMaxSetPF"), row.get("configMinPF"), row.get("configMaxPF"), row.get("configMeetsMinPF"), row.get("netPnl"),
                        row.get("qualifiedLanes"), row.get("postClosed"), row.get("postProfitFactor"), row.get("postCashClosed"), row.get("postCashPF")]
                       for row in window.get("lastNConfigs", [])]
        if last_n_rows:
            parts.append(detail_table("Every configured Last-N lane policy", ["stage", "Long", "Short", "Last", "Short outcome", "Last outcome", "Short min wins", "Pause", "lanes", "closes", "all PF", "pooled gate PF", "valid sets", "min set PF", "max set PF", "min floor", "max floor", "all sets pass", "config PF", "config min set PF", "config max set PF", "config min floor", "config max floor", "config sets pass", "net PnL", "qualified lanes", "post closes", "post PF", "cash closes", "cash PF"], last_n_rows))
    # Stage summary
    rows = [row_cells([st], T["stage"][st]) for st in STAGES if st in T["stage"]]
    parts.append(table("Stages", ["stage"], rows))
    # Per stage breakdowns
    dims = [
        ("Coordinations", "stageCoord", ["coordination"]),
        ("Indication types", "stageType", ["type"]),
        ("Types by coordination", "stageTypeCoord", ["type", "coordination"]),
        ("Ranges and exit families", "stageRangeFam", ["range", "exit family"]),
        ("Configurations and strategies", "config", ["range / TP / SL / strategy / exit"]),
        ("Take-profit and stop steps (1 step = 0.1 % of price)", "stageTpSl", ["range / TP / SL steps"]),
        ("Side", "stageDir", ["side"]),
    ]
    for st in STAGES:
        if st not in T["stage"]:
            continue
        parts.append(f"<h2 id='{st}'>Stage {st}</h2>")
        for label, name, heads in dims:
            data = split_stage(T.get(name, {}), st)
            if not data:
                continue
            data.sort(key=lambda kv: -kv[1]["closes"])
            rows = [row_cells(k.split("/") if len(heads) > 1 else [k], r) for k, r in data]
            parts.append(table(f"{label} · {st}", heads, rows))
        # Winning / losing symbols
        sym = split_stage(T.get("symbol", {}), st)
        sym = [(k, r) for k, r in sym if r["closes"] >= 20]
        if sym:
            sym.sort(key=lambda kv: -kv[1]["avgRetPct"])
            win = [x for x in sym if x[1]["avgRetPct"] > 0]
            lose = [x for x in reversed(sym) if x[1]["avgRetPct"] <= 0]
            parts.append(table(f"Winning symbols · {st} (mean net return per close above 0, at least 20 closes)", ["symbol"], [row_cells([k], r) for k, r in win] or ["<tr><td colspan=11>none</td></tr>"]))
            parts.append(table(f"Losing symbols · {st} (worst first)", ["symbol"], [row_cells([k], r) for k, r in lose] or ["<tr><td colspan=11>none</td></tr>"]))
    css = ("body{font:14px/1.45 system-ui,sans-serif;margin:16px auto;max-width:1280px;padding:0 16px;color:#1b1f24;background:#fff}"
           "table{border-collapse:collapse;width:100%;margin:4px 0 22px}th,td{border:1px solid #d0d7de;padding:3px 7px;text-align:left}"
           "th{background:#f3f5f7;cursor:pointer;position:sticky;top:0}td.n{text-align:right;font-variant-numeric:tabular-nums}"
           ".good{color:#116329;font-weight:600}.ok{color:#7d5a00}.bad{color:#a40e26;font-weight:600}.note{color:#57606a}"
           "h2{margin-top:34px;border-bottom:2px solid #d0d7de}h3{margin:18px 0 2px}"
           "@media(prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}th{background:#161b22}th,td{border-color:#30363d}"
           ".good{color:#56d364}.ok{color:#e3b341}.bad{color:#ff7b72}.note{color:#8b949e}h2{border-color:#30363d}}")
    js = ("document.querySelectorAll('table.sortable').forEach(t=>t.querySelectorAll('th').forEach((h,i)=>h.addEventListener('click',()=>{"
          "const b=t.tBodies[0],rs=[...b.rows],d=h.dataset.d==='1'?-1:1;h.dataset.d=d===1?'1':'0';"
          "const v=r=>{const x=r.cells[i].textContent.replace(/,/g,'');return isNaN(parseFloat(x))||!/^-?[0-9.]/.test(x)?x:parseFloat(x)};"
          "rs.sort((a,c)=>{const p=v(a),q=v(c);return (p>q?1:p<q?-1:0)*d});rs.forEach(r=>b.appendChild(r))})))")
    nav = "<nav>" + " · ".join(f"<a href='#{s}'>{s}</a>" for s in STAGES if s in T["stage"]) + "</nav>"
    out = f"<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>{html.escape(title)}</title><style>{css}</style></head><body>{''.join(parts[:3])}{nav}{''.join(parts[3:])}<script>{js}</script></body></html>"
    open(dest, "w").write(out)
    print(f"wrote {dest} ({len(out):,} bytes)")


main()
