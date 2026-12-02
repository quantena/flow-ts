import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { recoverTypedDataAddress, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  APIError,
  Client,
  NoSignerError,
  Side,
  TIF,
  cancelAllTypedData,
  cancelTypedData,
  marketId,
  orderTypedData,
  withdrawTypedData,
  type SignedOrder,
  type TypedData,
} from '../src/index.js'

const chainId = 84532
const market = marketId(1, 1_800_000_000)
const account = privateKeyToAccount(generatePrivateKey())
const errors: string[] = []
let infos = 0
let url = ''

async function signedBy(data: TypedData, signature: Hex, what: string) {
  const a = await recoverTypedDataAddress({ ...data, signature })
  if (a !== account.address) errors.push(`${what}: signed by ${a}`)
}

// answers as the trading service and the monitor do, checking that every
// command is signed by account
async function serve(req: IncomingMessage, res: ServerResponse) {
  let raw = ''
  for await (const c of req) raw += c
  const body = raw ? JSON.parse(raw) : undefined
  const reply = (v: unknown, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const path = req.url ?? ''
  if (path === '/info') {
    infos++
    return reply({ chainId, withdrawalFee: 10_000, assets: [{ code: 1, name: 'BTC', kind: 'price', windowSecs: 300 }] })
  }
  if (path === '/orders') {
    const o = body.order as SignedOrder
    await signedBy(orderTypedData(chainId, o), body.signature, 'order')
    if (o.market !== market || o.side !== Side.Sell || o.price !== 550 || o.qty !== 3 || o.tif !== TIF.IOC || o.maxCost !== 2_000_000 || !/^0x[0-9a-f]{32}$/.test(o.salt)) {
      errors.push(`order ${raw}`)
    }
    return reply({ hash: '0x01', filled: 3, rested: 0, canceled: 0, fee: 0, fills: [{ price: 600, qty: 3 }] })
  }
  if (path === '/orders/cancel-all') {
    await signedBy(cancelAllTypedData(chainId, body.cancelAll), body.signature, 'cancel-all')
    if (body.cancelAll.market !== market || !body.cancelAll.timestamp) errors.push(`cancel-all ${raw}`)
    return reply({ canceled: ['0x02'] })
  }
  const cancel = /^\/orders\/(0x[0-9a-f]+)\/cancel$/.exec(path)
  if (cancel) {
    await signedBy(cancelTypedData(chainId, cancel[1] as Hex), body.signature, 'cancel')
    return reply({})
  }
  if (path === '/withdrawals') {
    await signedBy(withdrawTypedData(chainId, body.withdraw), body.signature, 'withdraw')
    const w = body.withdraw
    if (w.amount !== 2_000_000 || w.fee !== 10_000 || w.nonce !== 4) errors.push(`withdraw ${raw}`)
    return reply({ id: 5, amount: 2_000_000, fee: 10_000, payout: 1_990_000 })
  }
  if (path === `/accounts/${account.address}`) {
    return reply({ address: account.address, withdrawalNonce: 4, positions: [], orders: [], withdrawals: [] })
  }
  if (path.startsWith(`/accounts/${account.address}/trades`)) {
    if (path !== `/accounts/${account.address}/trades?before=9.0&limit=2`) errors.push(`query ${path}`)
    return reply({ items: [{ market, qty: 1 }], next: '8.0' })
  }
  if (path === '/markets') {
    res.writeHead(502)
    return res.end('bad gateway\n')
  }
  reply({ error: 'no such thing' }, 404)
}

const server = createServer((req, res) => void serve(req, res))
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))

describe('client', () => {
  it('signs commands', async () => {
    const c = new Client({ trading: url, monitor: url, signer: account })
    const p = await c.place({ market, side: Side.Sell, price: 550, qty: 3, tif: TIF.IOC, maxCost: 2_000_000 })
    expect(p.filled).toBe(3)
    await c.cancel(`0x${'07'.padStart(64, '0')}`)
    expect(await c.cancelAll(market)).toEqual(['0x02'])
    expect((await c.withdraw(2_000_000)).payout).toBe(1_990_000)
    expect(infos).toBe(1)
    const pg = await c.trades(account.address, { before: '9.0', limit: 2 })
    expect(pg.next).toBe('8.0')
    expect(errors).toEqual([])
  })

  it('refreshes info on request', async () => {
    const c = new Client({ trading: url })
    const before = infos
    await c.info()
    await c.info()
    expect(infos).toBe(before + 1)
    await c.info({ refresh: true })
    expect(infos).toBe(before + 2)
  })

  it('refuses commands without a signer', async () => {
    const c = new Client({ trading: url, monitor: url })
    await expect(c.place({ market, side: Side.Buy, price: 1, qty: 1, tif: TIF.GTC })).rejects.toBeInstanceOf(NoSignerError)
  })

  it('reports refusals', async () => {
    const c = new Client({ monitor: url })
    await expect(c.book(market)).rejects.toMatchObject({ status: 404, message: 'no such thing' })
    const e = await c.markets().catch((e: unknown) => e)
    expect(e).toBeInstanceOf(APIError)
    expect(e).toMatchObject({ status: 502, message: 'bad gateway' }) // not JSON
    await expect(new Client({}).markets()).rejects.toThrow('base url not set')
  })
})
