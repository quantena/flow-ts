// A client of flow: the trading service's commands, signed by the trader's
// wallet, and the monitor's reads and streams. Amounts are in the API's
// units: prices in 0.001 USD, quantities in contracts and cash in µUSD.

import type { Address, Hex } from 'viem'
import { Feed, ticker, type StreamOptions } from './streams.js'
import {
  cancelAllTypedData,
  cancelTypedData,
  orderTypedData,
  randomSalt,
  withdrawTypedData,
  type Signer,
  type SignedOrder,
} from './sign.js'
import type {
  Account,
  Book,
  Canceled,
  Deposit,
  Info,
  Market,
  Page,
  Payout,
  Placed,
  TickerEvent,
  Trade,
  Withdrawal,
  WithdrawalEvent,
} from './types.js'
import type { MarketId, Micros, Qty, Side, Tick, TIF } from './units.js'

/** The services' base URLs, such as http://localhost:8080; a client only needs those it calls. */
export interface Config {
  trading?: string
  monitor?: string
  /** the trader's wallet; without one, the client only reads */
  signer?: Signer
  /** fetch to call with; the global one by default */
  fetch?: typeof fetch
}

/** Selects a page of a history, latest first: the items before before (a page's next), limit of them. */
export interface Range {
  before?: string
  limit?: number
}

/** An order of the trader's. maxCost, if set, caps what it spends (see SignedOrder); qty still caps the contracts. */
export interface OrderInput {
  market: MarketId
  side: Side
  price: Tick
  qty: Qty
  tif: TIF
  postOnly?: boolean
  maxCost?: Micros
}

export interface InfoOptions {
  /** fetch it again rather than use the one fetched before */
  refresh?: boolean
  signal?: AbortSignal
}

/** A request a service refused or failed. */
export class APIError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'APIError'
  }
}

/** A command without a signer. */
export class NoSignerError extends Error {
  constructor() {
    super('no signer: commands need the trader’s wallet')
    this.name = 'NoSignerError'
  }
}

export class Client {
  readonly #cfg: Config
  #info: Promise<Info> | undefined

  constructor(cfg: Config) {
    this.#cfg = cfg
  }

  /** The trader's address; undefined without a signer. */
  get address(): Address | undefined {
    return this.#cfg.signer?.address
  }

