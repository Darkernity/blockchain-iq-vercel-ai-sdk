import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { assets, periods, checkClaims } from './claims.mjs'
import { quote, recipes } from '../src/recipes.mjs'
import { rail } from '../src/policy.mjs'

const local = path => new URL(path, import.meta.url)
const read = name => JSON.parse(readFileSync(local('../evidence/' + name + '.json')))
const frozen = Date.parse('2026-12-16T00:00:00Z')
const safe = value => JSON.stringify(value).replaceAll('<', '\\u003c')

function history(card) {
  const windows = {}
  const times = {}
  const request = { mode: 'historical' }
  for (const period of periods) {
    const checks = {}
    for (const asset of assets) {
      const views = ['checked', 'before', 'cutoff'].map(at => {
        const view = checkClaims(card, { ...request, period, asset, at }, frozen)
        assert.equal(view.reuseNow, 'EXPIRED')
        assert.equal(view.currentText, null)
        assert.equal(view.code, undefined)
        times[at] = { time: view.checkedAt, status: view.atObservation }
        return view
      })
      const [start, before, cutoff] = views
      assert.deepEqual(start.claims, before.claims)
      assert.deepEqual(cutoff.claims, [])
      assert.equal(cutoff.historicalText, null)
      const [led, rose] = start.claims
      assert.equal(led.observed, 4)
      checks[asset] = { led: led.result, rose: rose.result, rank: led.rank,
        basis: rose.basis, correction: rose.text }
      const { rows, spreadPoints, breadth } = start.market
      windows[period] = { checks, rows, spreadPoints, breadth }
    }
  }
  const sample = checkClaims(card, request, frozen)
  const missing = sample.claims.find(c => c.id === 'eventTime')
  assert.equal(missing.result, 'UNKNOWN')
  const event = { title: card.data.events[missing.event].title, dateET: missing.dateET, basis: missing.basis }
  return { windows, times, asOf: sample.asOf, cutoff: sample.cutoffExclusive, flags: sample.flagCount, event }
}

export function renderDesk() {
  const card = read('settled-payment')
  const catalog = read('catalog')
  const { before, atCutoff } = read('walkthrough').simulationOnly
  assert.equal(before.receipt.status, 'SIMULATION_ONLY')
  const lab = { task: before.task.id, title: 'Sourced calendar · timed release',
    before: before.status + ' · Verify the release with the publisher.', after: atCutoff.status,
    start: before.checkedAt, end: before.expiresAt }
  const cards = Object.keys(recipes).map(recipe => {
    const input = { recipe }
    if (recipe === 'research') input.coin = 'sol'
    if (recipe === 'pulse') input.chain = 'sol'
    const { task, selected, capAtomic, useWhen, why, declined, freeOption, dataTtlSeconds } =
      quote(catalog, input, frozen)
    return { task, selected, capAtomic, useWhen, why, declined, free: freeOption.note, dataTtlSeconds }
  })
  const { transaction, status, spentAtomic } = card.receipt
  const values = { slot: card.slot, rail: rail.name, status, amount: spentAtomic,
    date: card.asOf.slice(0, 10), tx: transaction.slice(0, 10) + '…' + transaction.slice(-8),
    cards: safe(cards), story: safe(history(card)), lab: safe(lab) }
  return readFileSync(local('desk.template.html'), 'utf8').replace(/@@(\w+)@@/g, (_, key) => {
    assert.ok(Object.hasOwn(values, key))
    return values[key]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = local('../desk.html')
  const html = renderDesk()
  if (process.argv.length === 3 && process.argv[2] === '--check') {
    assert.ok(readFileSync(target, 'utf8') === html, 'Desk differs. Rebuild with node inspect/render-desk.mjs')
    console.log('Matched desk.html · 36 historical checks · 10 captured quotes')
  } else if (process.argv.length === 2) writeFileSync(target, html)
  else { console.error('INVALID_ARGUMENTS'); process.exitCode = 2 }
}
