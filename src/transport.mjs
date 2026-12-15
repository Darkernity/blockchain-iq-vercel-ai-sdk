import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { Readable } from 'node:stream'
import { origin, Stop } from './policy.mjs'

const biqHost = new URL(origin).hostname

function target(input, expected) {
  try {
    const text = String(input)
    const url = new URL(text)
    // Check the original authority too. URL normalizes away empty userinfo.
    const authority = /^https:\/\/([^/?#]+)/i.exec(text)?.[1].toLowerCase()
    if (url.protocol === 'https:' && url.hostname === expected && !url.port &&
        !url.username && !url.password && (authority === expected || authority === expected + ':443')) return url
  } catch { /* URL errors can contain the input. */ }
  throw new Stop('INVALID_TARGET')
}

function proxyConfig() {
  const value = process.env.HTTPS_PROXY ?? process.env.https_proxy
  if (value === undefined) return
  if (!/^http:\/\/[^/?#\\\s]+\/?$/i.test(value)) throw new Stop('INVALID_HTTPS_PROXY')
  try {
    const proxy = new URL(value)
    const hostname = proxy.hostname.replace(/^\[|\]$/g, '')
    const port = Number(proxy.port || 80)
    if (hostname && port > 0) {
      if (!value.includes('@')) return { hostname, port }
      const credentials = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)
      return { hostname, port, auth: 'Basic ' + Buffer.from(credentials).toString('base64') }
    }
  } catch { /* Never propagate the URL or decoding error. */ }
  throw new Stop('INVALID_HTTPS_PROXY')
}

function checkEnvProxy(hostname) {
  const { HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy } = process.env
  // undici prefers lowercase, while proxyConfig() prefers uppercase.
  if (HTTPS_PROXY !== undefined && https_proxy !== undefined && HTTPS_PROXY !== https_proxy) {
    throw new Stop('INVALID_HTTPS_PROXY')
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Stop('TLS_VERIFICATION_DISABLED')

  // Both targets are DNS names pinned to port 443. Cover both lists and
  // both undici suffix rules (bare parent domains and leading wildcards).
  for (const list of [NO_PROXY, no_proxy]) {
    for (const entry of (list ?? '').toLowerCase().split(/[,\s]+/)) {
      if (!entry) continue
      const match = /^(.+):(\d+)$/.exec(entry)
      const port = match ? Number(match[2]) : 0
      if (port && port !== 443) continue
      const domain = (match ? match[1] : entry).replace(/^\*?\./, '').replace(/\.$/, '')
      if (hostname === domain || hostname.endsWith('.' + domain) ||
          (domain.startsWith('*') && hostname.endsWith(domain.slice(1)))) {
        throw new Stop('NO_PROXY_CONFLICT')
      }
    }
  }
}

// Even with manual redirects, undici can dispatch again on HTTP 421.
// Only delegate once to Node's startup proxy agent, never to a direct Agent.
function singleDispatch() {
  let sent = false
  return {
    dispatch(options, handler) {
      const agent = globalThis[Symbol.for('undici.globalDispatcher.1')]
      if (sent || agent?.constructor?.name !== 'EnvHttpProxyAgent') throw new Stop('PROXY_CONNECT_FAILED')
      sent = true
      return agent.dispatch({ ...options, idempotent: false }, handler)
    }
  }
}

// Read the decoded bytes on demand. Keep late errors private and propagate
// cancellation, including when json() hits its byte limit.
function fetchBody(body) {
  const reader = body?.getReader()
  return new ReadableStream({
    async pull(controller) {
      try {
        const chunk = await reader?.read()
        if (!chunk || chunk.done) controller.close()
        else controller.enqueue(chunk.value)
      } catch { controller.error(new Stop('NETWORK_OR_TIMEOUT')) }
    },
    async cancel() { await reader?.cancel().catch(() => {}) }
  }, { highWaterMark: 0 })
}

async function proxyFetch(url, { method, signal, headers, signature, body }) {
  checkEnvProxy(url.hostname)
  try {
    const fields = new Headers(headers)
    fields.delete('content-length')
    if (signature) fields.set('PAYMENT-SIGNATURE', signature)
    const res = await globalThis.fetch(url.href, {
      method, signal, headers: fields, body, redirect: 'manual', dispatcher: singleDispatch()
    })
    return { status: res.status, headers: res.headers, body: fetchBody(res.body) }
  } catch { throw new Stop('PROXY_CONNECT_FAILED') }
}

async function tunnel(url, proxy, signal) {
  const authority = url.hostname + ':443'
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: proxy.hostname, port: proxy.port, method: 'CONNECT', path: authority,
        headers: { Host: authority }, agent: false, maxHeaderSize: 16 * 1024, signal
      })
      req.on('error', reject)
      req.once('connect', (res, socket, head) => {
        if (res.statusCode !== 200 || signal.aborted) {
          socket.destroy()
          return reject()
        }
        if (head.length) socket.unshift(head)
        resolve(socket)
      })
      // Keep credentials out of the URL, agent options and destination request.
      if (proxy.auth) req.setHeader('Proxy-Authorization', proxy.auth)
      req.end()
    })
  } catch { throw new Stop('PROXY_CONNECT_FAILED') }
}

// A single deadline covers the proxy, TLS handshake and origin response.
async function send(url, options) {
  const { method, signal, headers, signature, body } = options
  const proxy = proxyConfig()
  if (signature) {
    try { http.validateHeaderValue('PAYMENT-SIGNATURE', signature) }
    catch { throw new Stop('NETWORK_OR_TIMEOUT') }
  }
  if (proxy && process.env.NODE_USE_ENV_PROXY === '1') return proxyFetch(url, options)
  const socket = proxy && await tunnel(url, proxy, signal)
  const security = { servername: url.hostname, rejectUnauthorized: true, ALPNProtocols: ['http/1.1'] }
  // A custom connection bypasses the Agent, including its HTTPS default port.
  const connection = socket
    ? { defaultPort: 443, createConnection: () => tls.connect({ socket, ...security }) }
    : { agent: false, ...security }
  try {
    return await new Promise((resolve, reject) => {
      const req = https.request(url, { method, signal, headers, maxHeaderSize: 128 * 1024, ...connection }, res => {
        const h = new Headers()
        for (let i = 0; i < res.rawHeaders.length; i += 2) h.append(res.rawHeaders[i], res.rawHeaders[i + 1])
        resolve({ status: res.statusCode, headers: h, body: Readable.toWeb(res) })
      })
      req.on('error', reject)
      req.once('upgrade', (_, upgraded) => { upgraded.destroy(); reject() })
      if (signature) req.setHeader('PAYMENT-SIGNATURE', signature)
      req.end(body)
    })
  } catch {
    socket?.destroy()
    throw new Stop('NETWORK_OR_TIMEOUT')
  }
}

export async function get(input, signature) {
  return send(target(input, biqHost), {
    method: 'GET', signal: AbortSignal.timeout(signature ? 45000 : 12000), signature,
    headers: { Accept: 'application/json', 'Cache-Control': 'no-store' }
  })
}
