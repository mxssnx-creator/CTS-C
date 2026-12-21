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
for different settings and dates.
