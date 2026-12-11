import { x402Client } from '@x402/core/client';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import { waitFor } from './abort.js';
import { BASE_NETWORK, usdToAtomic } from './catalog.js';
import { responseSchemas } from './payloads.js';
import { BlockchainIqError, checkAuthorizationWindow, createExactPaymentScheme, guardPayment } from './payment.js';

const verifySettlement = 'Do not retry blindly. Check the wallet’s Base USDC transfers first to avoid paying twice.';
const receiptSchema = z.object({
  success: z.boolean(),
  network: z.literal(BASE_NETWORK),
  transaction: z.string().optional().catch(undefined),
  payer: z.string().optional(),
  amount: z.string().optional(),
  errorReason: z.string().optional().catch(undefined),
});
const transactionHash = z.string().length(66).regex(/^0x[0-9a-fA-F]{64}$/);

function createPaymentClient({ privateKey, account }) {
  if (privateKey !== undefined && account !== undefined) {
    throw new TypeError('Supply either privateKey or account.');
  }
  if (privateKey !== undefined) {
    if (typeof privateKey !== 'string' || privateKey.length !== 66 || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
      throw new TypeError('The private key must be a 0x-prefixed 32-byte hex string.');
    }
    try {
      account = privateKeyToAccount(privateKey);
    } catch {
      throw new TypeError('The supplied private key is invalid.');
    }
  }
  if (account === undefined) return null;
  const address = account?.address;
  if (typeof address !== 'string' || address.length !== 42 || !/^0x[0-9a-fA-F]{40}$/.test(address) ||
      typeof account.signTypedData !== 'function') {
    throw new TypeError('The account must provide an EVM address and signTypedData.');
  }
  return new x402Client().register(BASE_NETWORK, createExactPaymentScheme(account));
}

function discardBody(response) {
  void response.body?.cancel().catch(() => {});
}

function decodeChallenge(response) {
  const header = response.headers.get('PAYMENT-REQUIRED');
  discardBody(response);
  const action = 'Check the Blockchain IQ catalog for x402 v2 support.';
  if (!header) throw new BlockchainIqError('INVALID_CHALLENGE', `HTTP 402 is missing PAYMENT-REQUIRED. ${action}`, { status: 402 });
  try {
    return decodePaymentRequiredHeader(header);
  } catch {
    throw new BlockchainIqError('INVALID_CHALLENGE', `Could not decode the PAYMENT-REQUIRED challenge. ${action}`, { status: 402 });
  }
}

function readReceipt(response, { payer, amountAtomic }) {
  const header = response.headers.get('PAYMENT-RESPONSE');
  if (!header) return null;
  try {
    const parsed = receiptSchema.safeParse(decodePaymentResponseHeader(header));
    if (!parsed.success) return null;
    const receipt = parsed.data;
    // Older facilitators can omit these fields; a present field must match this authorization.
    if ((receipt.payer !== undefined && receipt.payer.toLowerCase() !== payer?.toLowerCase()) ||
        (receipt.amount !== undefined && receipt.amount !== amountAtomic)) return null;
    return !receipt.success || transactionHash.safeParse(receipt.transaction).success ? receipt : null;
  } catch {
    return null;
  }
}

async function readResult(response, resource, payment = null) {
  const { status } = response;
  if (payment && (status === 402 || payment.receipt?.success === false)) {
    discardBody(response);
    throw new BlockchainIqError('PAYMENT_REJECTED',
      `Blockchain IQ rejected the payment. Check the wallet’s USDC balance on Base. ${verifySettlement}`, { status, payment });
  }
  if (status !== 200) {
    discardBody(response);
    const action = payment ? 'The signed Blockchain IQ request' : 'Blockchain IQ';
    const next = payment ? verifySettlement : 'Check the service and endpoint in the live catalog.';
    throw new BlockchainIqError('HTTP_ERROR', `${action} returned HTTP ${status}. ${next}`, { status, payment });
  }
  const next = payment ? verifySettlement : 'Check your connection and the endpoint in the live catalog.';
  let data;
  try {
    data = await response.json();
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) {
      throw new BlockchainIqError('TRANSPORT_ERROR', `Could not read the Blockchain IQ response body. ${next}`,
        { status, payment, cause: payment ? undefined : cause });
    }
    throw new BlockchainIqError('INVALID_JSON', `Blockchain IQ returned unreadable JSON. ${next}`, { status, payment });
  }
  const parsed = responseSchemas[resource.url]?.safeParse(data);
  if (!parsed?.success) {
    const field = parsed?.error.issues[0].path.join('.') || 'response';
    throw new BlockchainIqError('INVALID_PAYLOAD',
      `Blockchain IQ returned an unexpected JSON shape at ${field}. ${next}`, { status, payment });
  }
  return { data, payment };
}

