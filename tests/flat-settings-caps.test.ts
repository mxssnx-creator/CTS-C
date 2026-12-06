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
