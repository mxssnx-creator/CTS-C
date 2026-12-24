import { checkCoordinationTuning, tuningKey } from "./coordination-tuning"
import { checkExecWindows, childLong, EXEC_SHORT_MIN_WINS, checkLastNGrid, DEFAULT_EXEC_WINDOWS, EXEC_EVALUATION_STAGES, execBlockPolicy, execLastOutcomesForCount, execShortOutcomesForCount, selectedBaseWindows, LAST_N_STAGES, type SelectedWindow, type EvaluationStage, type ExecWindows, type LastNGrid, type LegacyEvaluationStage } from "./last-n-grid"
import { blockRequired, type BlockPolicy, type Polarity } from "../shared/cts-lastn/blocks.ts"
import type { Coordination, RelateStart, StrategyConfig } from "./types"
import { EXEC_PROFILES, PROFILE_BASE_COORDINATIONS, PROFILE_CHILD_COORDINATIONS } from "./exec-profile"

function matchesStep(config: StrategyConfig, step?: number): boolean {
  return step === undefined || (config.stepUnitPct === .1 && config.tpStep === step)
}

type ChildStage = Exclude<EvaluationStage, "base">
export type StageCoordinations = Partial<Record<EvaluationStage, readonly Coordination[]>>
export const BRANCH_COORDINATIONS = ["normal", "axis", "block", "dca", "relate"] as const
export function checkStageCoordinations(raw: unknown): StageCoordinations {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) {
    throw new Error("Stage coordinations must be a stage map")
  }
  for (const [stage, choices] of Object.entries(raw)) {
    if (!EXEC_EVALUATION_STAGES.some(point=>point===stage) || !Array.isArray(choices) || new Set(choices).size !== choices.length ||
        choices.some(c => !BRANCH_COORDINATIONS.includes(c))) throw new Error("Invalid stage coordinations")
  }
  return raw as StageCoordinations
}

type BaseWindow = { policy: BlockPolicy; required: number; suffix: string }
function policySuffix(policy: BlockPolicy): string {
  return `${policy.long}-${policy.short}-${policy.minimal}${policy.shortPolarity==="negative"?"-sn":""}${policy.minimalPolarity==="negative"?"-ln":""}${policy.shortMinWins?`-w${policy.shortMinWins}`:""}${policy.pause?`-p${policy.pause}`:""}${policy.next?`-n${policy.next}`:""}`
}
function basePlan(windows: ExecWindows | undefined, step?: number) {
  const variants: BaseWindow[] = []
  const base = windows?.base
  if (base) {
    const listed = base.selected
    if (listed?.length) {
      for (const item of selectedBaseWindows(base,step)) {
        const policy = Object.freeze(execBlockPolicy(item.long, item.short, item.last, item.shortPolarity, item.minimalPolarity, undefined, item.pause, item.next))
        variants.push({policy, required: blockRequired(policy), suffix: policySuffix(policy)})
      }
    } else {
    if(base.long.includes(0)){
      const policy=Object.freeze(execBlockPolicy(0,0,0))
      variants.push({policy,required:0,suffix:policySuffix(policy)})
    }
    for (const long of base.long.filter(n=>n>0)) for (const short of base.short) for (const last of base.last) {
      for (const shortOutcome of execShortOutcomesForCount(base, short)) for (const lastOutcome of execLastOutcomesForCount(base, last)) {
        const policy = Object.freeze(execBlockPolicy(long,short,last,shortOutcome,lastOutcome))
        variants.push({policy,required:blockRequired(policy),suffix:policySuffix(policy)})
      }
    }
    }
    variants.sort((a,b)=>a.required-b.required)
  }
  return {variants,required:variants.map(window=>window.required)}
}
const profiles=new Map(EXEC_PROFILES.map(profile=>[profile.id,{windows:profile.windows,base:basePlan(profile.windows)}]))

/** Geometry is immutable. Only prefixes requested by an admitted parent get a configuration. */
export class ParentBranches {
  private readonly grid: LastNGrid
  private readonly windows?: ExecWindows
  readonly evaluationStages: readonly EvaluationStage[]
  private readonly baseByStep = new Map<number,ReturnType<typeof basePlan>>()
  private readonly commonBase: ReturnType<typeof basePlan>
  readonly coordinations: StageCoordinations
  private readonly tunedStages:ReadonlyMap<string,StageCoordinations>
  private readonly profileWindows: boolean
  private readonly configs = new Map<string, StrategyConfig>()
  private readonly baseConfigs = new Map<string, StrategyConfig[]>()
  private readonly children = new Map<string, StrategyConfig[]>()
  private readonly policies = new Map<string, BlockPolicy>()

