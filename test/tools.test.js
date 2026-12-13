import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { askRiskWindow } from '../examples/ask-risk-window.js';
import { quoteBrief } from '../examples/quote-brief.js';
import { BASE_NETWORK, BASE_PAY_TO, BASE_USDC, RESOURCES } from '../src/catalog.js';
import { blockchainIqTools } from '../src/index.js';

const briefUrl = RESOURCES.marketBrief.url;
const briefData = JSON.parse(readFileSync(new URL('./fixtures/brief.json', import.meta.url), 'utf8'));
const sampleData = JSON.parse(readFileSync(new URL('../examples/sample-output.fixture.json', import.meta.url), 'utf8'));
const offer = Object.freeze({
  scheme: 'exact', network: BASE_NETWORK, asset: BASE_USDC.asset, payTo: BASE_PAY_TO,
  amount: '10000', maxTimeoutSeconds: 60, extra: { name: BASE_USDC.name, version: BASE_USDC.version },
});
// A synthetic transaction hash assembled for the mock. No key or signing operation is used.
const receipt = { success: true, network: BASE_NETWORK, transaction: `0x${'ab'.repeat(32)}`, amount: '10000' };

function paymentRequired(accepted = offer, url = briefUrl) {
  const challenge = { x402Version: 2, resource: { url }, accepts: [accepted] };
  return new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(challenge) } });
}

function mockFetch(...responses) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, ...init, headers: new Headers(init.headers) });
      const next = responses.shift();
      assert.ok(next, `Unexpected fetch for ${url}`);
      return typeof next === 'function' ? next() : next;
    },
  };
}

function fakeAccount(respond = () => '0x') {
  const calls = [];
  return {
    calls,
    account: {
      address: '0x0000000000000000000000000000000000000001',
      async signTypedData(message) {
        calls.push(message);
        // Return a stub value without a key or a cryptographic operation.
        return respond(calls.length);
      },
    },
  };
}

function modelResponse(content, reason) {
  return {
    content,
    finishReason: { unified: reason, raw: undefined },
    usage: {
      inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    },
    warnings: [],
  };
}

const riskCall = modelResponse([{ type: 'tool-call', toolCallId: 'brief-question', toolName: 'riskWindow', input: '{}' }], 'tool-calls');
const question = [{ role: 'user', content: 'Which coins moved the most?' }];

test('the brief quote checks the exact cap with one unsigned GET and no payment', async () => {
  const { calls, fetchImpl } = mockFetch(paymentRequired());
  assert.deepEqual(await quoteBrief(fetchImpl), {
    status: 'fits_under_cap', url: briefUrl, network: BASE_NETWORK, payTo: BASE_PAY_TO, asset: BASE_USDC.asset,
    amountAtomic: '10000', capAtomic: '10000', payment: null,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, briefUrl);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].redirect, 'manual');
  assert.deepEqual([...calls[0].headers], [['accept', 'application/json']]);
});

test('the unsigned quote applies seller, route and price guards without retrying', async () => {
  for (const [response, code] of [
    [paymentRequired({ ...offer, amount: '10001' }), 'PRICE_ABOVE_CAP'],
    [paymentRequired({ ...offer, payTo: 'another-seller' }), 'PAYMENT_GUARD'],
    [paymentRequired(offer, RESOURCES.economicCalendar.url), 'PAYMENT_GUARD'],
  ]) {
    const { calls, fetchImpl } = mockFetch(response);
    await assert.rejects(quoteBrief(fetchImpl), { code });
    assert.equal(calls.length, 1);
  }
});

