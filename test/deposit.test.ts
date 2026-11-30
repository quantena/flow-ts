import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { Client, deposit } from '../src/index.js'

const token = '0x00000000000000000000000000000000000000a1'
const vault = '0x00000000000000000000000000000000000000b2'
const owner = '0x00000000000000000000000000000000000000c3'

function setup(allowance: bigint, reportStatus = 200) {
  const calls: string[] = []
  const fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/info')) return Response.json({ chainId: 1, token, vault })
    calls.push(`report ${init?.body}`)
    return reportStatus === 200 ? new Response('') : Response.json({ error: 'down' }, { status: reportStatus })
  }) as typeof globalThis.fetch
  const c = new Client({ trading: 'http://trading', fetch })
  let n = 0
  const wallet = {
    account: { address: owner },
    chain: undefined,
    writeContract: async (a: { address: string; functionName: string; args: unknown[] }) => {
      calls.push(`${a.functionName} ${a.address} ${a.args.join(',')}`)
      return `0x${(++n).toString(16).padStart(64, '0')}` as Hex
    },
  }
  const chain = {
    readContract: async () => allowance,
    waitForTransactionReceipt: async () => ({ status: 'success' }),
  }
  // the fakes have what deposit uses
  const run = () => deposit(c, wallet as never, chain as never, 2_000_000)
  return { calls, run }
}

describe('deposit', () => {
  it('approves the vault first if need be', async () => {
    const { calls, run } = setup(0n)
    const d = await run()
    expect(d.reportError).toBeUndefined()
    expect(calls).toEqual([
      `approve ${token} ${vault},2000000`,
      `deposit ${vault} 2000000`,
      `report {"tx":"${d.tx}"}`,
    ])
  })

  it('keeps the deposit if the report fails', async () => {
    const { calls, run } = setup(5_000_000n, 503)
    const d = await run()
    expect(calls[0]).toBe(`deposit ${vault} 2000000`)
    expect(d.reportError).toMatchObject({ status: 503 })
  })
})
