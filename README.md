# Right Call · Vercel AI SDK

**Right Call checks market claims against one 0.01 USDC Blockchain IQ brief and shows your agent what it can say, why, and until when.**

**SOL ranked first. Did it rise?** It fell 1.68% over 24h, the smallest drop of four. Over 7d it ranked last.

Blockchain IQ · 15 Dec 2026 · **HISTORICAL / EXPIRED** · [TX 0x6fd6616a…71884cf7](evidence/settled-payment.json)

[Run the judge payment](#judge-run--one-real-paid-call) · [Replay offline](#replay-offline) · No install needed for `node inspect.mjs --archive`

Actual output of that command on the archived brief, **HISTORICAL / EXPIRED** (payment and review lines omitted):

~~~text
RIGHT CALL   Blockchain IQ · HISTORICAL · now EXPIRED
Draft        SOL led the four, so it rose. (24h)
led          SUPPORTED · rank 1/4 · 24h · 4/4 observed · 0 up, 4 down · data.coins[].change24h
rose         CONTRADICTED · 24h · 4/4 observed · data.coins[2].change24h
eventTime    UNKNOWN · ECB rate decision · TIME_MISSING · 2026-12-17 ET · data.events[3].at
Checked      SOL fell 1.68%, the smallest decline of the four. · as of 2026-12-15T13:13:15.277Z
~~~

## Judge run · one real paid call

Run setup without wallet credentials. The probe checks the live quote and spends nothing. The final command authorizes one real purchase, capped at 0.01 USDC. Use a fresh intent for a new purchase and keep it for lookup. Check `receipt.status`, `receipt.transaction` and `spentAtomic` before interpreting the market data. A settled purchase can still require review.

**Node 20+.** Use WSL on Windows (the commands use POSIX redirection and shell syntax, and the core tests need OpenSSL). The earlier public clone used Node 24.22.1 and npm 10.9.4. Allow npm and BIQ HTTPS access. [Proxy and CA setup](#https-proxy). Use a dedicated Base wallet with at least 0.01 native USDC. Use a 0x-prefixed 32-byte hex key in `BIQ_PRIVATE_KEY`. Supply credentials **only to the authorized payment Node process**. Keep them out of npm, arguments, files, logs and chat.

~~~sh
git clone https://github.com/Darkernity/blockchain-iq-vercel-ai-sdk.git
cd blockchain-iq-vercel-ai-sdk
node --version
npm run setup
~~~

Require setup exit 0 and the [native check](native/check.mjs) to pass. Then probe without credentials.

~~~sh
node cli.mjs --recipe open --probe --cap 10000 --json
~~~

Expect `MATCHED_402`, `selected.id=brief`, `selected.atomic="10000"` and `spentAtomic="0"` at the sample price. A probe cannot establish settlement. Stop on changed terms or failure. Keep the cap and payee checks intact.

**Real charge.** Only for a newly authorized purchase, replace `judge-vercel-7f3a` with your own unique intent. In bash or zsh, the block below reads the key hidden — never typed into shell history, a file or an argument — passes it only to this one Node process, then unsets it; do not `export` it. It saves this purchase's complete stdout to a new private JSON file outside the repository (`umask 077`; it stops rather than overwrite an existing file) and prints the payment exit status separately, so the receipt survives even on exit 1. That saved file is what the claim checker reads next; the journal alone stores only receipts. An existing result file may be an earlier receipt: do not overwrite it or pay again to replace it. Only a separately authorized new purchase gets a new intent and a new filename.

~~~bash
RESULT_FILE="$HOME/right-call-vercel-result.json"
if [ -e "$RESULT_FILE" ]; then
  echo "Stop: $RESULT_FILE already exists. Do not overwrite it or pay again to replace it."
else
  printf 'BIQ_PRIVATE_KEY (hidden): '
  IFS= read -rs _k; echo
  ( umask 077; set -C; BIQ_PRIVATE_KEY="$_k" node cli.mjs --recipe open --cap 10000 --intent judge-vercel-7f3a --pay --json > "$RESULT_FILE" ); PAY_EXIT=$?
  unset _k
  printf 'payment exit %s\n' "$PAY_EXIT"
  cat "$RESULT_FILE"
fi
~~~

1. Check `receipt.http=200`, `receipt.status=SETTLED`, a nonempty transaction on Base and spend matching the fresh quote. Verify the chain record independently. Live catalog and 402 terms govern each purchase.
2. Check `status`, `expiresAt` and `next`. Exit 1 with `UNKNOWN` or `EXPIRED` may still mean money was spent. Preserve the receipt.
3. Check `tool=biq_open`. If the saved JSON is the complete settled result, check it at once — the brief is valid for minutes, not hours — instead of reading `data.best24h` by hand. In the same shell (in a new shell, first set `RESULT_FILE` to the saved path), with no wallet variables:

~~~sh
node inspect.mjs --stdin --asset sol --period 24h --json < "$RESULT_FILE"
~~~

This is read-only: no network, journal or new spend. Read `claims` (`led` and `rose` judged separately, plus an untimed high-impact event if the card has one), `currentText`, `reuseNow` and `cutoffExclusive`. A fresh market need not repeat the historical SOL ranking or direction; whatever the new card shows, the checker states only what it supports, and a completed check exits 0 even when a claim is contradicted. If the purchase did not settle, the file is missing or incomplete, or the checker returns `EXPIRED` (exit 1, `currentText=null`), keep the receipt and reconcile below — never pay again to recover or refresh a result. Other claims, assets and periods: [check a fresh trusted result](#check-a-fresh-trusted-result).

### Reconcile before taking any further action

Keep the original output, especially `RESULT_WRITE_FAILED_KEEP_THIS_RECEIPT`. On the same machine, in the same repository and HOME, look up the **original** intent without credentials. Replace the example with the exact value you used.

~~~sh
node cli.mjs --receipt judge-vercel-7f3a --json
~~~

This reads local records only. With no local record for that intent it exits **1** with `code=NO_RECEIPT`; that absence cannot rule out a charge. On `PENDING`, timeout, lost output or conflict, check the time, network, payer, payee, amount and transaction against your records. **Never retry, switch intents or remove a lock to recover a result.** Intents share one namespace across slots in the same HOME. Use 3–48 ASCII letters, digits, underscores or hyphens starting with a letter or digit. Include the slot name.

## Replay offline

Run commands independently from this repository root. The examples below require no wallet or payment. A historical replay always costs zero.

~~~sh
node inspect.mjs --archive
node inspect.mjs --archive --claim led --asset sol --period 7d
node inspect.mjs --archive --claim rose --asset sol --period 30d
node inspect.mjs --archive --claim eventTime --event 3
node inspect.mjs --archive --at before
node inspect.mjs --archive --at cutoff --json
node inspect/render-desk.mjs --check
~~~

The first command checks a deliberately flawed draft against the [paid brief](evidence/settled-payment.json). The answer changes with the lookback window on **one** snapshot.

| SOL lookback | Rank by signed change | Direction | Leader |
|---|---:|---:|---|
| 24h | 1/4 | −1.68% | SOL |
| 7d | 4/4 | −6.17% | ETH |
| 30d | 2/4 | −23.23% | XRP |

The 24h gap between first and last was **1.69 percentage points**, calculated before rounding. The ECB decision had a Dec 17 ET date and no time. The check returns `UNKNOWN` for that time. Verify it with the publisher. One millisecond before 13:18:15.277 UTC the card required `REVIEW`. At the cutoff the statement disappears. The receipt stays.

Open [desk.html](desk.html) locally after cloning. Try 7d, **Show source fields** and **At cutoff**. Change asset or period again. Select **Original check** to restore the past reading. **Change the question** opens captured quotes. The separate calendar simulation uses [walkthrough data](evidence/walkthrough.json).

### Check a fresh trusted result

The judge run above already checks the new result. Use this reference for another claim, asset or period on the same complete, trusted CLI JSON saved outside the repository, run separately without wallet variables. The example below deliberately uses the expired archive instead and exits **1** with `currentText=null`.

~~~sh
node inspect.mjs --stdin --claim rose --asset sol --period 24h --json < evidence/settled-payment.json
~~~

The journal stores receipts only, and the CLI itself does not create a result file — the judge-run block saves its stdout. If you lack the full output, keep the receipt and use historical replay. Never repurchase to recover a file. The [checker](inspect/claims.mjs) compares host, URL, network, payment fields and times. It cannot authenticate edited JSON or prove chain finality.

- Choose `rose` or `led`, one of `btc eth sol xrp` and one of `24h 7d 30d`. A rise requires a positive finite value. A sole lead requires one valid observation per asset, all four present. Ties for first contradict a sole lead. Missing and duplicate rows invalidate affected claims. Extra coins are excluded. Tiny nonzero changes retain direction.
- Use `eventTime` with a zero-based `--event` index from your own card. An absent event means only that the card did not list it. A missing timezone leaves the time unknown.
- `--archive` always leaves `currentText` empty. `--stdin` reads up to 1 MiB and uses the system clock. The earliest of card expiry, five minutes from `asOf` and a known major release is exclusive. Keep review warnings with any quoted facts. A single unsupported question can return `UNKNOWN` even on a `READY` card.
- Use `--json` for evidence paths and review items. Completed checks exit 0, including contradictions and isolated unknowns. Unusable input or a required reconciliation exits 1. Invalid arguments exit 2.

### AI SDK claim demo

`biq_check_claim` complements `biq_open` by checking a claim against a brief the host already holds. The LLM can trigger a deterministic, host-locked verification boundary inside `generateText`, but it cannot override the asset, period or clock locked by the host, or inject invented figures into the result.

After setup succeeds, run the offline demonstration and its independent tests.

~~~sh
node native/claim-demo.mjs
node --test-reporter=spec native/claim-tool.test.mjs
~~~

**Real SDK · mock model · offline.** [The demo](native/claim-demo.mjs) uses the locked `ai` 6.0.347, `MockLanguageModelV3` and `generateText`. The host fixes the card and question before exposing one [read-only tool](native/claim-tool.mjs), `biq_check_claim`, with strict empty input and zero retries. It reads one local tool result, discards model prose and rechecks expiry before composing a current statement. No payment tools or provider key are needed. See [release checks](evidence/release-check.md) for the actual run status.

## Compare quotes offline

~~~sh
node cli.mjs --capture --task "Fed calendar for the next 7 days"
node cli.mjs --capture --recipe open --cap 10000 --json
node cli.mjs --capture --recipe controls
node cli.mjs --capture --recipe events --days 7 --cap 30000 --json
node cli.mjs --capture --recipe window --days 7 --cap 50000 --json
node cli.mjs --capture --recipe library --coin sol --json
node cli.mjs --list --capture
node demo.mjs
~~~

The [15 Dec 2026 capture](evidence/catalog.json) lists 63 resources, 9 free. Calendar dates with sources quote 30000 atomic. The server-computed count requires event-risk at 50000. The 20000 difference is a price comparison. The free index only quotes discovery. The [walkthrough](evidence/walkthrough.json) separates a catalog quote, a free sample and a simulated decision.

Run each negative check separately. Both are expected to exit **1**. The first returns `OVER_CAP` without buying anything. The second returns `EXPIRED` and keeps the original spend of 10000 atomic.

~~~sh
node cli.mjs --capture --recipe window --days 7 --cap 30000 --json
node review.mjs < evidence/settled-payment.json
~~~

## Use it from a Vercel AI SDK app

After setup, import [the native tools](native/tools.mjs) from a server-side module.

~~~js
import { ask } from './native/tools.mjs'

export async function priceEvents(model) {
  return ask(model, { recipe: 'events', days: '7', min: '2', cap: '30000' })
}
~~~

The host fixes the task, cap and allowed tool before generation. The AI SDK receives one `activeTools` entry, a forced `toolChoice` and an empty strict Zod input. Unknown or mixed tasks stop with `CLARIFY_TASK`. The existing `ask` interface only quotes. The separate claim checker reads an already purchased brief. A separate local operator command executes the chosen `tool()` with one payment permission. Supplying a remote model to your own app may cost extra.

[Setup check](native/check.mjs) runs a local AI SDK tool call with a mock model and a saved catalog. The zero-dependency path exercises the selection policy without importing `ai`. [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) · [generateText](https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-text)

## What to buy

Choose `--recipe` for a precise request. Try `--task "查未来 7 天议息日历"` for a deterministic English or Chinese quote. Task text can identify BTC, ETH, SOL or XRP by ticker, English name or Chinese name. Use an exact slug for other research entries. Mixed tasks, conflicting symbols and trade orders require clarification. Task text cannot authorize payment. Use `--read` for free routes and `--cap` to reduce a ceiling. Amounts are integer strings with six USDC decimals.

| Recipe | Best fit on the captured catalog | Ceiling, atomic | Freshness limit |
|---|---|---:|---|
| open | Majors, moves and flags in one brief | 10000 | 5 min or first major release |
| events | Local dates and source links from calendar | 50000 | 30 min or first major release |
| window | BIQ-bounded count and window from event-risk | 50000 | 15 min or first major release |
| controls | One page of issuer transactions | 20000 | 36 h from last complete UTC day |
| state | Pause, coverage, blacklist and issuance | 20000 | 36 h from oldest token snapshot |
| research --coin sol | Full article after matching the free slug index | 50000 | 90 days from update or publication |
| pulse --chain sol | Weekly changes for sol, btc, eth or xrp | 30000 | 48 h from refresh |
| library --coin sol | Research discovery, optional exact slug | 0 | 1 h from HTTP Date |
| sample | One BTC activity day | 0 | 72 h from day end |
| sellers | Public [conformance roster](https://www.blockchainiq.co/x402/index), optional --seller address | 0 | 48 h from probe |

Both event modes take `--days 1..90` and `--min 1..3`. Local windows start at retrieval and end at Eastern midnight after the requested calendar days. The HTTP Date header provides a reference time. It cannot establish when publishers edited their schedules. Untimed high-importance events require review. Gaps and more pages stay explicit. An issuer log covers reported deployments only. The issuer snapshot reports seven-day net issuance by deployment. It cannot establish total circulating supply.

Each route defines when to skip, candidate paths, free alternatives, caps and lifetimes in [recipes](src/recipes.mjs). The planner sorts eligible candidates by integer price. It promises the cheapest **reviewed sufficient** candidate. It never purchases arbitrary catalog entries or automatically bundles calls. A price change can change the winner. To read the live catalog over HTTPS without paying, use `node cli.mjs --list`.

## Payment and reuse boundaries

- [Protocol guard](src/protocol.mjs) checks [BIQ x402 v2](https://www.blockchainiq.co/blog/pay-per-call-crypto-data-x402), exact resource and query, one offer on the pinned network, `exact`, [native USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses), payee, amount, timeout up to 300 s and scheme metadata. No redirects. Local quotes expire after 60 s. Missing or changed facts stop execution.
- [Orchestrator](src/run.mjs) allows one unsigned challenge and at most one signed GET. [x402 SDK](https://github.com/x402-foundation/x402/blob/main/typescript/packages/core/README.md) creates the payload and signature header. Only a matching successful settlement header with a transaction ID on HTTP 200 records spend.
- [Journal](src/journal.mjs) creates a private exclusive hold under `~/.right-call/v1` before signing. It stores public receipt facts only. The lock covers processes sharing the same local home and intent. Multiple machines, deleted records and newly chosen intents are outside that boundary.
- [Decision](src/decision.mjs) includes a hard exclusive cutoff. Recheck a **trusted** saved decision with [review.mjs](review.mjs) before reuse. The local clock check discards expired data. It cannot authenticate an edited file. Use the data for research only.

## Evidence and scope

The [release checks](evidence/release-check.md) separate this revision from the earlier anonymous public clone of `411696a`. That baseline passed through unsigned pre-payment checks. The [historical payment](evidence/settled-payment.json) predates this revision. [Earlier local probe](evidence/local-proxy-probe.json) · [Earlier test results](evidence/opt-acceptance.json) · [MIT](LICENSE)

The [core tests](test/common.test.mjs) need Node and OpenSSL. Run these in a clean copy without additional exports. The repository root has no dependencies, so the offline `ci` needs no package cache; locked native dependencies are installed only by `npm run setup`.

~~~sh
npm ci --ignore-scripts --no-audit --no-fund --offline
npm test
npm run accuracy
npm run scan
~~~

The [38 development cases](test/tasks.json) measure routing, endpoint and requested days, including four expected clarifications. The separate frozen set scored **27/30 historically**; the three failures were over-clarifications, counted as failures. Routing is unchanged in this revision, so the earlier frozen set was not rerun. Neither score measures payment success.

[Inspector tests](test/inspect.test.mjs) · [Page tests](test/desk.test.mjs) · [Slot tests](test/slot.test.mjs) · [BIQ directory](https://www.blockchainiq.co/api/x402/v1) · [Contest](https://promo.blockchainiq.co/happy-holidays/)

## HTTPS proxy

BIQ GETs are pinned to `www.blockchainiq.co:443`. Set either `HTTPS_PROXY` or `https_proxy` to a trusted `http://` proxy before starting Node, then run the unsigned probe. Unset both for direct HTTPS. The [client](src/transport.mjs) rejects invalid proxy URLs before sending a request. It never follows redirects or retries a request.

- **Node 24 recommended.** Set [`NODE_USE_ENV_PROXY=1`](https://nodejs.org/learn/http/enterprise-network-configuration) before startup. Global `fetch` uses Node’s undici environment proxy and TLS verification. Restart after changing the proxy. Different values for the two proxy variables, disabled TLS verification or a missing environment proxy agent stop the request.
- **Built-in tunnel for Node 20 and 22.** Leave `NODE_USE_ENV_PROXY` unset. On any supported version, a configured proxy without this opt-in uses a fresh CONNECT tunnel and verifies the destination certificate. This path prefers `HTTPS_PROXY` if both variables are set.

In fetch mode, a match in either [`NO_PROXY` or `no_proxy`](https://github.com/nodejs/undici/blob/main/docs/docs/api/EnvHttpProxyAgent.md) stops the request with `NO_PROXY_CONFLICT`. Check for `*`, the target host, parent domains such as `blockchainiq.co`, suffixes such as `.blockchainiq.co` and wildcards such as `*.blockchainiq.co:443`.

Percent-encode the username and password separately. Use a trusted link to the proxy because [Basic credentials](https://www.rfc-editor.org/rfc/rfc7617.html#section-4) travel over HTTP on CONNECT before destination TLS. The client keeps them out of destination headers, logs and errors. The x402 SDK manages its own `fetch` calls. On Node 24 the same startup flag enables Node’s environment proxy for those calls.

If your network needs an extra trust root, set `NODE_EXTRA_CA_CERTS` to a trusted CA file before starting Node or npm. Keep TLS certificate checks enabled.
