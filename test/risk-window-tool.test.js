import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRiskWindowTool } from '../src/index.js';

const brief = JSON.parse(readFileSync(new URL('./fixtures/brief.json', import.meta.url), 'utf8'));
const start = '2026-12-11T12:00:00.000Z';
const cutoff = '2026-12-11T12:30:00.000Z';
const updatedBrief = { ...brief, data: { ...brief.data, asOf: cutoff } };
const undatedBrief = { data: { coins: [], events: [] } };
const paymentFixture = { amountAtomic: '10000', network: 'eip155:8453', receipt: null };

test('a repeat reuses the brief without fetching and moves the event window with the clock', async () => {
  let now = new Date('2026-12-11T11:59:30Z');
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief() { fetches++; return { data: brief }; },
  });

  const first = await riskWindow.execute({});
  assert.deepEqual(first.cache, { status: 'fresh', reason: 'cache_miss', refreshAt: cutoff });
  assert.deepEqual(first.spend, { status: 'unsigned', originalAmountAtomic: null });
  assert.equal(first.digest.events.laterThisWeek[0]?.title, 'Token unlock');
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);

  now = Date.parse(start);
  const repeated = await riskWindow.execute({});
  assert.equal(fetches, 1);
  assert.deepEqual(repeated.cache, { status: 'reused', reason: 'within_risk_window', refreshAt: cutoff });
  assert.equal(repeated.payment, null);
  assert.deepEqual(repeated.spend, { status: 'no_new_payment', originalAmountAtomic: null });
  assert.equal(repeated.digest.asOf, start);
  assert.ok(repeated.digest.events.next48h.some(event => event.title === 'Token unlock'));
  assert.deepEqual(repeated.data, first.data);
});

test('the timed event triggers a fetch exactly at refreshAt', async () => {
  let now = start;
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief: () => ({ data: ++fetches === 1 ? brief : updatedBrief }),
  });

  await riskWindow.execute({});
  now = '2026-12-11T12:29:59.999Z';
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
  assert.equal(fetches, 1);
  now = cutoff;
  const refreshed = await riskWindow.execute({});
  assert.equal(fetches, 2);
  assert.deepEqual(refreshed.cache, { status: 'fresh', reason: 'high_importance_event', refreshAt: '2026-12-11T13:30:00.000Z' });
  assert.equal(refreshed.digest.provenance.sourceAsOf, cutoff);
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
  assert.equal(fetches, 2);
});

for (const expired of [false, true]) {
  test(`concurrent calls share one fetch with ${expired ? 'an expired' : 'an empty'} cache`, async () => {
    let now = start;
    let fetches = 0;
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const riskWindow = createRiskWindowTool({
      now: () => now,
      fetchBrief() {
        if (++fetches === 1 && expired) return { data: brief };
        started.resolve();
        return release.promise;
      },
    });
    if (expired) {
      await riskWindow.execute({});
      now = cutoff;
    }

    const first = riskWindow.execute({});
    await started.promise;
    const second = riskWindow.execute({});
    now = expired ? '2026-12-11T12:30:01.000Z' : '2026-12-11T12:00:01.000Z';
    const snapshot = { ...brief, data: { ...brief.data, asOf: now } };
    release.resolve({ data: snapshot, payment: paymentFixture });
    const [fresh, shared] = await Promise.all([first, second]);

    assert.equal(fetches, expired ? 2 : 1);
    assert.equal(fresh.cache.status, 'fresh');
    assert.deepEqual(fresh.payment, paymentFixture);
    assert.equal(shared.cache.status, 'shared');
    assert.equal(shared.cache.reason, 'in_flight_fetch');
    assert.equal(shared.payment, null);
    assert.deepEqual(shared.spend, { status: 'no_new_payment', originalAmountAtomic: '10000' });
    assert.deepEqual(shared.digest, fresh.digest);
    assert.equal(fresh.digest.provenance.fetchedAt, now);
    assert.equal(fresh.digest.provenance.ageBasis, 'sourceAsOf');
  });
}

test('a failed cold fetch reaches all waiters and the next call can succeed', async () => {
  const failure = new Error('Fixture brief unavailable');
  const blockedFetch = Promise.withResolvers();
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => start,
    fetchBrief: () => ++fetches === 1 ? blockedFetch.promise : { data: brief },
  });

  const waiting = Promise.allSettled([riskWindow.execute({}), riskWindow.execute({})]);
  blockedFetch.reject(failure);
  assert.deepEqual(await waiting, [
    { status: 'rejected', reason: failure }, { status: 'rejected', reason: failure },
  ]);
  assert.equal(fetches, 1);
  assert.deepEqual((await riskWindow.execute({})).data, brief);
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
  assert.equal(fetches, 2);
});