  // Share only immutable rules across parents. Each child still gets its own
  // ancestry, configuration and lane state. Exec can add a short-win rule.
  private readonly selectedRules = new WeakMap<readonly SelectedWindow[], Map<string, readonly BlockPolicy[]>>()

  private rulesFor(list: readonly SelectedWindow[], parent: StrategyConfig, stage: ChildStage) {
    let rules = this.selectedRules.get(list)
    if (!rules) this.selectedRules.set(list, rules = new Map())
    const key = stage + "/" + (parent.stepUnitPct === .1 ? parent.tpStep ?? 0 : 0)
    let policies = rules.get(key)
    if (!policies) {
      policies = list.filter(item => matchesStep(parent, item.tpStep)).map(item =>
        this.policy(item.long, item.short, item.last, item.shortPolarity, item.minimalPolarity,
          stage === "exec" && item.short === 10 ? EXEC_SHORT_MIN_WINS : undefined, item.pause, item.next))
      rules.set(key, policies)
    }
    return policies
  }

  constructor(catalog: Record<string, unknown>, readonly exec = false, private readonly relateStarts: (config: StrategyConfig) => readonly number[] = () => [0]) {
    this.grid = checkLastNGrid(catalog.strategyLastNGrid)
    this.windows = exec ? checkExecWindows(catalog.strategyExecWindows) : undefined
    this.profileWindows = Boolean(exec && (catalog.strategyExecWindows === undefined ||
      JSON.stringify(this.windows) === JSON.stringify(checkExecWindows(DEFAULT_EXEC_WINDOWS))))
    this.commonBase = basePlan(this.windows)
    for(const row of this.windows?.base.selected??[]){
      if(row.tpStep!==undefined && !this.baseByStep.has(row.tpStep))
        this.baseByStep.set(row.tpStep,basePlan(this.windows,row.tpStep))
    }
    this.evaluationStages = exec ? EXEC_EVALUATION_STAGES : LAST_N_STAGES
    this.coordinations = checkStageCoordinations(catalog.strategyStageCoordinations)
    this.tunedStages=new Map(checkCoordinationTuning(catalog.strategyCoordinationTuning).flatMap(row=>row.stages?[[tuningKey(row),row.stages] as const]:[]))
  }

  private baseFor(config:StrategyConfig){
    return config.stepUnitPct===.1 && config.tpStep ? this.baseByStep.get(config.tpStep)??this.commonBase : this.commonBase
  }
  baseSampleCounts(config: StrategyConfig): readonly number[] {
    // Every profile uses the same configured Base qualification grid. A profile
    // may keep its researched Main/Real/Exec child plan, but that must not
    // silently narrow the Base evidence or skip the user's signed windows.
    return this.baseFor(config).required
  }

  baseWindows(config: StrategyConfig): readonly BaseWindow[] {
    return this.baseFor(config).variants
  }

  private windowPlan(config: StrategyConfig) {
    return config.execProfile && this.profileWindows ? profiles.get(config.execProfile)!.windows : this.windows
  }

  /** Catalog selected lists are the windows that process, including on a profile.
   * A profile keeps its researched child plan only when the catalog stage has no selected list. */
  private stageWindows(config: StrategyConfig, stage: EvaluationStage) {
    const plan = this.windowPlan(config)
    if (!plan) return
    if (stage === "base") return this.windows!.base
    const listed = this.windows?.[stage]
    return listed?.selected?.length ? listed : plan[stage]
  }

  materializedBase(geometry: StrategyConfig): readonly StrategyConfig[] {
    return this.baseConfigs.get(geometry.id) ?? []
  }

  baseConfig(geometry: StrategyConfig, window: BaseWindow, create: true): StrategyConfig
  baseConfig(geometry: StrategyConfig, window: BaseWindow): StrategyConfig | undefined
  baseConfig(geometry: StrategyConfig, window: BaseWindow, create = false): StrategyConfig | undefined {
    return this.configs.get(`${geometry.id}.branch2.base${window.suffix}`) ??
      (create ? this.make(geometry,undefined,"base",undefined,window.policy) : undefined)
  }

