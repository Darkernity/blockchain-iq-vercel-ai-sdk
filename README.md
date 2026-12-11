# Risk Window for the Vercel AI SDK

Ask what moved in crypto, which moves run against the monthly trend, and what event comes next. One Blockchain IQ brief can answer all three. The `riskWindow` tool rebuilds its digest from the cached snapshot for the time of each question. A question at or after the next timed high-importance event or the one-hour age cutoff requests another brief. The host controls the USDC budget.

```text
UTC     Offline fixture question             /brief decision       Total fetches
12:00   Which coins moved the most?          Fetch once                  1
12:05   Which moves buck the 30-day trend?   Reuse the same brief        1
12:20   What event comes next?               Reuse the same brief        1
12:30   Fed briefing begins                  Cache cutoff                1
12:31   What comes after the briefing?       Fetch on this question      2
```

**Try it in one command from a clean checkout with Node.js 22 or newer.**

```sh
npm ci --ignore-scripts --no-audit && npm run judge
```

Expect `4 questions | 2 fixture fetches | 2 cache reuses | actual spend $0.00`, then 104 passing tests and `Secret scan passed.` The demo runs the installed AI SDK with a scripted model and an unsigned fixture. Each answer comes from the tool result. The two reuses avoided two fixture fetches compared with fetching once per question. Live dollar savings depend on the actual quotes.

**Separate local-model verification (December 11 UTC / December 12 in Beijing).** The unchanged `askRiskWindow` helper ran against the real Qwen3-0.6B Q8_0 model through llama.cpp and the official `@ai-sdk/openai-compatible` adapter, with only an unsigned fixture and a zero cap. It called `riskWindow({})` and then returned a text-only answer. This is a local model check, not a hosted-provider check. The default judge demo above remains scripted and needs no model download.

