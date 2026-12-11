import { authorizationTypes, findDefaultAsset } from '@x402/evm';
import { getAddress, toHex } from 'viem';
import { z } from 'zod';
import { BASE_CHAIN_ID, BASE_NETWORK, BASE_PAY_TO, BASE_USDC, DEFAULT_MAX_SPEND_USD, RESOURCES, usdToAtomic } from './catalog.js';

const MAX_TIMEOUT_SECONDS = 3_600;
const AUTHORIZATION_BACKDATE_SECONDS = 30;

const extrasSchema = z.record(z.string(), z.unknown()).nullish();
const challengeSchema = z.object({
  x402Version: z.literal(2),
  resource: z.looseObject({ url: z.string() }),
  accepts: z.array(z.unknown()).min(1),
  extensions: extrasSchema,
});
const offerSchema = z.looseObject({
  network: z.string().min(1),
  scheme: z.string().min(1),
  asset: z.string(),
  payTo: z.string(),
  amount: z.string(),
  maxTimeoutSeconds: z.int().min(1).max(MAX_TIMEOUT_SECONDS),
  extra: extrasSchema,
});
const unixSeconds = z.string().min(1).refine(value => !/\D/.test(value)).transform(Number).pipe(z.int().positive());
const authorizationWindowSchema = z.object({ validAfter: unixSeconds, validBefore: unixSeconds });

export class BlockchainIqError extends Error {
  constructor(code, message, { status, payment, cause } = {}) {
    super(message, { cause });
    this.name = 'BlockchainIqError';
    this.code = code;
    this.status = status;
    this.payment = payment;
  }
}

function rejectPayment(message) {
  return new BlockchainIqError('PAYMENT_GUARD', message);
}

function invalidChallenge(message) {
  return new BlockchainIqError('INVALID_CHALLENGE', `${message} Check the Blockchain IQ x402 v2 catalog.`, { status: 402 });
}

function checkOffer(offer) {
  if (offer.scheme !== 'exact') {
    return { error: rejectPayment('Expected an exact payment offer on Base.') };
  }
  if (offer.payTo.toLowerCase() !== BASE_PAY_TO.toLowerCase()) {
    return { error: rejectPayment('Payment recipient differs from the Blockchain IQ catalog.') };
  }
  if (offer.asset.toLowerCase() !== BASE_USDC.asset.toLowerCase()) {
    return { error: rejectPayment('Payment asset differs from canonical Base USDC.') };
  }
  const { assetTransferMethod, name, version } = offer.extra ?? {};
  if ((assetTransferMethod !== undefined && assetTransferMethod !== 'eip3009') ||
      (name !== undefined && name !== BASE_USDC.name) ||
      (version !== undefined && version !== BASE_USDC.version)) {
    return { error: rejectPayment('Payment terms must use the Base USDC EIP-3009 domain.') };
  }
  const amountAtomic = offer.amount && !/\D/.test(offer.amount) ? BigInt(offer.amount) : 0n;
  if (amountAtomic <= 0n) {
    return { error: invalidChallenge('The payment amount must be positive USDC atomic units.') };
  }
  return { offer, amountAtomic };
}

function formatUsd(amountAtomic) {
  const decimals = BASE_USDC.decimals;
  const digits = amountAtomic.toString().padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '').padEnd(2, '0');
  return `$${digits.slice(0, -decimals)}.${fraction}`;
}

