# flow-ts

TypeScript SDK for flow: the API's types, EIP-712 signing of the trader's
commands, a client of the trading service and the monitor, and the
monitor's streams. It mirrors [flow-go](https://github.com/quantena/flow-go).

```sh
npm install @quantena/flow viem
```

## Units

Prices are ticks of 0.001 USD, 1 to 999, the YES price. Quantities are
whole contracts; a winning contract pays 1 USD. Cash is in µUSD. A buy is
long YES, a sell short YES (long NO). A market's id is its asset's code
times 2^32 plus its window's offset (`marketId`): the start in Unix seconds
for a price asset, the game second for a score asset. `Info.assets` lists
each asset's code, name, kind (`price` or `score`) and window length; a
market carries its window as `price` (start, end, threshold, close) or
`score` (from, to, in game seconds).

## Use

```ts
import { Client, Side, TIF, walletSigner } from '@quantena/flow'

const c = new Client({ trading, monitor, signer: walletSigner(walletClient) })

const placed = await c.place({ market, side: Side.Buy, price: 480, qty: 10, tif: TIF.IOC, maxCost: 5_000_000 })

for await (const e of c.ticker({ signal })) {
  if (e.type === 'touch') console.log(e.market, e.bid, e.ask)
}

const feed = c.feed({ signal })
feed.subscribe({ channel: 'account', address: c.address! })
for await (const m of feed) console.log(m.type)
```

`deposit(client, walletClient, publicClient, amount, { onStep, signal })`
reports each step (approve, approving, deposit, depositing, mined) for
progress; `client.info({ refresh: true })` fetches the info again.

A wallet that signs over JSON-RPC (an EIP-1193 provider, such as Privy's
embedded wallet, WalletConnect or an injected wallet) signs through
`eip1193Signer(provider, address)`: it sends `typedDataJson(data)` with
`eth_signTypedData_v4` and checks that the first signature recovers to
`address`, throwing `UnsupportedSignatureError` for a smart account's;
flow accepts only ECDSA signatures of the trader's key.

A viem local account (`privateKeyToAccount`) is a signer too. `preview`
estimates an order's fills, cost and fee from a book; `equity` values an
account at given prices.

## Test vectors

`test/vectors.json` is flow-go's `sign/testdata/vectors.json`; the tests
reproduce its hashes and signatures. When a signed type changes, update
both: `npm run vectors -- <flow-go tag>`.
