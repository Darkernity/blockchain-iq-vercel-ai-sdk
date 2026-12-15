import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { recipes } from './src/recipes.mjs'
import { origin } from './src/policy.mjs'

// For previously trusted output only. This is a local time check, not a receipt authenticator.
export function review(card, now = Date.now()) {
  const id = card?.task?.id
  const spec = Object.hasOwn(recipes,id) ? recipes[id] : null
  const cutoff = Math.min(Date.parse(card?.expiresAt), Date.parse(card?.asOf) + spec?.ttl * 1000)
  const valid = spec && card.usable === true && ['READY','REVIEW'].includes(card.status) &&
    card.source?.startsWith(origin+'/api/') && Date.parse(card.asOf) <= Date.parse(card.receivedAt) &&
    Date.parse(card.receivedAt) <= Date.parse(card.checkedAt) && Date.parse(card.checkedAt) <= now &&
    now < cutoff
  if (!valid) return {status:now >= cutoff?'EXPIRED':'UNKNOWN', usable:false, spentAtomic:card?.spentAtomic ?? null,
    next:'Discard the decision. Keep the original receipt.'}
  const result = {...card, checkedAt:new Date(now).toISOString()}
  if (result.preTrade && cutoff <= now + result.preTrade.horizonSeconds * 1000) {
    result.preTrade = {...result.preTrade,gate:'HOLD',reason:'Evidence does not cover the remaining interval.'}
  }
  if (result.data?.nextHigh?.at) result.data = {...result.data,
    nextHighSeconds:Math.max(0,Math.floor((Date.parse(result.data.nextHigh.at)-now)/1000))}
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let checked
  try { checked = review(JSON.parse(readFileSync(0,'utf8'))) }
  catch { checked = {status:'UNREADABLE', usable:false} }
  console.log(JSON.stringify(checked,null,2))
  if (!checked.usable) process.exitCode = 1
}
