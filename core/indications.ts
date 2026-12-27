export const CORE_INDICATIONS = ["MA_Cross", "RSI_Band", "MACD_Signal", "Bollinger_Bounce"] as const
export const FLOW_INDICATIONS = ["VWAP_Reclaim","VWAP_Fade","CMF_Trend","CMF_Reversal","Keltner_Reclaim","Keltner_Impulse","Squeeze_Release","Volume_Exhaustion"] as const
export const ACTIVE_INDICATIONS = [...FLOW_INDICATIONS,"Trend","Break","Break_Volume","Trend_Efficiency"].map(name=>"Active_"+name)
export const TECHNICAL_INDICATIONS = [...FLOW_INDICATIONS,...ACTIVE_INDICATIONS,"Micro_Wick","Micro_Drive","Micro_Break_2","Micro_TrendBreak_2","Micro_ActivityBreak_2","Trend","Trend_ADX","Trend_Efficiency","Trend_Fade","Break","Break_ATR","Break_Volume","Break_Retest","Break_Reversal","Break_Continuation"] as const
export const LEGACY_INDICATIONS = [...CORE_INDICATIONS,"MA_Inverse","Trend_Pullback","RSI_Momentum","Bollinger_Breakout",...TECHNICAL_INDICATIONS,"Tactic","Inverse"] as const
export const INDICATIONS = [...LEGACY_INDICATIONS,"Signals","Low-Range","Trend-Reversal"] as const

export const CORE_SIGNAL_PERIODS = [0,5,8,10,14,20,30,40,60] as const
const commonTypes = new Set<string>([...CORE_INDICATIONS,"MA_Inverse","Trend_Pullback","RSI_Momentum","Bollinger_Breakout"])
export function indicationPeriods(type:string,technical:readonly number[],common:readonly number[]):readonly number[] {
  if ((TECHNICAL_INDICATIONS as readonly string[]).includes(type)) return technical
  if (!commonTypes.has(type)) return [20]
  return [...new Set(common.map(period=>period || (type === "RSI_Band" ? 14 : 20)))]
}
