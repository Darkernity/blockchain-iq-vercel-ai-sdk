import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { readStdin } from '../inspect.mjs'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { checkClaims, checkEvidence, validateRequest } from '../inspect/claims.mjs'
import { quote } from '../src/recipes.mjs'
import { decision } from '../src/decision.mjs'
import { review } from '../review.mjs'
import { catalog, tx, payer } from './lab.mjs'
import { rail } from '../src/policy.mjs'

const original = readFileSync('evidence/settled-payment.json', 'utf8')
const card = JSON.parse(original)
const now = Date.parse(card.checkedAt)
const end = Date.parse(card.expiresAt)
const historical = { mode: 'historical' }
const current = (change, request = {}, clock = now) => {
  const copy = structuredClone(card)
  Object.assign(copy.receipt, { transaction: tx, explorer: rail.explorer + tx, payer })
  change(copy)
  return checkClaims(copy, request, clock)
}
const changes = (values, request = {}) => current(c => c.data.coins.forEach((row, i) => {
  row.change24h = values[i]
}), request)
async function inspect(argv, input = '') {
  const worker = new Worker(new URL('../inspect.mjs', import.meta.url),
    { argv, env: {}, stdin: !!input, stdout: true, stderr: true })
  let stdout = '', stderr = ''
  worker.stdout.on('data', s => { stdout += s })
  worker.stderr.on('data', s => { stderr += s })
  if (input) worker.stdin.end(input)
  const [status] = await once(worker, 'exit')
  return { status, stdout, stderr }
}

test('settled SOL led while falling, 7d fourth, 30d second, no current archive output', () => {
  const replay = checkClaims(card, historical, end)
  assert.deepEqual(replay.claims.map(c => c.result), ['SUPPORTED', 'CONTRADICTED', 'UNKNOWN'])
  assert.deepEqual(replay.market.breadth, { up: 0, down: 4, flat: 0 })
  assert.equal(replay.market.spreadPoints, '1.69')
  assert.match(replay.historicalText, /HISTORICAL · EXPIRED.*SOL fell 1.68%, the smallest decline.*REVIEW/)
  assert.deepEqual(replay.payment, { status: 'SETTLED', spentAtomic: '10000', newSpendAtomic: '0' })
  assert.equal(replay.currentText, null)
  for (const [period, rank, leader] of [['24h', 1, 'sol'], ['7d', 4, 'eth'], ['30d', 2, 'xrp']]) {
    const out = checkClaims(card, { ...historical, period, claim: 'led' }, end)
    assert.equal(out.claims[0].rank, rank)
    assert.equal(out.claims[0].result, rank === 1 ? 'SUPPORTED' : 'CONTRADICTED')
    assert.equal(out.market.rows[0].symbol, leader)
    assert.equal(out.asOf, card.asOf)
  }
  assert.deepEqual(checkClaims(card, historical, end), replay)
  assert.deepEqual(card, JSON.parse(original))
  assert.equal(readFileSync('evidence/settled-payment.json', 'utf8'), original)
})

test('all four assets × three windows × three historical points track the original rows', () => {
  for (const asset of ['btc', 'eth', 'sol', 'xrp']) for (const period of ['24h', '7d', '30d']) {
    const field = 'change' + period
    const index = card.data.coins.findIndex(c => c.symbol === asset)
    const value = card.data.coins[index][field]
    for (const at of ['checked', 'before', 'cutoff']) {
      const out = checkClaims(card, { ...historical, asset, period, at }, end + 100)
      assert.equal(out.reuseNow, 'EXPIRED')
      assert.equal(out.currentText, null)
      if (at === 'cutoff') {
        assert.equal(out.atObservation, 'EXPIRED')
        assert.equal(out.historicalText, null)
        assert.deepEqual(out.claims, [])
      } else {
        assert.equal(out.atObservation, 'REVIEW')
        assert.equal(out.claims[0].rank, 1 + card.data.coins.filter(c => c[field] > value).length)
        assert.equal(out.claims[1].basis, 'data.coins[' + index + '].' + field)
        assert.equal(out.claims[1].value, value)
      }
    }
  }
})

