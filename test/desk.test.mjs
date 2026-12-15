import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { quote } from '../src/recipes.mjs'
import { rail } from '../src/policy.mjs'
import { txID } from '../src/protocol.mjs'
import { catalog } from './lab.mjs'

test('captured input digest, summary and simulation labels match the stored evidence', () => {
  const proof = JSON.parse(readFileSync('demo-live-output.json'))
  assert.equal(createHash('sha256').update(readFileSync('evidence/catalog.json')).digest('hex'),proof.catalogSHA256)
  assert.equal(proof.executableQuote,false)
  assert.equal(proof.spentAtomic,'0')
  const demo = JSON.parse(readFileSync('evidence/walkthrough.json'))
  assert.equal(demo.freeSample.card.data.transactions.value,744590)
  assert.equal(demo.simulationOnly.before.receipt.status,'SIMULATION_ONLY')
  assert.equal(demo.simulationOnly.atCutoff.status,'EXPIRED')
  assert.deepEqual(demo.quote, proof)
})
test('offline comparison controls match live policy, enforce ceilings and expire in a DOM harness', () => {
  const html=readFileSync('desk.html','utf8')
  const element=()=>({children:[],append(x){this.children.push(x)},replaceChildren(){this.children=[]},setAttribute(k,v){this[k]=v}})
  const nodes = Object.fromEntries([...html.split('<script>')[0].matchAll(/\sid="([^"]+)"/g)].map(([,id]) => [id, element()]))
  const document={getElementById:id=>nodes[id] ?? null,createElement:element}
  const src=html.match(/<script>([\s\S]+)<\/script>/)[1]
  const ctx={document}
  runInNewContext(src,ctx,{timeout:1000})
  const cards = JSON.parse(JSON.stringify(runInNewContext('cards',ctx)))
  assert.equal(nodes.tasks.children.length,10)
  assert.equal(nodes.price.textContent,cards[0].selected.usdc+' USDC')
  for (const [i,button] of nodes.tasks.children.entries()) {
    button.onclick()
    const {task,selected}=cards[i]
    const expected=quote(catalog,{recipe:task.id,coin:task.coin,chain:task.chain})
    assert.deepEqual(selected,expected.selected)
    const ttl=nodes.kind.textContent.match(/Data valid up to (\d+)([mhd])$/)
    assert.ok(ttl,task.id)
    assert.equal(Number(ttl[1])*({m:60,h:3600,d:86400})[ttl[2]],expected.dataTtlSeconds)
    assert.equal(nodes.skip.children.length,expected.declined.length)
    assert.equal(button['aria-pressed'],'true')
    assert.equal(nodes.price.textContent,selected.usdc+' USDC')
    assert.match(nodes.budget.textContent,/WITHIN CAP/)
    assert.doesNotMatch(nodes.cmd.textContent,/--pay/)
    nodes.limit.value='0'
    nodes.limit.oninput()
    if (selected.atomic!=='0') assert.match(nodes.budget.textContent,/REFUSE/)
  }
  nodes.clock.onclick()
  assert.match(nodes.outcome.textContent,/EXPIRED/)
  nodes.clock.onclick()
  assert.doesNotMatch(nodes.outcome.textContent,/EXPIRED/)
})
test('historical brief is separate from the simulation and needs no remote content', () => {
  const html=readFileSync('desk.html','utf8')
  const file='evidence/settled-payment.json'
  const paid=JSON.parse(readFileSync(file))
  const {transaction, explorer, network, status, spentAtomic}=paid.receipt
  assert.equal(paid.slot,JSON.parse(readFileSync('demo-live-output.json')).slot)
  assert.equal(paid.task.id,'open')
  assert.equal(network,rail.network)
  assert.ok(txID(transaction))
  assert.equal(explorer,rail.explorer+transaction)
  assert.equal(status,'SETTLED')
  assert.equal(spentAtomic,'10000')
  assert.equal(paid.spentAtomic,spentAtomic)
  assert.equal(paid.status,'REVIEW')
  assert.equal(paid.asOf.slice(0,10),'2026-12-15')
  assert.deepEqual(paid.data.coins.map(c=>c.symbol),['btc','eth','sol','xrp'])
  for (const key of ['change24h','change7d','change30d']) {
    assert.deepEqual(paid.data.breadth[key],{observed:4,up:0,down:4})
    assert.ok(paid.data.coins.every(c=>c[key]<0))
  }
  assert.match(html,/SIMULATED DECISION[\s\S]+<\/aside>\s*<section class="row receipt"/)
  const strip=html.match(/<section class="row receipt"[\s\S]*?<\/section>/)[0]
  const label='TX '+transaction.slice(0,10)+'…'+transaction.slice(-8)
  assert.ok(strip.includes('Paid brief · '+rail.name))
  assert.match(strip,/SETTLED.*10000 atomic USDC.*2026-12-15/)
  assert.ok(strip.includes('href="'+file+'"') && strip.includes(label))
  assert.ok(readFileSync('README.md','utf8').includes('['+label+']('+file+')'))
  assert.doesNotMatch(html,/(?:src|href)="https?:|\bfetch\(|XMLHttpRequest|WebSocket/)
})
