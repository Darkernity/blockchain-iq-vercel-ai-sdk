import { z } from 'zod';
import { RESOURCES } from './catalog.js';

const text = z.string().min(1);
const numberOrNull = z.number().nullable();
const day = z.iso.date();
const timestamp = z.iso.datetime({ offset: true });
const event = z.object({
  date: day,
  time: z.string().length(5).regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable(),
  title: text,
  importance: z.int().min(1).max(3),
  category: text.optional(),
});
const coin = z.object({
  symbol: text,
  price: numberOrNull,
  change24h: numberOrNull,
  change7d: numberOrNull,
  change30d: numberOrNull,
  marketCapRank: numberOrNull,
});
const metric = z.object({ value: numberOrNull, unit: text, basis: text });

function envelope(data) {
  return z.object({ source: text.optional(), data });
}

// Validate the documented contract and return the original envelope to callers.
export const responseSchemas = {
  [RESOURCES.marketBrief.url]: envelope(z.object({
    asOf: timestamp.optional(), coins: z.array(coin), events: z.array(event), flags: z.array(text).optional(),
  })),
  [RESOURCES.economicCalendar.url]: envelope(z.array(event)),
  [RESOURCES.macroIndicators.url]: envelope(z.array(z.object({
    seriesId: text, label: text, value: numberOrNull, asOf: day.nullable(),
  }))),
  [RESOURCES.freeSample.url]: envelope(z.object({
    chain: text, asOf: day, transactions: metric, activeAddresses: metric, fees: metric,
  })),
};
