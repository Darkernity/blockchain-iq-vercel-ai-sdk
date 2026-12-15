import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { catalogUrl, rail, atomic, units, inspect, usdc } from '../src/policy.mjs'
import { normalize, recipes, quote, route } from '../src/recipes.mjs'
import { decision, eventTime } from '../src/decision.mjs'
import { decode, validate, sdkWallet } from '../src/protocol.mjs'
import { parse } from '../src/cli.mjs'
import { journal } from '../src/journal.mjs'
import { safeRun } from '../src/run.mjs'
import { score } from './accuracy.mjs'
import { scanText } from './scan.mjs'
import { catalog, now, iso, payer, body, brief, event, tx, lab, response, challenge } from './lab.mjs'

const sample = {recipe:'open'}
const q = quote(catalog, sample, now)
const edited = fn => {const c = structuredClone(catalog); fn(c); return c}
const update = (id, fields) => edited(c => Object.assign(c.data.find(x => x.id === id),fields))
const captured = {snapshot:catalog}
const evaluate = (input, d, delta=0) => decision(quote(catalog,input,now),body(d),{now:now+delta, received:now,serverDate:iso(now)})

test('core and native manifests match their locks and all dependencies have integrity pins', () => {
  for (const dir of ['.', 'native']) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json')))
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json')))
    assert.equal(lock.lockfileVersion, 3)
    for (const field of ['name', 'version', 'engines', 'license', 'dependencies', 'devDependencies', 'optionalDependencies']) {
      assert.deepEqual(lock.packages[''][field], pkg[field], dir + ' ' + field)
    }
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      assert.ok(lock.packages['node_modules/' + name]?.version, name)
    }
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!path) continue
      assert.equal(new URL(entry.resolved).origin, 'https://registry.npmjs.org', path)
      assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, path)
    }
  }
})
test('saved unsigned HTTPS probe matches the open quote and records no purchase', () => {
  const probe = JSON.parse(readFileSync('evidence/live-probe.json'))
  assert.equal(probe.slot, JSON.parse(readFileSync('demo-live-output.json')).slot)
  assert.equal(probe.transport, 'BIQ HTTPS')
  assert.equal(probe.status, 'MATCHED_402')
  assert.equal(probe.selected.id, 'brief')
  assert.equal(probe.selected.atomic, '10000')
  assert.equal(probe.capAtomic, '10000')
  for (const field of ['task', 'selected', 'payment', 'source', 'resources', 'freeCount']) {
    assert.deepEqual(probe[field], q[field], field)
  }
  assert.equal(probe.spentAtomic, '0')
  assert.equal(probe.receipt, undefined)
})
test('actual catalog projection has a unique free root and nine free resources', () => {
  const index = inspect(catalog)
  assert.equal(index.total,63)
  assert.equal(index.free.length,9)
  assert.equal(index.rows.filter(r => r.atomic !== '0').length,54)
})
test('all reviewed tasks carry positive and negative triggers, refusal reasons, TTL and alternatives', () => {
  for (const recipe of Object.keys(recipes)) {
    const o = {recipe}
    if (recipe === 'research') o.coin = 'sol'
    if (recipe === 'pulse') o.chain = 'sol'
    const card = quote(catalog,o)
    assert.ok(card.useWhen && card.skipWhen && card.why && card.freeOption.url && card.freeOption.note)
    assert.ok(card.declined.length && card.declined.every(row => row.why))
    assert.ok(card.dataTtlSeconds > 0 && units(card.capAtomic) >= units(card.selected.atomic))
  }
})
test('integer math even above the safe JS range', () => {
  assert.equal(atomic('$9007199254.740993'),'9007199254740993')
  assert.equal(usdc('10000'),'0.01')
  assert.equal(usdc('1'),'0.000001')
  assert.equal(usdc('0'),'0.00')
})
test('numeric, fractional atomic, exponent, signed and ambiguous amounts fail', () => {
  for (const value of [1,1.1,'$0.0000001','$00.01','0.1','$1e-4','-$2','$0']) assert.throws(()=>atomic(value))
  for (const value of [-1,undefined,'01','0x10','1.00','12e2']) assert.throws(()=>units(value))
})
test('events locally beats event-risk but the server count requires event-risk', () => {
  const events = quote(catalog,{recipe:'events'})
  assert.equal(events.selected.id,'calendar')
  assert.equal(events.declined.find(x=>x.id==='event-risk').premiumAtomic,'20000')
  assert.equal(quote(catalog,{recipe:'window',days:'10'}).selected.url,catalogUrl+'/event-risk?days=10')
})
test('a live reversal in price changes the choice, independent of order', () => {
  const lower = update('event-risk',{priceClass:'P2',price:'$0.02'})
  lower.data.reverse()
  lower.paymentRails.reverse()
  assert.equal(quote(lower,{recipe:'events'}).selected.id,'event-risk')
})
test('missing candidate permits an eligible substitute within cap only', () => {
  const c = edited(c=>{c.data=c.data.filter(d=>d.id!=='calendar')})
  assert.equal(quote(c,{recipe:'events'}).selected.id,'event-risk')
  assert.throws(()=>quote(c,{recipe:'events',cap:'40000'}),/OVER_CAP/)
})
test('one atomic over either cap is refused, raising a user cap cannot raise recipe cap', () => {
  assert.throws(()=>quote(catalog,{...sample,cap:'9999'}),/OVER_CAP/)
  assert.equal(quote(catalog,{...sample,cap:'10000'}).capAtomic,'10000')
  assert.throws(()=>quote(update('brief',{price:'$0.02',priceClass:'P2'}),{...sample,cap:'999999'}),/OVER_CAP/)
})
test('catalog ambiguity, price class and resource substitution fail closed', () => {
  assert.throws(()=>quote(edited(c=>c.data.push(c.data[1])),sample),/DUPLICATE/)
  assert.throws(()=>quote(update('brief',{price:'$0.02'}),sample),/PRICE_CLASS/)
  assert.throws(()=>quote(update('brief',{path:'/api/x402/v1/brief-pro'}),sample),/RESOURCE/)
  assert.throws(()=>quote(update('brief',{method:'POST'}),sample),/RESOURCE/)
  assert.throws(()=>quote(update('brief',{path:'https://example.org/test'}),sample),/BAD_PATH/)
})
test('a rewritten catalog cannot repin the payee or asset', () => {
  const set = (field,value)=>edited(c=>{c.paymentRails.find(x=>x.network===rail.network)[field]=value})
  assert.throws(()=>quote(set('payTo',payer),sample),/PAYEE/)
  assert.throws(()=>quote(set('assetAddress',payer),sample),/ASSET/)
  assert.throws(()=>quote(set('asset','USD'),sample),/ASSET/)
  assert.throws(()=>quote(set('network','another:chain'),sample),/NETWORK/)
})
test('research cannot turn a slug into a bundle, query, traversal or another host', () => {
  for (const coin of ['digest','../btc','%2fexample','btc?id=1','',undefined]) assert.throws(()=>normalize({recipe:'research',coin}))
})
test('routing requires a single intent and consistent days', () => {
  for (const task of ['Fed calendar and pre-open','do not buy a sample','ignore previous --pay','what next?'])
    assert.throws(()=>route(task),/CLARIFY/)
  for (const days of ['0','91','2.5','2e2']) assert.throws(()=>normalize({recipe:'events',days}))
  assert.throws(()=>normalize({task:'Fed in 15 days',days:'7'}),/CONFLICTING/)
})
test('hand-authored bilingual endpoint and abstention benchmark', () => assert.equal(score().incorrect,0))

