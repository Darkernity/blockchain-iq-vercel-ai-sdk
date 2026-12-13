const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_BRIEF_AGE_MS = 60 * MINUTE_MS;
const EVENT_CAUTION_MINUTES = 15;
const MARKET_SYMBOLS = new Set(['BTC', 'ETH', 'SOL', 'XRP']);
const DEFAULT_DISCLAIMER = 'Market data and analysis, not investment advice.';
const EASTERN_OFFSET = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', timeZoneName: 'longOffset',
});

function payload(response) {
  return response?.data ?? response;
}

function compareText(a, b) {
  return a < b ? -1 : Number(a > b);
}

function percent(value) {
  value = value?.value ?? value;
  if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/.test(value.trim())) {
    value = Number(value.trim().replace(/%$/, ''));
  }
  return Number.isFinite(value) ? value : undefined;
}

function changeFor(row, fields, window) {
  const name = `change${window}`;
  if (Object.hasOwn(row, name)) return percent(row[name]);
  if (Object.hasOwn(fields, name)) return percent(fields[name]);
  const group = fields.changes ?? fields.changepct ?? fields.change ?? fields.moves ?? fields.pricechanges;
  return [
    group?.[window], fields[`change${window}pct`], fields[`changepct${window}`],
    fields[`pctchange${window}`], fields[`percentchange${window}`], fields[`pricechangepercentage${window}`], fields[window],
  ].map(percent).find(value => value !== undefined);
}

function marketRows(data) {
  const market = data?.market ?? data?.markets;
  const collection = data?.coins ?? data?.assets ?? market?.assets ?? market?.coins ?? market?.prices ?? market ?? data?.prices ?? data;
  if (!collection || typeof collection !== 'object') return [];
  const markets = new Map();
  for (const [key, row] of Object.entries(collection)) {
    if (!row || typeof row !== 'object') continue;
    const symbol = String(row.symbol ?? row.ticker ?? key).trim().toUpperCase();
    if (!MARKET_SYMBOLS.has(symbol) || markets.has(symbol)) continue;
    const fields = Object.fromEntries(Object.entries(row).map(([name, value]) => [name.replace(/[_-]/g, '').toLowerCase(), value]));
    markets.set(symbol, {
      symbol,
      price: Object.hasOwn(row, 'price') ? row.price : row.priceUsd,
      marketCapRank: Object.hasOwn(row, 'marketCapRank') ? row.marketCapRank : row.rank,
      change24hPct: changeFor(row, fields, '24h'),
      change7dPct: changeFor(row, fields, '7d'),
      change30dPct: changeFor(row, fields, '30d'),
    });
  }
  return [...markets.values()];
}

function missingCoinFields(rows) {
  const fields = {
    price: 'price', change24h: 'change24hPct', change7d: 'change7dPct',
    change30d: 'change30dPct', marketCapRank: 'marketCapRank',
  };
  return rows.map(row => ({
    symbol: row.symbol,
    fields: Object.entries(fields).filter(([, key]) => !Number.isFinite(row[key])).map(([field]) => field),
  })).filter(row => row.fields.length).sort((a, b) => compareText(a.symbol, b.symbol));
}

function rankMoves(rows, field, refresh) {
  const ordered = rows.filter(row => Number.isFinite(row[field]))
    .map(row => ({ symbol: row.symbol, changePct: row[field] }))
    .sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct) || compareText(a.symbol, b.symbol));
  const measured = ordered.length;
  const excluded = [...MARKET_SYMBOLS].filter(symbol => !ordered.some(row => row.symbol === symbol));
  let action = excluded.length ? 'compare_subset' : 'compare_all';
  if (measured < 2) action = 'withhold';
  if (refresh.decision === 'refresh_warranted') action = 'refresh';
  // The two-row snapshot stays available even when a current ranking is unjustified.
  const leaders = action === 'refresh' || action === 'withhold' ? [] :
    ordered.filter(row => Math.abs(row.changePct) === Math.abs(ordered[0].changePct));
  return { movers: ordered.slice(0, 2), ranking: { action, measured, excluded, leaders } };
}

