import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeRiskWindowBrief } from '../src/index.js';

const brief = JSON.parse(readFileSync(new URL('./fixtures/brief.json', import.meta.url), 'utf8'));
const calendar = JSON.parse(readFileSync(new URL('./fixtures/calendar.json', import.meta.url), 'utf8'));
const asOf = '2026-12-11T12:00:00.000Z';

test('digest ranks absolute moves, breaks ties by symbol and reports opposite trends', () => {
  const digest = composeRiskWindowBrief({ brief, calendar, asOf });
  assert.deepEqual(digest.movers, {
    '24h': [{ symbol: 'BTC', changePct: 5.5 }, { symbol: 'ETH', changePct: -5.5 }],
    '7d': [{ symbol: 'ETH', changePct: -9.2 }, { symbol: 'SOL', changePct: 9.2 }],
  });
  assert.deepEqual(digest.divergences, [
    { symbol: 'BTC', change24hPct: 5.5, change30dPct: -11.25 },
    { symbol: 'ETH', change24hPct: -5.5, change30dPct: 6 },
  ]);
  assert.deepEqual(digest.riskFlags, ['Thin weekend liquidity.', 'Cross-market divergence.']);
  assert.equal(digest.disclaimer, brief.disclaimer);
  assert.deepEqual(digest.rankings['24h'], {
    action: 'compare_subset', measured: 3, excluded: ['XRP'], leaders: digest.movers['24h'],
  });
  assert.equal(digest.whatToWatch[0], 'Largest 24h moves among 3/4 coins (tie): BTC +5.5%, ETH -5.5%. Missing XRP.');
  assert.ok(digest.whatToWatch.some(note => note.includes('Fed press briefing')));
});

test('digest de-duplicates events and includes the exact 48-hour and 7-day boundaries', () => {
  const digest = composeRiskWindowBrief({ brief, calendar, asOf });
  assert.deepEqual(digest.events, {
    next48h: [
      { title: 'Fed press briefing', at: '2026-12-11T12:30:00.000Z' },
      { title: 'Token unlock', at: '2026-12-13T12:00:00.000Z' },
    ],
    laterThisWeek: [
      { title: 'Employment survey', at: '2026-12-13T12:01:00.000Z' },
      { title: 'GDP revision', at: '2026-12-18T12:00:00.000Z' },
    ],
    sources: ['brief', 'calendar'],
  });
});

test('brief-only digest is deterministic and preserves the input fixtures', () => {
  const original = structuredClone(brief);
  const first = composeRiskWindowBrief({ brief, asOf });
  assert.deepEqual(first, composeRiskWindowBrief({ brief, asOf: new Date(asOf) }));
  assert.deepEqual(brief, original);
  assert.deepEqual(first.events.sources, ['brief']);
  assert.equal(first.events.next48h.length, 2);
  assert.deepEqual(first.events.laterThisWeek, []);
});

test('digest handles ticker maps, date-only events and missing values', () => {
  const brief = { market: { btc: { price_change_percentage_24h: '1.25%', changes: { '7d': { value: -3 } } }, XRP: {} } };
  const calendar = [
    { title: 'Date-only release', date: '2026-12-11', importance: 3 },
    { title: 'At the starting instant', startsAt: '2026-12-11T12:00:00', importance: 'high' },
    { title: 'Completed calendar day', date: '2026-12-10', importance: 3 },
    { title: 'Invalid event date', date: '2026-12-39', importance: 'high' },
  ];
  const digest = composeRiskWindowBrief({ brief, calendar, asOf });
  assert.deepEqual(digest.movers, { '24h': [{ symbol: 'BTC', changePct: 1.25 }], '7d': [{ symbol: 'BTC', changePct: -3 }] });
  assert.deepEqual(digest.divergences, []);
  assert.deepEqual(digest.events.next48h, [
    { title: 'Date-only release', at: '2026-12-11', time: null },
    { title: 'At the starting instant', at: asOf },
  ]);
  assert.deepEqual(digest.events.sources, ['calendar']);
});

