import assert from 'node:assert/strict';
import test from 'node:test';
import { BASE_NETWORK, BASE_PAY_TO, BASE_USDC, RESOURCES } from '../src/catalog.js';
import { guardPayment } from '../src/index.js';
import { checkAuthorizationWindow } from '../src/payment.js';

const url = RESOURCES.marketBrief.url;
const offer = Object.freeze({
  scheme: 'exact', network: BASE_NETWORK, asset: BASE_USDC.asset, payTo: BASE_PAY_TO,
  amount: '10000', maxTimeoutSeconds: 60, extra: { name: BASE_USDC.name, version: BASE_USDC.version },
});

function check({ target = url, challengeUrl = url, offers = [offer], version = 2, spentAtomic, maxSpendAtomic } = {}) {
  const challenge = { x402Version: version, resource: { url: challengeUrl }, accepts: offers };
  return guardPayment({ url: target, challenge, spentAtomic, maxSpendAtomic });
}

test('guard accepts catalog prices for all three paid resources at the exact budget limit', () => {
  for (const [resource, amount] of [[RESOURCES.marketBrief, '10000'], [RESOURCES.economicCalendar, '30000'], [RESOURCES.macroIndicators, '50000']]) {
    const amountAtomic = BigInt(amount);
    const approved = check({ target: resource.url, challengeUrl: resource.url,
      offers: [{ ...offer, amount }], spentAtomic: 15n, maxSpendAtomic: amountAtomic + 15n });
    assert.equal(approved.amountAtomic, amountAtomic);
  }
});

test('guard accepts a lower case-insensitive USDC offer and skips ineligible alternatives', () => {
  const accepted = { ...offer, payTo: BASE_PAY_TO.toLowerCase(), asset: BASE_USDC.asset.toLowerCase(), amount: '9999' };
  const offers = [{ ...offer, network: 'solana:mainnet' }, { ...offer, payTo: BASE_USDC.asset }, offer, accepted];
  assert.deepEqual(check({ offers }), {
    amountAtomic: 9999n,
    paymentRequired: { x402Version: 2, resource: { url }, accepts: [accepted] },
  });
  assert.deepEqual(offers[3], accepted);
});

const invalidScopes = [
  ['wrong origin', { target: url.replace('www.blockchainiq.co', 'example.test') }, /allowlist/],
  ['insecure protocol', { target: url.replace('https:', 'http:') }, /allowlist/],
  ['unknown path', { target: url.replace('/brief', '/other') }, /allowlist/],
  ['free path', { target: RESOURCES.freeSample.url }, /allowlist/],
  ['added query', { target: `${url}?price=0.01` }, /allowlist/],
  ['different challenge resource', { challengeUrl: RESOURCES.macroIndicators.url }, /Challenge URL/],
  ['wrong challenge origin', { challengeUrl: url.replace('www.blockchainiq.co', 'example.test') }, /Challenge URL/],
  ['v1 challenge', { version: 1 }, /x402 v2/, 'INVALID_CHALLENGE'],
  ['empty offers', { offers: [] }, /payment offers/, 'INVALID_CHALLENGE'],
];
for (const [label, args, message, code = 'PAYMENT_GUARD'] of invalidScopes) {
  test(`guard rejects ${label}`, () => assert.throws(() => check(args), { code, message }));
}

const invalidOffers = [
  ['wrong network', { network: 'eip155:84532' }, /Base/],
  ['wrong scheme', { scheme: 'upto' }, /exact/],
  ['wrong recipient', { payTo: BASE_USDC.asset }, /recipient/],
  ['wrong token', { asset: BASE_PAY_TO }, /USDC/],
  ['zero amount', { amount: '0' }, /positive/, 'INVALID_CHALLENGE'],
  ['fractional atomic units', { amount: '1.5' }, /atomic units/, 'INVALID_CHALLENGE'],
  ['negative amount', { amount: '-1' }, /positive/, 'INVALID_CHALLENGE'],
  ['amount with whitespace', { amount: '10000\n' }, /atomic units/, 'INVALID_CHALLENGE'],
  ['numeric JSON amount', { amount: 10000 }, /payment terms/, 'INVALID_CHALLENGE'],
  ['Permit2 terms', { extra: { assetTransferMethod: 'permit2' } }, /EIP-3009/],
  ['different EIP-712 domain', { extra: { name: 'Other token', version: BASE_USDC.version } }, /EIP-3009/],
];
for (const [label, override, message, code = 'PAYMENT_GUARD'] of invalidOffers) {
  test(`guard rejects ${label}`, () => assert.throws(() => check({ offers: [{ ...offer, ...override }] }),
    { code, message }));
}

test('guard skips a cheaper long-window offer and accepts timeouts through one hour', () => {
  const tooLong = { ...offer, amount: '9999', maxTimeoutSeconds: 3601 };
  for (const maxTimeoutSeconds of [1, 60, 300, 3600]) {
    const accepted = { ...offer, maxTimeoutSeconds };
    assert.deepEqual(check({ offers: [tooLong, accepted] }).paymentRequired.accepts, [accepted]);
  }
});

test('authorization window check rejects malformed, inverted, and oversized signed intervals', t => {
  const now = Date.parse('2026-12-11T12:00:00Z') / 1_000;
  t.mock.method(Date, 'now', () => now * 1_000);
  const validAfter = String(now - 30);
  const validBefore = String(now + 60);
  assert.equal(checkAuthorizationWindow({ validAfter, validBefore }, 60), undefined);
  for (const authorization of [
    undefined,
    { validAfter: '0', validBefore },
    { validAfter, validBefore: `${validBefore}\n` },
    { validAfter, validBefore: validAfter },
    { validAfter, validBefore: String(now + 61) },
  ]) {
    assert.equal(checkAuthorizationWindow(authorization, 60)?.code, 'AUTHORIZATION_WINDOW');
  }
});

test('guard requires an explicit cap before accepting an upward change from the bundled price', () => {
  assert.throws(() => check({ offers: [{ ...offer, amount: '10001' }] }), {
    code: 'PRICE_CHANGED', status: 402, message: /\$0\.010001 exceeds the default resource cap \$0\.01.*maxSpendUsd/,
  });
});

test('guard accepts a higher price at the explicit cap and rejects a higher price above it', () => {
  const offers = [{ ...offer, amount: '12500' }];
  assert.equal(check({ offers, maxSpendAtomic: 12500n }).amountAtomic, 12500n);
  assert.throws(() => check({ offers, maxSpendAtomic: 12000n }), {
    code: 'PRICE_ABOVE_CAP', status: 402, message: /\$0\.0125 exceeds your cap of \$0\.012/,
  });
});

test('guard rejects a call that would exceed cumulative spend or a zero cap', () => {
  assert.throws(() => check({ spentAtomic: 240001n }), { code: 'SPEND_LIMIT' });
  assert.throws(() => check({ maxSpendAtomic: 0n }), { code: 'PRICE_ABOVE_CAP' });
});
