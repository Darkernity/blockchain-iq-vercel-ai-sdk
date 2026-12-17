import { review } from '../review.mjs'
import { catalogUrl, rail, sameAddress, units, check, codeOf } from '../src/policy.mjs'

export const assets = Object.freeze(['btc', 'eth', 'sol', 'xrp'])
export const periods = Object.freeze(['24h', '7d', '30d'])
const brief = catalogUrl + '/brief'
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const iso = ms => new Date(ms).toISOString()
const validDay = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && iso(Date.parse(s)).startsWith(s)

// A date or a wall clock alone cannot anchor a deadline.
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !validDay(value.slice(0, 10))) return NaN
  return Date.parse(value)
}

export function validateRequest(request) {
  check(record(request), 'INVALID_REQUEST')
  const { mode = 'current', claim, asset = 'sol', period = '24h', event, at } = request
  const fields = ['mode', 'claim']
  check(['current', 'historical'].includes(mode), 'INVALID_MODE')
  if (mode === 'historical') {
    fields.push('at')
    check(at === undefined || ['checked', 'before', 'cutoff'].includes(at), 'INVALID_TIME')
  }
  if (claim === 'eventTime') {
    fields.push('event')
    check(Number.isSafeInteger(event) && event >= 0, 'INVALID_EVENT')
  } else {
    fields.push('asset', 'period')
    check(claim === undefined || ['led', 'rose'].includes(claim), 'INVALID_CLAIM')
    check(assets.includes(asset) && periods.includes(period), 'INVALID_MARKET')
  }
  check(Object.keys(request).every(k => fields.includes(k)), 'UNEXPECTED_FIELD')
}

function magnitude(value) {
  const n = Math.abs(value)
  return n > 0 && n < 0.005 ? '<0.005%' : n.toFixed(2) + '%'
}

function market(coins, asset, period) {
  const field = 'change' + period
  const groups = new Map(assets.map(symbol => [symbol, []]))
  coins.forEach((coin, index) => {
    const symbol = coin.symbol.toLowerCase()
    groups.get(symbol)?.push({ symbol, index, value: coin[field], basis: 'data.coins[' + index + '].' + field })
  })
  const rows = [], conflicts = []
  let outside = coins.length
  for (const [symbol, found] of groups) {
    outside -= found.length
    if (found.length > 1) conflicts.push(symbol)
    if (found.length !== 1 || !Number.isFinite(found[0].value)) continue
    const { value } = found[0]
    const display = (value < 0 ? '−' : value > 0 ? '+' : '') + magnitude(value)
    rows.push({ ...found[0], display })
  }
  const observed = rows.length
  const full = observed === assets.length
  rows.sort((a, b) => b.value - a.value)
  for (const row of rows) {
    row.rank = full ? 1 + rows.filter(other => other.value > row.value).length : null
    row.tied = full && rows.some(other => other !== row && other.value === row.value)
  }
  const up = rows.filter(x => x.value > 0).length
  const down = rows.filter(x => x.value < 0).length
  const spread = full ? rows[0].value - rows.at(-1).value : NaN
  const breadth = full ? { up, down, flat: observed - up - down } : null
  const target = rows.find(x => x.symbol === asset)
  const matches = groups.get(asset)
  const name = asset.toUpperCase()
  const basis = 'data.coins[].' + field
  const common = { asset, period, observed, denominator: assets.length }
  const rose = { ...common, id: 'rose', rule: 'value > 0', result: 'UNKNOWN',
    basis: matches.length === 1 ? matches[0].basis : basis }
  const led = { ...common, id: 'led', rule: '4/4 unique, strictly above every other change',
    result: 'UNKNOWN', rank: null, basis, fields: rows.map(row => row.basis) }
  if (target) {
    const v = target.value
    const direction = v > 0 ? 'rose' : v < 0 ? 'fell' : 'was flat'
    const smallestDrop = full && down === observed && target.rank === 1 && !target.tied
    const detail = smallestDrop ? ', the smallest decline of the four' : ''
    Object.assign(rose, { value: v, direction, result: v > 0 ? 'SUPPORTED' : 'CONTRADICTED',
      text: name + ' ' + direction + ' ' + magnitude(v) + detail + '.' })
  } else {
    rose.reason = conflicts.includes(asset) ? 'DUPLICATE_SYMBOL' : 'CHANGE_MISSING'
  }
  if (full) {
    const { rank, tied, value } = target
    const place = rank === 1 ? 'first' : rank + '/4'
    Object.assign(led, { rank, tied, value, result: rank === 1 && !tied ? 'SUPPORTED' : 'CONTRADICTED',
      text: name + (tied ? ' tied for ' : ' ranked ') + place + ' (' + target.display + ').' })
  } else {
    led.reason = conflicts.length ? 'DUPLICATE_SYMBOL' : 'INCOMPLETE_RANKING'
  }
  return { rose, led, summary: { ...common, rows, conflicts, outside, breadth,
    spreadPoints: Number.isFinite(spread) ? spread.toFixed(2) : null } }
}

