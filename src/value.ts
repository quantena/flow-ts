// Valuing positions and accounts, and estimating fills, for clients: the
// services serve the inputs (an account's cash and positions, the books)
// but no value, as values move with every book.

import type { Account, Book, Lot, Position, TouchEvent } from './types.js'
import { Side, TICK, USD, type MarketId, type Micros, type Qty, type Tick } from './units.js'

/** The mid of a best bid and ask, as a YES price in µUSD per contract: exact, half ticks included. */
export function mid(bid: Tick, ask: Tick): Micros {
  return (bid + ask) * (TICK / 2)
}

/** The book's mid; undefined if a side is empty. */
export function bookMid(b: Book): Micros | undefined {
  const bid = b.bids[0]
  const ask = b.asks[0]
  return bid && ask ? mid(bid.price, ask.price) : undefined
}

/** The touch's mid; undefined if a side is empty. */
export function touchMid(t: TouchEvent): Micros | undefined {
  return t.bid !== null && t.ask !== null ? mid(t.bid, t.ask) : undefined
}

/** What p is worth at YES price yes, µUSD per contract: its YES contracts at yes, or its NO contracts at USD − yes. */
export function positionValue(p: Position, yes: Micros): Micros {
  return p.qty < 0 ? -p.qty * (USD - yes) : p.qty * yes
}

/** p's unrealized profit at YES price yes: its value less its cost, without fees. */
export function positionPnl(p: Position, yes: Micros): Micros {
  return positionValue(p, yes) - p.cost
}

/**
 * a's cash plus the value of each of its positions at its market's YES
 * price in prices, such as the mids. A position whose market has no price
 * is counted at its cost, and priced is false.
 */
export function equity(a: Account, prices: ReadonlyMap<MarketId, Micros>): { equity: Micros; priced: boolean } {
  let eq = a.cash
  let priced = true
  for (const p of a.positions) {
    const yes = prices.get(p.market)
    if (yes === undefined) {
      eq += p.cost
      priced = false
    } else {
      eq += positionValue(p, yes)
    }
  }
  return { equity: eq, priced }
}

/** The taker fee of a fill of q contracts at price p: rate × p × (1 − p) per contract, rounded up to 1 µUSD, as the engine charges it. */
export function takerFee(rateBps: number, p: Tick, q: Qty): Micros {
  const n = BigInt(rateBps) * BigInt(p) * BigInt(1000 - p) * BigInt(q)
  return Number((n + 9_999n) / 10_000n)
}

/** What a contract opened on side s at price p costs: p for a buy, 1 − p for a sell. */
export function openCost(s: Side, p: Tick): Micros {
  return s === Side.Buy ? p * TICK : USD - p * TICK
}

/** An order to estimate the fills of. */
export interface Taking {
  side: Side
  /** the worst price to fill at */
  limit: Tick
  qty: Qty
  /** 0 or absent for no cap */
  maxCost?: Micros
}

/** The estimated outcome of taking from a book. */
export interface Preview {
  fills: Lot[]
  filled: Qty
  /** what the fills cost, without fees: price per contract, 1 − price for a sell */
  cost: Micros
  fee: Micros
  /** the average fill price in µUSD per contract, YES price; undefined if nothing fills */
  avgPrice: Micros | undefined
  /** not filled: the book ran out within the limit, or the budget did */
  left: Qty
  /** the budget stopped it */
  capped: boolean
}

/**
 * Estimates taking o from book b as the engine would: level by level up
 * to the limit, each fill with its own rounded fee, stopping where maxCost
 * runs out. The book's levels aggregate resting orders, which the engine
 * fills one by one with a fee each, so the fee may come out up to 1 µUSD
 * per resting order lower than charged.
 */
export function preview(b: Book, o: Taking, rateBps: number): Preview {
  const levels = o.side === Side.Buy ? b.asks : b.bids
  const fills: Lot[] = []
  let left = o.qty
  let cost = 0
  let fee = 0
  let budget = o.maxCost && o.maxCost > 0 ? o.maxCost : undefined
  let capped = false
  for (const l of levels) {
    if (left === 0 || (o.side === Side.Buy ? l.price > o.limit : l.price < o.limit)) break
    let q = Math.min(l.qty, left)
    if (budget !== undefined) {
      const n = affordable(o.side, l.price, budget, rateBps)
      if (n < q) {
        q = n
        capped = true
      }
    }
    if (q > 0) {
      const unit = openCost(o.side, l.price)
      const f = takerFee(rateBps, l.price, q)
      fills.push({ price: l.price, qty: q })
      cost += q * unit
      fee += f
      left -= q
      if (budget !== undefined) budget -= q * unit + f
    }
    if (capped) break
  }
  const filled = o.qty - left
  const yes = fills.reduce((s, f) => s + f.qty * f.price * TICK, 0)
  return { fills, filled, cost, fee, avgPrice: filled ? Math.round(yes / filled) : undefined, left, capped }
}

/**
 * How many contracts a taker on side s buys at price p with budget in one
 * fill: the largest q with q × open + ⌈q × rate × p × (1 − p) / 10000⌉ ≤
 * budget, so q × (open × 10000 + rate × p × (1 − p)) ≤ budget × 10000.
 */
export function affordable(s: Side, p: Tick, budget: Micros, rateBps: number): Qty {
  const unit = BigInt(openCost(s, p)) * 10_000n + BigInt(rateBps) * BigInt(p) * BigInt(1000 - p)
  return Number((BigInt(budget) * 10_000n) / unit)
}
