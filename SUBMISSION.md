# Blockchain IQ Happy Holidays · Vercel AI SDK

## Paid evidence from this copy

On 2026-12-11 one live `GET /api/x402/v1/brief` settled on Base mainnet under a $0.01 cap. This enhanced copy was run live once: a successful transfer of 10,000 atomic USDC to the pinned BIQ recipient in block 69064109, with facilitator-paid gas (86,298 gas used, zero gas paid by the wallet). The brief's `asOf` was 2026-12-11T15:33:16.416Z. The receipt included `success`, `network`, `transaction` and `payer`, and the wallet USDC balance decreased by exactly 10,000 atomic. [Verified transaction](https://basescan.org/tx/0x410cc25080d96700d74328989ac5d20dc0a58180aba0c2ad7d9baaf9840005ac)

**Paid-path change in this copy.** The client checks cancellation before the initial GET and observes cancellation or timeout while waiting for the signer. It releases a pre-submission reservation and discards a late signer result. The cancellation regression holds a stub signer open, cancels its call, uses the same one-cent budget for a second fixture request, then releases the first stub and counts one signed GET in total. The signer, x402 offer checks, validity window and signed transport use the baseline implementation. The live settlement above was made with this enhanced copy. After that settlement, receipt handling was tightened: a reported payer or amount, when present, must match the authorization, and the paid CLI exits 2 without a usable receipt while preserving the JSON. That later check is fixture-tested, not claimed as a second live payment. The standard offline agent demo still uses a scripted model; a separate local-model check is recorded below, and no hosted LLM provider call is claimed.

## Checks on the enhanced copy · 2026-12-11–12

| Check | Observed result |
| --- | --- |
| Clean-copy install | Separate clean directories on Node 22.24.0 and 24.22.1, npm 10.9.4. Each started without `node_modules`. Each `npm ci --ignore-scripts` installed 26 locked packages from the npm cache in offline mode. The lockfile has zero dependencies marked `hasInstallScript`. |
| Judge command | `npm run judge` ran the offline agent demo, the test suite and the secret scan in both clean copies. |
| Tests | 104 of 104 passed on each runtime across five test files, zero skipped. The baseline had 92 tests across four files. A separate mock deadline check also released two waiters on a stalled shared fetch and admitted one later submission within the same cap. |
| Offline agent | Installed `ai@7.1.4`, scripted V4 model, unsigned brief fixture, zero cap. Four questions produced four text answers in two SDK steps each. Cumulative fixture fetches were 1, 1, 1, 2. Two cache reuses and $0.00 actual spend. |
| Secret scan | Passed. The package contains 29 files excluding dependencies, with the placeholder `.env.example` and no `.env`. |
| Live reads on Node 24.22.1 | Direct HTTPS in the development sandbox initially returned `ERR_SSL_WRONG_VERSION_NUMBER`. Using Node's environment-proxy mode, the unsigned brief reached `WALLET_REQUIRED` after the x402 guards. The free CLI returned the BTC sample dated 2026-12-09. |

The included saved free response comes from the earlier live run. The agent demo uses its own labeled fixture and does not replay the paid transaction. [Saved free sample](examples/sample-output.json) · [Repeatable judge command](README.md)

## Local model verification · 2026-12-11 16:32:51 UTC

An independent run used the real Qwen3-0.6B Q8_0 model served on loopback by llama.cpp build b13171 (88405c1af), with `ai@7.1.4` and the official `@ai-sdk/openai-compatible@3.0.104` adapter in an isolated verifier. The unmodified `askRiskWindow` helper requested the named tool; the model returned `riskWindow({})`, then a second request with no tools returned: “BTC had the largest 24-hour percentage move (+5.5%), and the next high-importance event is the Fed press briefing (2026-12-11T12:30:00.000Z).” One fixture read, payment `null`, 12.029 s elapsed (not a latency benchmark). The fixture is not live market data. No cloud LLM provider, wallet, or new paid call was exercised, and the adapter is not a repository dependency.

## Submission status

Local candidate only. The contest deadline is December 25, 2026 at 11:59 p.m. Central. [Official contest](https://promo.blockchainiq.co/happy-holidays/)

- [ ] Publish the MIT-licensed public repository and confirm the link resolves.
- [ ] Recheck the judge path from the public clone.
- [ ] Send the public repository link, Vercel AI SDK slot, paid transaction hash, and public payout address with its network to the contest contact listed on the official page.