export function createBlockchainIqClient({
  privateKey, account, maxSpendUsd, fetchImpl,
} = {}) {
  const maxSpendAtomic = maxSpendUsd === undefined ? undefined : usdToAtomic(maxSpendUsd);
  const paymentClient = createPaymentClient({ privateKey, account });
  // The platform fetch is used for both steps so runtime proxy configuration
  // (for example NODE_USE_ENV_PROXY) applies to the signed request too. The
  // client itself submits the one nonce-bound authorization exactly once and
  // never retries or creates a second authorization for a call.
  const doFetch = fetchImpl === undefined ? globalThis.fetch : fetchImpl;
  let spentAtomic = 0n;

  async function request(url, signal, authorization, payment) {
    const headers = { Accept: 'application/json' };
    if (authorization) headers['PAYMENT-SIGNATURE'] = authorization;
    let response;
    try {
      response = await doFetch(url, { method: 'GET', headers, redirect: 'manual', cache: 'no-store', signal });
    } catch (cause) {
      const message = authorization
        ? `The signed request did not return a response. ${verifySettlement}`
        : 'Could not reach Blockchain IQ. Check your HTTPS connection to www.blockchainiq.co.';
      throw new BlockchainIqError('TRANSPORT_ERROR', message, { cause: authorization ? undefined : cause, payment });
    }
    if (response.redirected || response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400) ||
        (response.url && response.url !== url)) {
      discardBody(response);
      const next = authorization ? verifySettlement : 'Check the resource URL in the catalog.';
      throw new BlockchainIqError('REDIRECT_BLOCKED', `The Blockchain IQ request encountered a redirect. ${next}`, { status: response.status, payment });
    }
    return response;
  }

  return async function getResource(resource, abortSignal) {
    abortSignal?.throwIfAborted();
    const timeout = AbortSignal.timeout(30_000);
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
    const initial = await request(resource.url, signal);
    if (resource.catalogAtomic === 0n || initial.status !== 402) return readResult(initial, resource);

    const challenge = decodeChallenge(initial);
    const { amountAtomic, paymentRequired } = guardPayment({ url: resource.url, challenge, spentAtomic, maxSpendAtomic });
    if (!paymentClient) {
      throw new BlockchainIqError('WALLET_REQUIRED', 'This resource requires a Base USDC wallet. Supply privateKey or account.');
    }

    // Reserve synchronously so parallel calls see pending authorizations in the budget.
    spentAtomic += amountAtomic;
    let authorization;
    let payer;
    let preparationError;
    try {
      signal.throwIfAborted();
      // A slow signer may finish after cancellation. Only this waiting call can submit its payload.
      const payload = await waitFor(paymentClient.createPaymentPayload(paymentRequired), signal);
      authorization = encodePaymentSignatureHeader(payload);
      payer = payload.payload.authorization.from;
      signal.throwIfAborted();
      preparationError = checkAuthorizationWindow(payload.payload.authorization, paymentRequired.accepts[0].maxTimeoutSeconds);
    } catch {
      preparationError = new BlockchainIqError('AUTHORIZATION_FAILED', 'Payment could not be prepared. No signed request was sent.');
    }
    if (preparationError) {
      spentAtomic -= amountAtomic;
      throw preparationError;
    }

    // Once submitted, the authorization may settle regardless of the HTTP outcome.
    const submitted = { amountAtomic: amountAtomic.toString(), network: BASE_NETWORK, receipt: null };
    const response = await request(resource.url, signal, authorization, submitted);
    const payment = { ...submitted, receipt: readReceipt(response, { payer, amountAtomic: submitted.amountAtomic }) };
    if (response.status === 200 && !payment.receipt) {
      payment.warning = {
        code: 'MISSING_RECEIPT',
        message: `The signed response has no usable PAYMENT-RESPONSE settlement transaction. ${verifySettlement}`,
      };
    }
    return readResult(response, resource, payment);
  };
}
