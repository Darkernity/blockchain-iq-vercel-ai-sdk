import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { inspect } from 'node:util'
import { gzipSync } from 'node:zlib'
import { catalogUrl, Stop } from '../src/policy.mjs'
import { get, json } from '../src/protocol.mjs'
import { safeRun } from '../src/run.mjs'
import { catalog, encode, lab } from './lab.mjs'

const host = new URL(catalogUrl).hostname
const proxy = 'http://mock-user:mock-pass@proxy.invalid:8080'
const stopped = code => err => err instanceof Stop && err.message === code && !err.cause

function setup(t, lower = false) {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'NODE_USE_ENV_PROXY', 'NO_PROXY', 'no_proxy',
    'NODE_TLS_REJECT_UNAUTHORIZED']) {
    const saved = process.env[key]
    delete process.env[key]
    t.after(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
  }
  process.env[lower ? 'https_proxy' : 'HTTPS_PROXY'] = proxy
  process.env.NODE_USE_ENV_PROXY = '1'
  for (const [module, method] of [[http, 'request'], [https, 'request'], [net, 'connect'], [tls, 'connect']]) {
    const io = t.mock.method(module, method, () => { throw new Error('Unexpected I/O') })
    t.after(() => assert.equal(io.mock.callCount(), 0))
  }
}

test('fetch rejects unpinned targets and unsafe signature headers before I/O', async t => {
  setup(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response())
  for (const url of ['http://' + host, 'https://@' + host, 'https://user@' + host, 'https://' + host + ':444',
    'https://' + host + '.invalid', 'https://api.mainnet-beta.solana.com']) {
    await assert.rejects(get(url, 'test-only'), stopped('INVALID_TARGET'))
  }
  await assert.rejects(get(catalogUrl, 'test\r\nother: value'), stopped('NETWORK_OR_TIMEOUT'))
  assert.equal(fetch.mock.callCount(), 0)
})

test('invalid, conflicting or insecure environment proxy settings stop before fetch', async t => {
  setup(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response())
  for (const value of ['', 'https://proxy.invalid', 'socks5://proxy.invalid', 'http://%ZZ@proxy.invalid',
    'http://proxy.invalid:99999', 'http://proxy.invalid/path']) {
    process.env.HTTPS_PROXY = value
    await assert.rejects(get(catalogUrl), stopped('INVALID_HTTPS_PROXY'))
  }
  process.env.HTTPS_PROXY = proxy
  for (const value of ['', 'https://proxy.invalid', 'http://other.invalid']) {
    process.env.https_proxy = value
    await assert.rejects(get(catalogUrl), stopped('INVALID_HTTPS_PROXY'))
  }
  process.env.https_proxy = proxy
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  await assert.rejects(get(catalogUrl), stopped('TLS_VERIFICATION_DISABLED'))
  assert.equal(fetch.mock.callCount(), 0)
})

test('either bypass list blocks DNS parents, wildcards and port 443 before fetch', async t => {
  setup(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response('{}'))
  for (const key of ['NO_PROXY', 'no_proxy']) {
    process.env.NO_PROXY = process.env.no_proxy = 'unrelated.invalid'
    for (const match of ['*', host, host.toUpperCase() + ':443', 'blockchainiq.co', '.BLOCKCHAINIQ.CO',
      '*.blockchainiq.co:0443', 'blockchainiq.co.', '*chainiq.co', 'co:0']) {
      process.env[key] = 'localhost,127.0.0.1\t' + match + ' other.invalid'
      await assert.rejects(get(catalogUrl), stopped('NO_PROXY_CONFLICT'))
    }
  }
  assert.deepEqual(await safeRun({ recipe: 'open', mode: 'probe' }),
    { status: 'BLOCKED', code: 'NO_PROXY_CONFLICT', spentAtomic: '0' })
  assert.equal(fetch.mock.callCount(), 0)
  process.env.no_proxy = 'chainiq.co,blockchainiq.co.invalid,*.blockchainiq.co:80,' + host + ':8443'
  assert.deepEqual(await json(await get(catalogUrl)), {})
  assert.equal(fetch.mock.callCount(), 1)
})

test('lowercase proxy uses fetch for a complete unsigned catalog and 402 probe', async t => {
  setup(t, true)
  const { q, track } = lab()
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const fetch = t.mock.method(globalThis, 'fetch', async url => url === catalogUrl
    ? new Response(JSON.stringify(catalog))
    : new Response(null, { status: 402, headers: { 'Payment-Required': encode(track.challenge) } }))
  const card = await safeRun({ mode: 'probe', recipe: 'open', cap: '10000' })
  assert.equal(card.status, 'MATCHED_402')
  assert.equal(card.spentAtomic, '0')
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [catalogUrl, q.selected.url])
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [12000, 12000])
  for (const [i, call] of fetch.mock.calls.entries()) {
    const opts = call.arguments[1]
    assert.equal(opts.method, 'GET')
    assert.equal(opts.redirect, 'manual')
    assert.equal(opts.signal, timeout.mock.calls[i].result)
    assert.deepEqual(Object.fromEntries(opts.headers), { accept: 'application/json', 'cache-control': 'no-store' })
  }
})

