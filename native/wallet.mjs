import { x402Client } from '@x402/core/client'
import { x402HTTPClient } from '@x402/core/http'
import { ExactEvmScheme } from '@x402/evm/exact/client'
import { privateKeyToAccount } from 'viem/accounts'
import { rail, check, Stop } from '../src/policy.mjs'
import { sdkWallet } from '../src/protocol.mjs'

export async function wallet() {
  const value = process.env.BIQ_PRIVATE_KEY
  check(typeof value === 'string' && /^0x[\da-fA-F]{64}$/.test(value), 'BIQ_PRIVATE_KEY_REQUIRED')
  try {
    const account = privateKeyToAccount(value)
    const client = new x402Client().register(rail.network, new ExactEvmScheme(account))
    return sdkWallet(new x402HTTPClient(client), account.address)
  } catch { throw new Stop('WALLET_UNAVAILABLE') }
}