test('digest requires a valid clock and represents gaps without inventing data', () => {
  assert.throws(() => composeRiskWindowBrief({ brief, asOf: 'later' }), /asOf/);
  assert.throws(() => composeRiskWindowBrief({ brief, asOf: '2026-12-11' }), /asOf/);
  const digest = composeRiskWindowBrief({ brief: { disclaimer: 'Source disclaimer.' }, asOf });
  assert.deepEqual(digest.movers, { '24h': [], '7d': [] });
  assert.deepEqual(digest.events, { next48h: [], laterThisWeek: [], sources: [] });
  assert.equal(digest.disclaimer, 'Source disclaimer.');
});

test('null coin fields are flagged and excluded from calculations while measured zeroes count', () => {
  const [, bitcoin, , xrp] = brief.data.coins;
  const coins = [
    { ...bitcoin, change24h: 0, change7d: 0 },
    { ...xrp, change24hPct: 0, change_24h: 98 },
  ];
  const digest = composeRiskWindowBrief({ brief: { ...brief, data: { ...brief.data, coins } }, asOf });
  assert.deepEqual(digest.movers, {
    '24h': [{ symbol: 'BTC', changePct: 0 }],
    '7d': [{ symbol: 'BTC', changePct: 0 }],
  });
  assert.deepEqual(digest.divergences, []);
  assert.deepEqual(digest.provenance.missingCoinFields, [
    { symbol: 'XRP', fields: ['price', 'change24h', 'change7d', 'change30d', 'marketCapRank'] },
  ]);
});

test('a documented event date and Eastern time own the cutoff even with extra timestamp fields', () => {
  const release = { ...brief.data.events[0], timestamp: brief.data.asOf };
  const digest = composeRiskWindowBrief({ brief: { ...brief.data, events: [release] }, asOf });
  assert.equal(digest.refresh.refreshAt, '2026-12-11T12:30:00.000Z');
  assert.equal(digest.events.next48h[0]?.title, release.title);
  const untimed = composeRiskWindowBrief({ brief: { ...brief.data, events: [{ ...release, time: null }] }, asOf });
  assert.deepEqual(untimed.events.next48h, [{ title: release.title, at: release.date, time: null }]);
  assert.equal(untimed.refresh.reason, 'max_age');
});

for (const [date, label, at] of [
  ['2026-01-23', 'EST', '2026-01-23T13:30:00.000Z'],
  ['2026-07-23', 'EDT', '2026-07-23T12:30:00.000Z'],
]) {
  test(`08:30 Eastern resolves to the right UTC instant during ${label}`, () => {
    const events = [{ date, time: '08:30', title: 'Release', category: 'Macro', importance: 3 }];
    const digest = composeRiskWindowBrief({ brief: { data: { events } }, asOf: `${date}T12:00:00Z` });
    assert.deepEqual(digest.events.next48h, [{ title: 'Release', at }]);
  });
}

test('a null event time extends through its Eastern local date', () => {
  const calendar = [{ date: '2026-07-23', time: null, title: 'Time TBD', category: 'Macro', importance: 3 }];
  const before = composeRiskWindowBrief({ brief, calendar, asOf: '2026-07-24T03:59:59.999Z' });
  assert.deepEqual(before.events.next48h, [{ title: 'Time TBD', at: '2026-07-23', time: null }]);
  assert.ok(before.whatToWatch.some(note => note.includes('ET, time unspecified')));
  const midnight = composeRiskWindowBrief({ brief, calendar, asOf: '2026-07-24T04:00:00.000Z' });
  assert.deepEqual(midnight.events.next48h, []);
});