test('a malformed fetch result is rejected and never written to the store', async () => {
  let fetches = 0;
  const writes = [];
  const riskWindow = createRiskWindowTool({
    now: () => start,
    store: { get: () => undefined, set: value => { writes.push(value); } },
    fetchBrief: () => ({ data: ++fetches === 1 ? { data: {} } : brief }),
  });

  await assert.rejects(riskWindow.execute({}), { code: 'INVALID_PAYLOAD' });
  assert.deepEqual(writes, []);
  assert.equal((await riskWindow.execute({})).cache.status, 'fresh');
  assert.equal(fetches, 2);
  assert.equal(writes.length, 1);
});

test('a failed expiry refresh propagates the error and the next eligible call tries again', async () => {
  let now = start;
  let fetches = 0;
  const failure = new Error('Fixture refresh failed');
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief() {
      fetches++;
      if (fetches === 2) throw failure;
      return { data: fetches === 1 ? brief : updatedBrief };
    },
  });

  await riskWindow.execute({});
  now = cutoff;
  await assert.rejects(riskWindow.execute({}), failure);
  now = start;
  await assert.rejects(riskWindow.execute({}), { code: 'CLOCK_ROLLBACK' });
  assert.equal(fetches, 2);
  now = cutoff;
  const refreshed = await riskWindow.execute({});
  assert.equal(refreshed.cache.reason, 'high_importance_event');
  assert.deepEqual(refreshed.data, updatedBrief);
  assert.equal(fetches, 3);
});

test('an invalid clock fails before lookup or fetch, even when the cache is warm', async () => {
  let now;
  let reads = 0;
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => now,
    store: { get() { reads++; }, set() {} },
    fetchBrief() { fetches++; return { data: brief }; },
  });

  for (const invalid of [undefined, null, 'later', '2026-12-11', new Date(NaN), Infinity, 1e20]) {
    now = invalid;
    await assert.rejects(riskWindow.execute({}), { name: 'TypeError', message: /now\(\)/ });
  }
  assert.equal(reads, 0);
  assert.equal(fetches, 0);

  now = start;
  await riskWindow.execute({});
  now = new Date(NaN);
  await assert.rejects(riskWindow.execute({}), /now\(\)/);
  assert.equal(fetches, 1);
  now = start;
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
});

test('a clock that fails during a successful fetch keeps the response and its last valid timestamp', async () => {
  let now = start;
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief() {
      fetches++;
      now = new Date(NaN);
      return { data: brief, payment: paymentFixture };
    },
  });

  const fresh = await riskWindow.execute({});
  assert.equal(fresh.digest.provenance.fetchedAt, start);
  assert.deepEqual(fresh.payment, paymentFixture);
  await assert.rejects(riskWindow.execute({}), /now\(\)/);
  now = start;
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
  assert.equal(fetches, 1);
});

test('a clock that becomes invalid before dispatch prevents the queued fetch', async () => {
  let now = start;
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief: () => assert.fail('Unexpected fetch'),
  });

  const queued = riskWindow.execute({});
  now = undefined;
  await assert.rejects(queued, /now\(\)/);
});

test('a backward clock with a reusable entry holds its last valid time without fetching', async () => {
  let now = start;
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief: () => ({ data: ++fetches === 1 ? brief : updatedBrief }),
  });

  await riskWindow.execute({});
  now = '2026-12-11T12:20:00.000Z';
  const before = await riskWindow.execute({});
  for (const earlier of ['2026-12-11T11:00:00Z', '2026-12-11T11:01:00Z', start]) {
    now = earlier;
    const repeated = await riskWindow.execute({});
    assert.deepEqual(repeated.cache, { status: 'reused', reason: 'clock_rollback', refreshAt: cutoff });
    assert.deepEqual(repeated.digest, before.digest);
  }
  assert.equal(fetches, 1);
  now = cutoff;
  assert.equal((await riskWindow.execute({})).cache.status, 'fresh');
  assert.equal(fetches, 2);
});

test('a stored entry without usable timing or a valid brief is replaced once', async () => {
  const cyclicBrief = { ...brief };
  cyclicBrief.circular = cyclicBrief;
  for (const [stored, reason] of [
    [{ data: undatedBrief }, 'snapshot_time_unknown'],
    [{ data: undatedBrief, fetchedAt: 'invalid' }, 'snapshot_time_unknown'],
    [{ data: undatedBrief, fetchedAt: '2027-12-11T12:00:00Z' }, 'snapshot_time_unknown'],
    [{ data: { data: {} }, fetchedAt: start }, 'invalid_cache_entry'],
    [{ data: cyclicBrief, fetchedAt: start }, 'invalid_cache_entry'],
    [{ data: { data: { ...brief.data, coins: [{ ...brief.data.coins[0], price: NaN }] } }, fetchedAt: start }, 'invalid_cache_entry'],
  ]) {
    let value = stored;
    let fetches = 0;
    const riskWindow = createRiskWindowTool({
      now: () => start,
      store: { get: () => value, set: fresh => { value = fresh; } },
      fetchBrief() { fetches++; return { data: undatedBrief }; },
    });

    const fresh = await riskWindow.execute({});
    assert.equal(fresh.cache.reason, reason);
    assert.equal(fresh.digest.provenance.ageBasis, 'fetchedAt');
    assert.equal(value.fetchedAt, start);
    assert.equal((await riskWindow.execute({})).cache.status, 'reused');
    assert.equal(fetches, 1);
  }
});

