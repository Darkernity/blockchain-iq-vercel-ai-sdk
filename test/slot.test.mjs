import test from 'node:test'
import assert from 'node:assert/strict'
import { bindSelection, host } from '../src/host.mjs'
import { catalog } from './lab.mjs'

test('preselects exactly one active tool and forces that tool', () => {
  const binding = bindSelection({task:'Find CPI release dates'})
  assert.deepEqual(binding.activeTools,['biq_events'])
  assert.deepEqual(binding.toolChoice,{type:'tool',toolName:'biq_events'})
  assert.match(binding.description,/sources/)
})
test('host has no model-controlled URL, task, price, recipient or pay flag', async () => {
  let invoked = 0
  const binding = bindSelection({recipe:'open'},()=>{invoked++;return {status:'QUOTE'}})
  for (const field of ['url','recipe','cap','payTo','pay','intent','mode'])
    await assert.rejects(binding.execute({[field]:true}),/HOST_FIELDS_LOCKED/)
  assert.equal(invoked,0)
  assert.equal((await binding.execute({})).tool,'biq_open')
})
test('zero-provider event tool chooses calendar without model credentials', async () => {
  const out = await host.execute({task:'查议息日历'}, {snapshot:catalog}, {})
  assert.equal(out.tool,'biq_events')
  assert.equal(out.selected.atomic,'30000')
  assert.equal(out.spentAtomic,'0')
})
test('same task under a smaller host ceiling blocks instead of asking for more', async () => {
  await assert.rejects(host.execute({recipe:'research',coin:'eth',cap:'49999'},{snapshot:catalog},{}),/OVER_CAP/)
})
test('ambiguous task cannot be forced into an active tool', () => {
  assert.throws(()=>bindSelection({task:'Get a calendar and BTC fundamentals'}),/CLARIFY_TASK/)
})
