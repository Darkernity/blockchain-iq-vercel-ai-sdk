export const origin = 'https://www.blockchainiq.co'
export const base = '/api/x402/v1'
export const catalogUrl = origin + base
export const rail = Object.freeze({
  name: 'Base', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  payTo: '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e', explorer: 'https://basescan.org/tx/'
})

export class Stop extends Error {}
export function check(ok, code) { if (!ok) throw new Stop(code) }
export const codeOf = (err, fallback) => err instanceof Stop ? err.message : fallback
export const one = (rows, match, code) => {
  check(Array.isArray(rows), code)
  const hits = rows.filter(match)
  check(hits.length === 1, code)
  return hits[0]
}
export function sameAddress(a, b, network = rail.network) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return network.startsWith('solana:') ? a === b : a.toLowerCase() === b.toLowerCase()
}
export function atomic(price) {
  const match = typeof price === 'string' && /^\$(0|[1-9]\d{0,14})(?:\.(\d{1,6}))?$/.exec(price)
  check(match, 'INVALID_PRICE')
  const amount = BigInt(match[1]) * 1000000n + BigInt((match[2] || '').padEnd(6, '0'))
  check(amount > 0n, 'INVALID_PRICE')
  return String(amount)
}
export function units(n) {
  check(typeof n === 'string' && /^(0|[1-9]\d{0,20})$/.test(n), 'INVALID_ATOMIC')
  return BigInt(n)
}
export function usdc(n) {
  const digits = units(n).toString().padStart(7, '0')
  return digits.slice(0, -6) + '.' + digits.slice(-6).replace(/0+$/, '').padEnd(2, '0')
}

export function inspect(catalog) {
  check(catalog?.x402Version === 2 && Array.isArray(catalog.data) && catalog.data.length, 'BAD_CATALOG')
  const ids = new Set()
  const rows = catalog.data.map(d => {
    check(d && typeof d.id === 'string' && /^[\w-]+$/.test(d.id) && !ids.has(d.id), 'DUPLICATE_OR_BAD_ID')
    ids.add(d.id)
    check(typeof d.path === 'string' && d.path.startsWith(base) && !/[\s\\?#.]|\/\//.test(d.path), 'BAD_PATH')
    const isFree = d.priceClass === 'free'
    check(isFree ? d.price === 'free' : catalog.priceClasses?.[d.priceClass] === d.price, 'PRICE_CLASS_MISMATCH')
    return { id: d.id, path: d.path, method: d.method, atomic: isFree ? '0' : atomic(d.price) }
  })
  check(rows.some(x => x.id === 'catalog' && x.path === base && x.method === 'GET' && x.atomic === '0'), 'BAD_CATALOG')
  return { total: rows.length, free: rows.filter(x => x.atomic === '0').map(x => x.id), rows }
}
export function pinnedRail(catalog) {
  const r = one(catalog.paymentRails, x => x?.network === rail.network, 'NETWORK_MISMATCH')
  check(r.asset === 'USDC' && (r.assetAddress === undefined || sameAddress(r.assetAddress, rail.asset)), 'ASSET_MISMATCH')
  check(sameAddress(r.payTo, rail.payTo), 'PAYEE_MISMATCH')
  check(r.scheme === undefined || r.scheme === 'exact', 'SCHEME_MISMATCH')
  return rail
}
