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
  assert.ok(digest.whatToWatch.some(note => note.includes('BTC had the largest 24h move (+5.5%)')));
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
