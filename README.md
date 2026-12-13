# Risk Window for the Vercel AI SDK

**Can the agent name a market leader yet?** One Blockchain IQ brief lets `riskWindow` rank BTC, ETH, SOL and XRP, spot moves against the 30-day trend and check the next major event. It names ties, shows which figures are missing and stops using the ranking when the brief expires. The host sets the USDC budget.

**Try the offline demo** from a clean checkout on Node.js 22+ with npm. No model download, wallet or network access is needed after installation.

```sh
npm ci --ignore-scripts --no-audit && npm run demo:agent
```

| UTC | What the scripted agent can say from its fixtures |
| --- | --- |
| 12:00 | BTC +5.5% and ETH −5.5% tie for the largest absolute 24h move among three measured coins. The XRP change is missing. |
| 12:05 | Both moves run against the monthly trend. Reuse the same brief. |
| 12:20 | The Fed briefing is ten minutes away. Reuse with caution. |
| 12:30 | The old ranking expires. The clock check makes no request. |
| 12:31 | The next question fetches a second fixture. XRP now has data and leads all four at +7.25%. |

Expect `4 questions | 2 fixture fetches | 2 cache reuses | actual spend $0.00`. Run `npm run judge` for the demo, **120 cases across five test files** and the secret scan. Some test runners report only the file count. [Verification record](SUBMISSION.md)

