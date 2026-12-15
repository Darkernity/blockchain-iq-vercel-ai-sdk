import { readFileSync } from 'node:fs'
import { catalogUrl, rail } from '../src/policy.mjs'
import { quote } from '../src/recipes.mjs'
import { sdkWallet } from '../src/protocol.mjs'
import { safeRun } from '../src/run.mjs'

export const catalog = JSON.parse(readFileSync(new URL('../evidence/catalog.json',import.meta.url)))
export const now = Date.parse('2026-12-15T14:00:00Z')
export const iso = ms => new Date(ms).toISOString()
export const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64')
export const payer = rail.name === 'Base' ? '0x' + '2'.repeat(40) : 'A'.repeat(44)
export const tx = rail.name === 'Base' ? '0x' + 'b'.repeat(64) : 'B'.repeat(88)
export const event = { title:'Release', date:'2026-12-15', time:'09:03', importance:3, firm:true, source:'Agency', sourceUrl:'https://example.org/release' }
export const brief = () => ({asOf:iso(now),coins:[{symbol:'sol', price:100, change24h:-3},{symbol:'btc',price:50000,change24h:1}],
  flags:[],events:[{...event}]})
export const body = data => ({source:'Blockchain IQ',data})
export const response = (data,status=200,headers={}) => new Response(JSON.stringify(data),{status,headers:{date:new Date(now).toUTCString(), ...headers}})
export function challenge(q) {
  return {x402Version:2, resource:{url:q.selected.url}, accepts:[{
    network:rail.network, scheme:'exact', asset:rail.asset, payTo:rail.payTo, amount:q.selected.atomic,
    maxTimeoutSeconds:300, extra:rail.name === 'Base' ? {name:'USD Coin',version:'2'} : {feePayer:'C'.repeat(44)}
  }]}
}
export function lab(options = {recipe:'open'}) {
  const q = quote(catalog,options,now)
  const track = {sent:0, wallet:0, signed:0, log:null, requests:[], time:now, challenge:challenge(q),
    answer:{success:true, network:rail.network, transaction:tx, payer}, body:body(brief())}
  const deps = {
    ledger: () => ({
      read: () => track.log,
      hold(r) { if (track.log) throw new Error(); track.log = r },
      finish(r) { track.log = r }
    }),
    wallet: async () => {
      track.wallet++
      return sdkWallet({
        async createPaymentPayload(required) {
          track.signed++
          if (!track.log) throw new Error('missing hold')
          if (track.signFails) throw new Error('do-not-print')
          if (track.signSlow) track.time += 60000
          return {x402Version:2,resource:required.resource, accepted:required.accepts[0], payload:{simulation:true}}
        },
        encodePaymentSignatureHeader(p) {return {'PAYMENT-SIGNATURE':encode(p)}}
      },payer)
    },
    clock: () => track.time,
    send: async (url, token) => {
      track.requests.push(url)
      if (url === catalogUrl) return response(catalog)
      if (url === catalogUrl+'/research' && !token) return response(body(track.index ?? []))
      if (!token) return response({},track.firstStatus ?? 402,{'payment-required':encode(track.challenge)})
      track.sent++
      if (track.timeout) throw new Error('do-not-print')
      return response(track.body,track.http ?? 200,track.noProof ? {} : {'payment-response':encode(track.answer)})
    }
  }
  return {q,track,deps,call:(args={})=>safeRun({...options,mode:'pay',intent:'one-intent',...args},deps)}
}