  private policy(long: number, short: number, last: number, shortOutcome:Polarity,lastOutcome:Polarity, shortMinWins?: number, pause?: number, next?: number): BlockPolicy {
    const key = `${long}/${short}/${last}/${shortOutcome}/${lastOutcome}/${shortMinWins ?? 0}/${pause ?? 0}/${next ?? 0}`
    let policy = this.policies.get(key)
    if (!policy) {
      policy = Object.freeze(execBlockPolicy(long, short, last,shortOutcome,lastOutcome,shortMinWins,pause,next))
      this.policies.set(key, policy)
    }
    return policy
  }

  private make(parent: StrategyConfig, coordination: Coordination | undefined, stage: EvaluationStage, n?: number, policy?: BlockPolicy) {
    const suffix = policy ? policySuffix(policy) : n ?? 0
    const id = parent.id + (coordination ? "." + coordination : policy ? ".branch2" : ".branch1") + "." + stage + suffix
    let config = this.configs.get(id)
    if (!config) {
      const ancestors = parent.branch?.ancestors ?? []
      const branch = { geometryId: parent.branch?.geometryId ?? parent.id,
        ancestors: coordination ? [...ancestors, { configId: parent.id, coordination }] : [],
        ...(policy && { windows: { ...parent.branch?.windows, [stage]: policy } }),
        ...(coordination && parent.branch?.relateStart && { relateStart: parent.branch.relateStart }) }
      config = { ...parent, id, branch, stageLastN: n === undefined ? parent.stageLastN : { ...parent.stageLastN, [stage]: n } }
      this.configs.set(id, config)
      if (stage === "base" && policy) {
        const existing = this.baseConfigs.get(parent.id)
        if (existing) existing.push(config)
        else this.baseConfigs.set(parent.id, [config])
      }
    }
    return config
  }

  /** One independent Relate Set per start count. A path that already waits for losses is not delayed twice. */
  relateSets(config: StrategyConfig, stage: ChildStage): readonly StrategyConfig[] {
    if (!this.exec || config.branch?.relateStart) return [config]
    const starts = this.relateStarts(config)
    if (starts.length === 1 && starts[0] === 0) return [config]
    const key = config.id + "/relate-start"
    let sets = this.children.get(key)
    if (!sets) this.children.set(key, sets = starts.map(losses => losses ? this.withStart(config, { stage, losses }) : config))
    return sets
  }

  private withStart(config: StrategyConfig, relateStart: RelateStart): StrategyConfig {
    const id = `${config.id}~s${relateStart.losses}`
    let started = this.configs.get(id)
    if (!started) this.configs.set(id, started = { ...config, id, branch: { ...config.branch!, relateStart: Object.freeze({ ...relateStart }) } })
    return started
  }

  variants(parent: StrategyConfig, coordination: Coordination | undefined, stage: EvaluationStage): readonly StrategyConfig[] {
    const key = parent.id + "/" + (coordination ?? "") + "/" + stage
    let configs = this.children.get(key)
    if (!configs) {
      const plan = this.windowPlan(parent)
      if (plan && stage === "base") {
        configs = this.baseWindows(parent).map(window=>this.baseConfig(parent,window,true))
      } else if (plan && stage !== "base") {
        const windows = this.stageWindows(parent, stage)!
        const listed = windows.selected
        configs = []
        if (listed?.length) {
          for (const policy of this.rulesFor(listed, parent, stage))
            configs.push(this.make(parent, coordination, stage, undefined, policy))
        } else {
        const longs = new Set((windows as ExecWindows["main"]).long.map(choice => childLong(choice, parent.branch!.windows!.base!.long)))
        for (const long of longs) for (const s of windows.short) for (const l of windows.last) {
          if (long + s + l === 0) {
            configs.push(this.make(parent,coordination,stage,undefined,this.policy(0,0,0,"positive","positive")))
            continue
          }
          for (const shortOutcome of execShortOutcomesForCount(windows, s)) for (const lastOutcome of execLastOutcomesForCount(windows, l)) {
            configs.push(this.make(parent, coordination, stage, undefined, this.policy(long,s,l,shortOutcome,lastOutcome,stage === "exec" && s === 10 ? EXEC_SHORT_MIN_WINS : undefined)))
          }
        }
        }
      } else {
        const options = this.grid[stage as LegacyEvaluationStage]
        configs = (options?.length ? options : [undefined]).map(n => this.make(parent, coordination, stage, n))
      }
      this.children.set(key, configs)
    }
    return configs
  }

  choices(stage: ChildStage, previous: Coordination, config?: StrategyConfig): readonly Coordination[] {
    if (config?.execProfile) return PROFILE_CHILD_COORDINATIONS
    const choices = (config?.stepUnitPct===.1?this.tunedStages.get(tuningKey(config))?.[stage]:undefined)??this.coordinations[stage]
    if (choices?.length) return choices
    return this.exec ? BRANCH_COORDINATIONS : [previous]
  }