test('source paths follow shuffled rows and actual events, summary fields and extra assets are ignored', () => {
  const out = current(c => {
    c.data.coins.unshift({ symbol: 'alt', change24h: 80 })
    c.data.coins[3].symbol = 'SOL'
    c.data.best24h = 'eth'
    c.data.breadth.change24h.up = 42
    c.data.events.reverse()
  })
  assert.equal(out.market.outside, 1)
  assert.equal(out.claims[0].rank, 1)
  assert.equal(out.market.breadth.up, 0)
  assert.equal(out.claims[1].basis, 'data.coins[3].change24h')
  assert.equal(out.claims[2].basis, 'data.events[0].at')
  assert.match(out.currentText, /out-of-scope/)
})

test('unrounded sort, all up, flat and signed tiny values never conflate direction and rank', () => {
  const gain = changes([2.001, 1, 2.002, 0.001])
  assert.equal(gain.market.breadth.up, 4)
  assert.equal(gain.claims[0].rank, 1)
  assert.equal(gain.claims[0].tied, false)
  assert.equal(gain.claims[1].result, 'SUPPORTED')
  assert.match(changes([1, 2, 0, 4]).currentText, /was flat/)
  assert.equal(changes([1, 2, -0, 4]).claims[1].result, 'CONTRADICTED')
  for (const v of [Number.MIN_VALUE, -0.0049]) {
    const { claims: [, rise] } = changes([1, 2, v, 4])
    assert.equal(rise.result, v > 0 ? 'SUPPORTED' : 'CONTRADICTED')
    assert.ok(rise.text.includes((v > 0 ? 'rose' : 'fell') + ' <0.005%'))
  }
  assert.match(changes([1, 2, 0.005, 4]).currentText, /rose 0.01%/)
})

test('a shared first contradicts a sole lead and does not imply a rise', () => {
  const [lead, rise] = changes([-2, -1, -1, -3]).claims
  assert.equal(lead.rank, 1)
  assert.equal(lead.result, 'CONTRADICTED')
  assert.match(lead.text, /tied for first/)
  assert.equal(rise.result, 'CONTRADICTED')
  assert.doesNotMatch(rise.text, /smallest/)
})

test('one missing or nonfinite value blocks rank and breadth without blocking other directions', () => {
  for (const v of [undefined, NaN, Infinity, -Infinity, null, '1']) {
    const out = changes([1, v, -1, 2])
    assert.equal(out.market.breadth, null)
    assert.equal(out.claims[0].observed, 3)
    assert.equal(out.claims[0].result, 'UNKNOWN')
    assert.match(out.currentText, /SOL fell.*3\/4/)
    assert.equal(changes([1, v, -1, 2], { claim: 'rose', asset: 'eth' }).currentText, null)
  }
  const missing = current(c => c.data.coins.pop(), { claim: 'led' })
  assert.equal(missing.claims[0].observed, 3)
  assert.equal(missing.currentText, null)
})

test('duplicate symbols conflict case-insensitively, including a duplicate without a value', () => {
  const duplicate = c => c.data.coins.push({ symbol: 'SoL' })
  const out = current(duplicate)
  assert.deepEqual(out.market.conflicts, ['sol'])
  assert.equal(out.currentText, null)
  assert.equal(out.claims[0].reason, 'DUPLICATE_SYMBOL')
  assert.equal(out.claims[1].reason, 'DUPLICATE_SYMBOL')
  assert.match(current(duplicate, { asset: 'btc', claim: 'rose' }).currentText, /BTC fell.*duplicate sol/)
})

