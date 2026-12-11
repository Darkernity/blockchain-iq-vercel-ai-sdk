# Risk Window

Risk Window lets a Vercel AI SDK agent ask follow-up questions about a Blockchain IQ brief with zero additional payment inside the same risk window. The `riskWindow` tool fetches when the cache is empty or due, then updates the digest’s event windows on every question.

## Judge quickstart

From a clean checkout, use **Node.js 22 or newer** with npm.

```sh
node --version
npm ci --ignore-scripts
npm test
npm run demo:agent
```

The offline demo shows four questions and fixture fetch counts of **1 → 1 → 1 → 2**. The first three share one brief. The fourth follows a scheduled Fed briefing that triggers a refresh. The AI SDK runs a scripted mock model against an unsigned fixture, with no real payment or LLM.

### One live paid call

**Verified live on 2026-12-11:** one $0.01 `/brief` call settled on Base in [this transaction](https://basescan.org/tx/0x2032ead0f5a7635870bc2601964c525389086af0c7f7a90f59c7465ad095702a) (10,000 atomic USDC to the pinned recipient, gas paid by the facilitator). The returned brief's `asOf` was under a second old, and the receipt carried `success`, `network`, `transaction`, and `payer`.

For the paid step, check the current `/brief` price and fund a dedicated, low-balance wallet with USDC on **Base mainnet**. Prices can change. The bundled brief price is $0.01. [Blockchain IQ live catalog](https://www.blockchainiq.co/api/x402/v1)

```sh
cp .env.example .env
```

Set `BIQ_PRIVATE_KEY` in `.env` or your environment to your own `0x`-prefixed 32-byte wallet key. Set `BIQ_MAX_SPEND_USD` to the cap you approve, for example `0.01` at the bundled price. Only `demo:paid` loads the optional `.env` from its working directory. Existing environment values take precedence, including blank values. The demo uses the bundled price if the resulting cap is blank or unset. Run it once.

```sh
npm run demo:paid
```

| Command | Expected result |
| --- | --- |
| `node --version` | `v22.x.x` or newer |
| `npm ci --ignore-scripts` | Installs lockfile dependencies with lifecycle scripts disabled |
| `npm test` | All 92 test cases pass across four test files |
| `npm run demo:agent` | `OFFLINE FIXTURE` transcript with `fresh → reused → reused → fresh`, movers, divergence, next event and `refreshAt`. |
| `npm run demo:free` | JSON with `source`, `fetchedAt`, and `data` containing `chain: "btc"`, `asOf`, and the `transactions`, `activeAddresses`, and `fees` metrics. Each metric has `value`, `unit`, and `basis`. [Real free sample output, fetched 2026-12-11](examples/sample-output.json) |
| `npm run demo:paid` | JSON with `data` (the full brief envelope), `digest` (including `provenance` and `refresh`), and `payment`. A $0.01 payment reports `amountAtomic: "10000"` and `network: "eip155:8453"`. |

When supplied, the Base transaction ID is `payment.receipt.transaction`. A valid brief with a missing or unreadable receipt still prints and exits successfully, with `payment.receipt: null` and `payment.warning.code: "MISSING_RECEIPT"`. Check the wallet’s Base USDC transfer history before trying again. [Blockchain IQ x402 payment flow](https://www.blockchainiq.co/agents/how-x402-works)

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `PAYMENT_REJECTED` or insufficient USDC | Check the wallet’s USDC balance on Base and its recent transfers before another attempt. |
| Wrong network or `PAYMENT_GUARD` | Use Base mainnet (`eip155:8453`) and canonical Base USDC. If the challenge’s recipient, asset, or URL differs, check the official catalog before proceeding. |
| `PRICE_ABOVE_CAP` or `PRICE_CHANGED` | The error reports the live price and applicable cap. Check the catalog and update `BIQ_MAX_SPEND_USD` only if you approve the price. |
| `INVALID_CHALLENGE` | Check the x402 v2 `PAYMENT-REQUIRED` header and the 1–3,600 second `maxTimeoutSeconds` range. The client stops before signing. |
| `AUTHORIZATION_WINDOW` | Check the system clock. The client stopped before submitting an authorization with an invalid validity window. |
| `MISSING_RECEIPT` | Keep the returned data. **Do not retry blindly.** Check the wallet’s transfers for possible settlement and the transaction ID. |
| `CONFIG_REQUIRED` or `INVALID_CONFIG` | Check `BIQ_PRIVATE_KEY` and `BIQ_MAX_SPEND_USD`. Use a non-negative decimal cap with up to six fractional digits. |
| `TRANSPORT_ERROR`, `HTTP_ERROR`, `INVALID_JSON`, or `INVALID_PAYLOAD` | Check your HTTPS access and the endpoint status. For any failure after signed submission, check Base USDC transfers before retrying. |
| Unsupported Node version or option | Run `node --version`, switch to Node 22 or newer, then rerun `npm ci --ignore-scripts`. |

## Vercel AI SDK

Pass a configured tool-capable model and the host’s approved cap. Keep one tool set for the conversation so follow-up calls share the cache and budget.

```js
import { generateText } from 'ai';
import { blockchainIqTools } from './src/index.js';

export function createRiskWindowReader(model, privateKey, maxSpendUsd) {
  const { riskWindow } = blockchainIqTools({ privateKey, maxSpendUsd });
  return async function askRiskWindow(question) {
    const { toolResults } = await generateText({
      model,
      tools: { riskWindow },
      toolChoice: { type: 'tool', toolName: 'riskWindow' },
      prompt: question,
      maxRetries: 0,
    });
    const result = toolResults[0]?.output;
    if (!result) throw new Error('The risk window tool did not return data.');
    return result;
  };
}
```

All five tools take `{}`. The direct tools `marketBrief`, `economicCalendar`, `macroIndicators`, and `freeSample` return `{ data, payment }`. The cached `riskWindow` fetches the same `marketBrief` resource using the same client and cumulative budget, and returns `{ data, payment, digest, cache, spend }`. Calling `marketBrief` directly bypasses the cache, so give a conversational agent `riskWindow` rather than both brief tools. The bundled references are $0.01 for `/brief`, $0.03 for the calendar, $0.05 for macro indicators, and zero for the free sample. [Blockchain IQ API contract](https://www.blockchainiq.co/openapi.json)

## Cache and spend behavior

- **Refresh** uses `composeRiskWindowBrief`. `refreshAt` is the earlier of the first timed importance-3 event after the snapshot and 60 minutes after the snapshot. When source time is missing or ahead of the fetch clock, the policy can use `fetchedAt`. Calls before `refreshAt` reuse the brief and recompute the digest. Calls at or after `refreshAt` attempt a fetch. An upstream response can still contain a due snapshot, which is visible in `digest.refresh.decision`.
- **Result** includes `cache.status` (`fresh`, `reused`, or `shared`), `cache.reason`, and `cache.refreshAt`. `fresh` means this call fetched the brief. `shared` means this call joined an in-flight fetch. Reused and shared results have `payment: null` and `spend.status: 'no_new_payment'`. `spend.originalAmountAtomic` is the earlier Base USDC authorization amount when known, or `null` for an unsigned or unknown amount. The current quote may differ. A fresh result reports `unsigned` or `authorization_submitted`, with public payment and receipt details when supplied.
- **Storage** defaults to memory for the lifetime of the tool instance. Inject a store with `blockchainIqTools({ ...clientOptions, riskWindow: { now, store } })`. The tool reads `store.get()` on first use and writes `{ data, fetchedAt, originalAmountAtomic }` through `store.set(entry)` after a successful fetch. Both methods can be async. Return `null` or `undefined` from `get()` for an empty store. A read error prevents a fetch. A write error leaves the brief cached in memory and adds `cache.warning: 'store_write_failed'`.
- **Concurrency and cancellation** apply within one tool instance. Separate instances can fetch independently even with the same store. An already-aborted signal prevents the call. After a refresh is queued, aborting a caller stops its wait. The shared fetch continues under the client’s timeout and can spend against the budget even if the callers stop waiting.
- **Failed fetches** clear the in-flight state and propagate their error. An expired entry stays due and a later tool call can attempt a fresh fetch within the remaining budget. Follow the client’s settlement guidance on a signed-request failure.
- **Clock checks** accept a `Date`, an ISO date-time, or epoch milliseconds from `now()`. Invalid clocks fail before dispatch. If the clock fails during a successful fetch, the tool keeps the brief using the last valid time. A backward clock holds the last observed time with `cache.reason: 'clock_rollback'` on reusable data. A refresh during that rollback fails with `CLOCK_ROLLBACK` until the clock catches up. Missing, invalid, or future stored fetch times can fall back to a usable source timestamp. The tool refetches if both times are unusable or the stored brief is malformed.

Hosts can also use `createRiskWindowTool({ fetchBrief, now, store })` directly. Supply a `fetchBrief` function that returns the JSON brief envelope under `data` and optional public `payment` metadata, in the same shape as `marketBrief.execute({})`.

`composeRiskWindowBrief({ brief, asOf, fetchedAt, calendar })` remains available for local analysis with an optional calendar the host already has. The digest includes 24h and 7d movers, 24h/30d divergences, missing coin fields, and high-importance events. Timed events convert from `America/New_York` to UTC. Missing or ambiguous event times are displayed as an Eastern date with `time: null`. [Risk-window fixture showing both decisions](examples/risk-window-output.fixture.json)

## Payment safeguards and verification

| Guard | Enforcement |
| --- | --- |
| Exact resource | The x402 v2 challenge URL must match the requested HTTPS URL on the paid-resource allowlist byte for byte. |
| Chain | The `exact` offer must be on Base mainnet (`eip155:8453`). |
| Token | The offer must use canonical Base USDC and its EIP-3009 domain. |
| Recipient | The offer must pay the pinned Blockchain IQ recipient. |
| Amount | The authorization signs the live quote in USDC atomic units. The quote must fit the host cap and remaining cumulative budget. The default $0.25 budget also limits each resource to its bundled price. |
| Short validity | The challenge must quote an integer `maxTimeoutSeconds` from 1 to 3,600. The signature starts 30 seconds before authorization creation for clock skew and expires at creation time plus the quote. Before sending, the client checks that the window is active and spans at most the quote plus 30 seconds (3,630 seconds maximum). |
| Redirects | Both GETs use manual redirects, and the client rejects redirects in both steps. |
| One authorization | Each client call invokes the signer at most once and submits at most one signed GET. Pending calls reserve their amount before signing. |
| Paid retries | The client submits the one nonce-bound authorization exactly once through the platform `fetch` (so runtime proxy configuration applies) and never retries or signs a second authorization for a call. HTTP 402, HTTP 421, redirects and transport failures are terminal for that call. A submitted amount stays charged to the client budget if settlement is unclear. |
| Host-controlled cap | `maxSpendUsd` is set when the host creates the tool set. Every agent tool takes strictly `{}`. |
| Payments off by default | Signing requires a wallet supplied by the host. A zero cap allows unsigned data only. |

A host-provided `fetchImpl` must honor `redirect: 'manual'` and send each request once. Keep the private key local. `.env` and its variants are ignored by Git, and `.env.example` contains placeholders. `npm run scan:secrets` checks for local `.env` files and common credential patterns, skipping `.git` and `node_modules`. Tests build a synthetic transaction hash in code because literal hashes resemble private keys to the scanner; the scanner exempts only public BaseScan transaction links.

Verified **2026-12-11** from a clean copy with `npm ci --ignore-scripts`: all 92 tests, the offline agent demo and the secret scan pass on Node 22.24.0, and the same suite passes on Node 24.22.1 (npm 10.9.4). A live unsigned `/brief` challenge (300-second timeout) passed every guard up to `WALLET_REQUIRED`. The package and its 26 locked dependencies declare no install-time lifecycle scripts. Paid-path unit tests used fixtures and a stub signer; the live paid call above was run once with a real wallet under a $0.01 cap and verified against the Base USDC transfer log. The saved free sample comes from the live free CLI run on 2026-12-11. [Saved free output](examples/sample-output.json)

Licensed under [MIT](LICENSE). Contest verification details are in [SUBMISSION.md](SUBMISSION.md).