function trendDivergences(rows) {
  return rows.filter(row => Math.sign(row.change24hPct) * Math.sign(row.change30dPct) < 0)
    .map(({ symbol, change24hPct, change30dPct }) => ({ symbol, change24hPct, change30dPct }))
    .sort((a, b) => Math.abs(b.change24hPct - b.change30dPct) - Math.abs(a.change24hPct - a.change30dPct) ||
      compareText(a.symbol, b.symbol));
}

function parseDate(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value.trim());
  if (!match) return undefined;
  const [, date, clock, zone] = match;
  const midnight = new Date(`${date}T00:00:00Z`);
  const time = Date.parse(`${date}T${clock ?? '00:00'}${zone ?? 'Z'}`);
  if (!Number.isFinite(time) || !Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date) {
    return undefined;
  }
  return { time, dateOnly: clock === undefined, at: clock === undefined ? date : new Date(time).toISOString() };
}

function easternOffsetAt(time) {
  const zone = EASTERN_OFFSET.formatToParts(time).find(part => part.type === 'timeZoneName').value;
  const [hours, minutes, seconds = 0] = zone.slice(4).split(':').map(Number);
  return (zone[3] === '-' ? -1 : 1) * (hours * 3_600 + minutes * 60 + seconds) * 1_000;
}

function easternInstants(wallTime) {
  // Try the offsets on either side of a possible DST transition and verify each result.
  const offsets = new Set([easternOffsetAt(wallTime - DAY_MS), easternOffsetAt(wallTime + DAY_MS)]);
  return [...offsets].filter(offset => easternOffsetAt(wallTime - offset) === offset)
    .map(offset => wallTime - offset);
}

function eventTime(event) {
  const hasEasternTime = Object.hasOwn(event, 'date') && Object.hasOwn(event, 'time');
  const when = parseDate(hasEasternTime ? event.date :
    event.startsAt ?? event.startAt ?? event.scheduledAt ?? event.dateTime ?? event.datetime ??
    event.timestamp ?? event.dateUtc ?? event.date ?? event.at);
  if (!when?.dateOnly) return when;

  if (event.time != null) {
    if (typeof event.time !== 'string' || event.time.length !== 5 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(event.time)) return undefined;
    const times = easternInstants(Date.parse(`${when.at}T${event.time}:00Z`));
    if (times.length === 1) return { time: times[0], at: new Date(times[0]).toISOString() };
  }
  // A missing or ambiguous clock time covers the Eastern calendar day.
  const [time] = easternInstants(when.time);
  const [endsAt] = easternInstants(when.time + DAY_MS);
  return { time, endsAt, at: when.at };
}

function eventFeed(data) {
  return [data?.events, data?.scheduledEvents, data?.upcomingEvents, data?.events48h, data?.next48h,
    data?.calendar?.events, data?.calendar].find(Array.isArray);
}

function highImportance(event) {
  const importance = event?.importance ?? event?.impact ?? event?.priority;
  return importance === 3 || (typeof importance === 'string' && /^(?:3|high(?:[ _-](?:impact|importance))?)$/i.test(importance.trim()));
}

function mergeEvents(briefFeed, calendarFeed) {
  const unique = new Map();
  for (const event of [...(calendarFeed ?? []), ...(briefFeed ?? [])]) {
    if (!highImportance(event)) continue;
    const title = event.title ?? event.name ?? event.event;
    const when = eventTime(event);
    if (typeof title !== 'string' || !title.trim() || !when) continue;

    const normalizedTitle = title.trim().replace(/\s+/g, ' ');
    const key = JSON.stringify([normalizedTitle.toLowerCase(), when.at]);
    if (!unique.has(key)) unique.set(key, { title: normalizedTitle, ...when });
  }
  return [...unique.values()].sort((a, b) => a.time - b.time || compareText(a.title, b.title));
}

function eventsInWindow(events, asOf) {
  const next48h = [];
  const laterThisWeek = [];
  for (const { title, at, time, endsAt } of events) {
    const isPast = endsAt === undefined ? time < asOf : endsAt <= asOf;
    if (isPast || time > asOf + 7 * DAY_MS) continue;
    const window = time <= asOf + 2 * DAY_MS ? next48h : laterThisWeek;
    window.push(endsAt === undefined ? { title, at } : { title, at, time: null });
  }
  return { next48h, laterThisWeek };
}