/** Validate a decoded v2 challenge against an exact URL and a budget snapshot. Performs no I/O. */
export function guardPayment({ url, challenge, spentAtomic = 0n, maxSpendAtomic }) {
  const resource = Object.values(RESOURCES).find(candidate => candidate.url === url && candidate.catalogAtomic > 0n);
  if (!resource) throw rejectPayment('Payment URL is outside the Blockchain IQ paid-resource allowlist.');
  const budget = maxSpendAtomic === undefined ? usdToAtomic(DEFAULT_MAX_SPEND_USD) : maxSpendAtomic;
  if (typeof spentAtomic !== 'bigint' || typeof budget !== 'bigint' || spentAtomic < 0n || budget < 0n) {
    throw new TypeError('Spend and budget must be non-negative BigInts in USDC atomic units.');
  }

  const parsed = challengeSchema.safeParse(challenge);
  if (!parsed.success) throw invalidChallenge('Expected an x402 v2 challenge with a resource URL and payment offers.');
  if (parsed.data.resource.url !== url) throw rejectPayment('Challenge URL differs from the requested resource.');

  let firstError;
  let cheapest;
  for (const input of parsed.data.accepts) {
    const parsedOffer = offerSchema.safeParse(input);
    if (!parsedOffer.success) {
      const reason = parsedOffer.error.issues[0].path[0] === 'maxTimeoutSeconds'
        ? `maxTimeoutSeconds must be a whole number from 1 to ${MAX_TIMEOUT_SECONDS} seconds.`
        : 'Expected well-formed payment terms in PAYMENT-REQUIRED.';
      firstError ??= invalidChallenge(reason);
      continue;
    }
    if (parsedOffer.data.network !== BASE_NETWORK) continue;
    const candidate = checkOffer(parsedOffer.data);
    if (candidate.offer && (!cheapest || candidate.amountAtomic < cheapest.amountAtomic)) {
      cheapest = candidate;
    }
    firstError ??= candidate.error;
  }
  if (!cheapest) throw firstError ?? rejectPayment('The challenge does not offer Base (eip155:8453). Check the catalog and wallet network.');

  const { offer, amountAtomic } = cheapest;
  if (maxSpendAtomic === undefined && amountAtomic > resource.catalogAtomic) {
    throw new BlockchainIqError('PRICE_CHANGED',
      `Live price ${formatUsd(amountAtomic)} exceeds the default resource cap ${formatUsd(resource.catalogAtomic)}. Check the live catalog and set an explicit maxSpendUsd to approve a new price.`, { status: 402 });
  }
  if (amountAtomic > budget) {
    throw new BlockchainIqError('PRICE_ABOVE_CAP',
      `Live price ${formatUsd(amountAtomic)} exceeds your cap of ${formatUsd(budget)}. Check the live catalog and change your cap only if you approve the price.`, { status: 402 });
  }
  if (amountAtomic > budget - spentAtomic) {
    const remaining = spentAtomic <= budget ? budget - spentAtomic : 0n;
    throw new BlockchainIqError('SPEND_LIMIT',
      `Live price ${formatUsd(amountAtomic)} exceeds the remaining ${formatUsd(remaining)} of your ${formatUsd(budget)} client budget. Review previous or pending payments before changing budgets.`, { status: 402 });
  }
  return { amountAtomic, paymentRequired: { ...parsed.data, accepts: [offer] } };
}

export function createExactPaymentScheme(account) {
  return {
    scheme: 'exact',
    findDefaultAsset,
    async createPaymentPayload(x402Version, { payTo, amount, maxTimeoutSeconds }) {
      // The bundled x402 v2 signer uses validAfter = 0. Bound both ends of the signed interval.
      const now = Math.floor(Date.now() / 1_000);
      const authorization = {
        from: getAddress(account.address),
        to: getAddress(payTo),
        value: amount,
        validAfter: String(now - AUTHORIZATION_BACKDATE_SECONDS),
        validBefore: String(now + maxTimeoutSeconds),
        nonce: toHex(globalThis.crypto.getRandomValues(new Uint8Array(32))),
      };
      const signature = await account.signTypedData({
        domain: {
          name: BASE_USDC.name, version: BASE_USDC.version, chainId: BASE_CHAIN_ID, verifyingContract: BASE_USDC.asset,
        },
        types: authorizationTypes,
        primaryType: 'TransferWithAuthorization',
        message: {
          ...authorization,
          value: BigInt(authorization.value),
          validAfter: BigInt(authorization.validAfter),
          validBefore: BigInt(authorization.validBefore),
        },
      });
      return { x402Version, payload: { authorization, signature } };
    },
  };
}

function invalidAuthorizationWindow(reason) {
  return new BlockchainIqError('AUTHORIZATION_WINDOW', `The EIP-3009 authorization ${reason}. No signed request was sent.`);
}

export function checkAuthorizationWindow(authorization, maxTimeoutSeconds) {
  const parsed = authorizationWindowSchema.safeParse(authorization);
  if (!parsed.success) return invalidAuthorizationWindow('has invalid validity timestamps');
  const { validAfter, validBefore } = parsed.data;
  if (validBefore <= validAfter || validBefore - validAfter > maxTimeoutSeconds + AUTHORIZATION_BACKDATE_SECONDS) {
    return invalidAuthorizationWindow(`has a validity interval outside the approved timeout plus ${AUTHORIZATION_BACKDATE_SECONDS} seconds of clock skew`);
  }
  const now = Math.floor(Date.now() / 1_000);
  if (validBefore <= now) return invalidAuthorizationWindow('has expired');
  if (!(validAfter < now)) return invalidAuthorizationWindow('is outside its validity window');
}
