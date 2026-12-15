import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import { Socket } from 'node:net'
import tls from 'node:tls'
import { Duplex, PassThrough } from 'node:stream'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { catalogUrl, Stop } from '../src/policy.mjs'
import { get, json } from '../src/protocol.mjs'
import { safeRun } from '../src/run.mjs'
import { catalog, encode, lab } from './lab.mjs'

const biq = 'www.blockchainiq.co'
const stopped = code => err => err instanceof Stop && err.message === code && !err.cause

function cleanEnv(t) {
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'NODE_USE_ENV_PROXY']) {
    const old = process.env[name]
    delete process.env[name]
    t.after(() => {
      if (old === undefined) delete process.env[name]
      else process.env[name] = old
    })
  }
}

function certificate(name) {
  const dir = mkdtempSync(join(tmpdir(), 'right-call-tls-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-days', '1', '-subj', '/CN=' + name, '-addext', 'subjectAltName=DNS:' + name,
      '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, env: { PATH: process.env.PATH }, stdio: 'ignore' })
    return { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// In sandboxes without TCP listeners, carry the same HTTP and TLS bytes over
// two local streams. Only the connection to the proxy is substituted.
async function listen(t, server) {
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    return server.address().port
  } catch (err) {
    if (!['EACCES', 'EPERM'].includes(err.code)) throw err
    t.mock.method(http.Agent.prototype, 'createConnection', options => {
      assert.ok(options.host === '127.0.0.1' && Number(options.port) === 8080)
      const a = new PassThrough(), b = new PassThrough()
      const client = Duplex.from({ readable: a, writable: b })
      const peer = Duplex.from({ readable: b, writable: a })
      client.on('error', () => {})
      peer.on('error', () => {})
      server.emit('connection', peer)
      return client
    })
    return 8080
  }
}

async function fixture(t, { name = biq, auth = false, lower = false, reply, respond, trust = true, signal } = {}) {
  cleanEnv(t)
  const connects = [], requests = [], tlsErrors = [], sockets = [], deadlines = [], clients = []
  const identity = certificate(name)
  const upstream = https.createServer(identity, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ method: req.method, url: req.url, host: req.headers.host, body,
      sni: req.socket.servername, alpn: req.socket.alpnProtocol, signature: !!req.headers['payment-signature'],
      leaked: !!(req.headers.cookie || req.headers.authorization || req.headers['proxy-authorization']) })
    if (respond) respond(res, req)
    else res.writeHead(200, { 'Set-Cookie': 'unused=1' }).end('{}')
  })
  const proxy = http.createServer()
  proxy.on('connection', socket => {
    sockets.push(socket)
    socket.on('error', () => {})
  })
  t.after(() => { for (const socket of sockets) socket.destroy() })
  const port = await listen(t, proxy)
  const user = randomBytes(6).toString('hex') + '@+'
  const password = randomBytes(6).toString('hex') + ':/% 字'
  const encoded = encodeURIComponent(user) + ':' + encodeURIComponent(password)
  const basic = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  const value = 'http://' + (auth ? encoded + '@' : '') + '127.0.0.1:' + port
  process.env[lower ? 'https_proxy' : 'HTTPS_PROXY'] = value
  proxy.on('connect', (req, socket, head) => {
    connects.push({ url: req.url, host: req.headers.host, bytes: head.length,
      authOK: req.headers['proxy-authorization'] === (auth ? basic : undefined),
      leaked: !!(req.headers['payment-signature'] || req.headers.authorization || req.headers.cookie) })
    if (reply) return reply(socket, basic)
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    upstream.emit('connection', socket)
  })
  // Trust only the generated certificate in this test. Keep native hostname checks.
  const connect = tls.connect, timeout = AbortSignal.timeout, request = http.request
  t.mock.method(http, 'request', options => {
    const req = request(options)
    req.once('socket', socket => clients.push(socket))
    return req
  })
  t.mock.method(tls, 'connect', options => {
    if (!options.socket) throw new Error('Unexpected direct connection')
    const socket = connect(trust ? { ...options, ca: identity.cert } : options)
    socket.on('error', e => tlsErrors.push(e.code))
    return socket
  })
  t.mock.method(AbortSignal, 'timeout', ms => {
    deadlines.push(ms)
    return signal ?? timeout(ms)
  })
  return { connects, requests, deadlines, tlsErrors, clients, redacted: err =>
    [value, user, password, encoded, basic, basic.slice(6)].every(s => !inspect(err, { showHidden: true }).includes(s)) }
}