test('DST gaps and folds retain the event date and never invent an instant', () => {
  for (const [date, time, before, midnight] of [
    ['2026-03-08', '02:30', '2026-03-09T03:59:59.999Z', '2026-03-09T04:00:00.000Z'],
    ['2026-11-01', '01:30', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00.000Z'],
  ]) {
    const calendar = [{ date, time, title: 'Release', importance: 3 }];
    assert.deepEqual(composeRiskWindowBrief({ calendar, asOf: before }).events.next48h,
      [{ title: 'Release', at: date, time: null }]);
    assert.deepEqual(composeRiskWindowBrief({ calendar, asOf: midnight }).events.next48h, []);
  }
});

test('a cached brief flips at the next timed high-importance event and stays due after it passes', () => {
  const refreshAt = '2026-12-11T12:30:00.000Z';
  const compose = asOf => composeRiskWindowBrief({ brief, asOf, fetchedAt: '2026-12-11T12:00:00Z' });
  const before = compose('2026-12-11T12:29:59.999Z');
  assert.deepEqual(before.provenance, {
    source: 'Blockchain IQ', sourceAsOf: brief.data.asOf, fetchedAt: asOf, ageBasis: 'sourceAsOf',
    missingCoinFields: [{ symbol: 'XRP', fields: ['price', 'change24h', 'change7d', 'change30d', 'marketCapRank'] }],
  });
  assert.deepEqual(before.refresh, {
    decision: 'reuse', refreshAt, reason: 'high_importance_event', event: { title: 'Fed press briefing', at: refreshAt },
  });
  const due = { ...before.refresh, decision: 'refresh_warranted' };
  assert.deepEqual(compose(refreshAt).refresh, due);
  const after = compose('2026-12-11T12:31:00Z');
  assert.deepEqual(after.refresh, due);
  assert.ok(!after.events.next48h.some(event => event.title === 'Fed press briefing'));

  const newSnapshot = { ...brief.data, asOf: refreshAt };
  assert.deepEqual(composeRiskWindowBrief({ brief: newSnapshot, asOf: '2026-12-11T12:31:00Z' }).refresh,
    { decision: 'reuse', refreshAt: '2026-12-11T13:30:00.000Z', reason: 'max_age' });
});

test('brief expires at one hour from upstream asOf when only untimed or lower-importance events occur first', () => {
  const events = [
    { date: '2026-12-11', time: null, title: 'Time TBD', importance: 3 },
    { date: '2026-12-11', time: '07:15', title: 'Lower importance', importance: 2 },
    { date: '2026-12-11', time: '08:30', title: 'Later release', importance: 3 },
  ];
  const snapshot = { ...brief.data, events };
  const refreshAt = '2026-12-11T12:59:00.000Z';
  const compose = asOf => composeRiskWindowBrief({ brief: snapshot, asOf, fetchedAt: '2026-12-11T12:00:00Z' });
  assert.deepEqual(compose('2026-12-11T12:58:59.999Z').refresh, { decision: 'reuse', refreshAt, reason: 'max_age' });
  assert.deepEqual(compose(refreshAt).refresh, { decision: 'refresh_warranted', refreshAt, reason: 'max_age' });
});

test('missing source time falls back to tracked fetch time and marks unknown age when both clocks are missing', () => {
  const brief = { data: { coins: [], events: [] } };
  const digest = composeRiskWindowBrief({ brief, asOf, fetchedAt: asOf });
  assert.equal(digest.provenance.sourceAsOf, null);
  assert.equal(digest.provenance.ageBasis, 'fetchedAt');
  assert.deepEqual(digest.refresh, { decision: 'reuse', refreshAt: '2026-12-11T13:00:00.000Z', reason: 'max_age' });
  const unknown = composeRiskWindowBrief({ brief, asOf });
  assert.equal(unknown.provenance.ageBasis, null);
  assert.deepEqual(unknown.refresh, { decision: 'refresh_warranted', refreshAt: null, reason: 'snapshot_time_unknown' });
});

function completeBrief() {
  const coins = structuredClone(brief.data.coins);
  Object.assign(coins.find(row => row.symbol === 'xrp'), {
    price: 2, change24h: 1, change7d: -2, change30d: 3, marketCapRank: 4,
  });
  return { asOf, coins, events: [] };
}

test('coverage depends on the question and all co-leaders survive the two-row movers display', () => {
  const snapshot = completeBrief();
  const [, btc, sol] = snapshot.coins;
  sol.change24h = -5.5;
  btc.change7d = null;
  sol.marketCapRank = null;
  const { decision, rankings, movers } = composeRiskWindowBrief({ brief: snapshot, asOf });
  assert.equal(decision.status, 'use_with_caution');
  assert.equal(movers['24h'].length, 2);
  assert.equal(rankings['24h'].action, 'compare_all');
  assert.deepEqual(rankings['24h'].leaders.map(row => row.symbol), ['BTC', 'ETH', 'SOL']);
  assert.equal(rankings['7d'].action, 'compare_subset');
  assert.deepEqual(rankings['7d'].excluded, ['BTC']);
});

test('one measured change cannot win a ranking, but two measured zeroes can tie', () => {
  const snapshot = { asOf, coins: [{ symbol: 'BTC', change24h: 0 }] };
  const digest = () => composeRiskWindowBrief({ brief: snapshot, asOf });
  assert.deepEqual(digest().rankings['24h'], {
    action: 'withhold', measured: 1, excluded: ['ETH', 'SOL', 'XRP'], leaders: [],
  });
  assert.match(digest().whatToWatch[0], /Cannot rank 24h moves/);
  assert.equal(digest().rankings['7d'].action, 'withhold');
  snapshot.coins.push({ symbol: 'ETH', change24h: 0 });
  assert.equal(digest().rankings['24h'].action, 'compare_subset');
  assert.match(digest().whatToWatch[0], /BTC 0%, ETH 0%/);
});

test('a current leader expires at the event even when the raw ranking is unchanged', () => {
  const at = time => composeRiskWindowBrief({ brief, asOf: time });
  const before = at('2026-12-11T12:29:59.999Z');
  const due = at('2026-12-11T12:30:00Z');
  assert.deepEqual(before.movers, due.movers);
  assert.equal(before.rankings['24h'].action, 'compare_subset');
  assert.equal(due.rankings['24h'].action, 'refresh');
  assert.deepEqual(due.rankings['24h'].leaders, []);
  assert.match(due.whatToWatch[0], /Refresh/);
  assert.ok(due.whatToWatch.every(note => !note.includes('5.5%')));
  const unknown = composeRiskWindowBrief({ brief: { coins: brief.data.coins }, asOf });
  assert.equal(unknown.rankings['24h'].action, 'refresh');
  assert.deepEqual(unknown.rankings['7d'].leaders, []);
});

test('a complete brief is usable with elapsed whole minutes and remaining partial minutes rounded up', () => {
  const { decision } = composeRiskWindowBrief({ brief: completeBrief(), asOf: '2026-12-11T12:01:59.999Z' });
  assert.deepEqual(decision, {
    status: 'usable',
    coverage: { expectedCoins: 4, presentCoins: 4, completeRows: 4, missingFields: 0, missingCoins: [] },
    freshness: { snapshotAgeMinutes: 1, minutesUntilRefresh: 59 },
    reasons: [
      { code: 'complete_coverage', evidence: 'decision.coverage' },
      { code: 'within_window', evidence: 'decision.freshness' },
    ],
  });
});

test('absent coins are separate from missing fields and duplicates or other symbols cannot fill the gap', () => {
  const snapshot = completeBrief();
  snapshot.coins = snapshot.coins.filter(row => row.symbol !== 'sol');
  snapshot.coins.push({ symbol: ' BTC ' }, { symbol: 'DOGE' });
  const { decision } = composeRiskWindowBrief({ brief: snapshot, asOf });
  assert.equal(decision.status, 'use_with_caution');
  assert.deepEqual(decision.coverage,
    { expectedCoins: 4, presentCoins: 3, completeRows: 3, missingFields: 0, missingCoins: ['SOL'] });
  assert.deepEqual(decision.reasons, [{ code: 'missing_coins', evidence: 'decision.coverage.missingCoins' }]);
});

test('missing field count sums individual gaps across incomplete rows and links to the exact fields', () => {
  const snapshot = completeBrief();
  const [eth, btc] = snapshot.coins;
  delete btc.change7d;
  eth.price = eth.marketCapRank = null;
  const { decision, provenance } = composeRiskWindowBrief({ brief: snapshot, asOf });
  assert.equal(decision.status, 'use_with_caution');
  assert.deepEqual(decision.coverage,
    { expectedCoins: 4, presentCoins: 4, completeRows: 2, missingFields: 3, missingCoins: [] });
  assert.deepEqual(decision.reasons, [{ code: 'missing_fields', evidence: 'provenance.missingCoinFields' }]);
  assert.deepEqual(provenance.missingCoinFields, [
    { symbol: 'BTC', fields: ['change7d'] }, { symbol: 'ETH', fields: ['price', 'marketCapRank'] },
  ]);
});

test('measured zeroes across all five fields leave the row complete', () => {
  const snapshot = completeBrief();
  Object.assign(snapshot.coins[0], { price: 0, change24h: 0, change7d: 0, change30d: 0, marketCapRank: 0 });
  const { decision } = composeRiskWindowBrief({ brief: snapshot, asOf });
  assert.equal(decision.status, 'usable');
  assert.equal(decision.coverage.completeRows, 4);
  assert.equal(decision.coverage.missingFields, 0);
});

test('the hour cutoff requests refresh exactly when due and never counts down below zero', () => {
  const at = time => composeRiskWindowBrief({ brief: completeBrief(), asOf: time }).decision;
  const before = at('2026-12-11T12:59:59.999Z');
  assert.equal(before.status, 'usable');
  assert.equal(before.freshness.minutesUntilRefresh, 1);
  for (const minutes of [0, 5]) {
    const due = at(`2026-12-11T13:0${minutes}:00Z`);
    assert.equal(due.status, 'refresh');
    assert.deepEqual(due.freshness, { snapshotAgeMinutes: 60 + minutes, minutesUntilRefresh: 0 });
    assert.deepEqual(due.reasons, [{ code: 'max_age_reached', evidence: 'decision.freshness.snapshotAgeMinutes' }]);
  }
});

test('only a timed high-importance cutoff adds caution in the last 15 minutes, then requires refresh', () => {
  const snapshot = completeBrief();
  snapshot.events = [
    { title: 'Untimed', date: '2026-12-11', time: null, importance: 3 },
    { title: 'Minor', startsAt: '2026-12-11T12:16:00Z', importance: 2 },
  ];
  const at = asOf => composeRiskWindowBrief({ brief: snapshot, calendar, asOf });
  assert.equal(at('2026-12-11T12:14:59.999Z').decision.status, 'usable');
  for (const time of ['2026-12-11T12:15:00Z', '2026-12-11T12:29:59.999Z']) {
    const { decision, refresh } = at(time);
    assert.equal(refresh.event.title, 'Fed press briefing');
    assert.equal(decision.status, 'use_with_caution');
    assert.deepEqual(decision.reasons, [{ code: 'event_soon', evidence: 'refresh.event' }]);
  }
  for (const time of ['2026-12-11T12:30:00Z', '2026-12-11T12:31:00Z']) {
    const { decision } = at(time);
    assert.equal(decision.status, 'refresh');
    assert.equal(decision.freshness.minutesUntilRefresh, 0);
    assert.deepEqual(decision.reasons, [{ code: 'event_reached', evidence: 'refresh.event' }]);
  }
});

test('unknown snapshot time requires refresh with null minutes and retains coverage reasons', () => {
  const { decision } = composeRiskWindowBrief({ brief: { coins: brief.data.coins.slice(1) }, asOf });
  assert.equal(decision.status, 'refresh');
  assert.deepEqual(decision.freshness, { snapshotAgeMinutes: null, minutesUntilRefresh: null });
  assert.deepEqual(decision.reasons, [
    { code: 'missing_coins', evidence: 'decision.coverage.missingCoins' },
    { code: 'missing_fields', evidence: 'provenance.missingCoinFields' },
    { code: 'snapshot_time_unknown', evidence: 'provenance.ageBasis' },
  ]);
});

test('an absent or future source time uses the same retrieval clock as the refresh cutoff', () => {
  for (const source of [undefined, '2026-12-11T12:01:00Z']) {
    const { decision, provenance } = composeRiskWindowBrief({
      brief: { ...completeBrief(), asOf: source }, asOf: '2026-12-11T12:04:00Z', fetchedAt: asOf,
    });
    assert.equal(provenance.ageBasis, 'fetchedAt');
    assert.equal(decision.status, 'usable');
    assert.deepEqual(decision.freshness, { snapshotAgeMinutes: 4, minutesUntilRefresh: 56 });
  }
});

test('published decision cards match the fixture before and at the event with the same coverage gaps', () => {
  const example = JSON.parse(readFileSync(new URL('../examples/risk-window-output.fixture.json', import.meta.url), 'utf8'));
  const compose = time => composeRiskWindowBrief({ brief, asOf: time, fetchedAt: asOf });
  assert.deepEqual(example.digest, compose(asOf));
  const { asOf: cutoff, provenance, refresh, decision, rankings } = compose('2026-12-11T12:30:00Z');
  assert.equal(decision.status, 'refresh');
  assert.deepEqual(example.atEventBoundary, { asOf: cutoff, provenance, refresh, decision, rankings });
});