function eventClaim(events, index) {
  const item = events[index]
  const claim = { id: 'eventTime', event: index, result: 'UNKNOWN', basis: 'data.events[' + index + '].at',
    rule: 'listed instant with explicit timezone' }
  if (!item) return { ...claim, reason: 'NOT_LISTED' }
  if (validDay(item.dateET)) claim.dateET = item.dateET
  const t = instant(item.at)
  if (!Number.isFinite(t)) return { ...claim, reason: item.at == null ? 'TIME_MISSING' : 'TIME_INVALID' }
  return { ...claim, result: 'SUPPORTED', time: iso(t), text: 'Event [' + index + '] was listed for ' + iso(t) + '.' }
}

// Numerical checks also work on unpaid test data. No payment status or current text is issued here.
export function checkEvidence(data, request = {}) {
  validateRequest(request)
  const { asset = 'sol', period = '24h', claim, event } = request
  if (claim === 'eventTime') return { claims: [eventClaim(data.events, event)] }
  const { rose, led, summary } = market(data.coins, asset, period)
  const claims = claim ? [claim === 'led' ? led : rose] : [led, rose]
  if (!claim) {
    const missing = data.events.findIndex(e => e.importance === 3 && !Number.isFinite(instant(e.at)))
    if (missing >= 0) claims.push(eventClaim(data.events, missing))
  }
  return { claims, market: summary }
}

function settlement(card) {
  const r = card?.receipt
  check(record(card) && card.slot === 'Vercel AI SDK' && card.tool === 'biq_open' && card.transport === 'BIQ HTTPS',
    'WRONG_HOST')
  check(record(card.task) && card.task.id === 'open' && Object.keys(card.task).length === 1 &&
    card.source === brief && r?.source === brief, 'WRONG_RESOURCE')
  check(r.status === 'SETTLED' && r.http === 200 && r.network === rail.network &&
    sameAddress(r.asset, rail.asset) && sameAddress(r.payTo, rail.payTo) &&
    typeof r.payer === 'string' && /^0x[\da-f]{40}$/i.test(r.payer) &&
    typeof r.transaction === 'string' && /^0x[\da-fA-F]{64}$/.test(r.transaction) &&
    r.explorer === rail.explorer + r.transaction, 'BAD_RECEIPT')
  const amount = units(card.spentAtomic)
  check(amount > 0n && amount <= 10000n && card.spentAtomic === r.spentAtomic &&
    r.authorizedAtomic === r.spentAtomic, 'AMOUNT_MISMATCH')
  return { status: 'SETTLED', spentAtomic: card.spentAtomic, newSpendAtomic: '0' }
}

function timing(card, nowMs) {
  const data = card.data
  check(record(data) && Array.isArray(data.coins) && data.coins.length &&
    data.coins.every(c => record(c) && typeof c.symbol === 'string' && c.symbol.length) &&
    Array.isArray(data.flags) && data.flags.every(f => typeof f === 'string') &&
    Array.isArray(data.events) && data.events.every(e => record(e) && [1, 2, 3].includes(e.importance)) &&
    (data.nextHigh == null || (record(data.nextHigh) && data.nextHigh.importance === 3)), 'BAD_DATA')
  const [asOf, received, checked, expires, requested] =
    [card.asOf, card.receivedAt, card.checkedAt, card.expiresAt, card.receipt.requestedAt].map(instant)
  check(requested <= received && asOf <= received && received <= checked && asOf < expires, 'BAD_TIMES')
  check(Number.isSafeInteger(nowMs) && nowMs >= checked && Number.isFinite(new Date(nowMs).getTime()), 'CLOCK_ROLLBACK')
  let cutoff = Math.min(expires, asOf + 300000)
  for (const e of [...data.events.filter(e => e.importance === 3), data.nextHigh]) {
    const time = instant(e?.at)
    if (Number.isFinite(time) && time > asOf) cutoff = Math.min(cutoff, time)
  }
  return { asOf, checked, cutoff }
}