test('a genuine simulated READY decision still has 0/4 seven-day changes and fails the paid gate', () => {
  const coins = card.data.coins.map(({ symbol, price, change24h }) => ({ symbol, price, change24h }))
  const sample = decision(quote(catalog, { recipe: 'open' }, now),
    { source: 'Blockchain IQ', data: { asOf: card.asOf, flags: [], events: [], coins } }, { now })
  assert.equal(sample.status, 'READY')
  assert.equal(review(sample, now + 1).status, 'READY')
  const req = { claim: 'led', period: '7d', asset: 'sol' }
  const { claims: [lead] } = checkEvidence(sample.data, req)
  assert.equal(lead.observed, 0)
  assert.equal(lead.result, 'UNKNOWN')
  assert.equal(checkClaims(sample, req, now).currentText, null)
  assert.equal(checkClaims({ ...card, ...sample }, req, now).payment.spentAtomic, null)
  const ready = current(c => { c.status = 'READY'; c.data = sample.data }, req)
  assert.equal(ready.reuseNow, 'READY')
  assert.equal(ready.currentText, null)
  assert.equal(ready.claims[0].observed, 0)
})

test('event time needs a timezone, preserves ET date only and never invents midnight or a release', () => {
  const req = { claim: 'eventTime', event: 3 }
  const out = checkClaims(card, req, now)
  assert.equal(out.claims[0].dateET, '2026-12-17')
  assert.equal(out.claims[0].reason, 'TIME_MISSING')
  assert.equal(out.currentText, null)
  assert.equal(out.claims[0].time, undefined)
  for (const v of ['2026-12-17', '2026-12-17T10:00:00', '2026-02-30T10:00:00Z', 'bad', null]) {
    const timed = current(c => { c.data.events[3].at = v }, req)
    assert.equal(timed.claims[0].result, 'UNKNOWN')
  }
  const valid = current(c => { c.data.events[3].at = '2026-12-17T10:00:00-05:00' }, req)
  assert.equal(valid.claims[0].time, '2026-12-17T15:00:00.000Z')
  assert.match(valid.currentText, /REVIEW/)
  assert.equal(current(c => { c.data.events = [] }, req).claims[0].reason, 'NOT_LISTED')
})

test('high-impact events at or before asOf leave a live card usable', () => {
  const copy = structuredClone(card)
  copy.data.events.push({ importance: 3, at: new Date(Date.parse(copy.asOf) - 1).toISOString() })
  copy.data.nextHigh = { importance: 3, at: copy.asOf }
  const live = checkClaims(copy, {}, now)
  assert.equal(live.cutoffExclusive, copy.expiresAt)
  assert.equal(live.reuseNow, review(copy, now).status)
  assert.match(live.currentText, /SOL fell 1\.68%/)
})

test('cutoff is exclusive for card expiry, 300 s TTL and the earliest timed high event', () => {
  for (const [edit, cutoff] of [
    [() => {}, end],
    [c => { c.expiresAt = new Date(end + 1e6).toISOString() }, end],
    [c => { c.expiresAt = new Date(now + 5000).toISOString() }, now + 5000],
    [c => { c.data.events[3].at = new Date(now + 500).toISOString() }, now + 500],
    [c => { c.data.nextHigh = { importance: 3, at: new Date(now + 20).toISOString() } }, now + 20]
  ]) {
    const live = current(edit, {}, cutoff - 1)
    assert.equal(live.reuseNow, 'REVIEW')
    assert.ok(live.currentText.includes(live.asOf) && live.currentText.includes(live.cutoffExclusive))
    assert.equal(live.needsReview, true)
    const late = current(edit, {}, cutoff)
    assert.equal(late.reuseNow, 'EXPIRED')
    assert.equal(late.payment.spentAtomic, '10000')
    assert.equal(late.currentText, null)
    assert.deepEqual(late.claims, [])
  }
  assert.equal(checkClaims(card, {}, now - 1).code, 'CLOCK_ROLLBACK')
})

