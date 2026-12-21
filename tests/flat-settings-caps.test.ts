import assert from 'node:assert/strict'
import {test} from 'node:test'
import {applyFlatSettings} from '../core/flat-settings'
import {DEFAULT_ENGINE_SETTINGS} from '../core/engine'

test('legacy notional caps are ignored when saved flat settings are loaded',()=>{
  const {settings,input}=applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS),{
    volumeFactor:.35,maxOrderNotional:10,maxOpenNotional:250,
  },{symbolCount:50,historyCandles:1440})
  assert.equal(settings.volumeFactor,.35)
  assert.equal('maxOrderNotional' in settings,false)
  assert.equal('maxOpenNotional' in settings,false)
  assert.equal('maxOrderNotional' in input,false)
  assert.equal('maxOpenNotional' in input,false)
})

test('wallet-derived base notionals survive flat settings validation despite floating-point step precision',()=>{
  const current={...structuredClone(DEFAULT_ENGINE_SETTINGS),baseNotional:470_889.7664}
  const {settings}=applyFlatSettings(current,{symbolCount:50,historyCandles:17_280,volumeFactor:.01},
    {symbolCount:50,historyCandles:17_280})
  assert.equal(settings.baseNotional,470_889.7664)
  assert.throws(()=>applyFlatSettings({...current,baseNotional:470_889.7664005},{symbolCount:50},
    {symbolCount:50,historyCandles:17_280}),/valid offline base notional/)
})
