import type { EvaluationStage } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

const DEFAULT_STEP_UNIT_PCT = 0.1
const DEFAULT_STEP_MULTIPLIER = 3
const DEFAULT_STAGE_GROWTH_PCT = 20

/** Resolve the progressive floor for one exact configuration and stage. */
export function progressiveStagePfFloors(
  config: StrategyConfig | undefined,
  settings: Pick<EngineSettings, "stageMinPF" | "execMinPF" | "rangeMinPF" | "catalog">,
): Record<EvaluationStage, number> {
  const catalog = settings.catalog
  const multiplier = Number(catalog.tpStepMinPfMultiplier ?? DEFAULT_STEP_MULTIPLIER)
  const growthPct = Number(catalog.stageMinPfGrowthPct ?? DEFAULT_STAGE_GROWTH_PCT)
  const staticStepGeometry = (config?.catalogVersion ?? 0) >= 5 || config?.stepUnitPct !== undefined
  const stepUnitPct = Number(config?.stepUnitPct ?? catalog.stepUnitPct ?? DEFAULT_STEP_UNIT_PCT)
  const tpStepPct = staticStepGeometry
    ? Number(config?.tpStep ?? 0) * Math.max(0, stepUnitPct)
    : Number(config?.takeprofit ?? 0) * 100
  // The slider stores tenths: 3 means a 30% PF increase for each percentage point of TP distance.
  const byTpStep = 1 + Math.max(0, tpStepPct) * multiplier / 10
  const rangeFloor = config?.range ? Number(settings.rangeMinPF?.[config.range] ?? 1) : 1
  const floor = (configured: number, previous: number) => Math.max(
    Number(configured),
    rangeFloor,
    previous + Math.max(0, previous - 1) * growthPct / 100,
  )

  const base = Math.max(Number(settings.stageMinPF.base), rangeFloor, byTpStep)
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