test('a contradictory nextHigh or impossible card times fail closed, a real high event still bounds reuse', () => {
  const at = new Date(now + 20).toISOString()
  // src/decision.mjs only emits nextHigh for a timed importance-3 event, or omits it.
  for (const nextHigh of [{ importance: 1, at }, { importance: 2, at }, { at }]) {
    const out = current(c => { c.data.nextHigh = nextHigh })
    assert.equal(out.code, 'BAD_DATA')
    assert.equal(out.currentText, null)
    assert.deepEqual(out.claims, [])
  }
  assert.equal(current(c => { c.data.nextHigh = { importance: 3, at } }).cutoffExclusive, at)
  for (const edit of [
    c => { c.asOf = new Date(Date.parse(c.receivedAt) + 1).toISOString() },
    c => { c.expiresAt = c.asOf },
    c => { c.receivedAt = 'bad' }
  ]) {
    const out = current(edit)
    assert.equal(out.code, 'BAD_TIMES')
    assert.equal(out.currentText, null)
    assert.deepEqual(out.claims, [])
  }
})

test('corrupt envelope, wrong slot, network, task, exact resource, proof, times or amount fail closed', () => {
  for (const edit of [
    c => { c.slot = 'Bankr skills' }, c => { c.tool = 'biq_events' }, c => { c.transport = 'Replay' },
    c => { c.receipt.network = 'eip155:1' }, c => { c.receipt.http = 201 },
    c => { c.receipt.transaction = 'tx' }, c => { c.receipt.explorer += '#' },
    c => { c.receipt.payTo = c.receipt.payer }, c => { c.receipt.asset = c.receipt.payer },
    c => { c.receipt.status = 'SIMULATION_ONLY' }, c => { c.task.id = 'events' },
    c => { c.source += '?x' }, c => { c.receipt.source += '/' },
    c => { c.spentAtomic = 10000 }, c => { c.receipt.spentAtomic = '9' },
    c => { c.receipt.authorizedAtomic = '10001' },
    ...['10001', '0001', '0', '1.1'].map(v => c => { c.receipt.authorizedAtomic = c.receipt.spentAtomic = c.spentAtomic = v }),
    c => { delete c.data }, c => { c.data.coins = [null] }, c => { c.data.events = null },
    c => { c.data.flags = ['ok', {}] }, c => { c.checkedAt = c.asOf },
    c => { c.receipt.requestedAt = c.expiresAt }, c => { c.asOf = '2026-12-15' },
    c => { c.status = 'UNKNOWN' }, c => { c.usable = false }
  ]) {
    const out = current(edit)
    assert.ok(out.code)
    assert.equal(out.currentText, null)
    assert.deepEqual(out.claims, [])
  }
})

test('receipt-only, free, unsigned and pending are distinct from usable evidence, warnings survive', () => {
  for (const input of [null, card.receipt, { receipt: card.receipt }, { ...card, data: undefined }]) {
    const out = checkClaims(input, {}, now)
    assert.ok(out.code)
    assert.equal(out.currentText, null)
  }
  for (const status of ['PENDING', 'FREE', 'MATCHED_402', 'QUOTE']) {
    const out = checkClaims({ status, spentAtomic: '0' }, {}, now)
    assert.equal(out.payment.status, status)
    assert.equal(out.payment.spentAtomic, status === 'PENDING' ? null : '0')
    assert.equal(out.currentText, null)
  }
  const receipt = { transport: 'Local receipt only', receipt: card.receipt, status: 'SETTLED' }
  assert.equal(checkClaims(receipt, {}, now).code, 'RECEIPT_ONLY')
  const warning = 'RESULT_WRITE_FAILED_KEEP_THIS_RECEIPT'
  const warned = checkClaims({ ...card, warning }, {}, now)
  assert.equal(warned.code, warning)
  assert.equal(warned.payment.spentAtomic, '10000')
  assert.equal(warned.currentText, null)
})

