import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { Client, deposit, type DepositOptions, type DepositStep } from '../src/index.js'

const token = '0x00000000000000000000000000000000000000a1'
const vault = '0x00000000000000000000000000000000000000b2'
const owner = '0x00000000000000000000000000000000000000c3'

function setup(allowance: bigint, reportStatus = 200, receipt: () => Promise<{ status: string }> = async () => ({ status: 'success' })) {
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
  const chain = { readContract: async () => allowance, waitForTransactionReceipt: receipt }
  const steps: DepositStep[] = []
  // the fakes have what deposit uses
  const run = (opts: DepositOptions = {}) => deposit(c, wallet as never, chain as never, 2_000_000, { onStep: (s) => steps.push(s), ...opts })
  return { calls, steps, run }
}

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`

describe('deposit', () => {
  it('approves the vault first if need be', async () => {
    const { calls, steps, run } = setup(0n)
    const d = await run()
    expect(d.reportError).toBeUndefined()
    expect(calls).toEqual([`approve ${token} ${vault},2000000`, `deposit ${vault} 2000000`, `report {"tx":"${d.tx}"}`])
    expect(steps).toEqual([
      { step: 'approve' },
      { step: 'approving', tx: hash(1) },
      { step: 'deposit' },
      { step: 'depositing', tx: hash(2) },
      { step: 'mined', tx: hash(2) },
    ])
  })

  it('keeps the deposit if the report fails', async () => {
    const { calls, steps, run } = setup(5_000_000n, 503)
    const d = await run()
    expect(calls[0]).toBe(`deposit ${vault} 2000000`)
    expect(d.reportError).toMatchObject({ status: 503 })
    expect(steps.map((s) => s.step)).toEqual(['deposit', 'depositing', 'mined'])
  })

  it('stops waiting when aborted, the deposit sent', async () => {
    const ac = new AbortController()
    const { calls, steps, run } = setup(5_000_000n, 200, () => new Promise(() => {})) // never mined
    const p = run({ signal: ac.signal })
    await new Promise((r) => setTimeout(r, 10))
    expect(steps.at(-1)).toEqual({ step: 'depositing', tx: hash(1) })
    ac.abort(new Error('closed'))
    await expect(p).rejects.toThrow('closed')
    expect(calls).toEqual([`deposit ${vault} 2000000`]) // sent, not reported
  })

  it('fails on a reverted transaction', async () => {
    const { run } = setup(5_000_000n, 200, async () => ({ status: 'reverted' }))
    await expect(run()).rejects.toThrow('transaction reverted')
  })
})
