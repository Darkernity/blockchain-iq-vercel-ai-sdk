# Blockchain IQ Happy Holidays · Vercel AI SDK

## Ranking coverage and unsigned quote · 2026-12-13

The demo uses the installed Vercel AI SDK and a scripted model. At 12:00 UTC two of the three measured coins tie, with no XRP percentage available. At the 12:30 event the same brief no longer supports a current ranking. At 12:31 a new synthetic snapshot includes XRP and it leads all four. The two fixture reads cost $0.00. [Run the demo](README.md)

`npm run demo:quote` checks a single unsigned brief challenge against the existing guard. The paid CLI, signer, budget, request and receipt paths are unchanged in this revision. The prompt now tells models how to use the ranking scope. The historical Qwen3 run below used the earlier prompt.

On Node.js 22.24.0 and npm 10.9.9, `npm ci --ignore-scripts --no-audit --prefer-offline` installed 26 packages. `npm run judge` passed the demo, five test files and secret scan. `node --test --experimental-test-isolation=none --test-reporter=spec` reported **120/120 cases, zero skipped**. The six added cases cover missing and tied returns, event expiry, the unsigned 402 at and over the cap, and rejected challenges. These checks use fixtures. No new payment or cloud provider run was performed.

## Decision card · 2026-12-12

The `digest.decision` card was added after the 2026-12-11 live payment recorded below. This update leaves the payment guards, signing, submission and receipt handling unchanged. Verification used offline fixtures and a scripted model only. It required no live BIQ request, wallet or hosted provider.

At 12:20 UTC, `npm run demo:agent` shows why a cached answer needs qualification.

```text
Decision use_with_caution | 4/4 coins | 3 complete rows | 5 missing fields | age 21m | refresh in 10m | missing_fields, event_soon
```

The reasons point to the five missing XRP fields and the 12:30 UTC Fed briefing. Age rounds down to whole minutes. Remaining time rounds up and stays at zero once due. The card returns `refresh` at or after the cutoff, or when the snapshot time is unknown. Otherwise, coverage gaps or the final 15 minutes before an event cutoff yield `use_with_caution`. A complete snapshot outside those conditions is `usable`. [Decision rules](README.md#read-the-decision-card) · [Fixture at the cutoff](examples/risk-window-output.fixture.json)

On Node 24.22.1 with npm 10.9.4, `npm ci --ignore-scripts --no-audit` installed 26 locked packages. `npm run judge` passed the scripted demo, all five test files and the secret scan. The demo made two fixture fetches for four questions and spent $0.00. The sandbox reports file totals by default, so a second run with `NODE_OPTIONS=--test-isolation=none npm run judge` confirmed **114/114 tests passed**, up from 104, with zero skipped. Two test helpers capture child output in temporary files because this sandbox blocks standard I/O pipes. Their exit-code and output assertions remain in place.

## Earlier paid evidence · 2026-12-11

On 2026-12-11 one live `GET /api/x402/v1/brief` settled on Base mainnet under a $0.01 cap. The December 11 build recorded a successful transfer of 10,000 atomic USDC to the pinned BIQ recipient in block 69064109, with facilitator-paid gas (86,298 gas used, zero gas paid by the wallet). The brief's `asOf` was 2026-12-11T15:33:16.416Z. The receipt included `success`, `network`, `transaction` and `payer`, and the wallet USDC balance decreased by exactly 10,000 atomic. [Verified transaction](https://basescan.org/tx/0x410cc25080d96700d74328989ac5d20dc0a58180aba0c2ad7d9baaf9840005ac)

**Earlier payment changes.** The client checks cancellation before the initial GET and observes cancellation or timeout while waiting for the signer. It releases a pre-submission reservation and discards a late signer result. The cancellation regression holds a stub signer open, cancels its call, uses the same one-cent budget for a second fixture request, then releases the first stub and counts one signed GET in total. The signer, x402 offer checks, validity window and signed transport use the baseline implementation. The live settlement above used this cancellation handling. A later change tightened receipt checks. A reported payer or amount, when present, must match the authorization, and the paid CLI exits 2 without a usable receipt while preserving the JSON. Only fixtures exercised that later change.

## Checks before the decision card · 2026-12-11–12

| Check | Observed result |
| --- | --- |
| Clean-copy install | Separate clean directories on Node 22.24.0 and 24.22.1, npm 10.9.4. Each started without `node_modules`. Each `npm ci --ignore-scripts` installed 26 locked packages from the npm cache in offline mode. The lockfile has zero dependencies marked `hasInstallScript`. |
| Judge command | `npm run judge` ran the offline agent demo, the test suite and the secret scan in both clean copies. |
| Tests | 104 of 104 passed on each runtime across five test files, zero skipped. The baseline had 92 tests across four files. A separate mock deadline check also released two waiters on a stalled shared fetch and admitted one later submission within the same cap. |
| Offline agent | Installed `ai@7.1.4`, scripted V4 model, unsigned brief fixture, zero cap. Four questions produced four text answers in two SDK steps each. Cumulative fixture fetches were 1, 1, 1, 2. Two cache reuses and $0.00 actual spend. |
| Secret scan | Passed. That revision contained 29 files excluding dependencies, with the placeholder `.env.example` and no `.env`. |
| Live reads on Node 24.22.1 | Direct HTTPS in the development sandbox initially returned `ERR_SSL_WRONG_VERSION_NUMBER`. Using Node's environment-proxy mode, the unsigned brief reached `WALLET_REQUIRED` after the x402 guards. The free CLI returned the BTC sample dated 2026-12-09. |

The included saved free response comes from the earlier live run. The agent demo uses its own labeled fixture and does not replay the paid transaction. [Saved free sample](examples/sample-output.json) · [Repeatable judge command](README.md)

## Earlier local model verification

2026-12-11 16:32:51 UTC

An independent run used the real Qwen3-0.6B Q8_0 model served on loopback by llama.cpp build b13171 (88405c1af), with `ai@7.1.4` and the official `@ai-sdk/openai-compatible@3.0.104` adapter in an isolated verifier. The December 11 `askRiskWindow` helper requested the named tool. The model returned `riskWindow({})`. A second request with tools disabled yielded “BTC had the largest 24-hour percentage move (+5.5%), and the next high-importance event is the Fed press briefing (2026-12-11T12:30:00.000Z).” This earlier answer omitted the tie with ETH. It demonstrates the tool exchange only. The run took 12.029 s and used one fixture read with payment `null`. No cloud LLM provider, wallet, or new paid call was exercised, and the adapter is not a repository dependency.

## Submission status

The [original repository](https://github.com/Darkernity/blockchain-iq-vercel-ai-sdk) was published earlier. This verification describes a local revision. Public availability of the revision and acceptance of updates have not been confirmed. [Official contest](https://promo.blockchainiq.co/happy-holidays/)