  /**
   * The trading service's chain, vault, fees and assets; fetched once, or
   * again with refresh, such as after a command was refused for a stale
   * fee. It takes the options or, as other calls, just a signal.
   */
  info(opts: InfoOptions | AbortSignal = {}): Promise<Info> {
    const { refresh, signal } = opts instanceof AbortSignal ? { refresh: false, signal: opts } : opts
    if (refresh || !this.#info) {
      const p = this.#call<Info>('GET', this.#cfg.trading, '/info', undefined, signal)
      this.#info = p
      p.catch(() => {
        if (this.#info === p) this.#info = undefined
      })
    }
    return this.#info
  }

  /** The listed markets. */
  markets(signal?: AbortSignal): Promise<Market[]> {
    return this.#call('GET', this.#cfg.monitor, '/markets', undefined, signal)
  }

  /** A page of the settled markets. */
  settled(r: Range = {}, signal?: AbortSignal): Promise<Page<Market>> {
    return this.#call('GET', this.#cfg.monitor, `/markets/settled${query(r)}`, undefined, signal)
  }

  /** Market m's book. */
  book(m: MarketId, signal?: AbortSignal): Promise<Book> {
    return this.#call('GET', this.#cfg.monitor, `/markets/${m}/book`, undefined, signal)
  }

  /** The account of a; an APIError with status 404 if it has none. */
  account(a: Address, signal?: AbortSignal): Promise<Account> {
    return this.#call('GET', this.#cfg.monitor, `/accounts/${a}`, undefined, signal)
  }

  /** A page of a's trades. */
  trades(a: Address, r: Range = {}, signal?: AbortSignal): Promise<Page<Trade>> {
    return this.#call('GET', this.#cfg.monitor, `/accounts/${a}/trades${query(r)}`, undefined, signal)
  }

  /** A page of what a's positions were paid at settlement. */
  payouts(a: Address, r: Range = {}, signal?: AbortSignal): Promise<Page<Payout>> {
    return this.#call('GET', this.#cfg.monitor, `/accounts/${a}/payouts${query(r)}`, undefined, signal)
  }

  /** A page of a's deposits. */
  deposits(a: Address, r: Range = {}, signal?: AbortSignal): Promise<Page<Deposit>> {
    return this.#call('GET', this.#cfg.monitor, `/accounts/${a}/deposits${query(r)}`, undefined, signal)
  }

  /** A page of a's withdrawals, requested and paid. */
  withdrawals(a: Address, r: Range = {}, signal?: AbortSignal): Promise<Page<WithdrawalEvent>> {
    return this.#call('GET', this.#cfg.monitor, `/accounts/${a}/withdrawals${query(r)}`, undefined, signal)
  }

  /** Signs o with a random salt and places it. */
  async place(o: OrderInput, signal?: AbortSignal): Promise<Placed> {
    const s = this.#signer()
    const { chainId } = await this.info(signal)
    const order: SignedOrder = {
      trader: s.address,
      market: o.market,
      side: o.side,
      price: o.price,
      qty: o.qty,
      tif: o.tif,
      postOnly: o.postOnly ?? false,
      maxCost: o.maxCost ?? 0,
      salt: randomSalt(),
    }
    const signature = await s.signTypedData(orderTypedData(chainId, order))
    return this.#call('POST', this.#cfg.trading, '/orders', { order, signature }, signal)
  }

  /** Cancels the trader's order h. */
  async cancel(h: Hex, signal?: AbortSignal): Promise<void> {
    const s = this.#signer()
    const { chainId } = await this.info(signal)
    const signature = await s.signTypedData(cancelTypedData(chainId, h))
    await this.#call('POST', this.#cfg.trading, `/orders/${h}/cancel`, { signature }, signal)
  }

  /**
   * Cancels the trader's resting orders in market m, or in every market if
   * m is 0, and returns their hashes. Its timestamp is now, so cancels of
   * all must be at least a millisecond apart.
   */
  async cancelAll(m: MarketId = 0, signal?: AbortSignal): Promise<Hex[]> {
    const s = this.#signer()
    const { chainId } = await this.info(signal)
    const cancelAll = { trader: s.address, market: m, timestamp: Date.now() }
    const signature = await s.signTypedData(cancelAllTypedData(chainId, cancelAll))
    const res = await this.#call<Canceled>('POST', this.#cfg.trading, '/orders/cancel-all', { cancelAll, signature }, signal)
    return res.canceled
  }

  /** Requests a withdrawal of amount: the withdrawal fee is kept from it and the rest paid to the trader's address. */
  async withdraw(amount: Micros, signal?: AbortSignal): Promise<Withdrawal> {
    const s = this.#signer()
    const [info, acct] = await Promise.all([this.info(signal), this.account(s.address, signal)])
    const withdraw = { trader: s.address, amount, fee: info.withdrawalFee, nonce: acct.withdrawalNonce }
    const signature = await s.signTypedData(withdrawTypedData(info.chainId, withdraw))
    return this.#call('POST', this.#cfg.trading, '/withdrawals', { withdraw, signature }, signal)
  }

  /** Tells the trading service of deposit transaction tx, to credit it without waiting for the service to find it. */
  async reportDeposit(tx: Hex, signal?: AbortSignal): Promise<void> {
    await this.#call('POST', this.#cfg.trading, '/deposits', { tx }, signal)
  }

  /** The monitor's ticker: the index prices and the markets' touches, reconnecting until opts.signal aborts. */
  ticker(opts: StreamOptions = {}): AsyncIterable<TickerEvent> {
    return ticker(base(this.#cfg.monitor), { fetch: this.#cfg.fetch, ...opts })
  }

  /** The monitor's feed; subscribe to topics on it. */
  feed(opts: StreamOptions = {}): Feed {
    return new Feed(`ws${base(this.#cfg.monitor).replace(/^http/, '')}/feed`, opts)
  }

  #signer(): Signer {
    if (!this.#cfg.signer) throw new NoSignerError()
    return this.#cfg.signer
  }

  async #call<T>(method: string, url: string | undefined, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const f = this.#cfg.fetch ?? fetch
    const init: RequestInit = { method }
    if (signal) init.signal = signal
    if (body !== undefined) {
      init.body = JSON.stringify(body)
      init.headers = { 'Content-Type': 'application/json' }
    }
    const res = await f(base(url) + path, init)
    const text = await res.text()
    if (!res.ok) {
      let msg = text.trim()
      try {
        const e = JSON.parse(text) as { error?: unknown }
        if (typeof e.error === 'string' && e.error) msg = e.error
      } catch {
        // not JSON: the text itself
      }
      throw new APIError(res.status, msg || res.statusText)
    }
    return (text ? JSON.parse(text) : undefined) as T
  }
}

function base(url: string | undefined): string {
  if (!url) throw new Error('base url not set')
  return url.replace(/\/+$/, '')
}

function query(r: Range): string {
  const q = new URLSearchParams()
  if (r.before) q.set('before', r.before)
  if (r.limit && r.limit > 0) q.set('limit', String(r.limit))
  const s = q.toString()
  return s ? `?${s}` : ''
}
