// The monitor's feed, at GET /feed: a WebSocket. A client sends requests;
// every message it receives has a type naming its form. seq numbers the
// state a message shows: later messages show later states.

import type { Address } from 'viem'
import type { Account, Book, Market, Trade } from './types.js'
import type { MarketId, Qty, Side, Tick } from './units.js'

export type Channel = 'markets' | 'book' | 'trades' | 'account'

/** A topic: markets; a market's book or trades; an address's account. */
export type Topic =
  | { channel: 'markets' }
  | { channel: 'book' | 'trades'; market: MarketId }
  | { channel: 'account'; address: Address }

/** The listed markets, whole. */
export interface MarketsMsg {
  type: 'markets'
  seq: number
  markets: Market[]
}

/** A market just settled, with its outcome. */
export interface SettledMsg {
  type: 'settled'
  seq: number
  market: Market
}

/** A market's whole book. */
export interface BookMsg extends Book {
  type: 'book'
  seq: number
  market: MarketId
}

/** A level of a book; a qty of 0 means it is gone. */
export interface Level {
  side: Side
  price: Tick
  qty: Qty
}

/** The levels of a market's book that changed. */
export interface LevelsMsg {
  type: 'levels'
  seq: number
  market: MarketId
  levels: Level[]
}

/** A trade in a market. */
export interface TradeMsg {
  type: 'trade'
  seq: number
  market: MarketId
  /** the taker's */
  side: Side
  price: Tick
  qty: Qty
  time: string
}

/** An account, whole. */
export interface AccountMsg {
  type: 'account'
  seq: number
  account: Account
}

/** A trade of an account. */
export interface FillMsg extends Trade {
  type: 'fill'
  seq: number
  address: Address
}

/** The answer to a request that failed. */
export interface ErrorMsg {
  type: 'error'
  error: string
}

export type FeedMsg = MarketsMsg | SettledMsg | BookMsg | LevelsMsg | TradeMsg | AccountMsg | FillMsg | ErrorMsg

const types = new Set(['markets', 'settled', 'book', 'levels', 'trade', 'account', 'fill', 'error'])

/** Parses a feed message; it throws on one of an unknown type. */
export function decode(msg: string): FeedMsg {
  const v: unknown = JSON.parse(msg)
  const type = typeof v === 'object' && v !== null && 'type' in v ? v.type : undefined
  if (typeof type !== 'string' || !types.has(type)) {
    throw new Error(`unknown message type ${JSON.stringify(type)}`)
  }
  return v as FeedMsg
}
