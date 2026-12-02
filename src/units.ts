// The units of flow's API. Each contract pays 1 USD to the winning side.
// Buying is long YES and selling is short YES, that is long NO. Prices are
// in ticks of 0.001 USD, from MIN_TICK to MAX_TICK; quantities in
// contracts; cash in µUSD (10^-6 USD, the vault token's unit). All fit in a
// number exactly.

/** A price in units of 0.001 USD: the YES price. */
export type Tick = number
/** A number of contracts. */
export type Qty = number
/** An amount of USD in units of 10^-6. */
export type Micros = number
/**
 * A market's id: its asset's code above its window's offset, in the low 32
 * bits. The offset is the window's start: Unix seconds for a price asset,
 * the game second for a score asset.
 */
export type MarketId = number
/** The code of an asset markets are listed on; Info lists them with their names and kinds. */
export type Asset = number
/** What an asset's markets are on: its price, or a game's scores. */
export type Kind = 'price' | 'score'

export const MIN_TICK: Tick = 1
export const MAX_TICK: Tick = 999
/** The largest quantity of an order. */
export const MAX_QTY: Qty = 1_000_000_000
/** One USD in µUSD: what a winning contract pays. */
export const USD: Micros = 1_000_000
/** One tick in µUSD. */
export const TICK: Micros = 1_000

/** The side of an order or a trade. */
export const Side = { Buy: 1, Sell: 2 } as const
export type Side = (typeof Side)[keyof typeof Side]

/** An order's time in force. */
export const TIF = {
  /** rest the unfilled remainder */
  GTC: 1,
  /** cancel the unfilled remainder */
  IOC: 2,
  /** fill completely or cancel without trading */
  FOK: 3,
} as const
export type TIF = (typeof TIF)[keyof typeof TIF]

export function opposite(s: Side): Side {
  return s === Side.Buy ? Side.Sell : Side.Buy
}

const OFFSET = 2 ** 32

/**
 * The id of asset a's market at offset: its window's start, Unix seconds
 * for a price asset, the game second for a score asset. Ids must be exact
 * numbers, so codes stop at 2^21 − 1.
 */
export function marketId(a: Asset, offset: number): MarketId {
  if (!Number.isInteger(a) || a < 0 || !Number.isInteger(offset) || offset < 0 || offset >= OFFSET || !Number.isSafeInteger(a * OFFSET + offset)) {
    throw new RangeError(`market of asset ${a} at ${offset}: out of range`)
  }
  return a * OFFSET + offset
}

/** The asset of market id. */
export function marketAsset(id: MarketId): Asset {
  return Math.floor(id / OFFSET)
}

/** The offset of market id: its window's start, Unix seconds or game seconds by its asset's kind. */
export function marketOffset(id: MarketId): number {
  return id % OFFSET
}

/** Parses a price in USD, such as "0.48", to ticks. */
export function parsePrice(s: string): Tick {
  const t = parseFixed(s, 3)
  if (t === undefined || t < MIN_TICK || t > MAX_TICK) {
    throw new RangeError(`price "${s}": want 0.001 to 0.999`)
  }
  return t
}

/** Renders ticks as USD with 3 decimals, such as "0.480". */
export function formatPrice(t: Tick): string {
  return fixed(t, 3)
}

/** Parses an amount of USD, such as "12.5", to µUSD. */
export function parseUsd(s: string): Micros {
  const m = parseFixed(s, 6)
  if (m === undefined) {
    throw new RangeError(`amount "${s}": want USD, to 6 decimals`)
  }
  return m
}

/** Renders µUSD as USD with 2 to 6 decimals, such as "12.50" or "-0.0125". */
export function formatUsd(m: Micros): string {
  return fixed(m, 6).replace(/(\.\d\d\d*?)0+$/, '$1')
}

function parseFixed(s: string, places: number): number | undefined {
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(s.trim())
  if (!m || (m[3] ?? '').length > places) return undefined
  const v = Number(m[2]) * 10 ** places + Number((m[3] ?? '').padEnd(places, '0') || '0')
  if (!Number.isSafeInteger(v)) return undefined
  return m[1] && v !== 0 ? -v : v
}

function fixed(v: number, places: number): string {
  const sign = v < 0 ? '-' : ''
  const s = String(Math.abs(v)).padStart(places + 1, '0')
  return `${sign}${s.slice(0, -places)}.${s.slice(-places)}`
}