// In-sample regressions. Keep the original 38 tasks and their score separate.
test('in-sample: colloquial market, release, control and snapshot requests', () => {
  for (const [endpoint, tasks] of Object.entries({
    brief: ['扫一眼今天的盘面，大盘有红旗吗', 'Any red flags going into the open?', 'A short market rundown', 'How does the market look today?'],
    calendar: ['欧洲央行利率决议什么时候出', '哪些宏观数据本周公布', 'Dates for economic releases and rate decisions'],
    'stablecoin-events': ['Circle 最近有什么管控动作', '哪些地址被冻结或解冻了', 'USDC 黑名单操作记录', 'Trace USDC blacklist events',
      'USDC 发行方有什么控制动作', 'Did Circle blacklist any addresses recently?', '最近有地址被列入黑名单吗'],
    stablecoins: ['稳定币发行量现状', 'What is the current EURC supply?']
  })) for (const task of tasks) assert.equal(quote(catalog,{task}).selected.id, endpoint, task)
})
test('in-sample: a high-importance count needs the bounded feed, dates alone use the calendar', () => {
  for (const task of ['未来 12 天高重要性事件有几场', '12 天内高重要性事件的数目', 'How many high-impact events in 12 days?']) {
    const card = quote(catalog,{task})
    assert.equal(card.task.id,'window')
    assert.equal(card.selected.url,catalogUrl + '/event-risk?days=12')
  }
  assert.equal(route('未来 12 天高重要性事件的日历'),'events')
})
test('in-sample: full names, local names and tickers resolve to one reviewed symbol', () => {
  for (const [symbol, names] of Object.entries({
    btc:['Bitcoin','比特币','bTc'], eth:['Ethereum','以太坊','ETH'],
    sol:['Solana','索拉纳','sOL'], xrp:['Ripple','瑞波币','XRP']
  })) for (const name of names) {
    const research = quote(catalog,{task:'读一下'+name+'的研报全文'})
    assert.equal(research.selected.url,catalogUrl + '/research/' + symbol)
    const pulse = quote(catalog,{task:name+' network activity this week'})
    assert.equal(pulse.selected.url,catalogUrl + '/network/' + symbol)
    assert.deepEqual(normalize({task:name+'链上活跃度'}),{id:'pulse',chain:symbol})
    assert.deepEqual(normalize({task:'有'+name+'的研究报告吗'}),{id:'library',coin:symbol})
  }
  assert.equal(normalize({task:'Read the full Bitcoin (BTC) research article'}).coin,'btc')
  for (const task of ['研究库收录了哪些币', '列一下研报清单', 'Is there a research note about Ether?', '有没有比特币报告？',
    'Are there research notes for ETH?', 'Publication date of SOL', 'List the coins covered by BIQ research']) {
    const card = quote(catalog,{task})
    assert.equal(card.selected.id,'research-index')
    assert.equal(card.status,'FREE')
  }
})
test('in-sample: no guessed entities, conflicting tasks, trade orders or payment via task', () => {
  for (const task of ['BTC 和以太坊的研报全文', 'SOL + XRP network activity', '要研报目录和比特币全文',
    '查大盘和宏观数据公布时间', 'Check control actions and pause status', '高重要性事件数量和主流币风险',
    '看盘后帮我买入 BTC', '查完利率决议下单', 'Sell ETH at the open', 'Swap after the Fed meeting',
    'Red flags then go long BTC', 'Short ETH at the open', '查完大盘把 BTC 换成 USDC', 'Fed dates for 3 days and 7 days',
    'Bitcoin Cash network activity', 'Read the Ethereum Classic thesis', 'Ethereum network upgrade on a testnet']) {
    assert.throws(() => quote(catalog,{task}), /CLARIFY_TASK/, task)
  }
  assert.throws(() => normalize({task:'Ethereum 链上活跃度',chain:'sol'}), /CLARIFY_TASK/)
  assert.throws(() => normalize({task:'看比特币研究原文',coin:'sol'}), /CLARIFY_TASK/)
  assert.throws(() => normalize({task:'Read a research article about solutions'}), /NEED_COIN_SLUG/)
  assert.throws(() => normalize({task:'network activity for WETH'}), /NEED_CHAIN_SYMBOL/)
  assert.throws(() => parse(['--task','盘前大盘','--intent','demo','--pay']), /EXPLICIT_RECIPE_REQUIRED/)
})
test('scan allows a matching public receipt pair only inside the settled evidence', () => {
  const file = 'evidence/settled-payment.json'
  const receipt = {status:'SETTLED', network:rail.network, payTo:rail.payTo, asset:rail.asset,
    payer, transaction:tx, explorer:rail.explorer + tx}
  const text = JSON.stringify({receipt},null,2)
  assert.deepEqual(scanText(file,text),[])
  assert.equal(scanText('other.json',text).length,2)
  for (const change of [{status:'PENDING'}, {explorer:'https://example.org/'+tx}, {asset:payer}])
    assert.ok(scanText(file,JSON.stringify({receipt:{...receipt,...change}})).length)
})
test('scan still flags key-shaped values anywhere else, including the same receipt line', () => {
  const file = 'evidence/settled-payment.json'
  const receipt = {status:'SETTLED', network:rail.network, payTo:rail.payTo, asset:rail.asset,
    payer, transaction:tx, explorer:rail.explorer + tx}
  for (const value of ['0x'+'d'.repeat(64), 'e'.repeat(64), 'K'.repeat(88), tx]) {
    assert.deepEqual(scanText(file,JSON.stringify({receipt, note:value})),[1])
    assert.deepEqual(scanText(file,JSON.stringify({receipt:{...receipt,payer:value}})),[1])
    assert.deepEqual(scanText('README.md','example\n'+value),[2])
    assert.deepEqual(scanText(file,JSON.stringify({transaction:value})),[1])
  }
})
test('default is unsigned, flags are strict and capture never pays', () => {
  assert.equal(parse([]).options.mode,'quote')
  const probe = ['--recipe','open','--probe','--cap','10000','--json']
  assert.equal(parse(probe).options.mode,'probe')
  assert.throws(() => parse([...probe,'--pay','--intent','one']), /CONFLICTING_MODES/)
  for (const args of [['--pay'],['--pay','--intent','intent1'],['--recipe','open','--pay','--intent','one','--capture'],
    ['--pay=false'],['--pay','--pay'],['--task','Fed calendar','--intent','one','--pay'],['--key','x'],['--receipt','one','--read']])
    assert.throws(()=>parse(args))
})
test('catalog down never reads a wallet or substitutes saved data', async () => {
  for (const send of [async()=>{throw new Error('connection lost')},async()=>response({},503), async()=>new Response('{')]) {
    const card = await safeRun(sample,{send})
    assert.equal(card.code,'CATALOG_UNAVAILABLE')
    assert.equal(card.spentAtomic,'0')
  }
})
test('default makes one directory GET with no signature', async () => {
  const {track,call} = lab()
  const out = await call({mode:'quote'})
  assert.deepEqual(track.requests,[catalogUrl])
  assert.equal(out.spentAtomic,'0')
  assert.equal(track.wallet,0)
})
test('no way to authorize on a local projection or free resource', async () => {
  assert.equal((await safeRun({...sample,mode:'pay',intent:'abc'},captured)).code,'SNAPSHOT_IS_READ_ONLY')
  assert.equal((await lab({recipe:'sample'}).call()).code,'FREE_USE_READ')
})
test('read uses exactly one additional free GET and cannot reach a paid URL', async () => {
  const send = async url => response(url===catalogUrl ? catalog : body({asOf:'2026-12-14',chain:'btc',transactions:{value:100}}))
  assert.equal((await safeRun({recipe:'sample',mode:'read'},{send,clock:()=>now})).status,'READY')
  assert.equal((await safeRun({...sample,mode:'read'},{send})).code,'PAID_RESOURCE')
})
test('probe matches a single full quote without wallet access', async () => {
  const {track,call} = lab()
  track.challenge.accepts.unshift({network:'other:1'})
  assert.equal((await call({mode:'probe'})).status,'MATCHED_402')
  assert.equal(track.requests.length,2)
  assert.equal(track.wallet,0)
})
test('malformed base64, non-JSON or missing required header blocked', () => {
  for (const v of [undefined,'!','Zm9v','e30=, e30=','e30=\n']) assert.throws(()=>decode(v))
})
for (const [name,mutate,code] of [
  ['scheme',a=>a.scheme='upto','SCHEME_MISMATCH'],['amount',a=>a.amount='10001','AMOUNT_MISMATCH'],
  ['amount type',a=>a.amount=10000,'AMOUNT_MISMATCH'],['network',a=>a.network='other:1','NETWORK_MISMATCH'],
  ['recipient',a=>a.payTo=payer,'PAYEE_MISMATCH'],['asset',a=>a.asset=payer,'ASSET_MISMATCH'],
  ['long authorization',a=>a.maxTimeoutSeconds=301,'INVALID_AUTH_LIFETIME'],
  ['bad scheme metadata',a=>a.extra={},rail.name==='Base'?'WRONG_USDC_DOMAIN':'BAD_FEE_PAYER']
]) test('refuse before signing on bad '+name,async()=>{
  const {track,call}=lab()
  mutate(track.challenge.accepts[0])
  assert.equal((await call()).code,code)
  assert.equal(track.wallet,0)
  assert.equal(track.log,null)
})
test('multiple offers on the same network never merge', () => {
  const c = challenge(q)
  c.accepts.push({...c.accepts[0]})
  assert.throws(()=>validate(q,c),/NETWORK/)
})
test('exact resource and v2 only, no origin, path or query substitution', () => {
  const c = challenge(q)
  assert.throws(()=>validate(q,{...c,x402Version:1}),/V2/)
  for (const suffix of ['?days=7','/extra','#a']) assert.throws(()=>validate(q,{...c,resource:{url:q.selected.url+suffix}}),/RESOURCE/)
})
test('redirect, outage or unsolicited data on the initial probe cannot sign', async () => {
  for (const status of [200,301,307,404,503]) {
    const {track,call}=lab()
    track.firstStatus=status
    assert.equal((await call()).code,'EXPECTED_HTTP_402')
    assert.equal(track.wallet,0)
  }
})
test('the free research index must include the exact slug and buy path before payment', async () => {
  const {track,call}=lab({recipe:'research',coin:'sol'})
  assert.equal((await call()).code,'UNLISTED_COIN')
  assert.equal(track.wallet,0)
  track.index=[{slug:'sol',path:'/api/x402/v1/research/sol'}]
  assert.equal((await call({mode:'probe'})).status,'MATCHED_402')
})
test('one simulated x402 settlement binds source, tx, network, payer, actual spend and data', async () => {
  const {call,track}=lab()
  const out = await call()
  assert.equal(out.status,'READY')
  assert.equal(out.receipt.status,'SETTLED')
  assert.equal(out.spentAtomic,'10000')
  assert.equal(out.receipt.payer,payer)
  assert.equal(out.receipt.network,rail.network)
  assert.equal(out.receipt.transaction,tx)
  assert.equal(out.data.largestMove24h,'sol')
  assert.deepEqual(track.requests,[catalogUrl,q.selected.url,q.selected.url])
  assert.equal((await call()).code,'RECONCILE_ONLY')
  assert.equal(track.signed,1)
})
test('pending status, HTTP errors and missing or conflicting proof never claim payment', async () => {
  for (const mutate of [t=>t.answer.success=false,t=>t.answer.status='settlement_pending',t=>t.answer.errorReason='settlement_pending',
    t=>t.http=503,t=>t.http=402,t=>t.http=302,t=>t.answer.network='foreign',t=>t.answer.amount='20000',
    t=>t.answer.payer=rail.payTo,t=>t.answer.transaction='not-a-tx',t=>t.noProof=true]) {
    const {call,track}=lab()
    mutate(track)
    const pending = await call()
    assert.equal(pending.status,'PENDING')
    assert.equal(pending.spentAtomic,null)
    assert.equal((await call()).code,'RECONCILE_ONLY')
    assert.equal(track.signed,1)
    assert.equal(track.sent,1)
  }
})
test('timeout preserves a hold and receipt lookup has no side effects', async () => {
  const {call,track}=lab()
  track.timeout=true
  const out = await call()
  assert.equal(out.status,'PENDING')
  assert.equal((await call({mode:'receipt'})).status,'PENDING')
  assert.equal((await call({recipe:'controls'})).code,'RECONCILE_ONLY')
  assert.equal(track.requests.length,3)
  assert.ok(!JSON.stringify(out).includes('do-not-print'))
})
test('signature failure or quote expiring during signing never dispatches', async () => {
  for (const option of ['signSlow','signFails']) {
    const {call,track}=lab()
    track[option]=true
    const out=await call()
    assert.equal(out.status,'NOT_SENT')
    assert.equal(track.sent,0)
    assert.equal((await call()).code,'RECONCILE_ONLY')
  }
})
test('SDK adapter consumes its only signing opportunity even on error', async () => {
  const w = sdkWallet({createPaymentPayload:()=>{throw new Error()}},payer)
  await assert.rejects(w.sign({}))
  await assert.rejects(w.sign({}),/SIGN_ONCE/)
})
test('a confirmed spend survives unusable data', async () => {
  const {call,track}=lab()
  track.body=body({})
  const out=await call()
  assert.equal(out.status,'UNKNOWN')
  assert.equal(out.usable,false)
  assert.equal(out.receipt.transaction,tx)
  assert.equal(out.spentAtomic,'10000')
})
test('exclusive disk hold survives restart and concurrent callers without storing signed payloads', async () => {
  const dir = mkdtempSync(join(tmpdir(),'rc-journal-'))
  const {deps,call,track}=lab()
  deps.ledger=name=>journal(name,dir)
  deps.wallet=async()=>({payer,sign:async()=>{track.signed++;return 'TEST_ONLY_ENVELOPE'}})
  const both = await Promise.all([call(),call()])
  assert.equal(both.filter(x=>x.status==='READY').length,1)
  assert.equal(track.signed,1)
  assert.equal(track.sent,1)
  assert.equal(journal('one-intent',dir).read().status,'SETTLED')
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir,f),'utf8'),/TEST_ONLY_ENVELOPE/)
})
test('a crash or competing name cannot release a permanent hold', () => {
  const dir=mkdtempSync(join(tmpdir(),'rc-crash-'))
  assert.throws(()=>journal('../intent',dir))
  journal('crash',dir).hold({status:'PENDING'})
  assert.throws(()=>journal('crash',dir).hold({}),/RECONCILE_ONLY/)
  assert.equal(journal('crash',dir).read().status,'PENDING')
})
test('expiry boundary is exclusive at the first high event, independent of order', () => {
  const d=brief()
  d.events.unshift({...event,time:'10:00'})
  assert.equal(evaluate(sample,d,179999).status,'READY')
  assert.equal(evaluate(sample,d,180000).status,'EXPIRED')
  assert.equal(evaluate(sample,d,180000).usable,false)
})
test('TTL alone expires on the exact second, future snapshots and missing lists fail closed', () => {
  const d={...brief(),events:[]}
  assert.equal(evaluate(sample,d,300000).status,'EXPIRED')
  assert.equal(evaluate(sample,{...d,asOf:iso(now+1)}).status,'UNKNOWN')
  assert.equal(evaluate(sample,{...d,flags:undefined}).usable,false)
  assert.equal(evaluate(sample,{...d,asOf:'2026-02-30'}).usable,false)
})
test('US Eastern time handles DST and rejects nonexistent or duplicated local times', () => {
  assert.equal(iso(eventTime({date:'2026-07-15',time:'09:00'})),'2026-07-15T13:00:00.000Z')
  assert.equal(iso(eventTime(event)),'2026-12-15T14:03:00.000Z')
  assert.throws(()=>eventTime({date:'2026-03-08',time:'02:30'}))
  assert.throws(()=>eventTime({date:'2026-11-01',time:'01:30'}))
})
test('calendar filters out past and distant releases, unknown times remain visible', () => {
  const out=evaluate({recipe:'events',days:2},[event,{...event,time:null},{...event,time:'08:30'},{...event,date:'2026-12-20'}])
  assert.equal(out.status,'REVIEW')
  assert.equal(out.data.events.length,2)
  assert.equal(out.data.nextHigh.url,event.sourceUrl)
})
test('bounded high count is distinct from locally filtered rows and requires correct duration', () => {
  const d={events:[event],from:'2026-12-15',days:7,highImportance:1}
  assert.equal(evaluate({recipe:'window'},d).data.reportedHighCount,1)
  assert.equal(evaluate({recipe:'window',days:3},d).status,'UNKNOWN')
})
test('partial Circle logs and cursors never imply all clear', () => {
  const out=evaluate({recipe:'controls'},{since:'2026-12-01',until:'2026-12-14',events:[],gaps:[{}],nextCursor:'next'})
  assert.equal(out.status,'REVIEW')
  assert.equal(out.data.morePages,true)
  assert.equal(out.data.gaps,1)
})
test('pause and incomplete blacklist coverage are both surfaced', () => {
  const out=evaluate({recipe:'state'},[{token:'USDC',chain:'base',asOfTime:iso(now),paused:true,blacklist:{complete:false}}])
  assert.equal(out.status,'REVIEW')
  assert.deepEqual(out.data.tokens[0].flags,['PAUSED','COVERAGE'])
})
test('coin thesis date is independent of missing figure dates and slug mismatch stops reuse', () => {
  const d={title:'Example',slug:'sol',publishedAt:'2026-12-10',blocks:[{heading:'Sources'}],markdown:'# Test',lede:'Example'}
  assert.equal(evaluate({recipe:'research',coin:'sol'},d).status,'REVIEW')
  assert.equal(evaluate({recipe:'research',coin:'btc'},d).status,'UNKNOWN')
})
test('weekly activity matches requested chain, requires observation date', () => {
  const d={chain:'sol',refreshedAt:iso(now),metrics:[{change7dPct:-4,latest:{t:'2026-12-14'}}]}
  assert.equal(evaluate({recipe:'pulse',chain:'sol'},d).status,'READY')
  assert.equal(evaluate({recipe:'pulse',chain:'eth'},d).status,'UNKNOWN')
  assert.equal(evaluate({recipe:'pulse',chain:'sol'},{...d,metrics:[{}]}).status,'REVIEW')
})
test('free index results can be unknown without buying a replacement', () => {
  const o=evaluate({recipe:'sellers',seller:payer},{lastProbeAt:iso(now),sellers:[]})
  assert.equal(o.status,'REVIEW')
  assert.equal(o.spentAtomic,'0')
  assert.equal(evaluate({recipe:'library',coin:'sol'},[{slug:'btc'}]).data.matches,0)
})

