import { tool } from 'ai';
import { z } from 'zod';
import { RESOURCES } from './catalog.js';
import { createBlockchainIqClient } from './client.js';
import { createRiskWindowTool } from './risk-window-tool.js';

export { BlockchainIqError, guardPayment } from './payment.js';
export { composeRiskWindowBrief } from './risk-window.js';
export { createRiskWindowTool };

const inputSchema = z.strictObject({});

/**
 * Build a Vercel AI SDK tool set sharing one in-memory Base USDC budget.
 * @param {{
 *   privateKey?: `0x${string}`,
 *   account?: import('@x402/evm').ClientEvmSigner,
 *   maxSpendUsd?: number | string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   riskWindow?: Pick<Parameters<typeof createRiskWindowTool>[0], 'now' | 'store'>,
 * }} [options]
 */
export function blockchainIqTools({ riskWindow, ...options } = {}) {
  const getResource = createBlockchainIqClient(options);
  function endpoint(resource, description) {
    return tool({
      description,
      inputSchema,
      execute: (input, options) => {
        inputSchema.parse(input);
        return getResource(resource, options?.abortSignal);
      },
    });
  }

  return {
    marketBrief: endpoint(RESOURCES.marketBrief,
      `Fetch a new, uncached Blockchain IQ brief for BTC, ETH, SOL and XRP with price moves, events and risk flags. Use riskWindow for follow-up questions when available. Catalog reference $${RESOURCES.marketBrief.priceUsd} in Base USDC. The live quote must fit the host budget.`),
    economicCalendar: endpoint(RESOURCES.economicCalendar,
      `Get the Blockchain IQ calendar of economic releases and crypto events for the next 90 days. Catalog reference $${RESOURCES.economicCalendar.priceUsd} in Base USDC. The live quote must fit the host budget.`),
    macroIndicators: endpoint(RESOURCES.macroIndicators,
      `Get US macroeconomic indicators from Blockchain IQ. Catalog reference $${RESOURCES.macroIndicators.priceUsd} in Base USDC. The live quote must fit the host budget.`),
    freeSample: endpoint(RESOURCES.freeSample,
      'Get a free Bitcoin network sample with transaction counts, active addresses and fees. No wallet is required.'),
    riskWindow: createRiskWindowTool({
      ...riskWindow,
      fetchBrief: () => getResource(RESOURCES.marketBrief),
    }),
  };
}