test('authenticated CONNECT is scoped to the proxy and each GET uses fresh verified TLS', async t => {
  const f = await fixture(t, { auth: true })
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch') })
  for (const marker of [undefined, 'test-only']) {
    const res = await get('https://' + biq + ':443/path?q=1', marker)
    assert.deepEqual(await json(res), {})
  }
  assert.deepEqual(f.deadlines, [12000, 45000])
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(f.connects.length, 2)
  assert.equal(f.requests.length, 2)
  for (const c of f.connects) assert.deepEqual(c, {
    url: biq + ':443', host: biq + ':443', bytes: 0, authOK: true, leaked: false
  })
  for (const [i, r] of f.requests.entries()) assert.deepEqual(r, {
    method: 'GET', url: '/path?q=1', host: biq, sni: biq, alpn: 'http/1.1',
    body: '', signature: !!i, leaked: false
  })
})

test('lowercase proxy without userinfo sends no proxy auth and returns redirects unchanged', async t => {
  const f = await fixture(t, { lower: true, respond: res => res.writeHead(307, { Location: catalogUrl }).end() })
  const res = await get(catalogUrl)
  assert.equal(res.status, 307)
  assert.equal(res.headers.get('location'), catalogUrl)
  await res.body.cancel()
  assert.deepEqual(f.connects, [{ url: biq + ':443', host: biq + ':443', bytes: 0, authOK: true, leaked: false }])
  assert.equal(f.requests.length, 1)
})

test('offline open probe fetches the catalog and unsigned 402 through separate authenticated tunnels', async t => {
  const { q, track } = lab()
  const directory = new URL(catalogUrl).pathname
  const f = await fixture(t, { auth: true, respond(res, req) {
    if (req.url === directory) res.end(JSON.stringify(catalog))
    else res.writeHead(402, { 'Payment-Required': encode(track.challenge) }).end()
  } })
  const card = await safeRun({ mode: 'probe', recipe: 'open', cap: '10000' })
  assert.equal(card.status, 'MATCHED_402')
  assert.equal(card.spentAtomic, '0')
  assert.equal(f.connects.length, 2)
  assert.ok(f.connects.every(c => c.authOK && !c.leaked))
  assert.deepEqual(f.requests.map(r => r.url), [directory, new URL(q.selected.url).pathname])
  assert.ok(f.requests.every(r => r.method === 'GET' && !r.signature && !r.leaked))
})

for (const status of [403, 407, 201, 302]) {
  test('CONNECT ' + status + ' stops before TLS without exposing the proxy or retrying', async t => {
    const f = await fixture(t, { auth: true, reply: (socket, reflected) =>
      socket.end('HTTP/1.1 ' + status + ' Refused\r\nX-Reflected: ' + reflected + '\r\n\r\n') })
    await assert.rejects(get(catalogUrl), err => stopped('PROXY_CONNECT_FAILED')(err) && f.redacted(err))
    assert.equal(f.connects.length, 1)
    assert.ok(f.connects[0].authOK)
    assert.equal(f.requests.length, 0)
    assert.equal(tls.connect.mock.callCount(), 0)
    assert.ok(f.clients[0].destroyed)
  })
}

test('oversized CONNECT headers close the tunnel before TLS', async t => {
  const f = await fixture(t, { reply: socket =>
    socket.write('HTTP/1.1 200 OK\r\nX-Long: ' + 'x'.repeat(17000) + '\r\n\r\n') })
  await assert.rejects(get(catalogUrl), stopped('PROXY_CONNECT_FAILED'))
  assert.equal(tls.connect.mock.callCount(), 0)
  assert.ok(f.clients[0].destroyed)
})

test('extra bytes in the CONNECT packet are passed to the TLS parser', async t => {
  const f = await fixture(t, { reply: socket =>
    socket.write('HTTP/1.1 200 OK\r\n\r\ninvalid-tls-record') })
  await assert.rejects(get(catalogUrl), stopped('NETWORK_OR_TIMEOUT'))
  assert.equal(f.tlsErrors.length, 1)
  assert.match(f.tlsErrors[0], /^ERR_SSL_/)
})

test('a trusted certificate for a different DNS name fails after CONNECT', async t => {
  const f = await fixture(t, { name: 'wrong.invalid' })
  await assert.rejects(get(catalogUrl), stopped('NETWORK_OR_TIMEOUT'))
  assert.equal(f.tlsErrors[0], 'ERR_TLS_CERT_ALTNAME_INVALID')
  assert.equal(f.requests.length, 0)
})

