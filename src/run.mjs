import { catalogUrl, check, codeOf, rail, Stop } from './policy.mjs'
import { quote } from './recipes.mjs'
import { decision } from './decision.mjs'
import { validate, decode, alive, json, proof, get } from './protocol.mjs'
import { journal } from './journal.mjs'

export async function readPublic(url, send = get) {
  const res = await send(url)
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {})
    throw new Stop('PUBLIC_HTTP_' + res.status)
  }
  return { body: await json(res), date: dateOf(res) }
}
function dateOf(res) {
  const t = Date.parse(res.headers.get('date'))
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}
export async function directory(send = get) {
  try { return (await readPublic(catalogUrl, send)).body }
  catch (err) {
    if (err instanceof Stop && ['INVALID_HTTPS_PROXY', 'PROXY_CONNECT_FAILED',
      'NO_PROXY_CONFLICT', 'TLS_VERIFICATION_DISABLED'].includes(err.message)) throw err
    throw new Stop('CATALOG_UNAVAILABLE')
  }
}
function result(receipt) {
  return { status: receipt.status, receipt, spentAtomic: receipt.spentAtomic, next:
    receipt.status === 'PENDING' ? 'Reconcile only. Compare the wallet, payee, time and amount. Never resubmit.' :
    'Keep the receipt. This intent cannot authorize another payment.' }
}
async function preflightArticle(q, send) {
  const {body} = await readPublic(q.freeOption.url, send)
  const hits = body?.data?.filter(x => x.slug === q.task.coin)
  check(hits?.length === 1 && hits[0].path === new URL(q.selected.url).pathname, 'UNLISTED_COIN')
}
async function challenge(q, send) {
  const unsigned = await send(q.selected.url)
  await unsigned.body?.cancel().catch(() => {})
  check(unsigned.status === 402, 'EXPECTED_HTTP_402')
  return validate(q, decode(unsigned.headers.get('payment-required')))
}
async function purchase(q, required, deps, log) {
  const { clock, send, wallet } = deps
  const signer = await wallet(required.accepts[0], q)
  alive(q, clock())
  const hold = {
    status: 'PENDING', requestedAt: new Date(clock()).toISOString(), source: q.selected.url,
    network: rail.network, payer: signer.payer, payTo: rail.payTo, asset: rail.asset,
    authorizedAtomic: q.selected.atomic, spentAtomic: null
  }
  log.hold(hold)
  let receipt = hold, response, transmitted = false
  try {
    alive(q, clock())
    const token = await signer.sign(required)
    alive(q, clock())
    check(typeof token === 'string' && token.length, 'EMPTY_AUTHORIZATION')
    transmitted = true
    response = await send(q.selected.url, token)
    receipt = { ...hold, ...proof(q, response, signer.payer), http: response.status }
  } catch {
    if (!transmitted) receipt = { ...hold, status: 'NOT_SENT', spentAtomic: '0' }
  }
  // Never send again, including on proof, journal or body failure.
  let persisted = true
  try { log.finish(receipt) } catch { persisted = false }
  const storage = persisted ? {} : { warning: 'RESULT_WRITE_FAILED_KEEP_THIS_RECEIPT' }
  if (receipt.status !== 'SETTLED') {
    await response?.body?.cancel().catch(() => {})
    return { ...result(receipt), ...storage }
  }
  const received = clock()
  const body = await json(response).catch(() => null)
  return { ...decision(q, body, { now: clock(), received, serverDate: dateOf(response), receipt }), ...storage }
}

export async function run(options, deps = {}) {
  const { send = get, clock = Date.now, wallet, ledger = journal, snapshot } = deps
  const { mode = 'quote', intent, ...input } = options
  check(['quote', 'probe', 'pay', 'read', 'receipt'].includes(mode), 'INVALID_MODE')
  check(!snapshot || mode === 'quote', 'SNAPSHOT_IS_READ_ONLY')
  if (mode === 'receipt' || mode === 'pay') {
    const receipt = ledger(intent).read()
    if (mode === 'receipt') {
      check(receipt, 'NO_RECEIPT')
      return result(receipt)
    }
    check(!receipt, 'RECONCILE_ONLY')
  }
  const catalog = snapshot || await directory(send)
  const q = quote(catalog, input, clock())
  if (mode === 'quote') return q
  if (mode === 'read') {
    check(!q.payment, 'PAID_RESOURCE')
    const { body, date } = await readPublic(q.selected.url, send)
    return decision(q, body, {now: clock(), serverDate: date})
  }
  check(q.payment, 'FREE_USE_READ')
  if (q.task.id === 'research') await preflightArticle(q, send)
  const required = await challenge(q, send)
  alive(q, clock())
  if (mode === 'probe') return { ...q, status: 'MATCHED_402', lifetimeSeconds: required.accepts[0].maxTimeoutSeconds }
  check(typeof wallet === 'function', 'NATIVE_WALLET_REQUIRED')
  return purchase(q, required, {send, clock, wallet}, ledger(intent))
}

export async function safeRun(options, deps) {
  try { return await run(options, deps) }
  catch (err) {
    return { status: 'BLOCKED', code: codeOf(err, 'REQUEST_FAILED'), spentAtomic: options.mode === 'pay' ? null : '0' }
  }
}