test('a pending store write can cross the event cutoff before the digest is delivered', async () => {
  let now = start;
  let fetches = 0;
  const writing = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const riskWindow = createRiskWindowTool({
    now: () => now,
    fetchBrief() { fetches++; return { data: brief }; },
    store: { get: () => null, set() { writing.resolve(); return finish.promise; } },
  });
  const first = riskWindow.execute({});
  await writing.promise;
  const second = riskWindow.execute({});
  now = cutoff;
  finish.resolve();
  for (const result of await Promise.all([first, second])) {
    assert.equal(result.digest.provenance.fetchedAt, start);
    assert.equal(result.digest.asOf, cutoff);
    assert.equal(result.digest.refresh.decision, 'refresh_warranted');
  }
  assert.equal(fetches, 1);
});

test('a usable source time can recover a stored brief with invalid fetchedAt', async () => {
  const riskWindow = createRiskWindowTool({
    now: () => start,
    store: { get: () => ({ data: brief, fetchedAt: 'invalid' }), set: () => assert.fail('Unexpected write') },
    fetchBrief: () => assert.fail('Unexpected fetch'),
  });

  const result = await riskWindow.execute({});
  assert.equal(result.cache.status, 'reused');
  assert.equal(result.cache.refreshAt, cutoff);
  assert.equal(result.digest.provenance.ageBasis, 'sourceAsOf');
  assert.equal(result.digest.provenance.fetchedAt, null);
});

test('an injected store round-trips JSON into a new instance using only public spend metadata', async () => {
  let serialized;
  const store = {
    async get() { return serialized && JSON.parse(serialized); },
    async set(entry) { serialized = JSON.stringify(entry); },
  };
  const first = createRiskWindowTool({ now: () => start, store, fetchBrief: () => ({ data: brief, payment: paymentFixture }) });
  const fresh = await first.execute({});
  fresh.data.data.events.length = 0;
  assert.deepEqual(JSON.parse(serialized), { data: brief, fetchedAt: start, originalAmountAtomic: '10000' });
  assert.deepEqual((await first.execute({})).data, brief);

  const second = createRiskWindowTool({ now: () => start, store, fetchBrief: () => assert.fail('Unexpected fetch') });
  const restored = await second.execute({});
  assert.deepEqual(restored.data, brief);
  assert.equal(restored.cache.status, 'reused');
  assert.equal(restored.payment, null);
  assert.deepEqual(restored.spend, { status: 'no_new_payment', originalAmountAtomic: '10000' });
});

test('a store read failure prevents a purchase and is retried on the next call', async () => {
  const failure = new Error('Fixture store unavailable');
  let reads = 0;
  const riskWindow = createRiskWindowTool({
    now: () => start,
    store: {
      async get() {
        if (++reads === 1) throw failure;
        return { data: brief, fetchedAt: start };
      },
      set: () => assert.fail('Unexpected write'),
    },
    fetchBrief: () => assert.fail('Unexpected fetch'),
  });

  await assert.rejects(riskWindow.execute({}), failure);
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
  assert.equal(reads, 2);
});

test('a store write failure leaves the successful fetch reusable in memory', async () => {
  let fetches = 0;
  const riskWindow = createRiskWindowTool({
    now: () => start,
    store: { get: () => null, async set() { throw new Error('Fixture store is read-only'); } },
    fetchBrief() { fetches++; return { data: brief, payment: paymentFixture }; },
  });

  const fresh = await riskWindow.execute({});
  assert.equal(fresh.cache.status, 'fresh');
  assert.equal(fresh.cache.warning, 'store_write_failed');
  assert.deepEqual(fresh.payment, paymentFixture);
  const repeated = await riskWindow.execute({});
  assert.equal(repeated.cache.status, 'reused');
  assert.equal(repeated.payment, null);
  assert.equal(fetches, 1);
});

test('an aborted caller stops waiting without cancelling another caller’s fetch', async () => {
  let fetches = 0;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const riskWindow = createRiskWindowTool({
    now: () => start,
    fetchBrief() { fetches++; started.resolve(); return release.promise; },
  });

  await assert.rejects(riskWindow.execute({}, { abortSignal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(fetches, 0);

  const controller = new AbortController();
  const first = riskWindow.execute({}, { abortSignal: controller.signal });
  const rejected = assert.rejects(first, { name: 'AbortError' });
  await started.promise;
  const second = riskWindow.execute({});
  controller.abort();
  await rejected;
  release.resolve({ data: brief });

  assert.equal((await second).cache.status, 'shared');
  assert.equal((await riskWindow.execute({})).cache.status, 'reused');
  assert.equal(fetches, 1);
});