test('an unsigned quote never treats a redirect, free brief or unreadable 402 as permission to pay', async () => {
  for (const [response, code] of [
    [Response.redirect(briefUrl), 'REDIRECT_BLOCKED'],
    [Response.json(briefData), 'NO_QUOTE'],
    [new Response(null, { status: 402 }), 'INVALID_CHALLENGE'],
    [new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': 'not-a-challenge' } }), 'INVALID_CHALLENGE'],
    [() => { throw new Error('Offline'); }, 'TRANSPORT_ERROR'],
  ]) {
    const { calls, fetchImpl } = mockFetch(response);
    await assert.rejects(quoteBrief(fetchImpl), { code });
    assert.equal(calls.length, 1);
  }
});

test('Vercel AI SDK tools expose descriptions, strict empty Zod schemas and executors', () => {
  const tools = blockchainIqTools();
  assert.deepEqual(Object.keys(tools), ['marketBrief', 'economicCalendar', 'macroIndicators', 'freeSample', 'riskWindow']);
  for (const [name, tool] of Object.entries(tools)) {
    assert.ok(tool.description.length > 20);
    assert.equal(typeof tool.execute, 'function');
    assert.deepEqual(tool.inputSchema.parse({}), {});
    assert.equal(tool.inputSchema.safeParse({ url: 'https://example.test' }).success, false);
    assert.equal(tool.inputSchema.safeParse({ maxSpendUsd: '1.00' }).success, false);
    const resource = RESOURCES[name === 'riskWindow' ? 'marketBrief' : name];
    if (name !== 'freeSample') assert.ok(tool.description.includes(`$${resource.priceUsd}`));
  }
});

test('generateText executes the free tool through the installed AI SDK using a mock model', async () => {
  const { calls, fetchImpl } = mockFetch(Response.json(sampleData));
  const model = new MockLanguageModelV4({ doGenerate: modelResponse(
    [{ type: 'tool-call', toolCallId: 'sample-call', toolName: 'freeSample', input: '{}' }], 'tool-calls',
  ) });
  const { freeSample } = blockchainIqTools({ fetchImpl });
  const { toolResults } = await generateText({
    model, tools: { freeSample }, toolChoice: { type: 'tool', toolName: 'freeSample' },
    prompt: 'Fetch the Bitcoin network sample.', maxRetries: 0,
  });
  assert.equal(model.doGenerateCalls.length, 1);
  assert.deepEqual(toolResults[0].output, { data: sampleData, payment: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, RESOURCES.freeSample.url);
  assert.equal(calls[0].headers.has('PAYMENT-SIGNATURE'), false);
});

test('the agent returns the original uncertain-payment error before generating another step', async () => {
  const { account } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(paymentRequired(), () => { throw new TypeError('Fixture connection closed'); });
  const { riskWindow } = blockchainIqTools({ account, fetchImpl, maxSpendUsd: '0.01' });
  const model = new MockLanguageModelV4({ doGenerate: riskCall });
  await assert.rejects(askRiskWindow({ model, riskWindow, messages: question }), error =>
    error.code === 'TRANSPORT_ERROR' && error.payment?.amountAtomic === '10000' && /Do not retry blindly/.test(error.message));
  assert.equal(model.doGenerateCalls.length, 1);
  assert.equal(calls.length, 2);
});

test('a second tool request during the answer step cannot dispatch or lose the first result', async t => {
  const { calls, fetchImpl } = mockFetch(Response.json(briefData));
  const { riskWindow } = blockchainIqTools({ fetchImpl, maxSpendUsd: 0 });
  const execute = t.mock.method(riskWindow, 'execute');
  const model = new MockLanguageModelV4({ doGenerate: riskCall });
  await assert.rejects(askRiskWindow({ model, riskWindow, messages: question }), error => {
    assert.deepEqual(error.output?.data, briefData);
    return true;
  });
  assert.equal(model.doGenerateCalls.length, 2);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(calls.length, 1);
});

test('a truncated answer leaves the validated brief and its receipt available to the host', async () => {
  const { account } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(paymentRequired(), Response.json(briefData, {
    headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(receipt) },
  }));
  const { riskWindow } = blockchainIqTools({ account, fetchImpl, maxSpendUsd: '0.01' });
  const model = new MockLanguageModelV4({ doGenerate: [riskCall, modelResponse([{ type: 'text', text: 'The largest' }], 'length')] });
  const result = await askRiskWindow({ model, riskWindow, messages: question });
  assert.equal(result.answer, null);
  assert.deepEqual(result.output.payment.receipt, receipt);
  assert.equal(calls.length, 2);
});

test('a free resource never pays an unexpected 402', async () => {
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(paymentRequired());
  const tools = blockchainIqTools({ account, fetchImpl });
  await assert.rejects(tools.freeSample.execute({}), { code: 'HTTP_ERROR', status: 402 });
  assert.equal(calls.length, 1);
  assert.equal(signing.length, 0);
});

test('a non-402 HTTP error never invokes the signer', async () => {
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(new Response(null, { status: 503 }));
  const tools = blockchainIqTools({ account, fetchImpl });
  await assert.rejects(tools.marketBrief.execute({}), { code: 'HTTP_ERROR', status: 503 });
  assert.equal(calls.length, 1);
  assert.equal(signing.length, 0);
});

test('an initial network failure is actionable and never invokes the signer', async () => {
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(() => { throw new TypeError('Connection failed'); });
  await assert.rejects(blockchainIqTools({ account, fetchImpl }).marketBrief.execute({}), {
    code: 'TRANSPORT_ERROR', message: /Check your HTTPS connection/,
  });
  assert.equal(calls.length, 1);
  assert.equal(signing.length, 0);
});

test('an interrupted response body is a transport error', async () => {
  const body = new ReadableStream({ start(controller) { controller.error(new TypeError('Socket closed')); } });
  const { fetchImpl } = mockFetch(new Response(body));
  await assert.rejects(blockchainIqTools({ fetchImpl }).freeSample.execute({}), {
    code: 'TRANSPORT_ERROR', status: 200, message: /response body/,
  });
});

test('malformed JSON produces a structured error', async () => {
  const { fetchImpl } = mockFetch(new Response('{broken'));
  await assert.rejects(blockchainIqTools({ fetchImpl }).freeSample.execute({}), { code: 'INVALID_JSON', status: 200 });
});

test('valid JSON with a malformed free payload reports the wrong field', async () => {
  const sample = structuredClone(sampleData);
  sample.data.transactions.value = '400000';
  const { fetchImpl } = mockFetch(Response.json(sample));
  await assert.rejects(blockchainIqTools({ fetchImpl }).freeSample.execute({}), {
    code: 'INVALID_PAYLOAD', status: 200, message: /data\.transactions\.value/,
  });
});

test('bad challenges and redirects stop before the signer is invoked', async () => {
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(
    new Response(null, { status: 402 }),
    new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': '!invalid' } }),
    paymentRequired({ ...offer, amount: 10000 }),
    paymentRequired({ ...offer, payTo: BASE_USDC.asset }),
    Response.redirect('https://example.test/', 307),
  );
  const tools = blockchainIqTools({ account, fetchImpl });
  const expected = ['INVALID_CHALLENGE', 'INVALID_CHALLENGE', 'INVALID_CHALLENGE', 'PAYMENT_GUARD', 'REDIRECT_BLOCKED'];
  for (const code of expected) await assert.rejects(tools.marketBrief.execute({}), { code });
  assert.equal(signing.length, 0);
  assert.equal(calls.length, expected.length);
  assert.ok(calls.every(call => call.url === briefUrl && call.redirect === 'manual' && !call.headers.has('PAYMENT-SIGNATURE')));
});

function paidDemoOutput({ dotenv, env = {} } = {}) {
  const demo = fileURLToPath(new URL('../examples/demo.js', import.meta.url));
  const noNetwork = 'data:text/javascript,import https from "node:https";globalThis.fetch=https.get=()=>{throw new Error("Unexpected request");}';
  const directory = mkdtempSync(join(tmpdir(), 'biq-demo-test-'));
  const log = join(directory, 'output');
  const output = openSync(log, 'w');
  try {
    if (dotenv !== undefined) writeFileSync(join(directory, '.env'), dotenv);
    const run = spawnSync(process.execPath, ['--import', noNetwork, demo, 'paid'], {
      cwd: directory, env, stdio: ['ignore', output, output], timeout: 10_000,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    return readFileSync(log, 'utf8');
  } finally {
    closeSync(output);
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the paid demo reports missing BIQ_PRIVATE_KEY before any request', () => {
  assert.match(paidDemoOutput(), /^Set BIQ_PRIVATE_KEY.*\[CONFIG_REQUIRED\]\r?\n$/);
});

test('the paid demo loads missing configuration values from an optional .env file', () => {
  const dotenv = 'BIQ_PRIVATE_KEY=fixture-wallet\n';
  assert.match(paidDemoOutput({ dotenv }), /private key must be.*\[INVALID_CONFIG\]/);
});

test('the paid demo keeps existing environment values including an explicitly blank cap', () => {
  const dotenv = 'BIQ_PRIVATE_KEY=\nBIQ_MAX_SPEND_USD=invalid-file-cap\n';
  const env = { BIQ_PRIVATE_KEY: 'fixture-wallet', BIQ_MAX_SPEND_USD: '' };
  assert.match(paidDemoOutput({ dotenv, env }), /private key must be.*\[INVALID_CONFIG\]/);
});

test('a valid paid challenge requires a wallet', async () => {
  const { calls, fetchImpl } = mockFetch(paymentRequired());
  await assert.rejects(blockchainIqTools({ fetchImpl }).marketBrief.execute({}), { code: 'WALLET_REQUIRED' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.has('PAYMENT-SIGNATURE'), false);
});

test('a successful unsigned reply stays free when the spend cap is zero', async () => {
  const { calls, fetchImpl } = mockFetch(Response.json(briefData));
  const result = await blockchainIqTools({ maxSpendUsd: 0, fetchImpl }).marketBrief.execute({});
  assert.deepEqual(result, { data: briefData, payment: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.has('PAYMENT-SIGNATURE'), false);
});

test('a direct tool cancelled before dispatch makes no request', async () => {
  const { calls, fetchImpl } = mockFetch(Response.json(briefData));
  const { marketBrief } = blockchainIqTools({ fetchImpl });
  await assert.rejects(marketBrief.execute({}, { abortSignal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('a reused fixture updates the decision at event approach without another request or payment', async () => {
  const { calls, fetchImpl } = mockFetch(Response.json(briefData));
  let now = '2026-12-11T12:00:00Z';
  const { riskWindow } = blockchainIqTools({ fetchImpl, maxSpendUsd: '0', riskWindow: { now: () => now } });
  const first = await riskWindow.execute({});
  now = '2026-12-11T12:20:00Z';
  const repeat = await riskWindow.execute({});
  assert.equal(calls.length, 1);
  assert.equal(repeat.payment, null);
  assert.equal(repeat.cache.status, 'reused');
  assert.deepEqual(first.digest.decision.reasons.map(reason => reason.code), ['missing_fields']);
  const { decision } = repeat.digest;
  assert.equal(decision.status, 'use_with_caution');
  assert.deepEqual(decision.freshness, { snapshotAgeMinutes: 21, minutesUntilRefresh: 10 });
  assert.deepEqual(decision.reasons.map(reason => reason.code), ['missing_fields', 'event_soon']);
  for (const { evidence } of decision.reasons) {
    assert.ok(evidence.split('.').reduce((value, key) => value[key], repeat.digest));
  }
});

test('the cached risk window shares the original tools’ client budget', async () => {
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(paymentRequired(), Response.json(briefData, {
    headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(receipt) },
  }), paymentRequired());
  const tools = blockchainIqTools({
    account, fetchImpl, maxSpendUsd: '0.01', riskWindow: { now: () => '2026-12-11T12:00:00Z' },
  });

  const first = await tools.riskWindow.execute({});
  assert.deepEqual(first.payment, { amountAtomic: '10000', network: BASE_NETWORK, receipt });
  assert.equal(first.spend.status, 'authorization_submitted');
  const repeat = await tools.riskWindow.execute({});
  assert.equal(repeat.payment, null);
  assert.deepEqual(repeat.spend, { status: 'no_new_payment', originalAmountAtomic: '10000' });
  assert.equal(calls.length, 2);

  await assert.rejects(tools.marketBrief.execute({}), { code: 'SPEND_LIMIT' });
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
  assert.equal(signing.length, 1);
});

test('mocked paid call authorizes the higher live quote within the explicit cap and decodes the receipt', async () => {
  const { account, calls: signing } = fakeAccount();
  const accepted = { ...offer, amount: '12500', extra: undefined };
  const settled = { ...receipt, amount: accepted.amount };
  const { calls, fetchImpl } = mockFetch(paymentRequired(accepted), Response.json(briefData, {
    headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(settled) },
  }));
  const result = await blockchainIqTools({ account, fetchImpl, maxSpendUsd: '0.015' }).marketBrief.execute({});
  assert.deepEqual(result, { data: briefData, payment: { amountAtomic: '12500', network: BASE_NETWORK, receipt: settled } });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.url === briefUrl && call.method === 'GET' && call.redirect === 'manual'));
  assert.equal(calls[0].headers.has('PAYMENT-SIGNATURE'), false);
  assert.equal(calls[1].headers.has('X-PAYMENT'), false);
  const payload = decodePaymentSignatureHeader(calls[1].headers.get('PAYMENT-SIGNATURE'));
  assert.equal(payload.x402Version, 2);
  assert.equal(payload.resource.url, briefUrl);
  assert.deepEqual(payload.accepted, JSON.parse(JSON.stringify(accepted)));
  assert.equal(payload.payload.authorization.value, '12500');
  assert.equal(signing.length, 1);
  assert.equal(signing[0].primaryType, 'TransferWithAuthorization');
  assert.equal(signing[0].domain.chainId, 8453);
  assert.equal(signing[0].domain.verifyingContract.toLowerCase(), BASE_USDC.asset.toLowerCase());
  assert.equal(signing[0].domain.name, BASE_USDC.name);
  assert.equal(signing[0].message.value, 12500n);
  assert.equal(signing[0].message.to.toLowerCase(), BASE_PAY_TO.toLowerCase());
});

test('invalid or excessive challenge timeouts never reach the signer', async () => {
  const timeouts = [undefined, null, 0, -1, 1.5, '60', 3601, 86_400];
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(...timeouts.map(maxTimeoutSeconds => paymentRequired({ ...offer, maxTimeoutSeconds })));
  const { marketBrief } = blockchainIqTools({ account, fetchImpl });
  for (const _ of timeouts) {
    await assert.rejects(marketBrief.execute({}), {
      code: 'INVALID_CHALLENGE', status: 402, message: /maxTimeoutSeconds.*1 to 3600 seconds/,
    });
  }
  assert.equal(signing.length, 0);
  assert.equal(calls.length, timeouts.length);
  assert.ok(calls.every(call => !call.headers.has('PAYMENT-SIGNATURE')));
});

test('normal quotes sign and send the same short window despite a few seconds of clock skew', async t => {
  const issuedAt = Date.parse('2026-12-11T12:00:00Z') / 1_000;
  let now = issuedAt;
  t.mock.method(Date, 'now', () => now * 1_000);
  for (const maxTimeoutSeconds of [60, 300, 3600]) {
    now = issuedAt;
    const { account, calls: signing } = fakeAccount(() => {
      now -= 5;
      return '0x';
    });
    const accepted = { ...offer, maxTimeoutSeconds };
    const { calls, fetchImpl } = mockFetch(paymentRequired(accepted), Response.json(briefData));
    await blockchainIqTools({ account, fetchImpl }).marketBrief.execute({});

    assert.equal(signing.length, 1);
    assert.equal(calls.length, 2);
    const signed = signing[0].message;
    const payload = decodePaymentSignatureHeader(calls[1].headers.get('PAYMENT-SIGNATURE'));
    assert.deepEqual(payload.accepted, accepted);
    assert.equal(signed.validAfter, BigInt(issuedAt - 30));
    assert.equal(signed.validBefore, BigInt(issuedAt + maxTimeoutSeconds));
    assert.equal(payload.payload.authorization.validAfter, String(signed.validAfter));
    assert.equal(payload.payload.authorization.validBefore, String(signed.validBefore));
    assert.equal(payload.payload.authorization.nonce, signed.nonce);
  }
});

for (const [label, clockShift, message] of [
  ['expires during signing', 60, /expired/],
  ['starts in the future after the clock moves backward', -31, /outside its validity window/],
]) {
  test(`an authorization that ${label} is never submitted and releases its budget`, async t => {
    const issuedAt = Date.parse('2026-12-11T12:00:00Z');
    let now = issuedAt;
    t.mock.method(Date, 'now', () => now);
    const { account, calls: signing } = fakeAccount(index => {
      if (index === 1) now += clockShift * 1_000;
      return '0x';
    });
    const { calls, fetchImpl } = mockFetch(paymentRequired(), paymentRequired(), Response.json(briefData));
    const { marketBrief } = blockchainIqTools({ account, fetchImpl, maxSpendUsd: '0.01' });

    await assert.rejects(marketBrief.execute({}), { code: 'AUTHORIZATION_WINDOW', message });
    assert.equal(signing.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.has('PAYMENT-SIGNATURE'), false);

    now = issuedAt;
    const result = await marketBrief.execute({});
    assert.equal(result.payment.amountAtomic, '10000');
    assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
  });
}

for (const [status, code] of [[200, undefined], [307, 'REDIRECT_BLOCKED'], [421, 'HTTP_ERROR']]) {
  test(`the default transport submits one signed request when it receives HTTP ${status}`, async t => {
    const { account, calls: signing } = fakeAccount();
    const responses = [
      paymentRequired(),
      new Response(status === 200 ? JSON.stringify(briefData) : null, {
        status,
        headers: {
          'payment-response': encodePaymentResponseHeader(receipt),
          ...(status === 307 ? { location: 'https://example.test/' } : {}),
        },
      }),
    ];
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => responses.shift());
    const result = blockchainIqTools({ account }).marketBrief.execute({});

    if (code) {
      await assert.rejects(result, { code, status, message: /Do not retry blindly/ });
    } else {
      assert.deepEqual(await result, { data: briefData, payment: { amountAtomic: '10000', network: BASE_NETWORK, receipt } });
    }
    assert.equal(signing.length, 1);
    assert.equal(fetchMock.mock.callCount(), 2);
    assert.equal(fetchMock.mock.calls[0].arguments[1].headers['PAYMENT-SIGNATURE'], undefined);
    const [url, options] = fetchMock.mock.calls[1].arguments;
    assert.equal(url, briefUrl);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.headers['PAYMENT-SIGNATURE']);
  });
}

test('a price above the cap or the unapproved bundled reference is refused before signing', async () => {
  const { account, calls: signing } = fakeAccount();
  const higher = { ...offer, amount: '12500' };
  const { calls, fetchImpl } = mockFetch(paymentRequired(higher), paymentRequired(higher));
  await assert.rejects(blockchainIqTools({ account, fetchImpl, maxSpendUsd: '0.012' }).marketBrief.execute({}), {
    code: 'PRICE_ABOVE_CAP', status: 402, message: /Live price \$0\.0125 exceeds your cap of \$0\.012/,
  });
  await assert.rejects(blockchainIqTools({ account, fetchImpl }).marketBrief.execute({}), {
    code: 'PRICE_CHANGED', status: 402, message: /Live price \$0\.0125 exceeds the default resource cap \$0\.01/,
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => !call.headers.has('PAYMENT-SIGNATURE')));
  assert.equal(signing.length, 0);
});

test('a paid calendar accepts the documented event array and preserves a null time', async () => {
  const { account } = fakeAccount();
  const url = RESOURCES.economicCalendar.url;
  const calendarData = JSON.parse(readFileSync(new URL('./fixtures/calendar.json', import.meta.url), 'utf8'));
  const { calls, fetchImpl } = mockFetch(paymentRequired({ ...offer, amount: '30000' }, url), Response.json(calendarData, {
    headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader({ ...receipt, amount: '30000' }) },
  }));
  const result = await blockchainIqTools({ account, fetchImpl }).economicCalendar.execute({});
  assert.deepEqual(result.data, calendarData);
  assert.equal(result.data.data.at(-1).time, null);
  assert.equal(calls.length, 2);
});

test('a second 402 is terminal and the attempted amount stays in the cap', async () => {
  const { account, calls: signing } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(paymentRequired(), paymentRequired(), paymentRequired());
  const tools = blockchainIqTools({ account, maxSpendUsd: '0.01', fetchImpl });
  await assert.rejects(tools.marketBrief.execute({}), { code: 'PAYMENT_REJECTED', status: 402 });
  assert.equal(calls.length, 2);
  await assert.rejects(tools.marketBrief.execute({}), { code: 'SPEND_LIMIT' });
  assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
  assert.equal(signing.length, 1);
});

test('a transport failure, redirect, or unexpected status after submission never retries the signed request', async () => {
  const failures = [
    ['TRANSPORT_ERROR', () => { throw new TypeError('Socket closed'); }],
    ['REDIRECT_BLOCKED', Response.redirect('https://example.test/', 307)],
    ['HTTP_ERROR', new Response(null, { status: 502 })],
  ];
  for (const [code, failure] of failures) {
    const { account, calls: signing } = fakeAccount();
    const { calls, fetchImpl } = mockFetch(paymentRequired(), failure, paymentRequired());
    const tools = blockchainIqTools({ account, maxSpendUsd: '0.01', fetchImpl });
    await assert.rejects(tools.marketBrief.execute({}), error => error.code === code &&
      /Do not retry blindly/.test(error.message) && error.payment?.amountAtomic === '10000' && error.payment?.receipt === null);
    await assert.rejects(tools.marketBrief.execute({}), { code: 'SPEND_LIMIT' });
    assert.equal(calls.length, 3);
    assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
    assert.equal(signing.length, 1);
  }
});

for (const [label, headers] of [
  ['the header is missing', {}],
  ['the header is unreadable', { 'PAYMENT-RESPONSE': '!invalid' }],
  ['the receipt has no transaction', { 'PAYMENT-RESPONSE': encodePaymentResponseHeader({ ...receipt, transaction: '' }) }],
]) {
  test(`valid paid data is preserved with a retry warning when ${label}`, async () => {
    const { account, calls: signing } = fakeAccount();
    const { calls, fetchImpl } = mockFetch(paymentRequired(), Response.json(briefData, { headers }), paymentRequired());
    const tools = blockchainIqTools({ account, maxSpendUsd: '0.01', fetchImpl });
    const result = await tools.marketBrief.execute({});
    assert.deepEqual(result.data, briefData);
    assert.equal(result.payment.receipt, null);
    assert.equal(result.payment.warning.code, 'MISSING_RECEIPT');
    assert.match(result.payment.warning.message, /Do not retry blindly.*paying twice/);
    assert.equal(calls.length, 2);
    await assert.rejects(tools.marketBrief.execute({}), { code: 'SPEND_LIMIT' });
    assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
    assert.equal(signing.length, 1);
  });
}


test('paid receipt metadata must agree with the authorization when present', async () => {
  const fixture = fakeAccount();
  const account = { ...fixture.account, address: '0x' + '0'.repeat(36) + 'abcd' };
  const cases = [
    [{ ...receipt, payer: '0x' + '0'.repeat(36) + 'ABCD' }, true],
    [{ ...receipt, payer: '0x' + '0'.repeat(36) + '1234' }, false],
    [{ ...receipt, amount: '9000' }, false],
    [{ ...receipt, amount: 10000 }, false],
    [{ ...receipt, payer: null }, false],
  ];
  for (const [evidence, matches] of cases) {
    const { calls, fetchImpl } = mockFetch(paymentRequired(), Response.json(briefData, {
      headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(evidence) },
    }));
    const result = await blockchainIqTools({ account, maxSpendUsd: '0.01', fetchImpl }).marketBrief.execute({});
    assert.deepEqual(result.data, briefData);
    assert.equal(calls.length, 2);
    assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
    if (matches) assert.deepEqual(result.payment.receipt, evidence);
    else {
      assert.equal(result.payment.receipt, null);
      assert.equal(result.payment.warning.code, 'MISSING_RECEIPT');
    }
  }
});

test('the paid CLI exits 2 for missing receipt, preserving stdout JSON', () => {
  const demo = fileURLToPath(new URL('../examples/demo.js', import.meta.url));
  const mock = [
    'export class BlockchainIqError extends Error {}',
    'export function composeRiskWindowBrief() { return { fixture: true }; }',
    'export function blockchainIqTools() { return { marketBrief: { execute: async () => ({',
    '  data: { fixture: "brief" },',
    '  payment: process.env.TEST_RECEIPT === "yes"',
    '    ? { receipt: { transaction: "offline-receipt" } }',
    '    : { receipt: null, warning: { code: "MISSING_RECEIPT", message: "Check settlement." } },',
    '}) } }; }',
  ].join('\n');
  const mockedUrl = 'data:text/javascript,' + encodeURIComponent(mock);
  const loader = 'export async function resolve(specifier, context, next) {' +
    'if (specifier === "../src/index.js" && context.parentURL?.endsWith("/examples/demo.js")) ' +
    'return { url: ' + JSON.stringify(mockedUrl) + ', shortCircuit: true }; return next(specifier, context); }';
  const preload = 'import { register } from "node:module";' +
    'register(' + JSON.stringify('data:text/javascript,' + encodeURIComponent(loader)) + ', import.meta.url);' +
    'globalThis.fetch=()=>{throw new Error("Unexpected request");};';
  const directory = mkdtempSync(join(tmpdir(), 'biq-paid-exit-test-'));
  try {
    for (const [kind, expected] of [['no', 2], ['yes', 0]]) {
      const stdout = join(directory, 'stdout');
      const stderr = join(directory, 'stderr');
      const stdio = ['ignore', openSync(stdout, 'w'), openSync(stderr, 'w')];
      try {
        const run = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), demo, 'paid'], {
          cwd: directory, env: { BIQ_PRIVATE_KEY: 'fixture-wallet', TEST_RECEIPT: kind }, stdio, timeout: 10_000,
        });
        assert.ifError(run.error);
        const diagnostic = readFileSync(stderr, 'utf8');
        assert.equal(run.status, expected, diagnostic);
        assert.deepEqual(JSON.parse(readFileSync(stdout, 'utf8')).data, { fixture: 'brief' });
        if (kind === 'no') assert.match(diagnostic, /MISSING_RECEIPT/);
      } finally {
        closeSync(stdio[1]);
        closeSync(stdio[2]);
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an explicit failed settlement remains terminal even with an HTTP 200 body', async () => {
  const { account, calls: signing } = fakeAccount();
  const failed = { success: false, network: BASE_NETWORK, errorReason: 'insufficient_funds' };
  const { calls, fetchImpl } = mockFetch(paymentRequired(), Response.json(briefData, {
    headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(failed) },
  }));
  await assert.rejects(blockchainIqTools({ account, fetchImpl }).marketBrief.execute({}), error => {
    assert.equal(error.code, 'PAYMENT_REJECTED');
    assert.deepEqual(error.payment.receipt, failed);
    return true;
  });
  assert.equal(calls.length, 2);
  assert.equal(signing.length, 1);
});

test('an error parsing paid data still exposes the settlement receipt', async () => {
  const { account } = fakeAccount();
  const { calls, fetchImpl } = mockFetch(paymentRequired(), new Response('{broken', {
    headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(receipt) },
  }));
  await assert.rejects(blockchainIqTools({ account, fetchImpl }).marketBrief.execute({}), error => {
    assert.equal(error.code, 'INVALID_JSON');
    assert.deepEqual(error.payment.receipt, receipt);
    return true;
  });
  assert.equal(calls.length, 2);
});

