# Stage PF floors and Exec End evaluation

## Minimum PF formula

The TP-step slider is 0 to 10 in 0.5 increments. A new runtime uses 0.5: 5% of each TP percentage move is added to neutral PF 1. Settings saved before 22 December 2026 without a slope keep 2 (20%). A static-geometry TP step is `stepUnitPct` percent of market price (default 0.1%), so:

`Base floor = max(configured Base PF, range PF, 1 + TP steps × stepUnitPct × slider / 10)`

With TP step 3 and unit 0.1%, slider 0.5 gives a TP-derived Base floor of 1.015 and slider 2 gives 1.06. Auto PF can use its own values per range or TP step (`autoPfByTp`, keys `Short` or `Short:8`); a step without its own values uses the range, then the global ones. A legacy cost-ratio configuration uses its actual TP percent rather than interpreting its cost multiple as a market-price step.

Each later stage raises the previous floor's excess over 1 by `growth factor × 10%`. The setting accepts 0–10 in 0.5 increments and defaults to 1 (10%). A Base floor of 1.20 therefore produces Main 1.22, Real 1.242, and Exec 1.2662 unless a higher configured floor applies. A range minimum, stage minimum, explicit per-config floor, and Auto PF floor can each raise the requirement.

## Independent stage windows

Base uses Long 10/20/30/40/50/60, existing positive Short 6/9/12, additional negative Short 4/8/12, and negative Last 0–5. The repeated Short 12 count has separate positive and negative Sets. Main, Real, and Exec each include Short 5/10/20 with negative Last 1. The evidence scope is a setting (`stageWindowScope`, see `config-wide-windows.md`). `context` reads the exact symbol, side and Set. `config` also requires the most recent outcomes of the same configuration, coordination, stage and direction across symbols. `shared` uses those only until the Set has enough closes of its own. New connections use `shared`; saved ones keep their scope. The optional `both` scope also requires the exact symbol/direction lane to pass. Config tapes stay separate by strategy configuration, coordination, stage and direction. Child lanes retain separate parent proofs and cannot borrow sibling outcomes. A child's proof chain names its exact ancestor lanes/configuration and decision timestamps; the execution End-20 check remains exact to the Exec lane.

Before a validated Exec Set can open a Live position, it must pass a separate End check over exactly the most recent 20 closes as a positive, Short-only block (`Long=0`, `Short=20`, `Last=0`). The check has its own PF floor, includes higher configured and Auto PF floors, and is carried in the Exec admission proof. It follows the configured evidence scope: `config` pools only matching configuration, coordination, stage, and direction across symbols; `both` also requires the exact market lane. Setting End count to zero disables this extra check.

New runtimes use the shorter list in `STAGE-FEED-AUTO-PF-20261222.md`. Main and Real accept Long 0 and 5 in exact windows and in the grid (Main also 12); Base and Exec do not offer 5.

### A range of length 0

A Long, Short or Last of 0 leaves that range out. It has the state `excluded`: it reads no closes, it never counts as passed, and it never blocks the other ranges. A window qualifies only if at least one range read closes and passed, no range failed, and the Set has its minimum number of closes (12). A direct 0/0/0 Set is judged on its growing window of up to 20 closes. Before 22 December 2026 an empty range was reported as `qualified`; the 12-close minimum kept that from promoting a Set, but the stage audit, the window screen and the evidence display read it wrongly. Three related cases were also corrected: a window made only of a pullback now waits for its own length plus the minimum, Last 0 with two outcomes no longer makes two identical Sets, and the Pause guard needs a Last range. `tests/zero-range.test.ts` checks all of it against an independent calculation. Exec End 0 and Live 0 per TP step remain explicit off switches.

## What an existing child Set collects

`strategyStageFeed` decides which entries reach a child Set that already exists. `qualified` (default) passes only entries at which its whole parent chain qualifies. `direct` also gives every entry of the parent to Sets whose complete path is 0/0/0, and `continuous` does so for every Set. The additional entries are marked `observation`: they fill the window of that Set and nothing else. They carry no admission proof, count neither in later PF nor in executed results, are never funded and never create new Sets. A funded entry needs the complete chain qualified at that entry in every mode. Sets with a different feed have a different identity, so their closes never mix. Measurements: `STAGE-FEED-AUTO-PF-20261222.md`.

## Continuation and execution selection

Every non-Base child Set first receives its entries from a parent that passed its own gate. Once the child has a complete window of closed outcomes, new entries into that Set pause until the child passes its own stage PF floor. Live checks its own prior mirrored outcomes against the Exec End window before funding another entry. While that window is warming or below its floor, a paper continuation can keep collecting outcomes but it receives no execution funding. Existing open positions continue to be managed and closed while new funding is paused.

When single-entry execution is enabled, all eligible Exec candidates still maintain independent books and evidence. Candidates whose Live continuation window passes rank ahead of candidates that are still warming or failing; among equal continuation states, selection uses the highest PF from the validated stage window (pooled PF under `config`, exact lane PF under `context`), then Exec End PF, sample count, and stable configuration ID. This ranks on closed data available at the decision clock. It does not guarantee future PF; Live continuation is re-evaluated on each new entry.

## Validation and simulation notes

The stage audit recomputes each gate from closed returns before its decision clock, checks progressive floors and Auto PF evidence, validates End proofs and scope, and checks parent lineage. The pooled PF shown for a stage is descriptive; each independent Set is checked against its own effective floor. A `PASS` means every counted validated Set passed individually. Reports include the lowest/highest validated Set PF and the minimum/maximum effective floor so a pooled result is never mistaken for a shared threshold. PF gates are admission filters; they cannot guarantee later returns. Simulation reports must include sample counts, PF, net return, drawdown, and the data source, so a high PF on a tiny sample is not presented as a reliable result.

## Lifetime limit (`edgeMinSamples`, `edgeMinPF`)

A last-N window can pass on a good stretch of a Set that has lost since it started. With `edgeMinSamples` above 0, a Set with at least that many
closes promotes nothing while the profit factor of its whole record is below `edgeMinPF` (default 1). It keeps trading and
sampling, so it can recover. The default is 0 (off). Until 24 December 2026 both fields could be saved but the engine ignored them.
