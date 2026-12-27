# Stage PF floors and Exec End evaluation

## Minimum PF formula

The TP-step slider is 1 to 10 in 0.2 increments. Its default, 2, means 20% of each TP percentage move is added to neutral PF 1. A static-geometry TP step is `stepUnitPct` percent of market price (default 0.1%). Each TP step has an above-neutral Base floor; Main, Real and Exec progress upward independently for that TP step:

`TP lift = TP steps × stepUnitPct × slider / 10`

`Base TP = max(1, configured Base PF, range PF, 1 + TP lift)`

With TP step 3, unit 0.1%, and default slider 2, Base starts at 1.06, Main at 1.066, Real at 1.0726, and Exec at 1.07986. TP1, TP2, etc. each get their own threshold from their exact configured distance and optional per-step override. A legacy cost-ratio configuration uses its actual TP percent rather than interpreting its cost multiple as a market-price step.

Each later stage raises the previous floor's excess over 1 by `growth factor × 10%`. The setting accepts 1–10 in 0.5 increments and defaults to 1 (10%). A Base floor of 1.20 therefore produces Main 1.22, Real 1.242, and Exec 1.2662 unless a higher configured floor applies. `tpStepPfMultipliers` can override the slope for one exact TP step. `tpStepStagePfFloors` can override Base, Main, Real or Exec for one TP step; overrides cannot be below 1 or the parent stage's minimum. Range and Auto PF floors can raise the requirement. Explicit stage overrides are included in lane identity, so new thresholds never reuse old evidence.

### Block and Axis remain independent General branches

Normal, Axis and Block are separate siblings from each qualified General parent. The default Axis branch requires a positive recent record. Block Auto uses each add level's own closed evidence; at the level PF floor it starts at half the configured add ratio, and at twice the floor it reaches the full ratio. A held or warming step adds no volume and cannot create evidence for deeper steps. These sizing rules affect only their own coordination books.

## Independent stage windows

Base uses Long 10/20/30/40/50/60, existing positive Short 6/9/12, additional negative Short 4/8/12, and negative Last 0–5. The repeated Short 12 count has separate positive and negative Sets. Main, Real, and Exec each include Short 5/10/20 with negative Last 1. Exec-branch mode defaults to the `config` scope and follows CTS-G: qualification reads the most recent outcomes for the same configuration, coordination, stage and direction across symbols. The optional `both` scope also requires the exact symbol/direction lane to pass. Legacy engine mode defaults to `context` to preserve its per-market evaluation path. Config tapes stay separate by strategy configuration, coordination, stage and direction. Child lanes retain separate parent proofs and cannot borrow sibling outcomes. A child's proof chain names its exact ancestor lanes/configuration and decision timestamps; the execution End-20 check remains exact to the Exec lane.

Before a validated Exec Set can open a Live position, it must pass a separate End check over exactly the most recent 20 closes as a positive, Short-only block (`Long=0`, `Short=20`, `Last=0`). The check has its own PF floor, includes higher configured and Auto PF floors, and is carried in the Exec admission proof. It follows the configured evidence scope: `config` pools only matching configuration, coordination, stage, and direction across symbols; `both` also requires the exact market lane. Setting End count to zero disables this extra check.

## Continuation and execution selection

Every non-Base child Set first receives its entries from a parent that passed its own gate. Once the child has a complete window of closed outcomes, new entries into that Set pause until the child passes its own stage PF floor. Live checks its own prior mirrored outcomes against the Exec End window before funding another entry. While that window is warming or below its floor, a paper continuation can keep collecting outcomes but it receives no execution funding. Existing open positions continue to be managed and closed while new funding is paused.

When single-entry execution is enabled, all eligible Exec candidates still maintain independent books and evidence. Candidates whose Live continuation window passes rank ahead of candidates that are still warming or failing; among equal continuation states, selection uses the highest PF from the validated stage window (pooled PF under `config`, exact lane PF under `context`), then Exec End PF, sample count, and stable configuration ID. This ranks on closed data available at the decision clock. It does not guarantee future PF; Live continuation is re-evaluated on each new entry.

## Validation and simulation notes

The stage audit recomputes each gate from closed returns before its decision clock, checks progressive floors and Auto PF evidence, validates End proofs and scope, and checks parent lineage. The pooled PF shown for a stage is descriptive; each independent Set is checked against its own effective floor. A `PASS` means every counted validated Set passed individually. Reports include the lowest/highest validated Set PF and the minimum/maximum effective floor so a pooled result is never mistaken for a shared threshold. PF gates are admission filters; they cannot guarantee later returns. Simulation reports must include sample counts, PF, net return, drawdown, and the data source, so a high PF on a tiny sample is not presented as a reliable result.