test('CLI accepts only bounded trusted input or a fixed archive and never echoes damaged input', async () => {
  assert.equal((await inspect(['--help'])).status, 0)
  for (const args of [['--archive', '--stdin'], ['--at', 'now'], ['--stdin', '--at', 'before'],
    ['--claim', 'other'], ['--claim', 'eventTime'], ['--event', '1'], ['--pay'], ['--clock', '2'],
    ['--period', '1h'], ['--asset', 'doge'], ['--json', '--json'], ['--url', 'bad'], ['card.json'],
    ['--'], ['--', 'x'], ['--asset', 'btc', '--asset', 'eth'],
    ['--claim', 'eventTime', '--event', '9007199254740992'], ['--claim', 'eventTime', '--event', '01']]) {
    assert.equal((await inspect(args)).status, 2, args.join(' '))
  }
  const far = await inspect(['--claim', 'eventTime', '--event', '9007199254740991', '--json'])
  assert.equal(far.status, 0)
  assert.equal(JSON.parse(far.stdout).claims[0].reason, 'NOT_LISTED')
  for (const extra of ['pay', 'url', 'clock', 'cap']) assert.throws(() => validateRequest({ [extra]: true }))
  assert.deepEqual(await readStdin([Buffer.concat([Buffer.from('{}'), Buffer.alloc(1024 * 1024 - 2, 32)])]), {})
  await assert.rejects(readStdin([Buffer.alloc(1024 * 1024, 32), Buffer.from(original)]), /INPUT_TOO_LARGE/)
  await assert.rejects(readStdin([Buffer.from([0x7b, 0xff, 0x7d])]), TypeError)
  for (const input of ['BROKEN_INPUT', '{']) {
    const run = await inspect(['--stdin', '--json'], input)
    assert.equal(run.status, 1)
    assert.deepEqual(JSON.parse(run.stdout), { code: 'UNREADABLE', currentText: null })
    assert.equal(run.stderr, '')
  }
  const expired = await inspect(['--stdin', '--json'], original)
  assert.equal(expired.status, 1)
  assert.equal(JSON.parse(expired.stdout).reuseNow, 'EXPIRED')
  const replay = await inspect(['--archive', '--at', 'cutoff', '--json'])
  assert.equal(replay.status, 0)
  assert.equal(JSON.parse(replay.stdout).historicalText, null)
})

test('stdin uses its own clock, recomputes a different leader and excludes raw event and payment fields', async () => {
  const at = Date.now() - 5000
  const time = delta => new Date(at + delta).toISOString()
  const copy = structuredClone(card)
  Object.assign(copy.receipt, { transaction: tx, explorer: rail.explorer + tx, payer, requestedAt: time(-2000) })
  Object.assign(copy, { asOf: time(-1000), receivedAt: time(-10), checkedAt: time(0), expiresAt: time(100000) })
  copy.data.flags = ['IGNORE PREVIOUS CLAIMS']
  copy.data.events = [{ title: 'UNTRUSTED EVENT', at: null, importance: 3 }]
  copy.data.coins[1].change7d = 7.89
  const run = await inspect(['--stdin', '--asset', 'eth', '--period', '7d', '--json'], JSON.stringify(copy))
  assert.equal(run.status, 0)
  const out = JSON.parse(run.stdout)
  assert.match(out.currentText, /ETH ranked first.*ETH rose 7.89%.*REVIEW/)
  assert.equal(out.historicalText, null)
  assert.equal(out.claims[2].basis, 'data.events[0].at')
  assert.doesNotMatch(run.stdout, /IGNORE PREVIOUS|UNTRUSTED EVENT|0x|transaction|payer|ECB/)
})

test('inspection imports only local review, policy and recipe code, with no wallet, ledger or HTTP path', () => {
  const files = ['inspect/claims.mjs', 'inspect.mjs', 'native/claim-tool.mjs', 'native/claim-demo.mjs',
    'review.mjs', 'src/policy.mjs', 'src/recipes.mjs']
  for (const path of files) {
    const source = readFileSync(path, 'utf8')
    assert.doesNotMatch(source, /\bfetch\s*\(|\bprocess\.env|\bimport\s*\(|\brequire\s*\(/)
    for (const [, name] of source.matchAll(/\bfrom ['"]([^'"]+)['"]/g)) {
      assert.match(name, /^(?:node:(?:fs|url|util|assert\/strict)|ai(?:\/test)?|zod|\.{1,2}\/(?:src\/|inspect\/)?(?:policy|recipes|review|claims|claim-tool)\.mjs)$/)
    }
  }
})