**Paid evidence.** On December 11, 2026, this package settled one $0.01 brief on Base under a $0.01 cap, for 10,000 atomic USDC to the pinned Blockchain IQ recipient, with facilitator-paid gas. The on-chain transfer and wallet balance were reconciled after the call. [BaseScan receipt](https://basescan.org/tx/0x410cc25080d96700d74328989ac5d20dc0a58180aba0c2ad7d9baaf9840005ac)

## Make one live paid call

1. Check the current price of `GET /api/x402/v1/brief`. The bundled reference is $0.01. Use a dedicated, low-balance wallet funded with USDC on Base mainnet. [Blockchain IQ catalog](https://www.blockchainiq.co/api/x402/v1)
2. For a clean checkout, copy `.env.example` to `.env`. Edit that local file to set `BIQ_PRIVATE_KEY` to your wallet's 0x-prefixed 32-byte key and `BIQ_MAX_SPEND_USD` to the decimal amount you approve, e.g. `0.01`. You can also supply both variables in the host environment. Only the paid CLI loads the optional file. Existing environment values take precedence. A blank or unset cap uses the bundled brief price.
3. Run the following once.

```sh
npm run demo:paid
```

A successful paid call prints JSON with the original `data` envelope, a `digest` with provenance and refresh time, and `payment`. At the reference price on Base, `payment.amountAtomic` is `"10000"` and `payment.network` is `"eip155:8453"`. Read the settlement transaction at `payment.receipt.transaction`. If valid data arrives without a usable receipt, the CLI preserves the JSON on stdout, exits **2**, and reports `MISSING_RECEIPT` on stderr. A reported receipt must match the authorized payer and amount when those fields are present. Exit **0** with a reported receipt is not independent chain verification. Check Base USDC transfers before another attempt. [Blockchain IQ payment flow](https://www.blockchainiq.co/agents/how-x402-works)

For a live, wallet-free connectivity check, `npm run demo:free` returns Bitcoin network activity with the source, retrieval time and dated values for transactions, active addresses and fees. Each metric carries its unit and basis. [Saved live free response from December 11](examples/sample-output.json)

## Give an agent the cached reader

Keep one tool set for the conversation. This example accepts the host's configured tool-capable model, account and approved cap. Start with a user message and append the returned `responseMessages` to the conversation before the next question.

```js
import { blockchainIqTools } from './src/index.js';
import { askRiskWindow } from './examples/ask-risk-window.js';

export function createReader({ model, account, maxSpendUsd }) {
  const { riskWindow } = blockchainIqTools({ account, maxSpendUsd });
  return messages => askRiskWindow({ model, riskWindow, messages });
}
```

The runnable helper uses `generateText` from the pinned `ai@7.1.4`. Its first step requests `riskWindow({})`. The second step receives the result and can produce text with tools disabled. `stopWhen: [isStepCount(2), …]` bounds generation and stops on tool errors. A one-step generation can yield a tool result and empty answer text. The helper returns `{ answer, output, responseMessages }`. A truncated or empty answer has `answer: null` and retains the brief. A tool failure carries the original error. If generation throws after the tool succeeds, the brief and its payment metadata are in `error.output`. [Runnable reader](examples/ask-risk-window.js) · [SDK tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

| Tool | Use it for | Bundled USD reference |
| --- | --- | --- |
| `riskWindow` | 24h and 7d movers, 24h/30d divergences, missing figures, event windows and refresh decision | $0.01 per new brief |
| `marketBrief` | A new, uncached brief with raw prices, moves, events and flags | $0.01 |
| `economicCalendar` | Economic releases and crypto events over the next 90 days | $0.03 |
| `macroIndicators` | Macro series, values and observation dates | $0.05 |
| `freeSample` | One day's Bitcoin network activity | Free |

All five tools take strictly `{}` through `inputSchema` and validate again at execution. Routes and budgets belong to the host. The four direct tools return `{ data, payment }`. The cached tool returns `{ data, payment, digest, cache, spend }` and shares their budget. Giving an agent only `riskWindow` for brief questions keeps direct uncached purchases out of its tool set. [Blockchain IQ API contract](https://www.blockchainiq.co/openapi.json)

## Read the spend decision

- **Time.** `digest.provenance.sourceAsOf` dates the upstream snapshot. `fetchedAt` dates retrieval. `digest.asOf` is the time the tool evaluated the evidence. A usable source time determines the age cutoff. A missing or future source time can fall back to retrieval time. The earliest timed importance-3 event after the snapshot can shorten the hour. BIQ date/time pairs use America/New_York. An untimed event or a DST gap or fold keeps its Eastern date and `time: null`.
- **Fresh fetch.** `cache.status: 'fresh'` identifies the caller that fetched. Read `digest.refresh.decision` to judge the snapshot itself. An upstream snapshot can already be due when delivered. Another question may fetch again. The cutoff never schedules a background purchase.
- **Reuse.** `reused` uses the cached brief. `shared` joins a refresh already in flight. Both report `payment: null` and `spend.status: 'no_new_payment'`. `spend.originalAmountAtomic` is the original authorization amount when known. An unsigned or unknown amount stays null. Neither a prior authorization nor a bundled price measures money saved on a later call.
- **Payment evidence.** A fresh result reports `unsigned` or `authorization_submitted`. A submitted authorization consumes budget even if the response is lost. Inspect the receipt or transfer history for settlement.

For direct analysis, `composeRiskWindowBrief({ brief, asOf, fetchedAt, calendar })` accepts an explicit observation timestamp and an optional calendar the host already has. The digest preserves nulls as missing and measured zeroes as zero. [Example digest before and at the event](examples/risk-window-output.fixture.json)

### Cache lifetime, clocks and cancellation

The default cache lives in one tool instance. To persist it, pass `riskWindow: { now, store }` to `blockchainIqTools`. Use a trusted store dedicated to BIQ briefs. On first use, `store.get()` returns an entry or null/undefined. After validation, `store.set({ data, fetchedAt, originalAmountAtomic })` saves a copy. Both methods can be async. A read failure prevents a purchase. A write failure preserves the in-memory result and reports `cache.warning: 'store_write_failed'`. Malformed stored data triggers a fresh fetch. Stored fetch times that are missing, invalid or in the future can fall back to a usable source time. [Cache implementation](src/risk-window-tool.js)

One instance coalesces concurrent refreshes. Separate instances can fetch independently, even with a shared store. A caller that cancels after joining or queuing a shared fetch stops waiting. The fetch can finish and consume the host's budget. A failed fetch clears in-flight state. A later question can make a fresh attempt. Reconcile any earlier signed submission first.

`now()` accepts a Date, ISO date-time or epoch milliseconds. Invalid clocks fail before dispatch. A clock failure after a successful fetch preserves the response with the last valid time. A backward clock holds the last observation on reusable data and blocks a needed fetch with `CLOCK_ROLLBACK` until time catches up. The tool rechecks time before delivery so an event during a slow store write is visible.

For a custom host, `createRiskWindowTool({ fetchBrief, now, store })` accepts the same JSON brief envelope and optional public payment metadata as `marketBrief.execute({})`.

## Payment safeguards

| Boundary | Enforcement |
| --- | --- |
| Resource and seller | The challenge must be x402 v2 and match the exact allowlisted HTTPS URL. Both GETs block redirects. The recipient is pinned to Blockchain IQ. |
| Network and asset | Only an `exact` Base mainnet offer with canonical Base USDC and its EIP-3009 domain can pass. |
| Price and budget | A positive atomic quote must fit the client cap and remaining budget. Without an explicit cap, the default cumulative budget is $0.25 and each resource is limited to its bundled price. An explicit cap can approve a changed quote. A zero cap permits unsigned data only. |
| Concurrent calls | The client reserves the quote before awaiting the signer. A cancelled or failed preparation releases the reservation. A late signature after cancellation cannot reach submission. |
| Validity and submission | The challenge timeout must be an integer from 1 to 3,600 seconds. The authorization starts 30 seconds before creation. Before sending, the client checks that it is active and spans at most the quoted timeout plus 30 seconds. It invokes the signer at most once per call and submits the signed GET once through the platform fetch, with no application retry. |
| Recovery | Submitted amounts stay counted after transport errors, redirects, HTTP 402/421 or unclear settlement. A host-supplied `fetchImpl` must honor manual redirects, cancellation and single dispatch. |

The budget lasts for the lifetime of one tool set. Creating a new client starts a new budget. The brief store persists data only. A wallet-wide daily cap across processes would require a shared ledger and reconciliation for pending authorizations. This entry uses the client cap, seller pin, asset checks and single submission for its one-call judge path. [BIQ spending safeguards](https://www.blockchainiq.co/agents/spending-safeguards)

## Troubleshooting

| Signal | Action |
| --- | --- |
| `CONFIG_REQUIRED`, `INVALID_CONFIG`, `WALLET_REQUIRED` | Check local paid CLI configuration, use a Base USDC account, and set a non-negative decimal cap with at most six fractional digits. The offline demo needs no wallet. |
| `PRICE_ABOVE_CAP`, `PRICE_CHANGED`, `SPEND_LIMIT` | Compare the live quote with the approved cap and remaining balance of the client budget. Pending and uncertain authorizations count. Check transfer history before approving more. |
| `PAYMENT_GUARD`, `INVALID_CHALLENGE` | Check the official catalog for resource, network, token, recipient and timeout. These errors precede signing. |
| `AUTHORIZATION_FAILED`, `AUTHORIZATION_WINDOW`, `CLOCK_ROLLBACK` | Check caller cancellation, the signer and the system clock. Cancellation or an invalid window detected before signed dispatch releases the reservation. |
| `PAYMENT_REJECTED`, `MISSING_RECEIPT`, errors after a signed request | Inspect `error.payment` or the returned `payment.warning` and check Base USDC transfers before retrying. A missing receipt can accompany usable data. |
| `TRANSPORT_ERROR`, `HTTP_ERROR`, `INVALID_JSON`, `INVALID_PAYLOAD` | Check HTTPS/proxy connectivity, endpoint status and the named response field. In a proxy-configured environment, try the free CLI with `NODE_USE_ENV_PROXY=1` on a Node version supporting that option. A signed request requires settlement reconciliation first. |
| Install or SDK errors | Check `node --version` for Node 22 or newer and run `npm ci --ignore-scripts --no-audit` in the package directory. npm needs access to the locked packages in its cache or the registry. |

`npm run scan:secrets` checks local environment filenames, common credential files and token patterns. It flags symlinks before reading their targets and exempts the specific public receipt URL above. Git ignores `.env` and `.env.*` except the placeholder template.

[MIT license](LICENSE) · [Verification record](SUBMISSION.md)