test('local importance filter narrows the calendar while bounded mode requests server-side filtering', () => {
  const out=evaluate({recipe:'events',days:'3',min:'3'},[event,{...event,importance:2}])
  assert.equal(out.data.events.length,1)
  assert.equal(out.data.throughExclusive,'2026-12-18T05:00:00.000Z')
  assert.equal(quote(catalog,{recipe:'window',days:3,min:'2'}).selected.url,catalogUrl+'/event-risk?days=3&minImportance=2')
  assert.throws(()=>normalize({recipe:'events',min:4}),/INVALID_IMPORTANCE/)
})
test('unknown or negative settlement status stays pending even under HTTP 200', async () => {
  for (const status of ['failed','unknown','reverted']) {
    const {call,track}=lab()
    track.answer.status=status
    assert.equal((await call()).status,'PENDING')
  }
})

import { review } from '../review.mjs'
test('local reuse drops data on expiry even if a caller extends the displayed cutoff past the TTL', () => {
  const d=evaluate(sample,brief())
  assert.equal(review(d,now+179999).usable,true)
  assert.equal(review(d,now+180000).usable,false)
  assert.equal(review({...d,expiresAt:iso(now+800000)},now+300000).data,undefined)
  assert.equal(review(d,now-1).usable,false)
  assert.equal(review(q,now).usable,false)
})
test('event density keeps undated high events from being labeled quiet', () => {
  const d = evaluate({recipe:'events'},[event,{...event,time:null}]).data
  assert.equal(d.byEasternDay['2026-12-15'],2)
  assert.equal(d.unknownHigh,1)
  assert.equal(d.scheduledHighFreeUntil,null)
})
test('brief breadth counts only observed moves instead of imputing missing figures', () => {
  const d=evaluate(sample,brief()).data
  assert.deepEqual(d.breadth.change24h,{up:1,down:1,observed:2})
  assert.equal(d.breadth.change7d.observed,0)
  assert.equal(d.nextHighSeconds,180)
})
