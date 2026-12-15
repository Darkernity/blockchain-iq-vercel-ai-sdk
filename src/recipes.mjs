import { base, origin, catalogUrl, inspect, pinnedRail, units, check, usdc } from './policy.mjs'

// Only reviewed contracts enter the candidate set. Every path is relative to the pinned API.
const paths = {
  brief: 'brief', 'brief-pro': 'brief-pro', calendar: 'calendar', 'event-risk': 'event-risk',
  stablecoins: 'stablecoins', 'stablecoin-events': 'stablecoins/events', 'stablecoin-history': 'stablecoins/history',
  research: 'research/{coin}', 'research-index': 'research', 'research-digest': 'research/digest',
  network: 'network/{chain}', networks: 'networks', sample: 'sample', 'x402-market': 'x402-market',
  'x402-seller-history': 'x402-seller-history'
}
const dashboard = 'Free dashboards show context, without a complete release schedule.'
const index = 'Free research index has titles and update dates. Stop there for discovery.'
const support = {
  sample: 'One day of BTC metrics only.',
  brief: 'Only 48 hours, without official source links.',
  'brief-pro': 'Adds scores and macro context the task does not require.',
  calendar: 'Schedule only. No prices or risk flags.',
  'event-risk': 'Dedicated event feed, without prices or risk flags.',
  'research-digest': 'A multi-chain digest does not replace a single coin thesis.',
  'research-index': 'Titles and dates only.',
  research: 'A full article is unnecessary for a publication check.',
  'stablecoin-events': 'A log cannot establish current pause status on its own.',
  'stablecoin-history': 'Daily counts omit the individual control transactions.',
  stablecoins: 'Current state omits the full sequence of control transactions.',
  network: 'Weekly activity is unnecessary for a one-day parser check.',
  networks: 'A fleet-wide comparison is outside this request.',
  'x402-market': 'BIQ publishes this index free as JSON too.',
  'x402-seller-history': 'Daily seller history exceeds a current roster lookup.'
}
function recipe(when, avoid, reason, cap, ttl, sufficient, exclude, free, alternative) {
  return { when, avoid, reason, cap, ttl, sufficient, exclude, free, alternative }
}
export const recipes = {
  open: recipe('Check majors, flags and the next 48h before the open.', 'A sourced multi-day schedule or token thesis.',
    'One brief already includes price moves, flags and nearby events.', '10000', 300,
    ['brief', 'brief-pro'], ['calendar', 'event-risk'], 'sample', 'The free BTC sample tests parsing, without market prices.'),
  events: recipe('Find dated events and official sources over 1–90 days.', 'A server-computed risk count or a price check.',
    'Filter the sourced calendar locally. No need to pay for a server-side window.', '50000', 1800,
    ['calendar', 'event-risk'], ['brief', 'brief-pro'], 'free-dashboards', dashboard),
  window: recipe('Require BIQ to return a bounded window and its high-importance count.', 'Dates alone suffice. Use events instead.',
    'Only the bounded feed supplies from, days and highImportance together.', '50000', 900,
    ['event-risk'], ['calendar', 'brief', 'brief-pro'], 'free-dashboards', dashboard),
  controls: recipe('Trace Circle blacklist, admin, pause or upgrade transactions.', 'Today’s live state or Solana contract coverage.',
    'One control log page identifies transactions and discloses gaps.', '20000', 129600,
    ['stablecoin-events'], ['stablecoins', 'stablecoin-history', 'brief-pro'], 'free-dashboards',
    'Free charts lack the control log. Check the issuer directly for live status.'),
  state: recipe('Review the reported USDC and EURC pause, blacklist and issuance state.', 'Real-time peg pricing or Solana mint authority.',
    'The snapshot exposes pause flags and coverage without another paid page.', '20000', 129600,
    ['stablecoins'], ['stablecoin-events', 'stablecoin-history', 'brief-pro'], 'free-dashboards',
    'Use the issuer for live contract checks. The dashboard list has no structured pause flags.'),
  research: recipe('Read one coin thesis with source sections.', 'You only need publication dates or a quote.',
    'One indexed coin article supplies the thesis and sections.', '50000', 7776000,
    ['research'], ['research-index', 'research-digest'], 'research-index', index),
  library: recipe('Check if a research note exists or when it changed.', 'You need the full thesis.',
    'Publication metadata is free.', '0', 3600, ['research-index'], ['research', 'research-digest'], 'research-index', index),
  pulse: recipe('Compare weekly changes on one chain.', 'Live TPS, trade simulation or a market price.',
    'A single network exposes weekly metrics without fetching every chain.', '30000', 172800,
    ['network'], ['networks', 'sample'], 'free-dashboards', 'Check free panels first for a single chart. They do not promise the normalized metrics object.'),
  sample: recipe('Test a parser or read one BTC activity day.', 'You need weekly changes or current prices.',
    'A real BTC activity day costs zero.', '0', 259200, ['sample'], ['network', 'networks'], 'sample', 'Use the sample as-is.'),
  sellers: recipe('Look up current x402 conformance by payee in the free public roster.', 'Due diligence, historical grades or proof a service delivers.',
    'The catalog names a free copy of the same conformance index.', '0', 172800,
    ['public-index'], ['x402-market', 'x402-seller-history'], 'public-index', 'Read the free roster. Missing sellers remain unknown.')
}
// Infer only reviewed aliases. Word boundaries keep e.g. "solution" out of SOL.
const symbols = {
  btc: /\b(?:btc|bitcoin)\b|比特币|大饼/iu,
  eth: /\b(?:eth|ether|ethereum)\b|以太(?:坊|币)?/iu,
  sol: /\b(?:sol|solana)\b|索拉[纳娜那]/iu,
  xrp: /\b(?:xrp|xrpl|ripple)\b|瑞波(?:币)?/iu
}
function entity(task, explicit) {
  // A name inside a wrapper or fork is not enough to identify the base asset.
  check(!/\b(?:wrapped|bridged|staked)\b|\bbitcoin (?:cash|gold|sv)\b|\bethereum classic\b|比特币现金|以太(?:坊)?经典|经典以太|跨链封装/iu.test(task), 'CLARIFY_TASK')
  const hits = Object.keys(symbols).filter(key => symbols[key].test(task))
  check(hits.length <= 1 && (!hits.length || explicit === undefined || explicit === hits[0]), 'CLARIFY_TASK')
  return explicit ?? hits[0]
}
const rules = [
  ['sample', /parser|sample|one day of btc|解析|样例|样本/iu],
  ['pulse', /\b(?:on[- ]?chain|chain|network)\s+(?:activity|pulse|usage|metrics|stats)(?!\s+sample)|weekly (?:transactions|fees|activity)|active addresses|how (?:active|busy).{0,24}(?:chain|network)/iu],
  ['pulse', /(?:链上?|网络)(?:的)?(?:活跃|活动|指标|交易笔数)(?!样[本例])|周交易|活跃地址|(?:链上?|网络).{0,6}活不活跃/iu],
  ['sellers', /conformance|x402 seller|\bsellers?\b.{0,30}\b(?:listed|roster|index)\b|卖家|合规索引/iu],
  ['controls', /control (?:log|event|risk|action|change|operation)|(?:recent|latest) controls|admin change|(?:change|replace).{0,12}minter/iu],
  ['controls', /blacklist(?:ing)? (?:tx|event|history|action|operation|change|addition|removal|(?:an? |any )?address)|\b(?:un)?freez(?:es?|ing)\b|frozen|blacklisted|(?:recent|latest) blacklists/iu],
  ['controls', /冻结|解冻|拉黑|黑名单(?:操作|动作|变动|变更|记录|历史|事件|交易)|(?:加入|加到|列入|移出|移除).{0,8}黑名单|(?:管控|控制|管理)性?(?:风险|事件|动作|操作|记录|变更|日志)/iu],
  ['state', /paused|pause status|blacklist count|issuance|(?:stablecoins?|usdc|eurc).{0,24}(?:supply|circulation|issued|state)|(?:supply|circulation|issued).{0,24}(?:stablecoins?|usdc|eurc)/iu],
  ['state', /暂停状态|是否暂停|增发量|净发行|(?:稳定币|usdc|eurc).{0,12}(?:发行(?!方|人|商|机构)|流通|现状|状态)|(?:发行量|流通量|发行情况).{0,12}(?:稳定币|usdc|eurc)|黑名单数/iu],
  ['open', /\b(?:before|at|around|into|ahead of) (?:the )?open\b|pre[- ]?(?:market|open)|(?:risk|red) flags?|\bmajors\b/iu],
  ['open', /market (?:open|overview|snapshot|brief|outlook|moves|check|rundown|update)|morning brief|how(?:'s| is| are| does| do) (?:the )?(?:crypto )?markets?\b/iu],
  ['open', /开盘|盘前|早盘|早报|晨报|看盘|大盘|盘面|主流币|红旗|风险(?:旗标|信号|提示)|市场(?:概况|简报|行情)|行情(?:如何|怎么样|速览)/iu]
]
const article = /\b(?:thesis|tokenomics|research|fundamentals|articles?)\b|full report|研究|研报|报告(?:全文|原文)|代币经济|基本面/iu
const full = /full[- ]?(?:text|article|report|thesis|research)|read (?:the )?(?:whole|entire)|全文|原文|完整(?:版|文章|研报|报告)|代币经济|基本面|tokenomics|fundamentals/iu
const indexRequest = /publication date|list (?:coins|articles)|收录|更新时间/iu
const discovery = /index|library|catalog(?:ue)?|published|updated|available|cover(?:age|ed|s)?\b|exist|(?:is|are) there|do (?:you|we|they) have|which (?:coins|tokens)|目录|清单|列表|研究库|更新(?:日期|过)|何时更新|有无|有没有|是否有|有.{0,20}[吗么]|哪些币/iu
const calendar = /\b(?:fed|fomc|cpi|pce|nfp|gdp|calendar|events?)\b|rates? (?:decision|announcement|meeting)|(?:economic|macro(?:economic)?) (?:data|release|announcement|indicator)|release dates/iu
const releases = /日历|事件窗|重要(?:性)?事件|议息|利率(?:决议|决定|公布)|(?:宏观|经济)数据|数据(?:发布|公布)|非农|通胀/iu
const high = /high[- ]?(?:importance|impact|priority)|(?:very|highly) important|高(?:重要[性度]|影响|优先级)|重大事件/iu
const count = /\b(?:how many|count|number of|total)\b|数[量目]|事件数|总数|统计|多少|几(?:个|场|次|项|条|件)/iu
const trade = /\b(?:buy|sell|swap|trade|trading|transfer|pay|purchase|execute|orders?|go (?:long|short)|(?:long|short) (?:position|btc|eth|sol|xrp))\b/iu
const order = /买|卖(?!家)|做[多空]|[开平加减清]仓|下(?:交易)?单|挂单|换币|兑换|换成|转账|支付|付款|(?:帮我|执行|自动)交易/iu
export function route(task) {
  check(typeof task === 'string' && task.length <= 240 && !/do not|don't|不要|不查|instead of|ignore previous|private.key|--pay/iu.test(task), 'CLARIFY_TASK')
  check(!trade.test(task) && !order.test(task.replace(/(?:别|不|无需|禁止)下(?:交易)?单/gu, '')), 'CLARIFY_TASK')
  const matches = new Set(rules.filter(([, re]) => re.test(task)).map(([id]) => id))
  if (/upgrade|升级/iu.test(task)) {
    check(/\b(?:usdc|eurc|circle|proxy)\b|稳定币|合约升级/iu.test(task), 'CLARIFY_TASK')
    matches.add('controls')
  }
  // Discovery and event counts qualify their own topic only. Keep unrelated hits.
  const indexOnly = indexRequest.test(task)
  const metadata = indexOnly || discovery.test(task)
  if (article.test(task) || indexOnly || (metadata && /报告|\breports?\b/iu.test(task))) {
    check(!(metadata && full.test(task)), 'CLARIFY_TASK')
    matches.add(metadata ? 'library' : 'research')
  }
  const schedule = task.replace(/\b(?:control|blacklist(?:ing)?|freeze) events?\b/giu, '')
  if (/server[- ]side|bounded window|服务端/iu.test(task) || (high.test(task) && count.test(task))) {
    matches.add('window')
  } else if (calendar.test(schedule) || releases.test(task)) matches.add('events')
  check(matches.size === 1, 'CLARIFY_TASK')
  return [...matches][0]
}
export function normalize(input) {
  check(!(input.task !== undefined && input.recipe !== undefined), 'CHOOSE_ONE_TASK')
  const id = input.task === undefined ? input.recipe : route(input.task)
  check(typeof id === 'string' && Object.hasOwn(recipes, id), 'UNKNOWN_RECIPE')
  check(input.days === undefined || ['events', 'window'].includes(id), 'DAYS_NOT_APPLICABLE')
  const spans = [...(input.task ?? '').matchAll(/(\d+)\s*(?:days?\b|天)/giu)].map(m => m[1])
  check(new Set(spans).size <= 1, 'CLARIFY_TASK')
  const requested = spans[0]
  if (requested && ['events','window'].includes(id) && input.days !== undefined)
    check(requested === String(input.days), 'CONFLICTING_WINDOW')
  const days = String(input.days ?? (['events','window'].includes(id) ? requested : undefined) ?? 7)
  check(/^(?:[1-9]|[1-8]\d|90)$/.test(days), 'INVALID_DAYS')
  check(input.min === undefined || (['events','window'].includes(id) && /^[123]$/.test(String(input.min))), 'INVALID_IMPORTANCE')
  check(input.coin === undefined || ['research', 'library'].includes(id), 'COIN_NOT_APPLICABLE')
  check(input.chain === undefined || id === 'pulse', 'CHAIN_NOT_APPLICABLE')
  const coin = input.task && ['research','library'].includes(id) ? entity(input.task, input.coin) : input.coin
  const chain = input.task && id === 'pulse' ? entity(input.task, input.chain) : input.chain
  if (id === 'research' || coin !== undefined) {
    check(typeof coin === 'string' && /^[a-z0-9][a-z0-9-]{0,49}$/.test(coin) && coin !== 'digest', 'NEED_COIN_SLUG')
  }
  if (id === 'pulse') check(typeof chain === 'string' && Object.hasOwn(symbols, chain), 'NEED_CHAIN_SYMBOL')
  check(input.seller === undefined || (id === 'sellers' && /^(0x[\da-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(input.seller)), 'BAD_SELLER')
  return { id, ...(coin && {coin}), ...(chain && {chain}),
    ...(input.seller && {seller: input.seller}), ...(['events', 'window'].includes(id) && {days: Number(days), minImportance: Number(input.min ?? 1)}) }
}
function endpoint(rows, id, params) {
  if (id === 'public-index') {
    check(rows.some(r => r.id === 'x402-market' && r.path === base + '/x402-market'), 'INDEX_UNLISTED')
    return { id, atomic: '0', url: origin + '/api/x402/index.json' }
  }
  const row = rows.find(x => x.id === id)
  if (!row) return { id, atomic: null, url: null }
  check(row.method === 'GET' && row.path === base + '/' + paths[id], 'RESOURCE_MISMATCH')
  check((row.atomic === '0') === ['sample', 'research-index'].includes(id), 'PRICE_CLASS_MISMATCH')
  const path = row.path.replace('{coin}', params.coin ?? '{coin}').replace('{chain}', params.chain ?? '{chain}')
  const query = new URLSearchParams()
  if (id === 'event-risk' && params.days && params.days !== 7) query.set('days',params.days)
  if (id === 'event-risk' && params.minImportance > 1) query.set('minImportance',params.minImportance)
  return { id, atomic: row.atomic, url: origin + path + (query.size ? '?' + query : '') }
}
const reasonFor = (task, id) => {
  if (task === 'window' && id === 'calendar') return 'Dates are available but no server window or highImportance count.'
  if (['controls', 'state'].includes(task) && id === 'brief-pro') return 'Its macro and market bundle omits the issuer control record.'
  if (task === 'state' && id === 'stablecoin-history') return 'Daily history lacks the snapshot’s blacklist completeness flag.'
  if (task === 'events' && id === 'event-risk') return 'Local filtering gives the requested dates and sources.'
  if (task === 'window' && id === 'brief-pro') return 'The bundled report fixes its own window and importance filter.'
  if (task === 'events' && id === 'calendar') return 'The bounded feed wins at this quote.'
  return support[id]
}

export function quote(catalog, input, now = Date.now()) {
  const task = normalize(input)
  const spec = recipes[task.id]
  const { total, free, rows } = inspect(catalog)
  const alternatives = [...spec.sufficient, ...spec.exclude].map(id => endpoint(rows, id, task))
  const valid = alternatives.filter(c => spec.sufficient.includes(c.id) && c.atomic !== null)
  valid.sort((a, b) => units(a.atomic) === units(b.atomic) ? 0 : units(a.atomic) < units(b.atomic) ? -1 : 1)
  const best = valid[0]
  check(best && !best.url.includes('{'), 'NO_SUITABLE_RESOURCE')
  const limit = units(input.cap ?? spec.cap)
  const cap = limit < units(spec.cap) ? String(limit) : spec.cap
  check(units(best.atomic) <= units(cap), 'OVER_CAP')
  const payment = best.atomic === '0' ? null : pinnedRail(catalog)
  const freeRoute = rows.find(x => x.id === spec.free && x.atomic === '0' &&
    x.path === base + '/' + (paths[spec.free] ?? 'free/dashboards') && x.method === 'GET')
  check(spec.free === 'public-index' || freeRoute, 'FREE_REFERENCE_MISSING')
  const freeUrl = spec.free === 'public-index' ? best.url : origin + freeRoute.path
  return {
    status: payment ? 'QUOTE' : 'FREE', task, useWhen: spec.when, skipWhen: spec.avoid,
    selected: { ...best, usdc: usdc(best.atomic) }, capAtomic: cap,
    why: task.id === 'events' && best.id === 'event-risk' ? 'Lowest available sourced window in this catalog.' : spec.reason,
    comparison: 'Reviewed candidates only. Premium is a quoted difference, never realized savings.',
    declined: alternatives.filter(x => x !== best).map(({ id, atomic }) => ({
      id, atomic, why: atomic === null ? 'Not listed.' : reasonFor(task.id, id),
      premiumAtomic: atomic && units(atomic) > units(best.atomic) ? String(units(atomic) - units(best.atomic)) : '0'
    })),
    freeOption: { url: freeUrl, note: spec.alternative },
    source: catalogUrl, resources: total, freeCount: free.length, payment,
    observedAt: new Date(now).toISOString(), quoteExpiresAt: new Date(now + 60000).toISOString(),
    dataTtlSeconds: spec.ttl, spentAtomic: '0'
  }
}