test('a malformed paid payload reports the field and keeps the receipt warning', async () => {
  const { account } = fakeAccount();
  const brief = structuredClone(briefData);
  brief.data.coins[0].change7d = 'unknown';
  const { calls, fetchImpl } = mockFetch(paymentRequired(), Response.json(brief));
  await assert.rejects(blockchainIqTools({ account, fetchImpl }).marketBrief.execute({}), error => {
    assert.equal(error.code, 'INVALID_PAYLOAD');
    assert.match(error.message, /data\.coins\.0\.change7d.*Do not retry blindly/);
    assert.equal(error.payment.receipt, null);
    assert.equal(error.payment.warning.code, 'MISSING_RECEIPT');
    return true;
  });
  assert.equal(calls.length, 2);
});

test('a local authorization error releases the budget and sends no signed request', async () => {
  const { account, calls: signing } = fakeAccount(index => {
    if (index === 1) throw new Error('Signer unavailable');
    return '0x';
  });
  const { calls, fetchImpl } = mockFetch(paymentRequired(), paymentRequired(), Response.json(briefData));
  const tools = blockchainIqTools({ account, maxSpendUsd: 0.01, fetchImpl });
  await assert.rejects(tools.marketBrief.execute({}), { code: 'AUTHORIZATION_FAILED' });
  assert.equal(calls.length, 1);
  const result = await tools.marketBrief.execute({});
  assert.equal(result.payment.receipt, null);
  assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
  assert.equal(signing.length, 2);
});

