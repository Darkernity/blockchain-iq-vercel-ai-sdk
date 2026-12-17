**Tested baseline [411696a78ed9def707071058e3d39dca2908e8f5](https://github.com/Darkernity/blockchain-iq-vercel-ai-sdk/tree/411696a78ed9def707071058e3d39dca2908e8f5) · Checks 16 Dec 2026 (UTC) · Node v22.24.0 / npm 10.9.9**

# Vercel AI SDK · Release checks

Core checks ran on isolated Linux copies of this revision with empty HOME, temporary storage and npm cache, without wallet variables. The second runtime was Node v20.19.2 / npm 9.2.0.

On 16 Dec 2026, setup, the unsigned probe, the offline SDK demo and its tests also ran directly on Linux with Node v22.24.0. Setup logs, probe output and Chromium screenshots are archived outside this repository.

| Check | Result | Evidence and scope |
|---|---|---|
| Anonymous public baseline | passed | Earlier 15 Dec UTC record, 50 files, Node 24.22.1, through the unsigned probe and setup |
| Public clone of this revision | not recorded in-tree | This table records checks run before publication. A clone of the published tree cannot be recorded inside the exact tree it verifies, so no result is claimed here |
| Historical transaction | passed | [15 Dec paid brief](settled-payment.json) · Base · HTTP 200 · SETTLED · 10000 atomic. Local receipt checks only |
| New payment on this revision | unverified | No new payment or signature. Historical replay only |
| Frozen payment files | passed | Zero-byte Git diff for existing CLI, source, native, review, manifests and locks |
| Locked setup | passed | `npm run setup` exited 0 after installing 27 packages. The [AI SDK check](../native/check.mjs) dispatched a local quote and ran a model tool call without credentials. |
| Live unsigned probe | passed | 16 Dec 2026 14:29:59.024 UTC · `MATCHED_402` · `brief` · quoted 10000 atomic · `spentAtomic=0` |
| Offline root install and [tests](../test/run.mjs) | passed | 120 passed on Node v24.22.1 in the final rerun (earlier 118 on each of Node 22 and 20), 100 baseline cases retained, zero failures or skips |
| [Routing](../test/accuracy.mjs) | passed | 38/38 development tasks. Separate 27/30 historical holdout was not rerun |
| [Pattern scan](../test/scan.mjs) | passed | 59 files, 0 findings |
| [README offline steps](../README.md#replay-offline) | passed | 24 core commands on Node 22, plus the 2 SDK commands above, including 4 expected exit-1 checks. Empty HOME lookup returned NO_RECEIPT |
| [Claims](../test/inspect.test.mjs) | passed | SOL fell despite leading over 24h and ranked fourth over 7d. Only timed high-impact events after `asOf` can shorten the validity window. The cutoff is exclusive. |
| [AI SDK demo](../native/claim-demo.mjs) | passed | Exit 0 · real SDK, mock model, offline · `led SUPPORTED` · `rose CONTRADICTED` · `eventTime UNKNOWN` · new spend 0 |
| [SDK tests](../native/claim-tool.test.mjs) | passed | 4/4 in the final offline rerun, including invalid and out-of-Date-range clocks (`UNKNOWN`), expiry (`EXPIRED`) and `atObservation` on fallback. Separate from the 120 core tests. |
| [Page interactions](../test/desk.test.mjs) | passed | DOM harness, 10 quotes and caps. 36 generated historical views, period and cutoff changes |
| Chromium layout | passed | The 1280 × 900 desktop and 390 × 844 mobile screenshots of [the desk](../desk.html) were visually checked. No visible overflow or overlap. |
| Browser keyboard, console and network activity | passed | Headless Chrome 159, 32/32 checks across 1280×900 and 390×844: real clicks, Tab and arrow keys, exact one-atomic budgets, zero console errors, page errors or external requests |
| Native Windows and independent reader trial | unverified | Neither tested |

Reproduce the offline checks from [the repository root](../README.md#evidence-and-scope). The [archive](../inspect.mjs) and [local desk](../desk.html) require no setup.

## Published revision verification · 18 Dec 2026

Anonymous public copy of `b64ba7c0f989112dce002ea7a9522a43afe7dd82` on isolated Linux (Node v22.14.0): locked setup exit 0, unsigned probe `MATCHED_402` (`brief`, 10000 atomic, `spentAtomic=0`), core tests 120/120, accuracy 38/38, pattern scan 0 findings.

A new real paid call on this revision settled on Base: [0x1a91e059…e0a6b20c](paid-2026-12-18.json) · HTTP 200 · SETTLED · 10000 atomic USDC. Independently read back on chain: block 71689361, receipt status 0x1, USDC Transfer 10000 atomic to the quoted payee. The 15 Dec archive above is unchanged; its replay stays historical.
