import { readFileSync } from 'node:fs'
import { createWalletClient, custom } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  cancelAllTypedData,
  cancelTypedData,
  hash,
  orderTypedData,
  withdrawTypedData,
  type CancelAll,
  type SignedOrder,
  type Signer,
  type TypedData,
  type Withdraw,
  walletSigner,
} from '../src/index.js'

// copied from flow-go's sign/testdata/vectors.json
interface V<T> {
  message: T
  hash: Hex
  signature: Hex
}
const vectors = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url), 'utf8')) as {
  chainId: number
  key: Hex
  address: Hex
  orders: V<Omit<SignedOrder, 'maxCost'> & { maxCost?: number }>[]
  cancels: V<Hex>[]
  cancelAlls: V<CancelAll>[]
  withdraws: V<Withdraw>[]
}

const account = privateKeyToAccount(vectors.key)
const signer: Signer = account // a viem local account is a signer

async function check(data: TypedData, v: V<unknown>) {
  expect(hash(data)).toBe(v.hash)
  expect(await signer.signTypedData(data)).toBe(v.signature)
}

describe('vectors', () => {
  it('has the key of its address', () => {
    expect(account.address.toLowerCase()).toBe(vectors.address)
  })
  it('signs orders', async () => {
    expect(vectors.orders.length).toBeGreaterThan(0)
    for (const v of vectors.orders) {
      await check(orderTypedData(vectors.chainId, { ...v.message, maxCost: v.message.maxCost ?? 0 }), v)
    }
  })
  it('signs cancels', async () => {
    for (const v of vectors.cancels) await check(cancelTypedData(vectors.chainId, v.message), v)
  })
  it('signs cancels of all', async () => {
    for (const v of vectors.cancelAlls) await check(cancelAllTypedData(vectors.chainId, v.message), v)
  })
  it('signs withdrawals', async () => {
    for (const v of vectors.withdraws) await check(withdrawTypedData(vectors.chainId, v.message), v)
  })
})

describe('wallet signer', () => {
  it('signs as the account does', async () => {
    // a local account signs in the client, without a request
    const wc = createWalletClient({ account, transport: custom({ request: async () => null }) })
    const v = vectors.orders[1]!
    const data = orderTypedData(vectors.chainId, { ...v.message, maxCost: v.message.maxCost ?? 0 })
    const s = walletSigner(wc)
    expect(s.address).toBe(account.address)
    expect(await s.signTypedData(data)).toBe(v.signature)
  })
})

describe('typed data', () => {
  it('rejects values that are not uint64', () => {
    const o = { ...vectors.orders[0]!.message, maxCost: -1 }
    expect(() => orderTypedData(1, o)).toThrow(RangeError)
    expect(() => orderTypedData(1, { ...o, maxCost: 0, qty: 1.5 })).toThrow(RangeError)
  })
})
