// The JSON forms of the trading service's and the monitor's answers. Times
// are RFC 3339 strings; addresses and hashes 0x-prefixed hex.

import type { Address, Hex } from 'viem'
import type { Asset, Kind, MarketId, Micros, Qty, Side, Tick } from './units.js'

/** The trading service's GET /info. */
export interface Info {
  chainId: number
  vault: Address
  token: Address
  /** taker fee: rate × p × (1 − p) per contract, in basis points */
  feeRateBps: number
  /** kept from every withdrawal */
  withdrawalFee: Micros
  /** least a withdrawal pays out after its fee */
  minPayout: Micros
  /** the assets registered, by code */
  assets: AssetInfo[]
}

/** An asset: its code, name, such as 1 and "BTC", kind and the length of its markets' windows. */
export interface AssetInfo {
  code: Asset
  name: string
  kind: Kind
  windowSecs: number
}

/** A quantity at a price: a fill or a book level. */
export interface Lot {
  price: Tick
  qty: Qty
}

/** A settled market's outcome. A void market paid its pot back to the positions pro rata to their cost. */
export type Outcome = 'yes' | 'no' | 'void'

/**
 * A market. It is open for orders until it closes; while its asset is
 * halted, it takes no orders and has none resting. Once settled, it has an
 * outcome. Its window is in price or score, by its kind.
 */
export interface Market {
  id: MarketId
  /** its asset's name */
  asset: string
  kind: Kind
  open: boolean
  /** its asset is halted: placing an order fails with APIError 409 */
  halted?: boolean
  /**
   * once settled: for a price market, yes if close is above threshold; for
   * a score market, yes if the game scored in the window, void if the
   * window could not be decided
   */
  outcome?: Outcome
  price?: PriceWindow
  score?: ScoreWindow
}

/** A price market's window. Trading stops at its end. */
export interface PriceWindow {
  start: string
  end: string
  /** price at start, once known */
  threshold?: string
  /** price at end, once known */
  close?: string
}

/** A score market's window, in seconds of game time: [from, to). */
export interface ScoreWindow {
  from: number
  to: number
  /** the oracle's result, before the market settles */
  result?: Outcome
}

/** A market's book, best prices first. */
export interface Book {
  bids: Lot[]
  asks: Lot[]
}

/**
 * A net position: qty > 0 is long YES, < 0 long NO. cost is the cash paid
 * to open it, without fees, so cost / |qty| is the average price paid per
 * contract of the side held.
 */
export interface Position {
  market: MarketId
  qty: Qty
  cost: Micros
}

/** A resting order; qty is what remains. */
export interface Order {
  hash: Hex
  market: MarketId
  side: Side
  price: Tick
  qty: Qty
}

/** A withdrawal requested. */
export interface Withdrawal {
  id: number
  /** debited */
  amount: Micros
  /** kept from the amount */
  fee: Micros
  /** paid to the trader */
  payout: Micros
}

/**
 * A trader's account. Opening a position costs its maximum loss, and
 * resting orders lock what they would cost if filled: available is the
 * cash neither holds.
 */
export interface Account {
  address: Address
  /** negative while in debt after a reorg */
  cash: Micros
  locked: Micros
  available: Micros
  /** available beyond deposits not yet final */
  withdrawable: Micros
  /** to sign the next withdrawal with */
  withdrawalNonce: number
  positions: Position[]
  orders: Order[]
  /** requested, payment not yet confirmed */
  withdrawals: Withdrawal[]
}

/** A page of history, newest first. next, if set, asks for the page before it. */
export interface Page<T> {
  items: T[]
  next?: string
}

/** A trade of an account. */
export interface Trade {
  time: string
  market: MarketId
  /** the account's */
  side: Side
  price: Tick
  qty: Qty
  role: 'maker' | 'taker'
  /** paid by the account */
  fee: Micros
  /** realized by the account closing, without fees */
  pnl: Micros
}

/** A deposit credited to an account or, removed, taken back after a reorg. */
export interface Deposit {
  time: string
  id: number
  amount: Micros
  tx: Hex
  block: number
  removed: boolean
}

/** A withdrawal requested or, paid, paid by tx. */
export interface WithdrawalEvent {
  time: string
  id: number
  amount: Micros
  fee: Micros
  payout: Micros
  paid: boolean
  tx?: Hex
}

/** What an account's position in a settled market was paid. */
export interface Payout {
  time: string
  market: MarketId
  /** a price market's */
  threshold?: string
  /** a price market's */
  close?: string
  outcome: Outcome
  /** > 0 YES, < 0 NO */
  position: Qty
  /** what the position had cost */
  cost: Micros
  /** paid */
  amount: Micros
  /** amount − cost */
  pnl: Micros
}

/** Why (part of) an order was canceled. */
export type Reason = 'ioc' | 'fok' | 'postOnly' | 'selfTrade' | 'maxCost'

/** The outcome of an order: what of it filled, at which prices, rested or was canceled, and why. */
export interface Placed {
  hash: Hex
  filled: Qty
  rested: Qty
  canceled: Qty
  reason?: Reason
  fee: Micros
  fills: Lot[]
}

/** The orders a cancel-all canceled. */
export interface Canceled {
  canceled: Hex[]
}

/** The body of every refused request. */
export interface ErrorBody {
  error: string
}

// The monitor's ticker, at GET /ticker: Server-Sent Events, each at most 4
// a second per asset or market, the latest of each at once. type is the
// event's name, set by the client.

/** An asset's index price, the price markets settle on; null while there is none. */
export interface PriceEvent {
  type: 'price'
  /** its name */
  asset: string
  /** in USD, such as "97123.45" */
  price: string | null
  time: string
}

/**
 * A listed market's best bid and ask; each null while its side is empty.
 * Once the market is settled, a last one with both null, then none.
 */
export interface TouchEvent {
  type: 'touch'
  market: MarketId
  bid: Tick | null
  ask: Tick | null
  time: string
}

export type TickerEvent = PriceEvent | TouchEvent