  baseChoices(config: StrategyConfig): readonly Coordination[] {
    if (config.execProfile) return PROFILE_BASE_COORDINATIONS
    const selected = (config.stepUnitPct===.1?this.tunedStages.get(tuningKey(config))?.base:undefined)??this.coordinations.base
    return this.exec && selected?.length ? selected : BRANCH_COORDINATIONS
  }

  get(id: string) { return this.configs.get(id) }

  /** Rebuild one saved path from current settings without enumerating its siblings. */
  restore(saved: StrategyConfig, geometry: StrategyConfig | undefined, enabled: (c: Coordination) => boolean, coordination?: Coordination): StrategyConfig | undefined {
    const branch = saved.branch
    if (!geometry || !branch || branch.geometryId !== geometry.id || !Array.isArray(branch.ancestors) ||
        branch.ancestors.length >= this.evaluationStages.length || Boolean(branch.windows) !== this.exec) return
    const plan = this.windowPlan(geometry), start = branch.relateStart
    if (start && !this.exec) return
    let entered = false
    let parent = geometry
    for (let index = 0; index <= branch.ancestors.length; index++) {
      const stage = this.evaluationStages[index]
      const previous = branch.ancestors[index - 1], before = branch.ancestors[index - 2]
      if (previous && (previous.configId !== parent.id || !enabled(previous.coordination) ||
          (before ? !this.choices(this.evaluationStages[index - 1] as ChildStage,before.coordination,geometry).includes(previous.coordination)
            : !this.baseChoices(geometry).includes(previous.coordination)))) return
      if (plan) {
        const policy = branch.windows?.[stage], windows = this.stageWindows(geometry, stage)!
        const listed = stage==="base" ? this.windows!.base.selected && selectedBaseWindows(this.windows!.base,geometry.stepUnitPct===.1?geometry.tpStep:undefined) : windows.selected
        if (!policy || !policy.lastRequiresPF ||
            (!blockRequired(policy) && (policy.pause!==undefined || policy.next!==undefined || policy.shortPolarity!=="positive" || policy.minimalPolarity!=="positive")) ||
            policy.shortMinWins !== (stage === "exec" && policy.short === 10 ? EXEC_SHORT_MIN_WINS : undefined)) return
        if (listed?.length) {
          if (!listed.some(item => matchesStep(geometry,item.tpStep) && item.long === policy.long && item.short === policy.short && item.last === policy.minimal &&
              item.shortPolarity === policy.shortPolarity && item.minimalPolarity === policy.minimalPolarity && item.pause === policy.pause && item.next === policy.next)) return
        } else {
          if (stage==="base" && policy.long===0) {
            if(blockRequired(policy)!==0 || !this.windows!.base.long.includes(0))return
          } else if (policy.pause !== undefined || policy.next !== undefined || !windows.short.includes(policy.short) || !windows.last.includes(policy.minimal) ||
              !execShortOutcomesForCount(windows,policy.short).includes(policy.shortPolarity) ||
              (blockRequired(policy)>0 && !execLastOutcomesForCount(windows,policy.minimal).includes(policy.minimalPolarity))) return
          const allowedLong = stage === "base" ? this.windows!.base.long.includes(policy.long)
            : (windows as ExecWindows["main"]).long.some(choice => childLong(choice, parent.branch!.windows!.base!.long) === policy.long)
          if (!allowedLong) return
        }
        parent = this.make(parent, previous?.coordination, stage, undefined, this.policy(policy.long,policy.short,policy.minimal,policy.shortPolarity,policy.minimalPolarity,policy.shortMinWins,policy.pause,policy.next))
      } else {
        const legacy = stage as LegacyEvaluationStage, options = this.grid[legacy], n = saved.stageLastN?.[legacy]
        if (options?.length ? n === undefined || !options.includes(n) : n !== undefined) return
        parent = this.make(parent, previous?.coordination, stage, n)
      }
      const chosen = branch.ancestors[index]?.coordination ?? coordination
      if (this.exec && stage !== "base" && chosen === "relate" && !entered) {
        entered = true
        const losses = start?.losses ?? 0
        if (start && start.stage !== stage || !this.relateStarts(geometry).includes(losses)) return
        if (losses) parent = this.withStart(parent, start!)
      }
    }
    return parent.id === saved.id && (!start || entered) ? parent : undefined
  }
}
