import type { EvaluationStage } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

const DEFAULT_STEP_UNIT_PCT = 0.1
const DEFAULT_STEP_MULTIPLIER = 2
const DEFAULT_STAGE_GROWTH_FACTOR = 1
/** Same ceiling as CTS-K-N stage floors. A wider TP step must not demand an unreachable gate. */
const STAGE_PF_CEILING = 10

/** Resolve the progressive floor for one exact configuration and stage. */
export function progressiveStagePfFloors(
  config: StrategyConfig | undefined,
  settings: Pick<EngineSettings, "stageMinPF" | "execMinPF" | "rangeMinPF" | "catalog">,
): Record<EvaluationStage, number> {
  const catalog = settings.catalog
  const multiplier = Number(catalog.tpStepMinPfMultiplier ?? DEFAULT_STEP_MULTIPLIER)
  // `stageMinPfGrowthFactor` is the user-facing 1–10 slider: each whole
  // factor is ten percent of the prior PF excess above neutral. Keep older
  // saved presets (which stored a percentage such as 20) readable.
  const legacyGrowthPct = Number(catalog.stageMinPfGrowthPct)
  const growthFactor = Number(catalog.stageMinPfGrowthFactor ??
    (Number.isFinite(legacyGrowthPct) ? legacyGrowthPct / 10 : DEFAULT_STAGE_GROWTH_FACTOR))
  const growthRate = growthFactor / 10
  const staticStepGeometry = (config?.catalogVersion ?? 0) >= 5 || config?.stepUnitPct !== undefined
  const stepUnitPct = Number(config?.stepUnitPct ?? catalog.stepUnitPct ?? DEFAULT_STEP_UNIT_PCT)
  const tpStepPct = staticStepGeometry
    ? Number(config?.tpStep ?? 0) * Math.max(0, stepUnitPct)
    : Number(config?.takeprofit ?? 0) * 100
  // The slider stores 10% units: factor 2 means a 20% PF increase per percentage point of TP distance.
  const byTpStep = 1 + Math.max(0, tpStepPct) * multiplier / 10
  const rangeFloor = config?.range ? Number(settings.rangeMinPF?.[config.range] ?? 1) : 1
  const floor = (configured: number, previous: number) => Math.min(STAGE_PF_CEILING, Math.max(
    Number(configured),
    rangeFloor,
    previous + Math.max(0, previous - 1) * growthRate,
  ))

  const base = Math.min(STAGE_PF_CEILING, Math.max(Number(settings.stageMinPF.base), rangeFloor, byTpStep))
  const main = floor(Number(settings.stageMinPF.main), base)
  const real = floor(Number(settings.stageMinPF.real), main)
  const exec = floor(Number(settings.execMinPF ?? 1), real)
  return { base, main, real, exec }
}

export function stageMinimumPf(
  config: StrategyConfig | undefined,
  stage: EvaluationStage,
  settings: Pick<EngineSettings, "stageMinPF" | "execMinPF" | "rangeMinPF" | "catalog">,
): number {
  return progressiveStagePfFloors(config, settings)[stage]
}