test('one signature header, one 45s budget and no retry or credential disclosure on fetch failure', async t => {
  setup(t)
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const basic = Buffer.from('mock-user:mock-pass').toString('base64')
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error(proxy, { cause: new Error('Basic ' + basic) })
  })
  await assert.rejects(get(catalogUrl, 'test-only'), err => stopped('PROXY_CONNECT_FAILED')(err) &&
    ['mock-user', 'mock-pass', 'proxy.invalid', basic].every(v => !inspect(err, { showHidden: true }).includes(v)))
  assert.equal(fetch.mock.callCount(), 1)
  const [url, opts] = fetch.mock.calls[0].arguments
  assert.equal(url, catalogUrl)
  assert.equal(opts.redirect, 'manual')
  assert.equal(opts.signal, timeout.mock.calls[0].result)
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [45000])
  assert.deepEqual(Object.fromEntries(opts.headers), {
    accept: 'application/json', 'cache-control': 'no-store', 'payment-signature': 'test-only'
  })
})

test('abort after fetch headers ends the same stream without leaking the original error', async t => {
  setup(t)
  const controller = new AbortController()
  const timeout = t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  const fetch = t.mock.method(globalThis, 'fetch', async (_, { signal }) => new Response(new ReadableStream({
    start(stream) { signal.addEventListener('abort', () => stream.error(new Error(proxy))) }
  })))
  const pending = json(await get(catalogUrl))
  controller.abort()
  await assert.rejects(pending, err => stopped('NETWORK_OR_TIMEOUT')(err) && !inspect(err).includes('mock-pass'))
  assert.equal(timeout.mock.callCount(), 1)
  assert.equal(fetch.mock.callCount(), 1)
})

test('json cancels a decoded fetch stream above 6 MiB regardless of encoded Content-Length', async t => {
  setup(t)
  let cancelled = 0, remaining = 9
  const chunk = new Uint8Array(1024 * 1024)
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(stream) { if (remaining-- > 0) stream.enqueue(chunk); else stream.close() },
    cancel() { cancelled++ }
  }), { headers: { 'Content-Encoding': 'gzip', 'Content-Length': '10' } }))
  await assert.rejects(json(await get(catalogUrl)), stopped('BODY_TOO_LARGE'))
  assert.equal(cancelled, 1)
})

// Exercise Node's built-in fetch (including its internal retries and decoding).
// Replace only the final dispatcher. No socket is needed.
function offlineDispatcher(t, status, headers = {}, bytes) {
  setup(t)
  void globalThis.Headers // Load undici's lazy globals before saving the dispatcher.
  const key = Symbol.for('undici.globalDispatcher.1')
  const original = globalThis[key]
  t.after(() => { globalThis[key] = original })
  const requests = []
  class EnvHttpProxyAgent {
    dispatch(opts, handler) {
      requests.push(opts)
      handler.onConnect(() => {})
      handler.onHeaders(status, Object.entries(headers).flat().map(v => Buffer.from(v)), () => {}, 'offline')
      if (bytes) handler.onData(bytes)
      handler.onComplete([])
      return true
    }
  }
  globalThis[key] = new EnvHttpProxyAgent()
  return requests
}

test('built-in fetch returns 307 and Location without replaying the signed GET', async t => {
  const location = 'https://other.invalid/next'
  const requests = offlineDispatcher(t, 307, { location })
  const res = await get(catalogUrl, 'test-only')
  assert.equal(res.status, 307)
  assert.equal(res.headers.get('location'), location)
  await res.body.cancel()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].origin, new URL(catalogUrl).origin)
  assert.equal(requests[0].idempotent, false)
})

test('built-in fetch cannot dispatch the signed GET twice on 421', async t => {
  const requests = offlineDispatcher(t, 421)
  await assert.rejects(get(catalogUrl, 'test-only'), stopped('PROXY_CONNECT_FAILED'))
  assert.equal(requests.length, 1)
})

test('built-in fetch decodes gzip once before json reads the web stream', async t => {
  const requests = offlineDispatcher(t, 200, { 'content-encoding': 'gzip' }, gzipSync('{"ok":true}'))
  assert.deepEqual(await json(await get(catalogUrl)), { ok: true })
  assert.equal(requests.length, 1)
})

test('a runtime without an active environment dispatcher cannot silently connect directly', async t => {
  offlineDispatcher(t, 200)
  const direct = t.mock.fn()
  globalThis[Symbol.for('undici.globalDispatcher.1')] = { dispatch: direct }
  await assert.rejects(get(catalogUrl), stopped('PROXY_CONNECT_FAILED'))
  assert.equal(direct.mock.callCount(), 0)
})
