import { tool } from 'ai';
import { z } from 'zod';
import { waitFor } from './abort.js';
import { RESOURCES } from './catalog.js';
import { responseSchemas } from './payloads.js';
import { BlockchainIqError } from './payment.js';
import { composeRiskWindowBrief, timestampMs } from './risk-window.js';

const inputSchema = z.strictObject({});
const briefSchema = responseSchemas[RESOURCES.marketBrief.url];

function clockTime(value) {
  const time = typeof value === 'number' ? new Date(value).getTime() : timestampMs(value);
  const year = new Date(time).getUTCFullYear();
  return year >= 0 && year <= 9999 ? time : NaN;
}

function atomicAmount(value) {
  return typeof value === 'string' && value.length > 0 && !/\D/.test(value) ? value : null;
}

function copyBrief(value) {
  try {
    const data = JSON.parse(JSON.stringify(value, (_, field) => {
      if (typeof field === 'number' && !Number.isFinite(field)) throw new TypeError('Invalid JSON number.');
      return field;
    }));
    return briefSchema.safeParse(data).success ? data : null;
  } catch {
    return null;
  }
}

function digestAt(entry, time) {
  const fetchedAt = Date.parse(entry.fetchedAt) <= time ? entry.fetchedAt : null;
  return composeRiskWindowBrief({ brief: entry.data, asOf: new Date(time), fetchedAt });
}

function result(entry, digest, { status, reason, payment = null, storeWriteFailed = false }) {
  const fetched = status === 'fresh';
  return {
    data: structuredClone(entry.data),
    payment,
    digest,
    cache: {
      status, reason, refreshAt: digest.refresh.refreshAt,
      ...(storeWriteFailed ? { warning: 'store_write_failed' } : {}),
    },
    spend: {
      status: fetched ? (payment ? 'authorization_submitted' : 'unsigned') : 'no_new_payment',
      originalAmountAtomic: fetched ? null : entry.originalAmountAtomic,
    },
  };
}

/** @typedef {{data: object, fetchedAt: string, originalAmountAtomic: string | null}} RiskWindowCacheEntry */

/**
 * Build a single-brief cache and AI SDK tool. fetchBrief returns the JSON envelope and optional public
 * payment metadata in the same shape as marketBrief.execute. Caller cancellation only stops the wait.
 * @param {{
 *   fetchBrief: () => ({data: object, payment?: object | null} | Promise<{data: object, payment?: object | null}>),
 *   now?: () => Date | string | number,
 *   store?: { get: () => unknown, set: (entry: RiskWindowCacheEntry) => void | Promise<void> },
 * }} options
 */
export function createRiskWindowTool({ fetchBrief, now = Date.now, store }) {
  if (typeof fetchBrief !== 'function') throw new TypeError('fetchBrief must be a function.');

  let entry = store ? undefined : null;
  let missReason = 'cache_miss';
  let storeRead;
  let inFlight;
  let lastTime = -Infinity;

  function readClock() {
    const time = clockTime(now());
    if (!Number.isFinite(time)) throw new TypeError('now() must return a valid Date, ISO date-time, or epoch milliseconds.');
    const rolledBack = time < lastTime;
    lastTime = Math.max(lastTime, time);
    return { time: lastTime, rolledBack };
  }

  function completionTime() {
    try {
      return readClock().time;
    } catch {
      // Preserve a successful fetch and its payment metadata if the clock fails after dispatch.
      return lastTime;
    }
  }

  async function loadEntry() {
    const saved = await store.get();
    const data = saved == null ? null : copyBrief(saved.data);
    if (!data) {
      if (saved != null) missReason = 'invalid_cache_entry';
      entry = null;
      return;
    }
    const time = clockTime(saved.fetchedAt);
    entry = {
      data,
      fetchedAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
      originalAmountAtomic: atomicAmount(saved.originalAmountAtomic),
    };
  }

  async function refresh() {
    if (readClock().rolledBack) {
      throw new BlockchainIqError('CLOCK_ROLLBACK', 'A fresh brief requires the clock to catch up to its last observed time.');
    }
    const fetched = await fetchBrief();
    const data = copyBrief(fetched?.data);
    const payment = fetched?.payment ?? null;
    if (!data) {
      throw new BlockchainIqError('INVALID_PAYLOAD', 'fetchBrief returned an invalid Blockchain IQ market brief.', { payment });
    }
    const saved = {
      data,
      fetchedAt: new Date(completionTime()).toISOString(),
      originalAmountAtomic: atomicAmount(payment?.amountAtomic),
    };
    entry = saved;
    let storeWriteFailed = false;
    if (store) {
      try {
        await store.set(structuredClone(saved));
      } catch {
        storeWriteFailed = true;
      }
    }
    return { saved, payment, storeWriteFailed };
  }

  return tool({
    description: `Call with {} for BTC, ETH, SOL and XRP movers, opposing 24h/30d trends, risk flags and the next high-importance event. Use digest.rankings for current leaders, ties and excluded symbols. Check digest.decision for coverage and freshness. The tool reuses the brief until its event or age cutoff. A new brief may cost $${RESOURCES.marketBrief.priceUsd} in Base USDC at the catalog price, subject to the host budget.`,
    inputSchema,
    async execute(input, { abortSignal } = {}) {
      inputSchema.parse(input);
      abortSignal?.throwIfAborted();
      let { time, rolledBack } = readClock();

      if (entry === undefined) {
        storeRead ??= Promise.resolve().then(loadEntry).finally(() => { storeRead = undefined; });
        await waitFor(storeRead, abortSignal);
        abortSignal?.throwIfAborted();
        ({ time, rolledBack } = readClock());
      }

      const shared = inFlight !== undefined;
      let reason = 'in_flight_fetch';
      if (!shared) {
        const digest = entry && digestAt(entry, time);
        if (digest?.refresh.decision === 'reuse') {
          return result(entry, digest, { status: 'reused', reason: rolledBack ? 'clock_rollback' : 'within_risk_window' });
        }
        reason = digest?.refresh.reason ?? missReason;
        // Publish the shared promise before dispatching I/O. The fetch owns its timeout.
        inFlight = Promise.resolve().then(refresh).finally(() => { inFlight = undefined; });
      }

      const { saved, payment, storeWriteFailed } = await waitFor(inFlight, abortSignal);
      abortSignal?.throwIfAborted();
      return result(saved, digestAt(saved, completionTime()), {
        status: shared ? 'shared' : 'fresh', reason, payment: shared ? null : payment, storeWriteFailed,
      });
    },
  });
}
