import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { checkClaims, validateRequest } from './inspect/claims.mjs'
import { usdc } from './src/policy.mjs'

const help = `node inspect.mjs [--archive [--at checked|before|cutoff] | --stdin] [--json]
  [--claim led|rose] [--asset btc|eth|sol|xrp] [--period 24h|7d|30d]
  or --claim eventTime --event INDEX (zero-based)
Default: historical SOL 24h. Stdin accepts only your trusted full CLI JSON (1 MiB).
No wallet, network, journal, payment or automatic refresh.`

function parse(args) {
  const options = {}
  for (const k of ['archive', 'stdin', 'json', 'help']) options[k] = { type: 'boolean' }
  for (const k of ['at', 'claim', 'asset', 'period', 'event']) options[k] = { type: 'string' }
  const { values, tokens } = parseArgs({ args, options, tokens: true })
  const { archive, stdin, json, help, ...request } = values
  if (tokens.length !== Object.keys(values).length || (help && args.length !== 1) ||
      (archive && stdin)) throw Error()
  request.mode = stdin ? 'current' : 'historical'
  if ('event' in request) {
    if (!/^(0|[1-9]\d*)$/.test(request.event)) throw Error()
    request.event = Number(request.event)
  }
  validateRequest(request)
  return { stdin, json, help, request }
}

export async function readStdin(stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > 1024 * 1024) throw Error('INPUT_TOO_LARGE')
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

function render(r, card) {
  const { status, spentAtomic } = r.payment
  const historical = r.mode === 'historical'
  const lines = [
    'RIGHT CALL   Blockchain IQ · ' + (historical ? 'HISTORICAL' : 'STDIN') + ' · now ' + r.reuseNow,
    'Payment      ' + status + ' · ' + (spentAtomic === null ? 'spend unknown' : usdc(spentAtomic) + ' USDC') + ' · new spend 0' + (historical ? ' · evidence/settled-payment.json' : '')
  ]
  const m = r.market
  const draft = m && r.claims.length > 1 ? m.asset.toUpperCase() + ' led the four, so it rose.' : null
  if (draft) lines.push('Draft        ' + draft + ' (' + m.period + ')')
  for (const c of r.claims) {
    const context = c.id === 'eventTime' ? '' : ' · ' + c.period + ' · ' + c.observed + '/4 observed'
    const rank = c.rank ? ' · rank ' + c.rank + '/4' : ''
    const breadth = c.rank && m.breadth ? ' · ' + m.breadth.up + ' up, ' + m.breadth.down + ' down' : ''
    const first = c.rank > 1 ? ' · first ' + m.rows.filter(row => row.rank === 1)
      .map(row => row.symbol.toUpperCase() + ' ' + row.display).join(', ') : ''
    const title = historical && c.id === 'eventTime' ? card.data.events[c.event]?.title : null
    const label = title && /^[A-Za-z0-9 .-]{1,64}$/.test(title) ? ' · ' + title : ''
    const missing = c.reason ? ' · ' + c.reason + (c.dateET ? ' · ' + c.dateET + ' ET' : '') : ''
    lines.push(c.id.padEnd(13) + c.result + label + rank + first + context + breadth + missing + ' · ' + c.basis)
  }
  const facts = r.claims.filter(c => c.text && (c.id !== 'led' || r.claims.length === 1)).map(c => c.text)
  if (facts.length) lines.push('Checked      ' + facts.join(' ') + ' · as of ' + r.asOf)
  else if (r.code || !r.claims.length) lines.push('Withdrawn    ' + (r.warning || r.code || r.atObservation))
  if (r.reviewItems?.length) {
    const warnings = r.reviewItems.filter(item => item !== 'REVIEW before use' && (!item.startsWith('event [') || r.claims.length === 1))
    if (warnings.length) lines.push('Check        ' + warnings.join(' · '))
  }
  if (r.checkedAt) {
    const timing = r.atObservation + ' at ' + r.checkedAt + ' · cutoff (exclusive) ' + r.cutoffExclusive
    if (lines.at(-1).startsWith('Check ')) lines[lines.length - 1] += ' · ' + timing
    else lines.push('Observed     ' + timing)
  }
  return lines.join('\n')
}

async function main() {
  let args
  try { args = parse(process.argv.slice(2)) }
  catch {
    console.error('INVALID_ARGUMENTS')
    process.exitCode = 2
    return
  }
  if (args.help) return console.log(help)
  let card
  try {
    card = args.stdin ? await readStdin(process.stdin)
      : JSON.parse(readFileSync(new URL('./evidence/settled-payment.json', import.meta.url)))
  }
  catch {
    console.log(args.json ? '{"code":"UNREADABLE","currentText":null}' : 'UNREADABLE')
    process.exitCode = 1
    return
  }
  const result = checkClaims(card, args.request, Date.now())
  console.log(args.json ? JSON.stringify(result, null, 2) : render(result, card))
  if (result.code) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