function notes(data, status, claims, market) {
  const items = []
  if (status === 'REVIEW') items.push('REVIEW before use')
  if (data.flags.length) items.push('inspect ' + data.flags.length + (data.flags.length === 1 ? ' flag' : ' flags'))
  if (data.events.some(e => e.importance === 3 && !Number.isFinite(instant(e.at))))
    items.push('verify untimed high-impact events with publisher')
  if (market?.outside) items.push(market.outside + ' out-of-scope row(s) excluded')
  if (market?.conflicts.length) items.push('duplicate ' + market.conflicts.join(', '))
  for (const c of claims) {
    if (c.result !== 'UNKNOWN') continue
    if (c.id !== 'eventTime') items.push(c.id + ' UNKNOWN (' + c.observed + '/4, ' + c.reason + ')')
    else if (c.reason === 'NOT_LISTED') items.push('event [' + c.event + '] UNKNOWN · not listed on this card')
    else items.push('event [' + c.event + '] UNKNOWN · ' + (c.dateET ? c.dateET + ' ET, ' : '') +
      'time unavailable · check publisher')
  }
  return items
}

// Only the host chooses the clock. Historical observation and current eligibility stay independent.
export function checkClaims(card, request = {}, nowMs) {
  validateRequest(request)
  const historical = request.mode === 'historical'
  const result = { mode: historical ? 'historical' : 'current',
    payment: { status: 'UNKNOWN', spentAtomic: null, newSpendAtomic: '0' },
    atObservation: 'UNKNOWN', reuseNow: 'UNKNOWN', cutoffExclusive: null, claims: [],
    historicalText: null, currentText: null, needsReview: true }
  try {
    if (card?.warning === 'RESULT_WRITE_FAILED_KEEP_THIS_RECEIPT') {
      result.warning = card.warning
    }
    if (card?.status === 'SETTLED' || (card?.transport === 'Local receipt only' && card?.status !== 'PENDING')) {
      result.code = 'RECEIPT_ONLY'
      return result
    }
    if (['QUOTE', 'FREE', 'MATCHED_402', 'PENDING', 'NOT_SENT', 'BLOCKED'].includes(card?.status)) {
      result.payment.status = card.status
      if (card.spentAtomic === '0' && card.status !== 'PENDING') result.payment.spentAtomic = '0'
      result.code = card.status === 'PENDING' ? 'RECONCILE_ONLY' : 'NO_PAID_BRIEF'
      return result
    }
    result.payment = settlement(card)
    if (card.warning) {
      result.code = card.warning === 'RESULT_WRITE_FAILED_KEEP_THIS_RECEIPT' ? card.warning : 'RECONCILE_ONLY'
      return result
    }
    if (card.status === 'UNKNOWN') return { ...result, code: 'UNUSABLE_CARD' }
    const { asOf, checked, cutoff } = timing(card, nowMs)
    result.asOf = iso(asOf)
    result.cutoffExclusive = iso(cutoff)
    const effective = { ...card, expiresAt: result.cutoffExclusive }
    const current = review(effective, nowMs)
    const point = request.at === 'cutoff' ? cutoff : request.at === 'before' ? cutoff - 1 : checked
    const observed = historical ? review(effective, point) : current
    result.checkedAt = iso(historical ? point : nowMs)
    result.reuseNow = current.status
    result.atObservation = observed.status
    if (!observed.usable) {
      const replayEnd = historical && request.at === 'cutoff' && checked < cutoff && review(effective, checked).usable
      if (!replayEnd) result.code = observed.status === 'EXPIRED' ? 'EXPIRED' : 'UNUSABLE_CARD'
      return result
    }
    const { claims, market } = checkEvidence(observed.data, request)
    result.claims = claims
    if (market) result.market = market
    result.flagCount = observed.data.flags.length
    result.reviewItems = notes(observed.data, observed.status, claims, market)
    result.needsReview = result.reviewItems.length > 0
    const sentences = claims.filter(c => c.text).map(c => c.text)
    if (sentences.length) {
      const label = historical ? 'HISTORICAL · ' + current.status + ' · ' : ''
      const period = market ? ' · ' + market.period : ''
      const warnings = result.needsReview ? ' Check ' + result.reviewItems.join(' · ') + '.' : ''
      result[historical ? 'historicalText' : 'currentText'] =
        label + 'Blockchain IQ · as of ' + result.asOf + period + ' · ' + sentences.join(' ') +
        ' Valid before ' + result.cutoffExclusive + '.' + warnings
    }
    return result
  } catch (error) {
    return { ...result, code: codeOf(error, 'INVALID_CARD') }
  }
}