**One paid brief on Base** costs $0.01 at the bundled price. Run `npm run demo:quote` without a wallet, then [use the one-time prompt](#make-one-live-paid-call) for `npm run demo:paid` if you approve the cost. The quote alone cannot settle a payment.

**Evidence and limits.** [December 11, 2026 Base settlement](https://basescan.org/tx/0x410cc25080d96700d74328989ac5d20dc0a58180aba0c2ad7d9baaf9840005ac) for 10,000 atomic USDC. This predates tighter receipt checks, the decision card and rankings. [Earlier local Qwen3 run](SUBMISSION.md#earlier-local-model-verification) used a fixture. No new payment or cloud model verification accompanies this revision.

## Make one live paid call

From the package directory after installation, check the network and the actual brief route. These commands ignore wallet settings, including `.env`.

```sh
npm run demo:free
npm run demo:quote
```

- `demo:free` returns dated Bitcoin activity, transaction counts, active addresses and fees. [Earlier sample](examples/sample-output.json)
- `demo:quote` sends one unsigned GET to `/api/x402/v1/brief`. It checks the HTTP 402 with the paid client's `guardPayment` at a fixed $0.01 ceiling. At the bundled price expect `status: "fits_under_cap"`, `amountAtomic: "10000"`, `network: "eip155:8453"` and `payment: null`. A higher amount, wrong recipient, redirect, malformed challenge or missing 402 fails the check. Stop and check the [live catalog](https://www.blockchainiq.co/api/x402/v1) if the result differs. A quote neither reserves the price nor verifies your wallet balance.
- If your environment requires an HTTPS proxy, use the configured proxy with `NODE_USE_ENV_PROXY=1` on a Node build that supports it, such as 22.24.0. Retry the unsigned checks first.

**Paid step.** Use a dedicated low-balance wallet with USDC on **Base mainnet**. In an interactive Bash terminal, run this block once and enter the wallet's 0x-prefixed 32-byte key at the hidden prompt. Keep it out of chat, command history and the checkout. The subshell limits the variables to this run.

```bash
(
  set +x
  IFS= read -r -s -p 'Dedicated Base key (hidden) > ' BIQ_PRIVATE_KEY </dev/tty || exit 1
  printf '\n'
  [[ -n "$BIQ_PRIVATE_KEY" ]] || exit 1
  export BIQ_PRIVATE_KEY BIQ_MAX_SPEND_USD=0.01
  npm run --silent demo:paid
)
```

Hosts that already supply `BIQ_PRIVATE_KEY` and `BIQ_MAX_SPEND_USD` can run `npm run --silent demo:paid` directly instead of using the prompt. Only the paid CLI loads an optional local `.env` file. Existing environment values take precedence. A blank or unset cap uses the bundled brief price. Avoid leaving a local environment file behind. The secret scan deliberately flags it.

The paid command checks a **new** quote. A successful result prints JSON with the original `data`, a `digest` and `payment`. At the reference price, expect `payment.amountAtomic` of `"10000"` and `payment.network` of `"eip155:8453"`. Confirm `payment.receipt.transaction` against Base USDC transfers. A reported payer or amount must match the authorization when present.

| Exit | What to do |
| --- | --- |
| 0 | Check the reported settlement on Base. CLI validation alone cannot confirm a chain transfer. |
| 2 · `MISSING_RECEIPT` | Keep stdout JSON. Data arrived without a usable settlement receipt. Reconcile before another attempt. |
| 1 | Read the error code and [troubleshooting](#troubleshooting). If a signed request may have gone out, check transfers before retrying. `UNPAID_RESPONSE` means the endpoint returned data without charging. |

[Blockchain IQ payment flow](https://www.blockchainiq.co/agents/how-x402-works)

## Decide what the agent can report

For each of `24h` and `7d`, `digest.rankings` answers a narrower question than the overall decision card. Only the percentage change for that period determines who can be compared. A missing market-cap rank can trigger caution while leaving a daily comparison valid.

| `action` | Meaning |
| --- | --- |
| `compare_all` | All four changes are measured. |
| `compare_subset` | Two or three changes are measured. State the scope and name the `excluded` symbols. |
| `withhold` | Fewer than two changes are available. No comparative leader. |
| `refresh` | The cutoff has arrived or the clock is unknown. Do not present the old ranking as current. |

`leaders` includes **every** tie by absolute change, with signs preserved. It is empty for `withhold` and `refresh`. The original `movers` list keeps its two-row limit for inspecting the snapshot. The offline demo changes the synthetic XRP row after the cutoff to show how missing data can change the conclusion. It makes no inference about what caused a price change.

## Read the decision card

Each question recomputes `digest.decision` from the normalized rows and the observation time. The card is advisory. The cache still follows `digest.refresh`, and the card itself never triggers a request.

| `status` in priority order | Rule |
| --- | --- |
| `refresh` | The snapshot time is unknown, or `digest.asOf` has reached or passed `refresh.refreshAt`. |
| `use_with_caution` | A coin or field is missing, or the timed high-importance event setting the cutoff is at most 15 minutes away. |
| `usable` | All four rows are complete and neither condition above applies. |

- **Coverage.** `coverage.presentCoins` counts distinct BTC, ETH, SOL and XRP rows out of `expectedCoins` (4). `completeRows` counts rows with finite `price`, `change24h`, `change7d`, `change30d` and `marketCapRank`. Zero counts as measured. `missingFields` sums gaps on present rows only. Absent symbols appear in `missingCoins`.
- **Freshness.** `freshness.snapshotAgeMinutes` rounds elapsed minutes down from the clock selected by `provenance.ageBasis` (source time, falling back to retrieval time). `minutesUntilRefresh` rounds remaining minutes up, with zero at and after the cutoff. Both are `null` without a usable clock. A millisecond before cutoff still shows one minute.
- **Reasons.** Each `reasons` entry has a `code` and a dotted `evidence` path relative to the digest. Coverage gaps come first and remain visible when refresh is due. Follow `missing_fields` to `provenance.missingCoinFields` and `event_soon` to `refresh.event`. At 12:30 UTC the same fixture changes to `refresh` with `event_reached`. [Before and at the event](examples/risk-window-output.fixture.json)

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

For direct analysis, `composeRiskWindowBrief({ brief, asOf, fetchedAt, calendar })` accepts an explicit observation timestamp and an optional calendar the host already has. It returns the same digest, including `decision`.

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
