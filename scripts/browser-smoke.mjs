import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {TradingEngine} from '../core/engine.ts'
import {StateStore} from '../core/store.ts'
import {checkExecWindows, DEFAULT_EXEC_WINDOWS} from '../core/last-n-grid.ts'
import {DEFAULT_LOW_RANGE_SOURCES} from '../shared/cts-indications/low-range-catalog.ts'

const directory=await mkdtemp(join(tmpdir(),'ctsc-browser-')),password=randomBytes(24).toString('hex')
const listener=createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r))
const origin=`http://127.0.0.1:${port}`
const engine=new TradingEngine({symbols:['BTC-USDT'],stageLastN:{base:2,main:2,real:2},stageMinPF:{base:1,main:1,real:1},catalog:{strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:['fixed'],strategyIndicationTypes:['MA_Cross'],strategyExecWindows:DEFAULT_EXEC_WINDOWS}})
engine.processCandles('BTC-USDT',Array.from({length:900},(_,i)=>{const price=100+8*Math.sin(i/9);return {timestamp:1700000040000+i*60000,open:price,high:price,low:price,close:price,volume:1}}))
const store=new StateStore(join(directory,'cts-c.sqlite'));store.saveEngineJSON(engine.serializeState(),[{type:'fixture',reason:'Isolated deterministic UI fixture; zero exchange activity'}],engine.settings);store.close()
const transport=join(directory,'fixture-market.mjs')
await writeFile(transport,`const original=globalThis.fetch;globalThis.fetch=async(input,options={})=>{const u=new URL(String(input));if(!u.hostname.endsWith('bingx.com'))return original(input,options);if((options.method||'GET')!=='GET')throw Error('Exchange writes forbidden in UI test');if(u.pathname.endsWith('/quote/klines')){const interval=u.searchParams.get('interval')||'5m';const ms=Number(interval.slice(0,-1))*({m:60000,h:3600000,d:86400000}[interval.slice(-1)]);const end=Number(u.searchParams.get('endTime')||Date.now());const last=Math.floor(end/ms)*ms;const n=Number(u.searchParams.get('limit')||200);const data=Array.from({length:n},(_,i)=>{const time=last-(n-1-i)*ms;const close=100+8*Math.sin(time/ms/9);return {time,open:close,high:close+.2,low:close-.2,close,volume:100}});return Response.json({code:0,data})}if(u.pathname.includes('/quote/'))return Response.json({code:0,data:['BTC','ETH','SOL','XRP','BCH'].map(s=>({symbol:s+'-USDT',price:'100',time:Date.now()}))});throw Error('Private exchange request forbidden in UI test')};`)
let child,browser,logs=''
try{
 child=spawn(process.execPath,['scripts/start-server.mjs'],{env:{...process.env,NODE_OPTIONS:`--import=${transport}`,HOSTNAME:'127.0.0.1',CTS_HOST:'127.0.0.1',PORT:String(port),NODE_ENV:'production',CTS_DATA_DIR:directory,CTS_ADMIN_PASSWORD:password,BINGX_X02_KEY:'',BINGX_X02_SECRET:'',BINGX_X02_API_KEY:'',BINGX_X02_API_SECRET:'',BINGX_X01_KEY:'',BINGX_X01_SECRET:'',BINGX_X01_API_KEY:'',BINGX_X01_API_SECRET:''},stdio:['ignore','pipe','pipe']})
 child.stdout.on('data',b=>logs=(logs+b).slice(-10000));child.stderr.on('data',b=>logs=(logs+b).slice(-10000))
 for(let i=0;i<200;i++){if(child.exitCode!==null)throw Error(logs);try{if((await fetch(origin+'/api/health')).ok)break}catch{}if(i===199)throw Error('Browser server startup timeout');await new Promise(r=>setTimeout(r,100))}
 const executablePath=process.env.CTS_CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined)
 browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox']})
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[]
 page.on('pageerror',error=>errors.push(error.message))
 page.on('console',message=>{if(/Encountered two children with the same key|unique ["']key["'] prop/.test(message.text()))errors.push(message.text())})
 await page.goto(origin)
 await page.getByLabel('Workspace password').fill(password);await page.getByRole('button',{name:'Open workspace'}).click()
 await page.getByRole('heading',{name:'Stage diagnostics'}).waitFor()
 const diagnostics=page.locator('section').filter({has:page.getByRole('heading',{name:'Stage diagnostics',exact:true})}).last()
 for(const name of ['Validated PF','Later PF','Executed paper PF']) await diagnostics.getByRole('columnheader',{name,exact:true}).waitFor()
 const breakdown=diagnostics.getByText('PF by stage and TP step',{exact:true})
 await breakdown.click()
 for(const name of ['TP step','Mean default floor','Mean effective floor','Loss-weighted floor']) await diagnostics.getByRole('columnheader',{name,exact:true}).waitFor()
 await breakdown.click()
 assert.equal(await page.getByLabel('Public market quotes',{exact:true}).count(),1,'one market tape after initial render')
 // This fixture starts before any Exec-qualified Sets have reached funded Live.
 await page.getByRole('button',{name:'Strategy lab',exact:true}).click()
 const main=page.getByLabel('Main completed samples',{exact:true})
 await page.getByRole('button',{name:'Prepare Tactic + Inverse',exact:true}).click()
 await page.getByLabel('Independent indication source configurations',{exact:true}).selectOption(['tactic-dca-bounce-8-percent-0.5-1-0.25','inverse-known-ema-9-21'])
 await page.getByLabel('Micro normal processing',{exact:true}).uncheck()
 await page.getByLabel('Micro trailing processing',{exact:true}).uncheck()
 await page.getByLabel('Live entries',{exact:true}).selectOption('real-mirror')
 const overall=page.getByLabel('Overall volume ratio',{exact:true});await overall.focus();await overall.press('ArrowRight')
 const weight=page.getByRole('slider',{name:'Indication type · Inverse volume ratio',exact:true});await weight.focus();await weight.press('Home');for(let i=0;i<19;i++)await weight.press('ArrowRight')
 const rangeWeight=page.getByRole('slider',{name:'Range · Micro volume ratio',exact:true});await rangeWeight.focus();await rangeWeight.press('Home');for(let i=0;i<14;i++)await rangeWeight.press('ArrowRight')
 const blockAuto=page.getByLabel('Evaluate each Block increase automatically',{exact:true})
 assert.equal(await blockAuto.isChecked(),false)
 await blockAuto.check()
 await page.getByLabel('Block Auto recent observations',{exact:true}).fill('12')
 await page.getByLabel('Block Auto minimum observations',{exact:true}).fill('6')
 await main.fill('7');await page.getByLabel('Axis budget ratio',{exact:true}).fill('1.5');await page.getByLabel('TP distance factor',{exact:true}).fill('1.2');await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const saved=(await (await page.request.get(origin+'/api/terminal')).json()).settings;assert.equal(saved.mainEvalPosCount,'7');assert.equal(saved.axisVolumeRatio,'1.5');assert.equal(saved.strategyTpFactor,'1.2');assert.equal(saved.execEndWindow,'20');assert.deepEqual(JSON.parse(saved.execEndCounts),[5,10,20]);await page.getByRole('heading',{name:'Coordination versus Normal'}).waitFor()
 assert.equal(saved.liveEntryMode,'real-mirror');assert.deepEqual(new Set(JSON.parse(saved.strategyIndicationSources)),new Set(['tactic-dca-bounce-8-percent-0.5-1-0.25','inverse-known-ema-9-21']));assert.deepEqual(JSON.parse(saved.strategyProcessingByRange),{Micro:{normal:false,trailing:false}});assert.equal(JSON.parse(saved.relationalVolumeRatios).overall,1.1)
 assert.equal(JSON.parse(saved.relationalVolumeRatios).indicationTypes.inverse,2);assert.equal(JSON.parse(saved.relationalVolumeRatios).ranges.micro,1.5)
 assert.deepEqual([saved.blockAutoEnabled,saved.blockAutoLastN,saved.blockAutoMinSamples],['true','12','6'])
 if(process.env.CTS_UI_OUTPUT){await mkdir(process.env.CTS_UI_OUTPUT,{recursive:true});await page.screenshot({path:join(process.env.CTS_UI_OUTPUT,'strategy-settings.png'),fullPage:true})}
 await main.fill('9');await page.waitForTimeout(5500);assert.equal(await main.inputValue(),'9')
 await page.getByRole('button',{name:'Discard unsaved strategy changes'}).click();assert.equal(await main.inputValue(),'7')
 await page.getByLabel('Import strategy configuration JSON').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('{"apiSecret":"forbidden"}')})
 await page.getByRole('alert').filter({hasText:'unsupported fields'}).waitFor()
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export JSON',exact:true}).first().click();await download
 await page.getByLabel('Completed candles').selectOption('500')
 await page.getByRole('button',{name:'Run replay',exact:true}).click()
 await page.getByText('Training / holdout',{exact:true}).waitFor({timeout:30000})
 assert.match(await page.getByRole('table').last().innerText(),/Training/)
 await page.getByRole('button',{name:'Positions',exact:true}).click();await page.getByRole('heading',{name:'Position ledger'}).waitFor()
 await page.getByRole('heading',{name:'Simulation versus exchange',exact:true}).waitFor()
 assert.ok(await page.getByText('New entries require verified maximum leverage',{exact:true}).isVisible())
 await page.getByRole('button',{name:'Activity',exact:true}).click();await page.getByRole('heading',{name:'Event stream'}).waitFor()
 await page.getByRole('button',{name:'Connections',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Verify & start x02'}).isEnabled(),false)
 await page.getByLabel('Trading connection',{exact:true}).selectOption('bingx-x01');await page.getByRole('heading',{name:'X01 execution control',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Verify & start x01 mainnet'}).isEnabled(),false)
 await page.getByRole('button',{name:'Strategy lab',exact:true}).click();await page.getByLabel('Exec → Live minimum PF',{exact:true}).fill('1.2')
 // A new connection runs on the static step geometry: the step, the stop limit and the range floors are saved with the rest.
 await page.getByText(/Step 1 for both TP and SL/).waitFor()
 assert.equal(await page.getByLabel('Max SL ÷ TP ratio',{exact:true}).inputValue(),'2.5')
 await page.getByLabel('Max SL ÷ TP ratio',{exact:true}).fill('1.8')
 await page.getByLabel('Micro minimum PF',{exact:true}).fill('1.05')
 await page.getByRole('button',{name:'Save configuration',exact:true}).click();await page.getByText('Strategy configuration saved to x01.',{exact:true}).waitFor()
 const x01=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x01')).json()).settings
 assert.equal(x01.execMinPF,'1.2')
 assert.deepEqual([x01.strategyGeometry,x01.stepUnitPct,x01.strategyMaxSlTpRatio],['steps','0.1','1.8'])
 assert.equal(JSON.parse(x01.rangeMinPF).Micro,1.05)
 assert.equal(x01.strategyExecSingleEntry,'false')
 assert.equal((await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings.mainEvalPosCount,'7')
 await page.getByLabel('Trading connection',{exact:true}).selectOption('bingx-x02');await page.getByLabel('Main completed samples',{exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('input[type=number]')!==null)

 await page.getByRole('button',{name:'Micro + Low-Range',exact:true}).click()
 assert.equal(await page.getByLabel('Auto PF',{exact:true}).isChecked(),true)
 assert.equal(await page.getByLabel('Auto PF method',{exact:true}).inputValue(),'set-history')
 assert.equal(await page.getByLabel('Record trades and 10-second history',{exact:true}).isChecked(),true)
 assert.equal(await page.getByLabel('Micro / Low-Range trail width factor',{exact:true}).inputValue(),'0.5')
 await page.getByLabel('Positions per Block round',{exact:true}).fill('4')
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const micro=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.deepEqual(JSON.parse(micro.strategyEnabledRanges),['Micro','Low-Range'])
 assert.deepEqual(JSON.parse(micro.strategyTpSteps),[2,3,4,5])
 assert.deepEqual(JSON.parse(micro.strategySlRatios),Array.from({length:15},(_,i)=>(i+2)/10))
 assert.deepEqual(JSON.parse(micro.strategySignalTimeframes),[1/6,1])
 assert.equal(micro.blockBehavior,'rounds');assert.equal(micro.blockSize,'4');assert.equal(micro.autoPfEnabled,'true')

 await page.getByRole('button',{name:'Prepare Low-Range indications',exact:true}).click()
 const lowRangeSources=DEFAULT_LOW_RANGE_SOURCES.slice(0,2)
 await page.getByLabel('Low-Range source configurations',{exact:true}).selectOption(lowRangeSources)
 const dynamicTrailing=page.getByRole('button',{name:'Dynamic trailing',exact:true})
 const fixedTrailing=page.getByRole('button',{name:'Fixed-distance trailing',exact:true})
 assert.equal(await dynamicTrailing.getAttribute('aria-pressed'),'true')
 await fixedTrailing.click()
 await page.getByRole('checkbox',{name:'Relate',exact:true}).check()
 await page.getByLabel('Relate steps N (most increases)',{exact:true}).fill('10')
 await page.getByLabel('Step rule',{exact:true}).selectOption('wins')
 await page.getByRole('checkbox',{name:'Size from a few recent returns (Auto)',exact:true}).check()
 await page.getByLabel('Relate Auto minimum returns',{exact:true}).fill('12')
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const lowRange=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.deepEqual(JSON.parse(lowRange.strategyIndicationTypes),['Low-Range'])
 assert.deepEqual(JSON.parse(lowRange.strategyEnabledRanges),['Low-Range'])
 assert.deepEqual(JSON.parse(lowRange.strategyLowRangeSources),lowRangeSources)
 assert.ok(JSON.parse(lowRange.strategyExitModes).includes('trailing-fixed'))
 assert.deepEqual([lowRange.relateEnabled,lowRange.relateSteps],['true','10'])
 assert.deepEqual([lowRange.relateStepMode,lowRange.relateAutoEnabled,lowRange.relateAutoMinSamples],['wins','true','12'])

 await page.getByLabel('Stage progression',{exact:true}).selectOption('exec-branches')
 const endCounts=page.getByText('Exec End Long windows',{exact:true}).locator('xpath=ancestor::fieldset[1]')
 assert.deepEqual(await Promise.all(['5','10','20'].map(n=>endCounts.getByRole('button',{name:n,exact:true}).getAttribute('aria-pressed'))),['true','true','true'])
 assert.ok(await page.getByText(/Every qualified Exec configuration continues into its own Live lane/).isVisible())
 const trendDca=page.getByRole('checkbox',{name:'Trend + DCA execution profile',exact:true})
 assert.ok(await trendDca.isChecked())
 assert.ok(await page.getByRole('checkbox',{name:'Parabolic SAR + DCA execution profile',exact:true}).isChecked())
 await page.getByLabel('Exec → Live minimum PF',{exact:true}).fill('1.15')
 await page.getByText('Independent Last-N Sets',{exact:true}).click()
 // The buttons of a group toggle and the last selected one cannot be removed. A test that needs an exact selection therefore adds what it
 // needs first and removes the rest afterwards, so it holds whatever window grid a connection starts with.
 const pressed=group=>group.getByRole('button').evaluateAll(buttons=>buttons.filter(button=>button.getAttribute('aria-pressed')==='true').map(button=>button.textContent.trim()))
 const choose=async(group,names,on=true)=>{for(const name of names){const button=group.getByRole('button',{name,exact:true});if(((await button.getAttribute('aria-pressed'))==='true')!==on)await button.click()}}
 // The current default is an exact stage-specific shortlist, NOT Stable-05.
 // Check the persisted policy, the visible signed TP row and an actual Pause edit,
 // rather than comparing projected grid buttons to a different preset.
 const baseline=checkExecWindows(DEFAULT_EXEC_WINDOWS)
 const readWindows=async()=>JSON.parse((await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings.strategyExecWindows)
 assert.deepEqual(await readWindows(),baseline)
 assert.equal(await page.getByRole('group',{name:/^Main Short(?:\s+Select all)?$/}).count(),0,'exact rows must not expose destructive grid toggles')
 assert.deepEqual(baseline.main.short,[0,4,8,12])
 const mainSection=page.locator('section').filter({has:page.getByRole('button',{name:'Replace Main exact windows with Stable-05 grid',exact:true})}).last()
 await mainSection.getByText('5 exact windows · edit Pause',{exact:true}).click()
 assert.ok(await mainSection.getByText('TP 1 (0.1% steps) · Long 20 · Short 4 negative · Last 2 positive',{exact:false}).isVisible())
 const pause=page.getByLabel('Main Pause 3',{exact:true})
 assert.equal(await pause.inputValue(),'3')
 await pause.selectOption('5')
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const edited=structuredClone(baseline)
 edited.main.selected[2].pause=5
 assert.deepEqual(await readWindows(),edited,'only the edited independent Pause row should change')
 await page.reload()
 await page.getByRole('button',{name:'Strategy lab',exact:true}).click()
 await page.getByText('Independent Last-N Sets',{exact:true}).click()
 await page.getByRole('button',{name:'Replace Main exact windows with Stable-05 grid',exact:true}).waitFor()
 await mainSection.getByText('5 exact windows · edit Pause',{exact:true}).click()
 assert.equal(await page.getByLabel('Main Pause 3',{exact:true}).inputValue(),'5','the exact Pause survives a browser reload')
 await page.getByRole('button',{name:'Replace Main exact windows with Stable-05 grid',exact:true}).click()
 assert.deepEqual(await pressed(page.getByRole('group',{name:/^Main Short(?:\s+Select all)?$/})),['5','10','20'])
 assert.equal(await page.getByRole('button',{name:'Replace Exec exact windows with Stable-05 grid',exact:true}).count(),1,'one stage switch must not flatten siblings')
 // The legacy grid remains available by explicit choice. Test its controls
 // and save behavior against its own contract.
 await page.getByRole('button',{name:'Stable-05 grid',exact:true}).click()
 const thirty=page.getByRole('button',{name:'30',exact:true})
 const execLong=page.getByRole('group',{name:/^Exec Long/})
 assert.deepEqual(await pressed(execLong),['No Long'])
 assert.deepEqual(await pressed(page.getByRole('group',{name:/^Main Short/}).first()),['5','10','20'])
 for(const stage of ['Real','Exec']) assert.deepEqual(await pressed(page.getByRole('group',{name:new RegExp(`^${stage} Short`)}).filter({has:thirty})),['5','10','20'])
 assert.deepEqual(await pressed(page.getByRole('group',{name:/^Exec Last(?:\s+Select all)?$/})),['1'])
 assert.deepEqual(await pressed(page.getByRole('group',{name:/^Exec Last outcomes(?:\s+Select all)?$/})),['negative'])
 // Per-count outcomes must coexist with the stage fallback, and removed
 // counts must remove only their own override before the next save.
 const execLast=page.getByRole('group',{name:/^Exec Last(?:\s+Select all)?$/})
 await choose(execLast,['2','3'])
 await choose(page.getByRole('group',{name:/^Exec Last 2 outcomes(?:\s+Select all)?$/}),['positive'])
 await choose(page.getByRole('group',{name:/^Exec Last 3 outcomes(?:\s+Select all)?$/}),['positive'])
 await choose(execLast,['3'],false)
 await choose(execLong,['Base Long'])
 await choose(execLong,['No Long'],false)
 for(const stage of ['Real','Exec']){
  const short=page.getByRole('group',{name:new RegExp(`^${stage} Short`)}).filter({has:thirty})
  await choose(short,['30'])
  await choose(page.getByRole('group',{name:new RegExp(`^${stage} Short 30 outcomes`)}),['positive','negative'])
 }
 await page.getByRole('button',{name:'Prepare Signals preset',exact:true}).click()
 await page.getByLabel('Signals source configurations',{exact:true}).selectOption(['sig-ema-cross-s','sig-coord-v2-r80-n3-i3-bzikk5k'])
 await page.getByLabel('Signals gate return drawdown limit (pp; 0 = disabled)',{exact:true}).fill('2.5')
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const signals=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.equal(signals.strategyExecSingleEntry,'false')
 assert.deepEqual(JSON.parse(signals.strategyIndicationTypes),['Signals'])
 assert.deepEqual(JSON.parse(signals.strategySignalsSources),['sig-ema-cross-s','sig-coord-v2-r80-n3-i3-bzikk5k'])
 assert.equal(signals.signalsMaxWindowDrawdownPct,'2.5');assert.equal(signals.stageGateMode,'exec-branches');assert.equal(signals.execMinPF,'1.15')
 const savedWindows=JSON.parse(signals.strategyExecWindows)
 assert.deepEqual(savedWindows.exec.long,['inherit'])
 assert.deepEqual(savedWindows.exec.last,[1,2])
 assert.deepEqual(savedWindows.exec.lastOutcomesByCount,{'2':['positive','negative']})
 assert.deepEqual(savedWindows.base.long,[10,20,30,40,50,60])
 assert.deepEqual(savedWindows.base.shortOutcomesByCount,{'4':['negative'],'8':['negative'],'12':['positive','negative']})
 for(const stage of ['real','exec']){
  assert.deepEqual(savedWindows[stage].short,[5,10,20,30])
  assert.deepEqual(savedWindows[stage].shortOutcomesByCount['30'],['positive','negative'])
  assert.deepEqual(savedWindows[stage].lastOutcomes,['negative'],'the negative last close of a new connection survives a save')
 }
 assert.deepEqual([signals.strategyTrendDcaEnabled,signals.strategySarDcaEnabled],['true','true'])
 await page.getByLabel('Filter Signals sources',{exact:true}).fill('unmatched-no-source')
 assert.equal(await page.getByLabel('Signals source configurations',{exact:true}).locator('option').count(),2)

 await page.getByText('RSI and Parabolic SAR',{exact:true}).click()
 await page.getByRole('button',{name:'Prepare RSI and SAR thin preset',exact:true}).click()
 await page.getByLabel('RSI configurations',{exact:true}).selectOption(['rsi-reclaim-5-25','rsi-mom-14-25'])
 await page.getByLabel('Parabolic SAR configurations',{exact:true}).selectOption(['parabolic-sar-0.005-0.1','sar-fast'])
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const oscillator=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.deepEqual(JSON.parse(oscillator.strategyIndicationSources),['rsi-reclaim-5-25','rsi-mom-14-25','parabolic-sar-0.005-0.1','sar-fast'])
 assert.deepEqual(JSON.parse(oscillator.strategyStopDistancePcts),[.1,.15])
 assert.deepEqual(JSON.parse(oscillator.strategyTrailDistancePcts),[.05,.1])
 await page.getByRole('button',{name:'Prepare Trend + DCA replay preset',exact:true}).click()
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const dca=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.deepEqual([dca.historyCandles,dca.dcaDistancePct,dca.dcaMultiplier],['14400','0.25','0.5'])
 assert.deepEqual([dca.strategyTrendDcaEnabled,dca.strategySarDcaEnabled],['false','false'])
 assert.deepEqual(JSON.parse(dca.strategyExecWindows).exec.short,[4])
 const replay=page.getByRole('region',{name:'Historical replay study'})
 await replay.getByLabel('VST demo market feed',{exact:true}).uncheck()
 await replay.getByLabel('Completed candles').selectOption('500')
 const replayResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/terminal/replay')
 await replay.getByRole('button',{name:'Run replay',exact:true}).click()
 const replayResult=await (await replayResponse).json()
 assert.equal(replayResult.success,true,replayResult.error)
 assert.equal(replayResult.source,'bingx:public')
 assert.ok(replayResult.progression.some(row=>row.stage==='exec'&&row.postStage))
 await replay.getByRole('heading',{name:'Saved stage progression on holdout'}).waitFor()
 await replay.getByRole('columnheader',{name:'Post-stage PF / settled',exact:true}).waitFor()
 assert.ok(replayResult.progression.find(row=>row.stage==='executed').indications.some(row=>row.source==='Trend'))
 await replay.getByText('Exec orders by indication',{exact:true}).click()
 await replay.getByRole('columnheader',{name:'Executed PF',exact:true}).waitFor()
 assert.equal(await replay.getByRole('columnheader',{name:'Cash PF',exact:true}).count(),2)
 await replay.getByText(/^bingx:public ·/).waitFor()

 await page.getByRole('button',{name:'Prepare Trend + SAR reference',exact:true}).click()
 assert.ok(await page.getByText(/Every qualified Exec configuration continues into its own Live lane/).isVisible())
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const reference=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.deepEqual([reference.historyCandles,reference.strategyExecSingleEntry,reference.strategyTrendDcaEnabled,
   reference.strategySarDcaEnabled,reference.strategySar04DcaEnabled],['14400','false','true','true','false'])
 assert.deepEqual(JSON.parse(reference.strategyEnabledRanges),['Minimal'])

 await page.getByRole('button',{name:'Prepare qualified Trend replay',exact:true}).click()
 await page.getByText(/Paper replay defaults prepared for Trend/).waitFor()
 await page.getByRole('button',{name:'Save configuration',exact:true}).click()
 await page.getByText('Strategy configuration saved to x02.',{exact:true}).waitFor()
 const qualifiedTrend=(await (await page.request.get(origin+'/api/terminal?connection=bingx-x02')).json()).settings
 assert.deepEqual(JSON.parse(qualifiedTrend.execEndCounts),[5,10,20])
 assert.deepEqual(JSON.parse(qualifiedTrend.tpEndWindows),Object.fromEntries([10,12,16,20].map(step=>[step,{exec:5,live:5}])))
 assert.deepEqual(JSON.parse(qualifiedTrend.strategyExecWindows).main.short,[0,4])

 await page.getByRole('button',{name:'Integrations',exact:true}).click();await page.getByLabel('Search integrations').fill('unmatched');await page.getByText('No integration matches this search.').waitFor()
 await page.getByRole('button',{name:'Command center',exact:true}).click()
 await page.getByRole('heading',{name:'Execution comparison',exact:true}).waitFor()
 await page.getByRole('rowheader',{name:'exec',exact:true}).waitFor()
 assert.equal(await page.getByLabel('Public market quotes',{exact:true}).count(),1,'view, settings and connection changes must retain exactly one market tape')
 if(process.env.CTS_UI_OUTPUT){await mkdir(process.env.CTS_UI_OUTPUT,{recursive:true});await page.screenshot({path:join(process.env.CTS_UI_OUTPUT,'desktop.png'),fullPage:true})}
 await page.setViewportSize({width:390,height:844})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'mobile page must not overflow horizontally')
 if(process.env.CTS_UI_OUTPUT)await page.screenshot({path:join(process.env.CTS_UI_OUTPUT,'mobile.png'),fullPage:true})
 await page.reload();await page.getByRole('heading',{name:'Stage diagnostics'}).waitFor()
 await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.getByLabel('Workspace password').waitFor()
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({browserPassed:true,views:6,settingsSave:true,connectionIsolation:true,factorsRoundTrip:true,relationalVolumeSliders:true,microPresetRoundTrip:true,signalsPresetRoundTrip:true,exactWindowsRoundTrip:true,stageGridIsolation:true,signedLastOverrides:true,matchedComparisonUi:true,maximumLeveragePolicyUi:true,unsavedDraft:true,importExport:true,replayUiApiData:true,mobileWidth:390,errors,syntheticFixture:true,exchangeWrites:0}))
}finally{
 await browser?.close()
 if(child&&child.exitCode===null){const exit=once(child,'exit');child.kill('SIGTERM');await exit}
 await rm(directory,{recursive:true,force:true})
}
