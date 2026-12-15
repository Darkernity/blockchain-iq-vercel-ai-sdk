import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { check, codeOf, inspect, usdc } from './policy.mjs'
import { normalize, recipes } from './recipes.mjs'
import { directory, run } from './run.mjs'
import { intentOK } from './journal.mjs'

export function parse(args, bound) {
  const definitions = {}
  for (const k of ['recipe','task','days','min','cap','coin','chain','seller','intent','receipt','horizon']) definitions[k] = {type:'string'}
  for (const k of ['pay','read','probe','json','capture','catalog-stdin','native','help','list']) definitions[k] = {type:'boolean'}
  let v
  try {
    const { values, tokens } = parseArgs({args, options: definitions, tokens: true})
    check(tokens.length === new Set(tokens.map(t => t.name)).size, 'DUPLICATE_ARGUMENT')
    v = values
  } catch { check(false, 'INVALID_ARGUMENTS') }
  const {pay,read,probe,json,receipt,intent,capture,native,help,list,horizon,'catalog-stdin':stdin,...input} = v
  check([pay, read, probe, receipt !== undefined, list, help].filter(Boolean).length <= 1, 'CONFLICTING_MODES')
  check(!(capture && stdin) && !((capture || stdin) && (pay || read || probe || receipt)), 'SNAPSHOT_IS_READ_ONLY')
  check(!intent || pay, 'UNEXPECTED_INTENT')
  if (pay) { intentOK(intent); check(input.task === undefined, 'EXPLICIT_RECIPE_REQUIRED') }
  if (receipt !== undefined) {
    check(!native && !horizon && !Object.keys(input).length, 'RECEIPT_ONLY')
    intentOK(receipt)
    return {json, options: {mode:'receipt', intent:receipt}}
  }
  if (help || list) {
    check(!bound && !Object.keys(input).length && !native && !horizon, 'INVALID_ARGUMENTS')
    return {json, help, list, capture, stdin}
  }
  if (input.task === undefined && input.recipe === undefined) {
    check(!pay || bound, 'EXPLICIT_RECIPE_REQUIRED')
    input.recipe = bound?.[0] || 'open'
  }
  const task = normalize(input)
  if (bound) check(bound.includes(task.id), 'WRONG_SKILL')
  return {json, capture, stdin, native: !!(native || pay), horizon,
    options: {...input, intent, mode: pay ? 'pay' : read ? 'read' : probe ? 'probe' : 'quote'}}
}

