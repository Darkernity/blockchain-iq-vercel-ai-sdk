import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, relative, sep } from 'node:path'
import { rail, sameAddress } from '../src/policy.mjs'
import { txID } from '../src/protocol.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const hits = []
let files = 0
const rules = [
  /-----BEGIN (?:\w+ )?PRIVATE KEY-----/,
  /(?:^|[^\w])(?:0x)?[a-fA-F0-9]{64}(?![a-fA-F0-9])/,
  /\b[1-9A-HJ-NP-Za-km-z]{86,89}\b/,
  /(?:BIQ_PRIVATE_KEY|SOLANA_PRIVATE_KEY|secret|mnemonic|api[_-]?key)["']?\s*[:=]\s*["'][^"']{10,}/i,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16}|sk-[\w-]{24,})\b/,
  /\[(?:\s*\d{1,3}\s*,){63}\s*\d{1,3}\s*\]/
]
// Mask only the two exact, mutually consistent public receipt fields. Addresses
// fit neither key pattern and need no exception. Scan every other byte as usual.
function publicReceipt(text) {
  let r
  try { r = JSON.parse(text)?.receipt } catch { return text }
  if (r?.status !== 'SETTLED' || r.network !== rail.network || !txID(r.transaction) ||
      r.explorer !== rail.explorer + r.transaction || !sameAddress(r.asset, rail.asset) ||
      !sameAddress(r.payTo, rail.payTo)) return text
  return text.replace(/"(transaction|explorer)"\s*:\s*"([^"]*)"/g,
    (pair, field, value) => value === r[field] ? pair.replace(value, '') : pair)
}
export function scanText(file, text) {
  if (['evidence/settled-payment.json','evidence/paid-2026-12-18.json'].includes(file)) text = publicReceipt(text)
  if (['demo-live-output.json','desk.html','evidence/walkthrough.json'].includes(file))
    text = text.replace(/"catalogSHA256"\s*:\s*"[0-9a-f]{64}"/g, '')
  if (file === 'manifest.json' || /^(?:skills\/)?biq-[a-z]+\/scripts\/run\.mjs$/.test(file))
    text = text.replace(/"(?:[^"\n]+\.(?:mjs|json|md|svg)|(?:[^"\n]+\/)?LICENSE)"\s*:\s*"[0-9a-f]{64}"/g, '')
  const findings = []
  text.split('\n').forEach((line,i) => {
    if (rules.some(re => re.test(line))) findings.push(i+1)
  })
  return findings
}
function scan(path) {
  for (const f of readdirSync(path,{withFileTypes:true})) {
    if (['node_modules','.git','.npm'].includes(f.name)) continue
    const p = join(path,f.name)
    if (f.isDirectory()) {scan(p);continue}
    files++
    if (!f.isFile() || /^\.env|\.pem$|\.key$/.test(f.name)) { hits.push(relative(root,p));continue }
    const file = relative(root,p).split(sep).join('/')
    for (const line of scanText(file, readFileSync(p,'utf8'))) hits.push(file + '#' + line)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  scan(root)
  console.log(JSON.stringify({files, findings:hits.length, locations:hits}))
  if (hits.length) process.exitCode = 1
}
