import type { EvaluationStage } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

const DEFAULT_STEP_UNIT_PCT = 0.1
const DEFAULT_STEP_MULTIPLIER = 3
const DEFAULT_STAGE_GROWTH_FACTOR = 1
/** Same ceiling as CTS-K-N stage floors. A wider TP step must not demand an unreachable gate. */
const STAGE_PF_CEILING = 10
/** Empty by default so the global TP-relative Factor determines each TP's floor. */
export const DEFAULT_TP_STEP_STAGE_PF_FLOORS:Record<string,Partial<Record<"base"|"main"|"real",number>>> = {}
/** Values written by the previous app default; `hydrate` migrates this automatic policy to the Factor. */
export const LEGACY_DEFAULT_TP_STEP_STAGE_PF_FLOORS:Record<string,Partial<Record<"base"|"main"|"real",number>>> = {
  "1":{base:.8,main:.85,real:.9},"2":{base:.82,main:.87,real:.92},
  "3":{base:.85,main:.9,real:.95},"4":{base:.9,main:.95,real:1},
}

export function checkTpStepPfMultipliers(raw: unknown):Record<string,number>{
  if(!raw || typeof raw!=="object" || Array.isArray(raw) ||
    ![Object.prototype,null].includes(Object.getPrototypeOf(raw)))throw Error("Invalid TP step PF multipliers")
  const result:Record<string,number>={}
  for(const [key,value] of Object.entries(raw)){
    if(!/^[1-9]\d*$/.test(key)||Number(key)>40||typeof value!=="number"||
      !Number.isFinite(value)||value<1||value>10||Math.abs(value*5-Math.round(value*5))>1e-9)
      throw Error("Use TP steps 1–40 and PF factors 1–10 in increments of 0.2")
    result[key]=value
  }
  return result
}

/** Validate per-TP caps for the maximum peak-to-trough return inside a Last-N gate. */
export function checkTpStepMaxWindowDrawdownPct(raw: unknown):Record<string,number>{
  if(!raw || typeof raw!=="object" || Array.isArray(raw) ||
    ![Object.prototype,null].includes(Object.getPrototypeOf(raw)))throw Error("Invalid TP step max window drawdown limits")
  const result:Record<string,number>={}
  for(const [key,value] of Object.entries(raw)){
    if(!/^[1-9]\d*$/.test(key)||Number(key)>40||typeof value!=="number"||
      !Number.isFinite(value)||value<0||value>50)
      throw Error("Use TP steps 1–40 and max window drawdown limits 0–50 percentage points")
    result[key]=value
  }
  return result
}

/** Per-TP overrides for Base, Main and Real. Lower floors are explicit and cannot affect sibling TP steps. */
export function checkTpStepStagePfFloors(raw: unknown):Record<string,Partial<Record<"base"|"main"|"real",number>>>{
  if(!raw || typeof raw!=="object" || Array.isArray(raw) ||
    ![Object.prototype,null].includes(Object.getPrototypeOf(raw)))throw Error("Invalid TP step stage PF floors")
  const result:Record<string,Partial<Record<"base"|"main"|"real",number>>>={}
  for(const [key,value] of Object.entries(raw)){
    if(!/^[1-9]\d*$/.test(key)||Number(key)>40||!value||typeof value!=="object"||Array.isArray(value)||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error("Use TP steps 1–40 and Base/Main/Real PF floors")
    const floors:Partial<Record<"base"|"main"|"real",number>>={}
    for(const [stage,floor]of Object.entries(value)){
      if(!["base","main","real"].includes(stage)||typeof floor!=="number"||!Number.isFinite(floor)||floor<0.5||floor>999)
        throw Error("Use Base/Main/Real PF floors from 0.5 to 999")
      floors[stage as "base"|"main"|"real"]=floor
    }
    if(!Object.keys(floors).length)throw Error("Each TP step PF override needs at least one stage")
    result[key]=floors
  }
  return result
}

/** Resolve the progressive floor for one exact configuration and stage. */
export function progressiveStagePfFloors(
  config: StrategyConfig | undefined,
  settings: Pick<EngineSettings, "stageMinPF" | "execMinPF" | "rangeMinPF" | "catalog">,
): Record<EvaluationStage, number> {
  const catalog = settings.catalog
  const overrides=catalog.tpStepPfMultipliers as Record<string,number>|undefined
  const exact=config?.stepUnitPct===.1 && config.tpStep ? overrides?.[config.tpStep] : undefined
  const stageOverrides=checkTpStepStagePfFloors(catalog.tpStepStagePfFloors??{})
  const exactStages=config?.tpStep?stageOverrides[String(config.tpStep)]:undefined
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
  // The TP Factor adds a proportional PF lift for each 0.1% step. Low steps
  // deliberately start Base below neutral so Base can discover candidates;
  // Main still uses the neutral-plus-lift floor and filters them on evidence.
  const tpLift = Math.max(0, tpStepPct) * multiplier / 10
  const byTpStep = 1 + tpLift
  const lowTpBase = config?.tpStep !== undefined && config.tpStep >= 1 && config.tpStep <= 4
  const baseByTp = lowTpBase ? 0.8 + tpLift : byTpStep
  const rangeFloor = config?.range ? Number(settings.rangeMinPF?.[config.range] ?? (exactStages || lowTpBase?0.5:1)) : (exactStages || lowTpBase?0.5:1)
  const floor = (configured: number, previous: number, override?:number) => Math.max(
    Number(override??configured), rangeFloor, previous,
    Math.min(STAGE_PF_CEILING, previous + Math.max(0, previous - 1) * growthRate),
  )

  const base = exactStages?.base===undefined
    ? Math.max(lowTpBase&&Number(settings.stageMinPF.base)===1?0.5:Number(settings.stageMinPF.base), rangeFloor, Math.min(STAGE_PF_CEILING, baseByTp))
    : Math.max(exactStages.base,rangeFloor)
  const main = Math.max(floor(Number(settings.stageMinPF.main), base,exactStages?.main),lowTpBase?byTpStep:0)
  const real = Math.max(floor(Number(settings.stageMinPF.real), main,exactStages?.real),lowTpBase?byTpStep:0)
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