test('untrusted certificate with the right name fails after CONNECT', async t => {
  const f = await fixture(t, { trust: false })
  await assert.rejects(get(catalogUrl), stopped('NETWORK_OR_TIMEOUT'))
  assert.equal(f.tlsErrors[0], 'DEPTH_ZERO_SELF_SIGNED_CERT')
  assert.equal(f.requests.length, 0)
})

function forbidNetwork(t) {
  const unexpected = () => { throw new Error('Unexpected network attempt') }
  const direct = t.mock.method(https, 'request', unexpected)
  const proxy = t.mock.method(http, 'request', unexpected)
  return () => {
    assert.equal(direct.mock.callCount(), 0)
    assert.equal(proxy.mock.callCount(), 0)
  }
}

test('BIQ rejects foreign, insecure, credentialed and alternate-port targets before either connection', async t => {
  cleanEnv(t)
  const check = forbidNetwork(t)
  for (let i = 0; i < 2; i++) {
    for (const url of ['invalid', 'http://' + biq, 'https://' + biq + '.invalid', 'https://' + biq + '.',
      'https://' + biq + ':444', 'https://a@' + biq, 'https://@' + biq, 'https://api.mainnet-beta.solana.com']) {
      await assert.rejects(get(url), stopped('INVALID_TARGET'))
    }
    process.env.HTTPS_PROXY = 'http://127.0.0.1'
  }
  check()
})

test('unsupported or malformed proxy settings block the CLI path without direct fallback', async t => {
  cleanEnv(t)
  const check = forbidNetwork(t)
  for (const setting of ['https://localhost', 'socks://localhost', 'socks5://localhost',
    'http:/localhost', 'http://', '', 'http://%ZZ@localhost', 'http://localhost:99999']) {
    process.env.HTTPS_PROXY = setting
    await assert.rejects(get(catalogUrl), stopped('INVALID_HTTPS_PROXY'))
    assert.equal((await safeRun({ mode: 'probe', recipe: 'open' })).code, 'INVALID_HTTPS_PROXY')
  }
  check()
})

test('without either variable each direct request selects a fresh HTTPS agent with verification', async t => {
  cleanEnv(t)
  const seen = []
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch') })
  const proxy = t.mock.method(http, 'request', () => { throw new Error() })
  t.mock.method(https, 'request', (url, opts) => {
    seen.push({ host: url.hostname, method: opts.method, agent: opts.agent, servername: opts.servername,
      verify: opts.rejectUnauthorized, custom: !!opts.createConnection })
    throw new Error('Stop before DNS')
  })
  await assert.rejects(get(catalogUrl), stopped('NETWORK_OR_TIMEOUT'))
  process.env.NODE_USE_ENV_PROXY = '1'
  await assert.rejects(get(catalogUrl), stopped('NETWORK_OR_TIMEOUT'))
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(proxy.mock.callCount(), 0)
  assert.deepEqual(seen, Array(2).fill({
    host: biq, method: 'GET', agent: false, servername: biq, verify: true, custom: false
  }))
})

test('aborting during proxy connection destroys the pending socket', async t => {
  cleanEnv(t)
  process.env.HTTPS_PROXY = 'http://127.0.0.1'
  const controller = new AbortController()
  const socket = new Socket()
  t.mock.method(http.Agent.prototype, 'createConnection', () => socket)
  t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  const pending = get(catalogUrl)
  controller.abort()
  await assert.rejects(pending, stopped('PROXY_CONNECT_FAILED'))
  assert.ok(socket.destroyed)
})

for (const stage of ['CONNECT', 'TLS', 'response headers']) {
  test('one deadline destroys the socket while waiting for ' + stage, { timeout: 3000 }, async t => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    const reply = stage === 'CONNECT' ? abort : stage === 'TLS' ? socket => {
      socket.once('data', abort)
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
    } : undefined
    const f = await fixture(t, { reply, respond: abort, signal: controller.signal })
    await assert.rejects(get(catalogUrl), stopped(stage === 'CONNECT' ? 'PROXY_CONNECT_FAILED' : 'NETWORK_OR_TIMEOUT'))
    assert.deepEqual(f.deadlines, [12000])
    assert.equal(f.connects.length, 1)
    assert.equal(f.requests.length, stage === 'response headers' ? 1 : 0)
    assert.ok(f.clients[0].destroyed)
  })
}
