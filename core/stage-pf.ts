import type { EvaluationStage } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

const DEFAULT_STEP_UNIT_PCT = 0.1
const DEFAULT_STEP_MULTIPLIER = 2
const DEFAULT_STAGE_GROWTH_FACTOR = 1
/** Same ceiling as CTS-K-N stage floors. A wider TP step must not demand an unreachable gate. */
const STAGE_PF_CEILING = 10
export type TpStepStageFloors = Record<string, Partial<Record<EvaluationStage, number>>>
/** Empty by default: every TP step receives its own formula-derived floor. */
export const DEFAULT_TP_STEP_STAGE_PF_FLOORS: TpStepStageFloors = {}

/** Preserve saved half-step settings by moving them to the nearest 0.2 step. */
export function normalizeTpStepPfMultiplier(value: number): number {
  if (!Number.isFinite(value) || value < 1 || value > 10) throw Error("TP-step PF multipliers must be from 1 to 10")
  if (Math.abs(value * 5 - Math.round(value * 5)) <= 1e-8) return value
  if (Math.abs(value * 2 - Math.round(value * 2)) <= 1e-8) return Number((Math.round(value * 5) / 5).toFixed(1))
  throw Error("Use TP-step PF multipliers 1–10 in increments of 0.2")
}

/** Validate explicit floor overrides for one TP step and one stage at a time. */
export function checkTpStepStagePfFloors(raw: unknown): TpStepStageFloors {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) throw Error("Invalid TP-step stage PF floors")
  const result: TpStepStageFloors = {}
  for (const [step, value] of Object.entries(raw)) {
    if (!/^[1-9]\d*$/.test(step) || Number(step) > 40 || !value || typeof value !== "object" || Array.isArray(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw Error("Use TP steps 1–40 and Base/Main/Real/Exec PF floors")
    const floors: Partial<Record<EvaluationStage, number>> = {}
    for (const [stage, floor] of Object.entries(value)) {
      if (!["base", "main", "real", "exec"].includes(stage) || typeof floor !== "number" || !Number.isFinite(floor) || floor < 1 || floor > 999)
        throw Error("Use Base/Main/Real/Exec PF floors from 1 to 999")
      floors[stage as EvaluationStage] = floor
    }
    if (!Object.keys(floors).length) throw Error("Each TP-step override needs at least one stage")
    result[step] = floors
  }
  return result
}

export function checkTpStepPfMultipliers(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) throw Error("Invalid TP step PF multipliers")
  const result: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[1-9]\d*$/.test(key) || Number(key) > 40 || typeof value !== "number")
      throw Error("Use TP steps 1–40 and PF multipliers 1–10 in increments of 0.2")
    result[key] = normalizeTpStepPfMultiplier(value)
  }
  return result
}

/** Resolve the progressive floor for one exact configuration and stage. */
export function progressiveStagePfFloors(
  config: StrategyConfig | undefined,
  settings: Pick<EngineSettings, "stageMinPF" | "execMinPF" | "rangeMinPF" | "catalog">,
): Record<EvaluationStage, number> {
  const catalog = settings.catalog
  const isStepConfig = config?.stepUnitPct === 0.1 && config.tpStep !== undefined
  const step = isStepConfig ? Number(config.tpStep) : undefined
  const overrides = catalog.tpStepPfMultipliers as Record<string, number> | undefined
  const stageOverrides = (catalog.tpStepStagePfFloors ?? {}) as TpStepStageFloors
  const exactStages = step === undefined ? undefined : stageOverrides[String(step)]
  const exact = step === undefined ? undefined : overrides?.[step]
  const multiplier = Number(exact ?? catalog.tpStepMinPfMultiplier ?? DEFAULT_STEP_MULTIPLIER)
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
  const tpLift = Math.max(0, tpStepPct) * multiplier / 10
  const byTpStep = 1 + tpLift
  // Every stage gate is a cash-PF floor and must stay at or above neutral.
  // TP geometry gives each step its own stricter Base threshold; Main/Real/Exec
  // then compound only the excess above neutral, independently per TP step.
  const rangeFloor = config?.range
    ? Math.max(1, Number(settings.rangeMinPF?.[config.range] ?? 1))
    : 1
  const floor = (configured: number, previous: number, override?: number) => Math.max(
    Number(override ?? configured), rangeFloor, previous,
    Math.min(STAGE_PF_CEILING, previous + Math.max(0, previous - 1) * growthRate),
  )

  const configuredBase = Number(settings.stageMinPF.base)
  const base = exactStages?.base === undefined
    ? Math.max(1, configuredBase, rangeFloor, Math.min(STAGE_PF_CEILING, byTpStep))
    : Math.max(1, exactStages.base, rangeFloor)
  const main = floor(Number(settings.stageMinPF.main), base, exactStages?.main)
  const real = floor(Number(settings.stageMinPF.real), main, exactStages?.real)
  const exec = floor(Number(settings.execMinPF ?? 1), real, exactStages?.exec)
  return { base, main, real, exec }
}

export function stageMinimumPf(
  config: StrategyConfig | undefined,
  stage: EvaluationStage,
  settings: Pick<EngineSettings, "stageMinPF" | "execMinPF" | "rangeMinPF" | "catalog">,
): number {
  return progressiveStagePfFloors(config, settings)[stage]
}
