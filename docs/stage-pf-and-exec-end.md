# Stage PF floors and Exec End evaluation

## Minimum PF formula

The TP-step slider is an integer from 1 to 19. Its default, 3, means 30% of each TP percentage move is added to neutral PF 1. A static-geometry TP step is `stepUnitPct` percent of market price (default 0.1%), so:

`Base floor = max(configured Base PF, range PF, 1 + TP steps × stepUnitPct × slider / 10)`

With TP step 3, unit 0.1%, and slider 3, the default TP-derived Base floor is 1.09. A legacy cost-ratio configuration uses its actual TP percent rather than interpreting its cost multiple as a market-price step.

Each later stage raises the previous floor's excess over 1 by the configured growth percentage. At the default 20%, a Base floor of 1.20 produces Main 1.24, Real 1.288, and Exec 1.3456 unless a higher configured floor applies. A range minimum, stage minimum, explicit per-config floor, and Auto PF floor can each raise the requirement.

## Independent stage windows

Base keeps its Long 10/20/30/40/50/60, Short 6/9/12, and negative Last 0–5 policy grid. Main, Real, and Exec each include Short 5/10/20 with negative Last 1 in the requested compact branch grid. Exec-branch mode defaults to the `config` scope and follows CTS-G: qualification reads the most recent outcomes for the same configuration, coordination, stage and direction across symbols. The optional `both` scope also requires the exact symbol/direction lane to pass. Legacy engine mode defaults to `context` to preserve its per-market evaluation path. Config tapes stay separate by strategy configuration, coordination, stage and direction. Child lanes retain separate parent proofs and cannot borrow sibling outcomes. A child's proof chain names its exact ancestor lanes/configuration and decision timestamps; the execution End-20 check remains exact to the Exec lane.

Before a validated Exec Set can open a Live position, it must pass a separate End check over exactly the most recent 20 closes as a positive, Short-only block (`Long=0`, `Short=20`, `Last=0`). The check has its own PF floor, includes higher configured and Auto PF floors, and is carried in the Exec admission proof. Setting End count to zero disables this extra check.

## Validation and simulation notes

The stage audit recomputes each gate from the exact source lane's own closed returns before its decision clock, checks progressive floors and Auto PF evidence, validates End proofs, and checks parent lineage. PF gates are admission filters; they do not guarantee that later realized P&L stays above the threshold. Simulation reports must include sample counts, PF, net return, drawdown, and the data source, so a high PF on a tiny sample is not presented as a reliable result.
