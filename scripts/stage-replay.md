# Stage replay checks

Use one contiguous, aligned minute file per market and a flat settings JSON.
The input for 5 days of warmup and two 15-day folds needs 50,400 bars per
market. The audit never enables exchange submission.

```sh
CTS_STAGE_TAPES=1 node --import tsx scripts/stage-audit.mjs markets direct.json tapes 0 1 5 15
g++ -std=c++17 -O3 scripts/window-screen.cpp -o /tmp/screen
python scripts/stage-tape-screen.py /tmp/screen tapes 50400 --all --by-step --jobs 4 > grid.csv
python scripts/pause-candidates.py grid.csv direct.json --by-mode > candidates.json
node --import tsx scripts/stage-audit.mjs markets candidates.json replay 0 1 5 15
python scripts/tp-defaults.py replay/*.json > exact.csv
```

Project only a Normal direct book with one source family per study. The grid
freezes entry opportunities and sizing and uses the pre-Auto-PF floor. Cash
uses percentage returns divided by 100. Only fold zero chooses windows.
Confirm with fresh engine entries and check the second fold separately.
Review exact Base validation per source, market, side and geometry. Later
returns and funded trades measure different outcomes. Correlated paths do
not represent independent market opportunities.

For the full fan-out check use a preset with all five coordinations active,
no profile overrides, and explicit selected lists on Main, Real and Exec.
Run with CTS_FULL_FANOUT=1 without tape export. Every qualified parent must
own the full set of applicable signed windows times five coordinations,
including waiting Axis lanes. A parent that never qualified must own none.
The audit includes warmup when checking ancestry. Counts of closed returns
exclude warmup and trades straddling the split.

CTS_LATER_SAMPLES=12 separately tests a rolling filter on otherwise qualified
Base, Main and Real entries of a direct book. It continues observing their
closed outcomes when promotion is blocked. Use separate output directories
for different settings and dates. `CTS_LATER_STAGES=base,main` restricts the
experiment to the specified stages; each filtered stage must use only the
direct window. These forward controls are research-only and are not a live
execution setting or an additional production GateProof.

## Exact Exec End and Live candidate replay

Use fixed-size, fixed-exit Normal coordinations, context-only gates, no Edge
or adaptive timing, and no Next on Exec. The baseline uses Long 5 for both
End and Live, End floor 1, no signed Short and no TP End overrides.
The stage audit exports every Exec settlement, including the ones without
an End-qualified opening. It records which openings passed the own stage
gate before End. Each projected End candidate owns a separate tape of
admitted opportunities. Every such opportunity contributes its net return
to that tape even if its Live funding gate fails. Same-clock closes cannot
enter a decision. A baseline mismatch stops the study.

```sh
CTS_END_TAPES=1 node --import tsx scripts/stage-audit.mjs markets preset.json end-tapes 0 1 5 15
node --import tsx scripts/end-candidate-audit.mjs end-tapes end-grid
python scripts/end-candidate-summary.py end-grid preset.json > end.csv
```

The optional CTS_END_BY_SOURCE=1 adds source-and-TP rows to each market.
The CSV retains zero-sample candidates in each fold, separate sized cash
and return PF, and market counts. Test candidates in the actual engine,
including different dates, before enabling new defaults. Changing upstream
windows, coordination, adaptive timing, or economic settings requires a
fresh tape. Future profitability is not implied by any current gate.

For separate TP evidence, a flat preset may include, for example:

```json
{"tpEndWindows":{"8":{"exec":15,"short":0,"live":5,"endMinPF":1.2,"liveMinPF":1.6,"liveMinSamples":5}}}
```

The optional End and Live PF floors can only raise the effective stage,
global End and Auto PF floors. The Live evidence minimum defaults to the
global stage minimum; an explicit value (5–250) applies only to that TP's
Live Set. Required evidence is still at least the full Live Long count.
Both final books have policy-specific identities. Unrelated TP steps and
upstream Sets retain their histories.

For a selected Base list, `preferTpWindows: true` allows a tagged TP's
measured windows to replace the shared fallback instead of adding to it.
The shared rows remain required and apply to unlisted steps and non-step
geometries. Main/Real/Exec selected windows are still additive. Restoring
a path whose Base policy is no longer applicable cannot activate it.

Run the original tape projection into separate directories with
`CTS_LIVE_MIN_SAMPLES=5` and, independently, `CTS_LIVE_MIN_PF=1.6` to
screen the shorter continuation or a separate Live floor. Without the
second variable, the projected Live floor follows the candidate End floor.
The baseline End admission must still match exactly. Summary aggregation
rejects mixing differing Live minima or floors. Re-run every selected
candidate with its actual settings and validate its exact proof lengths.
