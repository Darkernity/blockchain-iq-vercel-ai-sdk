import { check, codeOf, sameAddress } from './policy.mjs'

const day = 86400000
function epoch(s) {
  check(typeof s === 'string' && /^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(s), 'MISSING_OR_INVALID_DATE')
  const t = Date.parse(s)
  check(Number.isFinite(t) && new Date(s.slice(0, 10)).toISOString().startsWith(s.slice(0, 10)), 'BAD_DATE')
  return t
}
const iso = t => new Date(t).toISOString()
const eastern = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})
export function eventTime(e) {
  if (e.at) return epoch(e.at)
  check(e.time !== undefined, 'BAD_EVENT')
  if (e.time === null) return null
  const label = e.date + ' ' + e.time
  const utc = epoch(e.date + 'T' + e.time + ':00Z')
  const hits = [4, 5].map(h => utc + h * 3600000).filter(t => eastern.format(t) === label)
  check(hits.length === 1, 'AMBIGUOUS_OR_MISSING_ET_HOUR')
  return hits[0]
}
function agenda(rows, start, end, sourced) {
  check(Array.isArray(rows), 'NO_EVENT_LIST')
  const events = []
  let uncertain = false
  for (const e of rows) {
    check([1, 2, 3].includes(e.importance) && typeof e.title === 'string' && e.title, 'BAD_EVENT')
    const t = eventTime(e)
    if (t === null) {
      const d = epoch(e.date)
      if (d + 2 * day < start || d >= end) continue
      if (e.importance === 3) uncertain = true
    } else if (t < start || t >= end) continue
    if (sourced && (!e.source || !/^https?:\/\//.test(e.sourceUrl))) uncertain = true
    events.push({ title: e.title, importance: e.importance, at: t === null ? null : iso(t),
      dateET: e.date, firm: e.firm, source: e.source, url: e.sourceUrl })
  }
  events.sort((a, b) => (a.at || 'z').localeCompare(b.at || 'z'))
  const high = events.find(e => e.importance === 3 && e.at)
  return { events, uncertain, high, boundary: high ? epoch(high.at) : Infinity }
}

// Only releases with a known time can anchor a quiet interval.
function eventSummary(events, start, end) {
  const byEasternDay = {}
  let unknownHigh = 0
  const times = []
  for (const e of events) {
    const date = e.at ? eastern.format(epoch(e.at)).slice(0,10) : e.dateET
    byEasternDay[date] = (byEasternDay[date] || 0) + 1
    if (e.importance !== 3) continue
    if (e.at) times.push(epoch(e.at))
    else unknownHigh++
  }
  const nextRelease = times[0] ?? end
  return { byEasternDay, unknownHigh, scheduledHighFreeUntil: unknownHigh || nextRelease <= start ? null : iso(nextRelease) }
}

function interpret(q, body, received, serverDate) {
  const d = q.task.id === 'sellers' && body?.sellers ? body : body?.data
  check(d && (body.source === 'Blockchain IQ' || q.task.id === 'sellers'), 'BAD_ENVELOPE')
  const task = q.task
  let basis = 'BIQ as-of time', until = Infinity, review = false, data, snapshot, next
  switch (task.id) {
    case 'open': {
      snapshot = epoch(d.asOf)
      check(Array.isArray(d.coins) && d.coins.length && Array.isArray(d.flags) &&
        d.flags.every(f => typeof f === 'string'), 'INCOMPLETE_BRIEF')
      const a = agenda(d.events, snapshot, snapshot + 2 * day, false)
      until = a.boundary
      const coins = d.coins.map(({symbol, price, change24h, change7d, change30d}) =>
        ({symbol, price, change24h, change7d, change30d}))
      const movers = coins.filter(x => Number.isFinite(x.change24h))
        .sort((x,y) => Math.abs(y.change24h) - Math.abs(x.change24h))
      review = a.uncertain || d.flags.length > 0 || coins.some(x => !x.symbol || !Number.isFinite(x.price) || !Number.isFinite(x.change24h))
      const ranked = [...movers].sort((a,b) => b.change24h - a.change24h)
      const breadth = {}
      for (const field of ['change24h','change7d','change30d']) {
        const changes=coins.map(c=>c[field]).filter(Number.isFinite)
        breadth[field]={up:changes.filter(v=>v>0).length,down:changes.filter(v=>v<0).length,observed:changes.length}
      }
      data = { coins, breadth, largestMove24h: movers[0]?.symbol, best24h: ranked[0]?.symbol, worst24h: ranked.at(-1)?.symbol,
        nextHighSeconds: a.high ? Math.max(0, Math.floor((a.boundary - received) / 1000)) : null, flags: d.flags, nextHigh: a.high, events: a.events }
      next = review ? 'Inspect flags, missing values and event timing before reuse.' : 'Use the majors snapshot until its cutoff.'
      break
    }
    case 'events':
    case 'window': {
      const bounded = q.selected.id === 'event-risk'
      basis = 'HTTP Date for schedule retrieval, not the time each release was edited'
      snapshot = epoch(serverDate)
      const start = snapshot
      const localDay = eastern.format(start).slice(0,10)
      let end = eventTime({date:iso(epoch(localDay) + task.days * day).slice(0,10), time:'00:00'})
      if (bounded) {
        check(d.days === task.days && Number.isInteger(d.highImportance) && d.highImportance >= 0, 'WRONG_WINDOW')
        const first = epoch(d.from)
        check(Math.abs(first - start) <= day * 1.5, 'WRONG_START_DAY')
        end = eventTime({ date: iso(first + task.days * day).slice(0,10), time: '00:00' })
      }
      const a = agenda(bounded ? d.events : d, start, end, true)
      a.events = a.events.filter(e => e.importance >= task.minImportance)
      until = Math.min(end, a.boundary)
      review = a.uncertain || !!a.high || a.events.some(e => e.firm === false)
      data = { throughExclusive: iso(end), ...eventSummary(a.events, start, end), events: a.events, nextHigh: a.high, reportedHighCount: bounded ? d.highImportance : undefined }
      next = a.uncertain ? 'Confirm missing times or sources with the publisher.' :
        a.high ? 'Recheck at the first high-importance release.' : 'Use the listed dates and verify tentative entries at source.'
      break
    }
    case 'controls': {
      check(Array.isArray(d.events) && Array.isArray(d.gaps) && 'nextCursor' in d && epoch(d.since) <= epoch(d.until), 'INCOMPLETE_LOG')
      basis = 'End of last reported UTC day'
      snapshot = epoch(d.until) + day - 1
      const changes = d.events.map(({chain, token, type, event, time, tx}) => {
        check(chain && token && event && time && tx, 'INCOMPLETE_CHANGE')
        return { chain, token, type, event, time, tx }
      })
      const partial = !!d.nextCursor || d.gaps.length > 0
      review = partial || changes.length > 0
      data = { from: d.since, through: d.until, changes: changes.slice(0, 12), pageCount: changes.length,
        gaps: d.gaps.length, morePages: !!d.nextCursor, scope: 'Covered EVM deployments only' }
      next = partial ? 'Coverage is incomplete. Inspect gaps and cursor manually. No second page purchased.' :
        review ? 'Verify the named contract changes against their transactions.' : 'No changes on this page. Confirm current issuer state separately.'
      break
    }
    case 'state': {
      check(Array.isArray(d) && d.length, 'NO_TOKEN_STATE')
      snapshot = Math.min(...d.map(x => epoch(x.asOfTime)))
      basis = 'Oldest token as-of time'
      const tokens = d.map(x => {
        check(x.chain && x.token && typeof x.paused === 'boolean' && x.blacklist, 'INCOMPLETE_TOKEN')
        const flags = []
        if (x.paused) flags.push('PAUSED')
        if (!x.blacklist.complete || x.openGaps !== 0 || x.completeDays7d !== 7) flags.push('COVERAGE')
        if (x.blacklist.adds30d > 0) flags.push('BLACKLIST_ADDS')
        if (flags.length) review = true
        return {chain: x.chain, token: x.token, flags, paused: x.paused, blacklist: x.blacklist, netIssuance7d: x.netIssuance7d}
      })
      data = {tokens, scope: 'Issuer state on reported chains only. No peg or Solana guarantee.'}
      next = review ? 'Review flagged deployments with the issuer.' : 'Verify the destination contract and chain independently.'
      break
    }
    case 'research': {
      check(d.slug === task.coin && d.title && typeof d.lede === 'string' && d.markdown && Array.isArray(d.blocks), 'WRONG_OR_INCOMPLETE_ARTICLE')
      basis = 'Article update or publication day UTC. Figures have their own vintage.'
      snapshot = epoch(d.ledeUpdatedAt || d.publishedAt)
      data = { title: d.title, slug: d.slug, url: d.url, lede: d.lede, sections: d.blocks.map(b => b.heading).filter(Boolean),
        figuresAsOf: d.figuresAsOf ?? null, footnotes: d.footnotes }
      review = !d.figuresAsOf || epoch(d.figuresAsOf) > received || epoch(d.figuresAsOf) + q.dataTtlSeconds * 1000 <= received
      next = 'Read the cited sections. Verify figure dates before citing numbers.'
      break
    }
    case 'pulse': {
      check(d.chain === task.chain && Array.isArray(d.metrics) && d.metrics.length, 'WRONG_OR_EMPTY_CHAIN')
      snapshot = epoch(d.refreshedAt)
      basis = 'Network refresh. Each observation carries its own date.'
      const metrics = d.metrics.map(({title, unit, latest, change7dPct}) => ({title,unit,latest,change7dPct}))
      review = metrics.some(m => !Number.isFinite(m.change7dPct) || !m.latest?.t)
      data = {chain: d.chain, metrics, analystReads: d.analystReads}
      next = 'Compare observation dates before using weekly changes.'
      break
    }
    case 'sample':
      check(d.chain === 'btc' && Number.isFinite(d.transactions?.value), 'BAD_SAMPLE')
      snapshot = epoch(d.asOf) + day - 1
      basis = 'End of sampled BTC day UTC'
      data = { transactions: d.transactions, activeAddresses: d.activeAddresses, fees: d.fees }
      next = 'Validate units in your parser. No need for a paid test.'
      break
    case 'library': {
      check(Array.isArray(d), 'NO_INDEX')
      snapshot = epoch(serverDate)
      basis = 'HTTP Date for index retrieval'
      const entries = task.coin ? d.filter(x => x.slug === task.coin) : d
      data = { matches: entries.length, entries: entries.slice(0, 12) }
      review = !entries.length
      next = 'Use an exact listed slug if you need a whole article.'
      break
    }
    case 'sellers': {
      check(Array.isArray(d.sellers), 'NO_ROSTER')
      snapshot = epoch(d.lastProbeAt)
      const rows = task.seller ? d.sellers.filter(x => sameAddress(x.payTo, task.seller, x.network)) : d.sellers
      data = {matches: rows.length, sellers: rows.slice(0,10).map(({payTo, network, grade, rank, uptime7d}) =>
        ({payTo, network, grade, rank, uptime7d}))}
      review = !rows.length
      next = 'Missing is unknown. These grades measure handshakes, not delivery or seller trust.'
      break
    }
    default: check(false, 'UNKNOWN_TASK')
  }
  const expiry = Math.min(until, snapshot + q.dataTtlSeconds * 1000)
  check(snapshot <= received, 'FUTURE_SNAPSHOT')
  return { data, basis, asOf: iso(snapshot), expiresAt: iso(expiry), review, next }
}

// Re-run at consumption time. Payment evidence survives both stale and unreadable data.
export function decision(q, body, {now, received = now, serverDate, receipt = null}) {
  const facts = {task: q.task, source: q.selected.url, attribution:'Blockchain IQ · Data for research, not investment advice.', receivedAt: iso(received), checkedAt: iso(now),
    spentAtomic: receipt?.spentAtomic ?? '0', receipt }
  try {
    check(now >= received, 'CLOCK_ROLLBACK')
    const { review, ...view } = interpret(q, body, received, serverDate)
    if (now >= epoch(view.expiresAt)) return { ...facts, ...view, status: 'EXPIRED', usable: false, next: 'Discard for decisions. No automatic repurchase.' }
    return { ...facts, ...view, status: review ? 'REVIEW' : 'READY', usable: true }
  } catch (e) {
    return { ...facts, status: 'UNKNOWN', code: codeOf(e, 'BAD_DATA'), usable: false, next: 'Check the source and receipt. Do not buy again automatically.' }
  }
}