function printCard(c) {
  const out = ['','  RIGHT CALL   /   ' + c.slot + '   ·   ' + c.status,
    '  ' + c.transport, '  ──────────────────────────────────────────────────────────────']
  if (c.selected) {
    const { selected: pick, task } = c
    out.push('  ' + task.id.toUpperCase() + '   ' + c.useWhen,
      '  PICK     ' + pick.url + '   ' + pick.usdc + ' USDC',
      '  WHY      ' + c.why)
    for (const no of c.declined) out.push('  SKIP     ' + no.id + '  ' + (no.atomic ? usdc(no.atomic) : '—') + '   ' + no.why)
    out.push('  FREE     ' + c.freeOption.note, '           ' + c.freeOption.url,
      '  AVOID    ' + c.skipWhen, '  CAP      ' + c.capAtomic + ' atomic   ·   data TTL ' + c.dataTtlSeconds + 's',
      '  QUOTE    ' + c.resources + ' resources / ' + c.freeCount + ' free   ·   expires ' + c.quoteExpiresAt)
    if (c.payment) out.push('  RAIL     ' + c.payment.network + '   USDC → ' + c.payment.payTo, '  ASSET    ' + c.payment.asset)
    if (c.lifetimeSeconds) out.push('  402      Matched, max authorization ' + c.lifetimeSeconds + 's')
  } else if (c.rows) {
    for (const row of c.rows) out.push('  ' + usdc(row.atomic).padStart(7) + '   ' + row.path)
  } else {
    if (c.expiresAt) out.push('  AS OF    ' + c.asOf + '   →   ' + c.expiresAt + ' (exclusive)', '  BASIS    ' + c.basis)
    if (c.data) out.push(JSON.stringify(c.data, null, 2))
    if (c.receipt) out.push(JSON.stringify(c.receipt, null, 2))
    if (c.code || c.warning) out.push('  CHECK    ' + (c.code || c.warning))
    if (c.source) out.push('  SOURCE   ' + c.source)
    if (c.next) out.push('  NEXT     ' + c.next)
  }
  if (c.tool) out.push('  TOOL     ' + c.tool)
  if (c.skill) out.push('  SKILL    ' + c.skill)
  if (c.preTrade) out.push('  TRADE    ' + c.preTrade.gate + '   ' + c.preTrade.reason)
  out.push('  SPENT    ' + (c.spentAtomic === null ? 'unknown' : usdc(c.spentAtomic) + ' USDC'), '')
  return out.join('\n')
}
export async function main(host, args = process.argv.slice(2)) {
  let card, asJSON = args.includes('--json')
  try {
    const flags = parse(args, host.bound)
    if (flags.help) {
      console.log(host.slot + '  /  node cli.mjs --recipe NAME [--json]\n' +
        'Default is a live quote. --capture replays evidence. --list shows all prices.\n' +
        '--probe checks the unpaid 402. --read fetches only free data.\n' +
        '--native runs the installed framework. --pay --intent ID authorizes one purchase.\n' +
        '--receipt ID only reads local state. Use --cap ATOMIC to lower a cap.\n' +
        Object.entries(recipes).map(([id, s]) => id.padEnd(11) + s.when).join('\n'))
      return
    }
    const { capture, stdin, options } = flags
    const bytes = capture ? readFileSync(new URL('../evidence/catalog.json', import.meta.url)) : stdin ? readFileSync(0) : null
    const snapshot = bytes ? JSON.parse(bytes) : undefined
    if (bytes) check(snapshot && typeof snapshot === 'object', 'BAD_CAPTURE')
    const deps = snapshot ? {snapshot} : {}
    if (flags.list) card = { ...inspect(snapshot || await directory()), status:'CATALOG', spentAtomic:'0' }
    else if (options.mode === 'receipt') card = await run(options)
    else card = await host.execute(options, deps, flags)
    card = { slot: host.slot,
      transport: snapshot ? (stdin ? 'Unsigned catalog input via stdin' : 'Replay of unsigned catalog') :
        options?.mode === 'receipt' ? 'Local receipt only' : 'BIQ HTTPS',
      ...(bytes && { catalogSHA256: createHash('sha256').update(bytes).digest('hex'), evidence: snapshot.evidence,
        executableQuote: false }), ...card }
    if (['UNKNOWN','BLOCKED','EXPIRED','PENDING','NOT_SENT'].includes(card.status)) process.exitCode = 1
  } catch (e) {
    const code = e.code === 'ERR_MODULE_NOT_FOUND' ? 'INSTALL_NATIVE_DEPENDENCIES' : codeOf(e, 'REQUEST_FAILED')
    card = {slot: host.slot, status:'BLOCKED', code, spentAtomic: args.includes('--pay') ? null : '0',
      next: code === 'RECONCILE_ONLY' ? 'Use --receipt with the original intent. Do not replay.' :
        code === 'CLARIFY_TASK' ? 'Choose one explicit --recipe from --help.' :
        code === 'CATALOG_UNAVAILABLE' ? 'Check connectivity. --capture is a read-only replay.' :
        code === 'INSTALL_NATIVE_DEPENDENCIES' ? 'Run npm run setup in the repository first.' : 'Check inputs and the README before proceeding.'}
    process.exitCode = 1
    asJSON = true
  }
  console.log(asJSON ? JSON.stringify(card, null, 2) : printCard(card))
}