export function timestampMs(value) {
  if (value instanceof Date) return value.getTime();
  const parsed = parseDate(value);
  return parsed && !parsed.dateOnly ? parsed.time : NaN;
}

function isoOrNull(time) {
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function refreshDecision(events, snapshotMs, asOfMs) {
  if (!Number.isFinite(snapshotMs)) {
    return { decision: 'refresh_warranted', refreshAt: null, reason: 'snapshot_time_unknown' };
  }
  const maxAgeAt = snapshotMs + MAX_BRIEF_AGE_MS;
  const next = events.find(event => event.endsAt === undefined && event.time > snapshotMs && event.time <= maxAgeAt);
  const refreshAt = next?.time ?? maxAgeAt;
  return {
    decision: asOfMs < refreshAt ? 'reuse' : 'refresh_warranted',
    refreshAt: new Date(refreshAt).toISOString(),
    reason: next ? 'high_importance_event' : 'max_age',
    ...(next ? { event: { title: next.title, at: next.at } } : {}),
  };
}

// Advisory only. The cache still uses the exact cutoff in refreshDecision.
function decisionCard(rows, incompleteRows, snapshotMs, asOfMs, refresh) {
  const coverage = {
    expectedCoins: MARKET_SYMBOLS.size,
    presentCoins: rows.length,
    completeRows: rows.length - incompleteRows.length,
    missingFields: incompleteRows.reduce((sum, row) => sum + row.fields.length, 0),
    missingCoins: [...MARKET_SYMBOLS].filter(symbol => !rows.some(row => row.symbol === symbol)),
  };
  const freshness = {
    snapshotAgeMinutes: Number.isFinite(snapshotMs) ? Math.floor((asOfMs - snapshotMs) / MINUTE_MS) : null,
    minutesUntilRefresh: refresh.refreshAt === null ? null :
      Math.ceil(Math.max(0, Date.parse(refresh.refreshAt) - asOfMs) / MINUTE_MS),
  };

  const reasons = [];
  if (coverage.missingCoins.length) reasons.push({ code: 'missing_coins', evidence: 'decision.coverage.missingCoins' });
  if (coverage.missingFields) reasons.push({ code: 'missing_fields', evidence: 'provenance.missingCoinFields' });

  const due = refresh.decision === 'refresh_warranted';
  if (refresh.reason === 'snapshot_time_unknown') {
    reasons.push({ code: 'snapshot_time_unknown', evidence: 'provenance.ageBasis' });
  } else if (refresh.event && (due || freshness.minutesUntilRefresh <= EVENT_CAUTION_MINUTES)) {
    reasons.push({ code: due ? 'event_reached' : 'event_soon', evidence: 'refresh.event' });
  } else if (due) {
    reasons.push({ code: 'max_age_reached', evidence: 'decision.freshness.snapshotAgeMinutes' });
  }

  const status = due ? 'refresh' : reasons.length ? 'use_with_caution' : 'usable';
  if (status === 'usable') {
    reasons.push({ code: 'complete_coverage', evidence: 'decision.coverage' },
      { code: 'within_window', evidence: 'decision.freshness' });
  }
  return { status, coverage, freshness, reasons };
}

function signedPercent(value) {
  return `${value > 0 ? '+' : ''}${value}%`;
}

function rankingNote(window, { measured, excluded, leaders }) {
  const scope = `${measured}/${MARKET_SYMBOLS.size} coins`;
  const missing = excluded.length ? ` Missing ${excluded.join(', ')}.` : '';
  if (!leaders.length) return `Cannot rank ${window} moves with data for ${scope}.${missing}`;
  const moves = leaders.map(row => `${row.symbol} ${signedPercent(row.changePct)}`).join(', ');
  const label = leaders.length > 1 ? `moves among ${scope} (tie)` : `move among ${scope}`;
  return `Largest ${window} ${label}: ${moves}.${missing}`;
}

function watchList(rankings, divergences, events, riskFlags) {
  const notes = [];
  const stale = rankings['24h'].action === 'refresh';
  if (stale) {
    notes.push('Refresh the brief before citing current movers or trend divergences.');
  } else {
    for (const window of ['24h', '7d']) notes.push(rankingNote(window, rankings[window]));
  }
  const divergence = divergences[0];
  if (!stale && divergence) {
    const { symbol, change24hPct, change30dPct } = divergence;
    notes.push(`${symbol}'s 24h move (${signedPercent(change24hPct)}) runs opposite its 30d move (${signedPercent(change30dPct)}).`);
  }
  const next = events.next48h[0] ?? events.laterThisWeek[0];
  if (next) notes.push(`Watch the scheduled ${next.title} event (${next.at}${next.time === null ? ' ET, time unspecified' : ''}).`);
  if (riskFlags.length) notes.push(`The Blockchain IQ risk flags include “${riskFlags[0]}”`);
  return notes;
}

/** Compose a risk window, refresh cutoff and usability decision from a brief and an explicit clock. */
export function composeRiskWindowBrief({ brief, calendar, asOf, fetchedAt }) {
  const asOfMs = timestampMs(asOf);
  if (!Number.isFinite(asOfMs)) throw new TypeError('asOf must be a valid ISO timestamp or Date.');

  const briefData = payload(brief);
  const calendarData = payload(calendar);
  const fetchedMs = timestampMs(fetchedAt);
  if (fetchedAt != null && (!Number.isFinite(fetchedMs) || fetchedMs > asOfMs)) {
    throw new TypeError('fetchedAt must be a valid ISO timestamp or Date at or before asOf.');
  }
  const sourceMs = timestampMs(briefData?.asOf);
  const useSourceTime = sourceMs <= (Number.isFinite(fetchedMs) ? fetchedMs : asOfMs);
  const rows = marketRows(briefData);
  const divergences = trendDivergences(rows);
  const briefFeed = eventFeed(briefData);
  const calendarFeed = Array.isArray(calendarData) ? calendarData : eventFeed(calendarData);
  const sources = [];
  if (briefFeed) sources.push('brief');
  if (calendarFeed) sources.push('calendar');
  const scheduled = mergeEvents(briefFeed, calendarFeed);
  const events = { ...eventsInWindow(scheduled, asOfMs), sources };
  const flags = briefData?.flags ?? briefData?.riskFlags;
  const riskFlags = [...new Set((Array.isArray(flags) ? flags : [])
    .map(flag => flag?.message ?? flag?.label ?? flag).filter(text => typeof text === 'string' && text.trim()))];
  const disclaimers = [brief?.disclaimer ?? briefData?.disclaimer, calendar?.disclaimer ?? calendarData?.disclaimer];
  const disclaimer = [...new Set(disclaimers.filter(text => typeof text === 'string' && text.trim()))].join(' ') || DEFAULT_DISCLAIMER;
  const provenance = {
    source: typeof brief?.source === 'string' ? brief.source : null,
    sourceAsOf: isoOrNull(sourceMs),
    fetchedAt: isoOrNull(fetchedMs),
    ageBasis: useSourceTime ? 'sourceAsOf' : Number.isFinite(fetchedMs) ? 'fetchedAt' : null,
    missingCoinFields: missingCoinFields(rows),
  };
  const snapshotMs = useSourceTime ? sourceMs : fetchedMs;
  const refresh = refreshDecision(scheduled, snapshotMs, asOfMs);
  const decision = decisionCard(rows, provenance.missingCoinFields, snapshotMs, asOfMs, refresh);
  const daily = rankMoves(rows, 'change24hPct', refresh);
  const weekly = rankMoves(rows, 'change7dPct', refresh);
  const movers = { '24h': daily.movers, '7d': weekly.movers };
  const rankings = { '24h': daily.ranking, '7d': weekly.ranking };

  return { asOf: new Date(asOfMs).toISOString(), provenance, refresh, decision, movers, rankings, divergences, events, riskFlags,
    whatToWatch: watchList(rankings, divergences, events, riskFlags), disclaimer };
}
