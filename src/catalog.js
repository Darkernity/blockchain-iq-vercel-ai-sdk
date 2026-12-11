import { getDefaultAsset } from '@x402/evm';

const API_ROOT = 'https://www.blockchainiq.co/api/x402/v1';

export const BASE_CHAIN_ID = 8453;
export const BASE_NETWORK = `eip155:${BASE_CHAIN_ID}`;
export const BASE_PAY_TO = '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e';
export const BASE_USDC = Object.freeze({ ...getDefaultAsset(BASE_NETWORK, 'USDC') });
export const DEFAULT_MAX_SPEND_USD = '0.25';

export function usdToAtomic(dollars) {
  const text = typeof dollars === 'number' || typeof dollars === 'string' ? String(dollars) : '';
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match || match[0] !== text) {
    throw new TypeError('maxSpendUsd must be a non-negative decimal with up to six fractional digits.');
  }
  const [, whole, fraction = ''] = match;
  return BigInt(whole + fraction.padEnd(BASE_USDC.decimals, '0'));
}

function resource(path, priceUsd) {
  return Object.freeze({ url: `${API_ROOT}/${path}`, priceUsd, catalogAtomic: usdToAtomic(priceUsd) });
}

export const RESOURCES = Object.freeze({
  marketBrief: resource('brief', '0.01'),
  economicCalendar: resource('calendar', '0.03'),
  macroIndicators: resource('macro', '0.05'),
  freeSample: resource('sample', '0'),
});
