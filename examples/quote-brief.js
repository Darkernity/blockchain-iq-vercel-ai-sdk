import { fileURLToPath } from 'node:url';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { RESOURCES } from '../src/catalog.js';
import { BlockchainIqError, guardPayment } from '../src/payment.js';

// One unsigned GET. Never load a .env file or construct a wallet.
export async function quoteBrief(fetchImpl = globalThis.fetch) {
  const { url, catalogAtomic } = RESOURCES.marketBrief;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET', headers: { Accept: 'application/json' }, redirect: 'manual',
      cache: 'no-store', signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new BlockchainIqError('TRANSPORT_ERROR', 'Check HTTPS access to www.blockchainiq.co and your proxy settings.');
  }
  void response.body?.cancel().catch(() => {});
  if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url) ||
      (response.status >= 300 && response.status < 400)) {
    throw new BlockchainIqError('REDIRECT_BLOCKED', 'Check the brief URL in the Blockchain IQ catalog.');
  }
  if (response.status !== 402) {
    throw new BlockchainIqError('NO_QUOTE', `Expected HTTP 402, got ${response.status}. Check the brief endpoint before paying.`);
  }

  let challenge;
  try {
    const header = response.headers.get('PAYMENT-REQUIRED');
    if (header) challenge = decodePaymentRequiredHeader(header);
  } catch {
    // Never print a malformed header.
  }
  if (!challenge) {
    throw new BlockchainIqError('INVALID_CHALLENGE', 'Missing or unreadable PAYMENT-REQUIRED. Check the BIQ x402 v2 catalog.');
  }
  const { amountAtomic, paymentRequired } = guardPayment({ url, challenge, maxSpendAtomic: catalogAtomic });
  const { network, payTo, asset } = paymentRequired.accepts[0];
  return {
    status: 'fits_under_cap', url, network, payTo, asset,
    amountAtomic: amountAtomic.toString(), capAtomic: catalogAtomic.toString(), payment: null,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await quoteBrief(), null, 2));
  } catch (error) {
    console.error(`[${error.code}] ${error.message} No payment was sent.`);
    process.exitCode = 1;
  }
}
