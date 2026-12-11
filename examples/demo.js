import { BlockchainIqError, blockchainIqTools, composeRiskWindowBrief } from '../src/index.js';
import { RESOURCES } from '../src/catalog.js';

function paidTools() {
  try {
    process.loadEnvFile('.env');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const privateKey = process.env.BIQ_PRIVATE_KEY;
  if (!privateKey) {
    throw new BlockchainIqError('CONFIG_REQUIRED', 'Set BIQ_PRIVATE_KEY locally for a wallet funded with USDC on Base mainnet.');
  }
  const maxSpendUsd = process.env.BIQ_MAX_SPEND_USD || RESOURCES.marketBrief.priceUsd;
  try {
    return blockchainIqTools({ privateKey, maxSpendUsd });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new BlockchainIqError('INVALID_CONFIG', `Check BIQ_PRIVATE_KEY and BIQ_MAX_SPEND_USD. ${error.message}`);
  }
}

try {
  const mode = process.argv[2];
  if (mode === 'free') {
    const { data } = await blockchainIqTools().freeSample.execute({});
    console.log(JSON.stringify({ ...data, fetchedAt: new Date().toISOString() }, null, 2));
  } else if (mode === 'paid') {
    const { data, payment } = await paidTools().marketBrief.execute({});
    const fetchedAt = new Date();
    const digest = composeRiskWindowBrief({ brief: data, asOf: fetchedAt, fetchedAt });
    console.log(JSON.stringify({ data, digest, payment }, null, 2));

    if (!payment) {
      throw new BlockchainIqError('UNPAID_RESPONSE', 'The API supplied a brief without requesting payment. A paid call is still needed for submission.');
    }
    if (!payment.receipt) {
      const warning = payment.warning ?? {
        code: 'MISSING_RECEIPT', message: 'Check the Base USDC transfer before attempting another purchase.',
      };
      console.error(`[${warning.code}] ${warning.message}`);
      process.exitCode = 2;
    }
  } else {
    throw new Error('Run npm run demo:free or npm run demo:paid.');
  }
} catch (error) {
  const code = error.code ? ` [${error.code}]` : '';
  const transport = error.cause?.cause?.code ? ` (${error.cause.cause.code})` : '';
  console.error(`${error.message}${code}${transport}`);
  if (error.payment) console.error(JSON.stringify({ payment: error.payment }, null, 2));
  process.exitCode = 1;
}
