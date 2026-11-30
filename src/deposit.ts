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

/** A step of a deposit, as it happens. */
export type DepositStep =
  /** the wallet is asked to approve the vault; only if the allowance is short */
  | { step: 'approve' }
  /** the approval is sent, waiting to be mined */
  | { step: 'approving'; tx: Hex }
  /** the wallet is asked to deposit */
  | { step: 'deposit' }
  /** the deposit is sent, waiting to be mined */
  | { step: 'depositing'; tx: Hex }
  /** the deposit is mined; the trading service is told next */
  | { step: 'mined'; tx: Hex }

export interface DepositOptions {
  /** called at each step */
  onStep?: (s: DepositStep) => void
  /**
   * stops waiting: deposit rejects with the abort reason. A transaction
   * already sent stays sent; a deposit is credited all the same.
   */
  signal?: AbortSignal
}

/**
 * Deposits amount from the wallet's account into the vault, approving the
 * vault to take it first if need be, and tells the trading service. It
 * resolves once the deposit is mined; it is credited once it has the
 * confirmations the service waits for, which the account shows.
 */
export async function deposit(
  c: Client,
  wallet: WalletClient<Transport, Chain | undefined, Account>,
  chain: PublicClient,
  amount: Micros,
  opts: DepositOptions = {},
): Promise<Deposited> {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError('amount must be positive')
  const { onStep, signal } = opts
  const step = (s: DepositStep) => {
    signal?.throwIfAborted()
    onStep?.(s)
  }
  signal?.throwIfAborted()
  const info = await abortable(c.info(signal ? { signal } : {}), signal)
  const owner: Address = wallet.account.address
  const amt = BigInt(amount)
  const allowed = await abortable(
    chain.readContract({ address: info.token, abi: erc20Abi, functionName: 'allowance', args: [owner, info.vault] }),
    signal,
  )
  if (allowed < amt) {
    step({ step: 'approve' })
    const approval = await abortable(
      wallet.writeContract({
        address: info.token,
        abi: erc20Abi,
        functionName: 'approve',
        args: [info.vault, amt],
        account: wallet.account,
        chain: wallet.chain,
      }),
      signal,
    )
    step({ step: 'approving', tx: approval })
    await mined(chain, approval, signal)
  }
  step({ step: 'deposit' })
  const tx = await abortable(
    wallet.writeContract({
      address: info.vault,
      abi: vaultAbi,
      functionName: 'deposit',
      args: [amt],
      account: wallet.account,
      chain: wallet.chain,
    }),
    signal,
  )
  step({ step: 'depositing', tx })
  await mined(chain, tx, signal)
  step({ step: 'mined', tx })
  try {
    await c.reportDeposit(tx, signal)
    return { tx }
  } catch (e) {
    signal?.throwIfAborted()
    return { tx, reportError: e as Error }
  }
}

async function mined(chain: PublicClient, tx: Hex, signal: AbortSignal | undefined): Promise<void> {
  const r = await abortable(chain.waitForTransactionReceipt({ hash: tx }), signal)
  if (r.status !== 'success') throw new Error(`transaction reverted: ${tx}`)
}

/** p, or a rejection with signal's reason once it aborts; p itself goes on. */
function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}
