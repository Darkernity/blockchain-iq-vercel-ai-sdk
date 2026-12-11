# Contest submission checklist

A live paid call settled on Base on 2026-12-11: [transaction](https://basescan.org/tx/0x2032ead0f5a7635870bc2601964c525389086af0c7f7a90f59c7465ad095702a), 10,000 atomic USDC ($0.01) from the payout wallet to the pinned Blockchain IQ recipient, verified in the Base USDC transfer log (block 69014558, status success, facilitator-paid gas). Brief `asOf` 2026-12-11T12:48:06.371Z, under a second before fetch; receipt shape `{success, network, transaction, payer}`. The contest deadline is December 25, 2026 at 11:59 p.m. Central. [Contest page](https://promo.blockchainiq.co/happy-holidays/)

## Verified offline on 2026-12-11

Clean-copy checks with `npm ci --ignore-scripts` passed on Node 22.24.0 and Node 24.22.1 (npm 10.9.4); a live unsigned `/brief` challenge passed every guard up to `WALLET_REQUIRED`, and `demo:free` ran live. The package has no install-time lifecycle hooks, and none of its 26 locked dependencies are flagged for install scripts.

- [x] All 92 test cases pass. The `riskWindow` tool reuses a brief until its event or age cutoff, coalesces concurrent refreshes, and shares the direct tools’ budget. Paid-path fixtures verify the 1–3,600 second challenge timeout, the short signed EIP-3009 window with 30 seconds of backdating, and single signed submission with no client retry. The tests use a stub signer.
- [x] `npm run demo:agent` runs the Vercel AI SDK tool-calling path with a scripted mock model and an unsigned fixture. Four questions take two fixture fetches, with the second fetch triggered after the scheduled event. The demo makes no real payment or LLM call.
- [x] `npm run scan:secrets` passes.

## Pending submission

- [ ] Publish the project as a public repository with its MIT license, README, and lockfile. Keep the wallet key and `.env` local.
- [ ] Re-verify from the published public clone (link must resolve) before emailing.
- [x] `demo:free` ran live; `demo:paid` settled once under a $0.01 cap (an earlier signed attempt failed at transport before reaching the server, was proven undeducted on-chain after its authorization window expired, and the signed transport was switched to the platform `fetch` before the successful call). Settlement: https://basescan.org/tx/0x2032ead0f5a7635870bc2601964c525389086af0c7f7a90f59c7465ad095702a
- [ ] Email `partnerships@blockchainiq.co` with the public repository link, slot **Vercel AI SDK**, paid call transaction hash, and public payout wallet address with its network (Base or Solana).
