import { readFileSync } from 'node:fs'
import { quote } from './src/recipes.mjs'
import { decision } from './src/decision.mjs'

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url)))
const catalog = load('evidence/catalog.json')
const sample = load('evidence/sample.json')
const observed = load('demo-live-output.json')
const at = Date.parse(observed.observedAt)
const recipe = observed.task.id
const context = { now:at, received:at, serverDate:observed.observedAt }
const release = { at:new Date(at+120000).toISOString(),title:'Illustrative release',importance:3,
  source:'Demo',sourceUrl:'https://example.org/release',firm:true }
const examples = {
  open:{asOf:observed.observedAt,coins:[{symbol:'sol',price:100,change24h:1.4}],events:[release],flags:[]},
  events:[release],
  controls:{since:'2026-12-01',until:'2026-12-14',events:[],gaps:[{reason:'illustrative missing day'}],nextCursor:'more'}
}
const decorate = recipe === 'open' ? (await import('./src/host.mjs')).preTrade : x => x
const selected = quote(catalog,{recipe},at)
const mock = {source:'Blockchain IQ',data:examples[recipe]}
const demoAt = now => decorate(decision(selected,mock,{...context,now,receipt:{
  status:'SIMULATION_ONLY',spentAtomic:selected.selected.atomic
}}), '60')
const sampleCard = decision(quote(catalog,{recipe:'sample'},at), sample, context)
const after = Date.parse(demoAt(at).expiresAt)
console.log(JSON.stringify({
  mode:'Offline walkthrough. Clock frozen at catalog review. No payment, key or HTTP request.',
  spentAtomic:'0', quote:observed, freeSample:{evidence:sample.evidence,card:sampleCard},
  simulationOnly:{before:demoAt(at),atCutoff:demoAt(after)}
}, null, 2))
