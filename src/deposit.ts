// Deposits go on chain: the vault's token, whose units are µUSD, is
// approved for and deposited into the vault from the trader's wallet.

import { erc20Abi, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem'
import type { Client } from './client.js'
import type { Micros } from './units.js'

export const vaultAbi = [
  {
    type: 'function',
    name: 'deposit',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'amount', type: 'uint256' }],
    outputs: [],
  },
] as const

/** The outcome of a deposit: its transaction, mined, and whether the trading service could be told. */
export interface Deposited {
  tx: Hex
  /** set if telling the trading service failed: the deposit is made, and the service finds it on its own */
  reportError?: Error
}

/**
 * Deposits amount from the wallet's account into the vault, approving the
 * vault to take it first if need be, and tells the trading service. It
 * resolves once the deposit is mined; it is credited once it has the
 * confirmations the service waits for.
 */
export async function deposit(
  c: Client,
  wallet: WalletClient<Transport, Chain | undefined, Account>,
  chain: PublicClient,
  amount: Micros,
): Promise<Deposited> {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError('amount must be positive')
  const info = await c.info()
  const owner: Address = wallet.account.address
  const amt = BigInt(amount)
  const allowed = await chain.readContract({
    address: info.token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [owner, info.vault],
  })
  if (allowed < amt) {
    await mined(
      chain,
      await wallet.writeContract({
        address: info.token,
        abi: erc20Abi,
        functionName: 'approve',
        args: [info.vault, amt],
        account: wallet.account,
        chain: wallet.chain,
      }),
    )
  }
  const tx = await wallet.writeContract({
    address: info.vault,
    abi: vaultAbi,
    functionName: 'deposit',
    args: [amt],
    account: wallet.account,
    chain: wallet.chain,
  })
  await mined(chain, tx)
  try {
    await c.reportDeposit(tx)
    return { tx }
  } catch (e) {
    return { tx, reportError: e as Error }
  }
}

async function mined(chain: PublicClient, tx: Hex): Promise<void> {
  const r = await chain.waitForTransactionReceipt({ hash: tx })
  if (r.status !== 'success') throw new Error(`transaction reverted: ${tx}`)
}
