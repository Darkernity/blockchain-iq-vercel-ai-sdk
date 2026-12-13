import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MockLanguageModelV4 } from 'ai/test';
import { RESOURCES } from '../src/catalog.js';
import { blockchainIqTools, composeRiskWindowBrief } from '../src/index.js';
import { askRiskWindow } from './ask-risk-window.js';

const briefFixture = JSON.parse(readFileSync(new URL('../test/fixtures/brief.json', import.meta.url), 'utf8'));
const usage = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};
const pct = value => `${value > 0 ? '+' : ''}${value}%`;
const nextEvent = digest => {
  const event = digest.events.next48h[0] ?? digest.events.laterThisWeek[0];
  return event ? `${event.title} (${event.at}${event.time === null ? ' ET, time unspecified' : ''}).` : 'No high-importance event in the window.';
};

const turns = [
  {
    time: '12:00', question: 'Which coins moved the most in 24 hours?', status: 'fresh', fetches: 1,
    answer: digest => digest.whatToWatch[0],
  },
  {
    time: '12:05', question: 'Which moves run against the 30-day trend?', status: 'reused', fetches: 1,
    answer: digest => digest.divergences.map(row =>
      `${row.symbol} ${pct(row.change24hPct)} over 24h vs ${pct(row.change30dPct)} over 30d`).join('. ') + '.',
  },
  {
    time: '12:20', question: 'What is the next high-importance event?', status: 'reused', fetches: 1,
    answer: nextEvent,
  },
  {
    time: '12:31', question: 'Can we rank all four now? What comes next?', status: 'fresh', fetches: 2,
    answer: digest => `${digest.whatToWatch[0]} Next event: ${nextEvent(digest)}`,
  },
];

let now;
let fetches = 0;
const { riskWindow } = blockchainIqTools({
  maxSpendUsd: 0,
  riskWindow: { now: () => now },
  async fetchImpl(url, init) {
    assert.equal(url, RESOURCES.marketBrief.url);
    assert.equal(new Headers(init.headers).has('PAYMENT-SIGNATURE'), false);
    const brief = structuredClone(briefFixture);
    // The simulated post-event snapshot now includes XRP. No claim of causation.
    if (++fetches === 2) {
      brief.data.asOf = now;
      Object.assign(brief.data.coins.find(coin => coin.symbol === 'xrp'), {
        price: 2, change24h: 7.25, change7d: 2, change30d: 4, marketCapRank: 4,
      });
    }
    return Response.json(brief);
  },
});

function fixtureModel(turn) {
  const toolCallId = `fixture-${turn.time}`;
  return new MockLanguageModelV4({
    doGenerate({ prompt, tools, toolChoice }) {
      const last = prompt.at(-1);
      if (last.role === 'user') {
        assert.deepEqual(tools.map(tool => tool.name), ['riskWindow']);
        assert.equal(tools[0].inputSchema.additionalProperties, false);
        return {
          content: [{ type: 'tool-call', toolCallId, toolName: 'riskWindow', input: '{}' }],
          finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [],
        };
      }
      assert.equal(toolChoice.type, 'none');
      assert.equal(last.role, 'tool');
      const part = last.content.find(part => part.type === 'tool-result' && part.toolCallId === toolCallId);
      assert.equal(part?.output.type, 'json');
      return {
        content: [{ type: 'text', text: turn.answer(part.output.value.digest) }],
        finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [],
      };
    },
  });
}

const messages = [];
let reuses = 0;
console.log('OFFLINE FIXTURE | scripted model | unsigned /brief | cap $0.00');
for (const turn of turns) {
  now = `2026-12-11T${turn.time}:00.000Z`;
  messages.push({ role: 'user', content: turn.question });
  const model = fixtureModel(turn);
  const { answer, output, responseMessages } = await askRiskWindow({ model, riskWindow, messages });
  assert.equal(model.doGenerateCalls.length, 2);
  assert.ok(answer);
  messages.push(...responseMessages);

  const { cache, digest, payment, spend } = output;
  assert.equal(payment, null);
  assert.equal(cache.status, turn.status);
  assert.equal(fetches, turn.fetches);
  if (cache.status === 'reused') reuses++;
  console.log(`\n${turn.time} UTC  ${turn.question}`);
  console.log(`  Scripted answer  ${answer}`);
  console.log(`  ${cache.status} (${cache.reason}) | fixture fetches ${fetches} | ${spend.status}`);
  console.log(`  Source asOf ${digest.provenance.sourceAsOf} | refreshAt ${cache.refreshAt}`);
  const { status, coverage, freshness, reasons } = digest.decision;
  console.log(`  Decision ${status} | ${coverage.presentCoins}/${coverage.expectedCoins} coins | ` +
    `${coverage.completeRows} complete rows | ${coverage.missingFields} missing fields | ` +
    `age ${freshness.snapshotAgeMinutes}m | refresh in ${freshness.minutesUntilRefresh}m | ` +
    reasons.map(reason => reason.code).join(', '));
  const ranking = digest.rankings['24h'];
  assert.equal(ranking.action, fetches === 1 ? 'compare_subset' : 'compare_all');
  assert.deepEqual(ranking.leaders.map(row => row.symbol), fetches === 1 ? ['BTC', 'ETH'] : ['XRP']);
  if (turn.time === '12:20') {
    const boundary = composeRiskWindowBrief({
      brief: output.data, asOf: cache.refreshAt, fetchedAt: digest.provenance.fetchedAt,
    });
    assert.equal(boundary.rankings['24h'].action, 'refresh');
    assert.deepEqual(boundary.rankings['24h'].leaders, []);
    console.log(`\n${cache.refreshAt.slice(11, 16)} UTC  Same brief at cutoff | no request | ${boundary.whatToWatch[0]}`);
  }
}
console.log(`\n${turns.length} questions | ${fetches} fixture fetches | ${reuses} cache reuses | actual spend $0.00`);
