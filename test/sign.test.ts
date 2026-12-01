import { readFileSync } from 'node:fs'
import { createWalletClient, custom, hashTypedData } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { EIP1193Provider, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  cancelAllTypedData,
  cancelTypedData,
  eip1193Signer,
  hash,
  orderTypedData,
  withdrawTypedData,
  type CancelAll,
  type SignedOrder,
  type Signer,
  type TypedData,
  type Withdraw,
  typedDataJson,
  UnsupportedSignatureError,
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
  // the JSON-RPC payload a wallet signs
  const json = typedDataJson(data)
  expect(json).not.toMatch(/\d+n\b/)
  expect(hashTypedData(JSON.parse(json))).toBe(v.hash)
  expect(await rpcSigner.signTypedData(data)).toBe(v.signature)
}

// a wallet over JSON-RPC that signs the payload with key
function wallet(key: Hex, calls: unknown[][] = []): EIP1193Provider {
  const signer = privateKeyToAccount(key)
  return {
    request: async ({ method, params }: { method: string; params: unknown[] }) => {
      calls.push([method, ...params])
      return signer.signTypedData(JSON.parse(params[1] as string))
    },
  } as unknown as EIP1193Provider
}
const rpcSigner = eip1193Signer(wallet(vectors.key), account.address)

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

describe('eip-1193 signer', () => {
  const v = vectors.orders[1]!
  const data = orderTypedData(vectors.chainId, { ...v.message, maxCost: v.message.maxCost ?? 0 })

  it('requests eth_signTypedData_v4 for its address', async () => {
    const calls: unknown[][] = []
    const s = eip1193Signer(wallet(vectors.key, calls), account.address)
    expect(await s.signTypedData(data)).toBe(v.signature)
    expect(calls).toEqual([['eth_signTypedData_v4', account.address, typedDataJson(data)]])
    const payload = JSON.parse(typedDataJson(data))
    expect(payload.types.EIP712Domain).toEqual([
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
    ])
    expect(payload.message.salt).toBe(BigInt(v.message.salt).toString())
  })

  it('rejects a signature that does not recover to its address', async () => {
    const s = eip1193Signer(wallet(generatePrivateKey()), account.address)
    await expect(s.signTypedData(data)).rejects.toBeInstanceOf(UnsupportedSignatureError)
    const unchecked = eip1193Signer(wallet(generatePrivateKey()), account.address, { verify: false })
    expect(await unchecked.signTypedData(data)).not.toBe(v.signature)
  })

  it('checks only its first signature', async () => {
    let n = 0
    const right = wallet(vectors.key)
    const wrong = wallet(generatePrivateKey())
    const p = { request: (a: never) => (n++ === 0 ? right : wrong).request(a) } as EIP1193Provider
    const s = eip1193Signer(p, account.address)
    expect(await s.signTypedData(data)).toBe(v.signature)
    expect(await s.signTypedData(data)).not.toBe(v.signature)
  })
})

describe('typed data', () => {
  it('rejects values that are not uint64', () => {
    const o = { ...vectors.orders[0]!.message, maxCost: -1 }
    expect(() => orderTypedData(1, o)).toThrow(RangeError)
    expect(() => orderTypedData(1, { ...o, maxCost: 0, qty: 1.5 })).toThrow(RangeError)
  })
})
