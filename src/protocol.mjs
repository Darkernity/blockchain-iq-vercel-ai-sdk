import { check, one, rail, sameAddress, units, Stop } from './policy.mjs'
export { get } from './transport.mjs'

export async function json(res) {
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      size += value.length
      check(size <= 6 * 1024 * 1024, 'BODY_TOO_LARGE')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally { await reader.cancel().catch(() => {}) }
}
export function decode(value) {
  check(typeof value === 'string' && value.length > 0 && value.length <= 128 * 1024, 'NO_HEADER')
  const bytes = Buffer.from(value, 'base64')
  check(bytes.toString('base64') === value, 'BAD_ENCODING')
  try { return JSON.parse(bytes.toString('utf8')) } catch { throw new Stop('BAD_HEADER') }
}
export function alive(q, now) {
  check(now >= Date.parse(q.observedAt) && now < Date.parse(q.quoteExpiresAt), 'QUOTE_EXPIRED')
}
export function validate(q, required) {
  check(q.payment && required?.x402Version === 2, 'V2_REQUIRED')
  check(required.resource?.url === q.selected.url, 'RESOURCE_MISMATCH')
  check(Array.isArray(required.accepts) && required.accepts.length <= 32, 'BAD_OFFERS')
  const term = one(required.accepts, x => x?.network === rail.network, 'NETWORK_MISMATCH')
  check(term.scheme === 'exact', 'SCHEME_MISMATCH')
  check(term.amount === q.selected.atomic && units(term.amount) > 0n && units(term.amount) <= units(q.capAtomic), 'AMOUNT_MISMATCH')
  check(sameAddress(term.payTo, rail.payTo), 'PAYEE_MISMATCH')
  check(sameAddress(term.asset, rail.asset), 'ASSET_MISMATCH')
  check(Number.isSafeInteger(term.maxTimeoutSeconds) && term.maxTimeoutSeconds > 0 &&
    term.maxTimeoutSeconds <= 300, 'INVALID_AUTH_LIFETIME')
  if (rail.name === 'Base') {
    check(term.extra?.name === 'USD Coin' && term.extra?.version === '2' &&
      [undefined, 'eip3009'].includes(term.extra.assetTransferMethod), 'WRONG_USDC_DOMAIN')
  } else {
    check(typeof term.extra?.feePayer === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(term.extra.feePayer), 'BAD_FEE_PAYER')
  }
  // A single v2 requirement. Do not pass unreviewed extension sign requests to the signer.
  return { x402Version: 2, resource: { url: q.selected.url }, accepts: [term] }
}
export function txID(value) {
  return typeof value === 'string' && (rail.name === 'Base' ? /^0x[0-9a-fA-F]{64}$/.test(value)
    : /^[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(value))
}
export function proof(q, res, payer) {
  const answer = decode(res.headers.get('payment-response'))
  const tx = answer?.transaction
  const known = txID(tx) && answer.network === rail.network
  const reference = known ? {transaction: tx, explorer: rail.explorer + tx} : {}
  const paid = known && answer.success === true && !answer.errorReason && !answer.error &&
    (answer.status === undefined || ['settled','success','confirmed'].includes(answer.status)) &&
    (answer.payer === undefined || sameAddress(answer.payer, payer)) &&
    (answer.amount === undefined || answer.amount === q.selected.atomic) &&
    (answer.payTo === undefined || sameAddress(answer.payTo, rail.payTo)) &&
    (answer.asset === undefined || sameAddress(answer.asset, rail.asset)) &&
    res.status === 200
  return { ...reference, status: paid ? 'SETTLED' : 'PENDING', spentAtomic: paid ? q.selected.atomic : null }
}

// This is the only interface the native x402 SDK needs. The caller already reduced accepts to one.
export function sdkWallet(client, payer) {
  let called = false
  return { payer, async sign(required) {
    check(!called, 'SIGN_ONCE')
    called = true
    const payload = await client.createPaymentPayload(required)
    const headers = new Headers(client.encodePaymentSignatureHeader(payload))
    const token = headers.get('payment-signature')
    const sent = decode(token)
    validate({payment: rail, selected: {url: required.resource.url, atomic: required.accepts[0].amount},
      capAtomic: required.accepts[0].amount}, { ...sent, accepts: [sent.accepted] })
    check(sent.payload && typeof sent.payload === 'object', 'BAD_SIGNATURE_PAYLOAD')
    return token
  }}
}
