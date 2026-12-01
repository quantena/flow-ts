// EIP-712 typed data of the trader's commands to flow (orders, cancels,
// cancels of all orders, withdrawals) for wallets to sign with
// eth_signTypedData_v4, under the domain
//
//   EIP712Domain(string name,string version,uint256 chainId)
//
// with name "flow" and version "1". The EIP-712 digest of an order is its
// hash, which identifies it.

import {
  hashTypedData,
  isAddressEqual,
  recoverTypedDataAddress,
  type Account,
  type EIP1193Provider,
  type Address,
  type Chain,
  type Hex,
  type Transport,
  type TypedDataDomain,
  type WalletClient,
} from 'viem'
import type { MarketId, Micros, Qty, Side, Tick, TIF } from './units.js'

export const NAME = 'flow'
export const VERSION = '1'

export const types = {
  Order: [
    { name: 'trader', type: 'address' },
    { name: 'market', type: 'uint64' },
    { name: 'side', type: 'uint8' },
    { name: 'price', type: 'uint16' },
    { name: 'qty', type: 'uint64' },
    { name: 'tif', type: 'uint8' },
    { name: 'postOnly', type: 'bool' },
    { name: 'maxCost', type: 'uint64' },
    { name: 'salt', type: 'uint256' },
  ],
  Cancel: [{ name: 'order', type: 'bytes32' }],
  CancelAll: [
    { name: 'trader', type: 'address' },
    { name: 'market', type: 'uint64' },
    { name: 'timestamp', type: 'uint64' },
  ],
  Withdraw: [
    { name: 'trader', type: 'address' },
    { name: 'amount', type: 'uint64' },
    { name: 'fee', type: 'uint64' },
    { name: 'nonce', type: 'uint64' },
  ],
} as const

/**
 * An order as the trader signs it; its JSON form is the request body.
 * maxCost, in µUSD, caps what the order spends: per contract its price (a
 * sell's 1 − price) plus the taker fee; 0 for no cap, and not with FOK.
 * salt, a 0x-hex integer below 2^256, makes otherwise equal orders distinct.
 */
export interface SignedOrder {
  trader: Address
  market: MarketId
  side: Side
  price: Tick
  qty: Qty
  tif: TIF
  postOnly: boolean
  maxCost: Micros
  salt: Hex
}

/**
 * Cancels all of a trader's resting orders in market, or in every market
 * if 0. timestamp, in Unix milliseconds, makes the signature good once:
 * each must be later than the trader's last.
 */
export interface CancelAll {
  trader: Address
  market: MarketId
  timestamp: number
}

/**
 * A withdrawal: amount is debited; fee, which the trader agrees to, is kept
 * from it and the rest paid to the trader's address. nonce is the number
 * of withdrawals the trader requested before (Account.withdrawalNonce).
 */
export interface Withdraw {
  trader: Address
  amount: Micros
  fee: Micros
  nonce: number
}

/** Typed data for viem's signTypedData and hashTypedData. */
export type TypedData =
  | { domain: TypedDataDomain; types: typeof types; primaryType: 'Order'; message: OrderMessage }
  | { domain: TypedDataDomain; types: typeof types; primaryType: 'Cancel'; message: { order: Hex } }
  | { domain: TypedDataDomain; types: typeof types; primaryType: 'CancelAll'; message: CancelAllMessage }
  | { domain: TypedDataDomain; types: typeof types; primaryType: 'Withdraw'; message: WithdrawMessage }

type OrderMessage = {
  trader: Address
  market: bigint
  side: number
  price: number
  qty: bigint
  tif: number
  postOnly: boolean
  maxCost: bigint
  salt: bigint
}
type CancelAllMessage = { trader: Address; market: bigint; timestamp: bigint }
type WithdrawMessage = { trader: Address; amount: bigint; fee: bigint; nonce: bigint }

/** Signs typed data as a wallet does: a viem LocalAccount, or see walletSigner. */
export interface Signer {
  address: Address
  signTypedData(data: TypedData): Promise<Hex>
}

/** A signer of a wallet client with an account, such as wagmi's. */
export function walletSigner(wc: WalletClient<Transport, Chain | undefined, Account>): Signer {
  return {
    address: wc.account.address,
    signTypedData: (data) => wc.signTypedData({ ...data, account: wc.account }),
  }
}

