// Explicit setup-only suite. The root tests stay dependency free.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeClaimTool, consumeClaim } from './claim-tool.mjs'
import { mockModel } from './claim-demo.mjs'

const card = JSON.parse(readFileSync(new URL('../evidence/settled-payment.json', import.meta.url)))
const at = Date.parse(card.checkedAt)
const end = Date.parse(card.expiresAt)

test('SDK forces the one empty tool, reads toolResults and drops model prose and raw fields', async () => {
  const options = makeClaimTool(card, {})
  assert.deepEqual(Object.keys(options.tools), ['biq_check_claim'])
  assert.deepEqual(options.activeTools, ['biq_check_claim'])
  assert.deepEqual(options.toolChoice, { type: 'tool', toolName: 'biq_check_claim' })
  assert.equal(options.maxRetries, 0)
  for (const [question, result] of [[{ claim: 'led' }, 'SUPPORTED'], [{ claim: 'rose' }, 'CONTRADICTED'],
    [{ claim: 'eventTime', event: 3 }, 'UNKNOWN']]) {
    const out = await consumeClaim(mockModel(), card, question, () => at)
    assert.equal(out.claims[0].result, result)
    assert.doesNotMatch(JSON.stringify(out), /UNCHECKED MODEL DRAFT|ECB rate decision|0x|payer|transaction/)
  }
})

test('SDK rejects model overrides before execution and ignores no-call or multi-call replies', async () => {
  for (const key of ['url', 'pay', 'cap', 'clock', 'at', 'event', 'asset', 'mode']) {
    let reads = 0
    const clock = () => { reads++; return at }
    const bad = { [key]: true }
    await assert.rejects(makeClaimTool(card, {}, clock).tools.biq_check_claim.execute(bad), /HOST_FIELDS_LOCKED/)
    await assert.rejects(consumeClaim(mockModel([bad]), card, {}, clock))
    assert.equal(reads, 0)
  }
  for (const inputs of [[], [{}, {}]]) await assert.rejects(consumeClaim(mockModel(inputs), card, {}, () => at))
})

test('expiry or an invalid clock discards the tool answer before composition', async () => {
  for (const [start, finish, status] of [
    [at, Infinity, 'UNKNOWN'],
    [at, Number.MAX_SAFE_INTEGER, 'UNKNOWN'],
    [at, Number.MAX_SAFE_INTEGER + 1, 'UNKNOWN'],
    [at, end + 0.5, 'UNKNOWN'],
    [at, at - 1, 'UNKNOWN'],
    [end - 1, end, 'EXPIRED'],
    [end, end, 'EXPIRED']
  ]) {
    const times = [start, finish]
    const out = await consumeClaim(mockModel(), card, { claim: 'rose' }, () => times.shift())
    assert.equal(out.reuseNow, status)
    assert.equal(out.atObservation, status)
    assert.equal(out.code, status)
    assert.deepEqual(out.claims, [])
    assert.equal(out.currentText, null)
    assert.equal(out.historicalText, null)
    assert.equal(out.needsReview, true)
  }
})

test('an invalid clock at first execution issues no claims', async () => {
  for (const start of [Infinity, Number.MAX_SAFE_INTEGER, at + 0.5]) {
    const times = [start, at]
    const out = await consumeClaim(mockModel(), card, { claim: 'rose' }, () => times.shift())
    assert.equal(out.code, 'CLOCK_ROLLBACK')
    assert.equal(out.reuseNow, 'UNKNOWN')
    assert.equal(out.atObservation, 'UNKNOWN')
    assert.deepEqual(out.claims, [])
    assert.equal(out.currentText, null)
  }
})