test('parallel calls reserve the cap before awaiting the signer', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { account, calls: signing } = fakeAccount(index => {
    started.resolve();
    return index === 1 ? release.promise : '0x';
  });
  const { calls, fetchImpl } = mockFetch(paymentRequired(), paymentRequired(), Response.json(briefData));
  const tools = blockchainIqTools({ account, maxSpendUsd: '0.01', fetchImpl });
  const first = tools.marketBrief.execute({});
  await Promise.race([started.promise, first]);
  try {
    await assert.rejects(tools.marketBrief.execute({}), { code: 'SPEND_LIMIT' });
  } finally {
    release.resolve('0x');
    await first;
  }
  assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
  assert.equal(signing.length, 1);
});

test('cancelling a pending signer releases the cap and its late reply cannot submit', async () => {
  const started = Promise.withResolvers();
  const lateReply = Promise.withResolvers();
  const { account } = fakeAccount(index => {
    if (index !== 1) return '0x';
    started.resolve();
    return lateReply.promise;
  });
  const { calls, fetchImpl } = mockFetch(paymentRequired(), paymentRequired(), Response.json(briefData));
  const { marketBrief } = blockchainIqTools({ account, maxSpendUsd: '0.01', fetchImpl });
  const controller = new AbortController();
  const first = assert.rejects(marketBrief.execute({}, { abortSignal: controller.signal }), { code: 'AUTHORIZATION_FAILED' });
  await started.promise;
  controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  try {
    const second = await marketBrief.execute({});
    assert.equal(second.payment.amountAtomic, '10000');
  } finally {
    lateReply.resolve('0x');
    await first;
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(call => call.headers.has('PAYMENT-SIGNATURE')).length, 1);
});