/**
 * Thrown by an eip1193Signer whose wallet returned a signature that does
 * not recover to its address, as a smart account's (ERC-1271, ERC-6492)
 * does: flow accepts only the ECDSA signature of the trader's key.
 */
export class UnsupportedSignatureError extends Error {
  constructor(
    readonly address: Address,
    readonly recovered: Address,
  ) {
    super(`signature of ${address} recovers to ${recovered}: not an ECDSA signature of its key`)
    this.name = 'UnsupportedSignatureError'
  }
}

/**
 * A signer of a wallet that signs over JSON-RPC (an EIP-1193 provider:
 * Privy's embedded wallet, WalletConnect, an injected wallet), with
 * eth_signTypedData_v4 for address. Unless verify is false, its first
 * signature is checked to recover to address, else UnsupportedSignatureError
 * is thrown; later signatures are trusted.
 */
export function eip1193Signer(
  provider: EIP1193Provider,
  address: Address,
  opts: { verify?: boolean } = {},
): Signer {
  let verified = opts.verify === false
  return {
    address,
    async signTypedData(data) {
      const signature = (await provider.request({
        method: 'eth_signTypedData_v4',
        params: [address, typedDataJson(data)],
      })) as Hex
      if (!verified) {
        const recovered = await recoverTypedDataAddress({ ...data, signature })
        if (!isAddressEqual(recovered, address)) throw new UnsupportedSignatureError(address, recovered)
        verified = true
      }
      return signature
    },
  }
}

/**
 * The eth_signTypedData_v4 payload of data: JSON with the EIP712Domain type
 * added and integers as decimal strings, as JSON has no bigint.
 */
export function typedDataJson(data: TypedData): string {
  const fields = domainFields.filter((f) => data.domain[f.name] !== undefined)
  return JSON.stringify(
    {
      types: { EIP712Domain: fields, ...data.types },
      primaryType: data.primaryType,
      domain: data.domain,
      message: data.message,
    },
    (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
  )
}

const domainFields = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
  { name: 'salt', type: 'bytes32' },
] as const

/** The signing domain of chain chainId. */
export function domain(chainId: number): TypedDataDomain {
  return { name: NAME, version: VERSION, chainId: BigInt(chainId) }
}

export function orderTypedData(chainId: number, o: SignedOrder): TypedData {
  return {
    domain: domain(chainId),
    types,
    primaryType: 'Order',
    message: {
      trader: o.trader,
      market: uint(o.market, 64),
      side: o.side,
      price: o.price,
      qty: uint(o.qty, 64),
      tif: o.tif,
      postOnly: o.postOnly,
      maxCost: uint(o.maxCost, 64),
      salt: BigInt(o.salt),
    },
  }
}

export function cancelTypedData(chainId: number, order: Hex): TypedData {
  return { domain: domain(chainId), types, primaryType: 'Cancel', message: { order } }
}

export function cancelAllTypedData(chainId: number, c: CancelAll): TypedData {
  return {
    domain: domain(chainId),
    types,
    primaryType: 'CancelAll',
    message: { trader: c.trader, market: uint(c.market, 64), timestamp: uint(c.timestamp, 64) },
  }
}

export function withdrawTypedData(chainId: number, w: Withdraw): TypedData {
  return {
    domain: domain(chainId),
    types,
    primaryType: 'Withdraw',
    message: { trader: w.trader, amount: uint(w.amount, 64), fee: uint(w.fee, 64), nonce: uint(w.nonce, 64) },
  }
}

/** The EIP-712 digest of typed data: for an order, its hash. */
export function hash(data: TypedData): Hex {
  return hashTypedData(data)
}

/** A random salt of 128 bits. */
export function randomSalt(): Hex {
  const b = crypto.getRandomValues(new Uint8Array(16))
  return `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`
}

function uint(x: number, bits: number): bigint {
  if (!Number.isSafeInteger(x) || x < 0 || BigInt(x) >= 1n << BigInt(bits)) {
    throw new RangeError(`${x}: not a uint${bits}`)
  }
  return BigInt(x)
}
