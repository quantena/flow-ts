import { describe, expect, it } from 'vitest'
import {
  Side,
  bookMid,
  equity,
  formatPrice,
  formatUsd,
  marketAsset,
  marketId,
  marketOffset,
  mid,
  parsePrice,
  parseUsd,
  positionPnl,
  positionValue,
  preview,
  takerFee,
  touchMid,
  type Account,
  type Position,
} from '../src/index.js'

describe('units', () => {
  it('makes market ids', () => {
    const id = marketId(2, 1_800_000_000)
    expect(id).toBe(10389934592) // as flow-go's tests: ETH at 1800000000
    expect(marketAsset(id)).toBe(2)
    expect(marketOffset(id)).toBe(1_800_000_000)
    expect(marketOffset(marketId(3, 3300))).toBe(3300) // a score window
    expect(() => marketId(1, 2 ** 32)).toThrow(RangeError)
    expect(() => marketId(2 ** 21, 0)).toThrow(RangeError) // not exact
    expect(marketAsset(marketId(2 ** 21 - 1, 2 ** 32 - 1))).toBe(2 ** 21 - 1)
  })
  it('parses and formats', () => {
    expect(parsePrice('0.48')).toBe(480)
    expect(formatPrice(5)).toBe('0.005')
    expect(() => parsePrice('1')).toThrow(RangeError)
    expect(() => parsePrice('0.4805')).toThrow(RangeError)
    expect(parseUsd('12.5')).toBe(12_500_000)
    expect(parseUsd('-0.000001')).toBe(-1)
    expect(formatUsd(12_500_000)).toBe('12.50')
    expect(formatUsd(-12_500)).toBe('-0.0125')
    expect(formatUsd(7)).toBe('0.000007')
  })
})

describe('value', () => {
  // as flow-go's TestValue
  it('values positions and accounts', () => {
    expect(mid(480, 521)).toBe(500_500)
    expect(bookMid({ bids: [{ price: 480, qty: 1 }], asks: [] })).toBeUndefined()
    expect(touchMid({ type: 'touch', market: 1, bid: 480, ask: 520, time: '' })).toBe(500_000)
    const long: Position = { market: 1, qty: 2, cost: 800_000 } // 2 YES at 0.40
    const short: Position = { market: 2, qty: -3, cost: 900_000 } // 3 NO at 0.30
    expect([positionValue(long, 500_000), positionPnl(long, 500_000)]).toEqual([1_000_000, 200_000])
    expect([positionValue(short, 600_000), positionPnl(short, 600_000)]).toEqual([1_200_000, 300_000])
    const a = { cash: 5_000_000, positions: [long, short] } as Account
    expect(equity(a, new Map([[1, 500_000], [2, 600_000]]))).toEqual({ equity: 7_200_000, priced: true })
    expect(equity(a, new Map([[1, 500_000]]))).toEqual({ equity: 6_900_000, priced: false })
  })

  // as the engine's TestTakerFee
  it('charges the engine fee', () => {
    for (const [rate, p, q, want] of [
      [700, 500, 1, 17_500],
      [700, 500, 3, 52_500],
      [700, 900, 1, 6_300],
      [1, 1, 1, 1],
      [0, 500, 10, 0],
      [10_000, 500, 1, 250_000],
    ] as const) {
      expect(takerFee(rate, p, q)).toBe(want)
    }
  })
})

describe('preview', () => {
  const book = {
    bids: [],
    asks: [
      { price: 400, qty: 2 },
      { price: 450, qty: 5 },
    ],
  }

  // as the engine's TestMaxCost: 2 at 0.40 cost 804_800, the 1_195_200 left
  // buy 2 at 0.45 (904_950), not 3
  it('stops at max cost', () => {
    const p = preview(book, { side: Side.Buy, limit: 500, qty: 10, maxCost: 2_000_000 }, 100)
    expect(p).toMatchObject({ filled: 4, left: 6, capped: true, cost: 1_700_000, fee: 9_750 })
    expect(p.fills).toEqual([
      { price: 400, qty: 2 },
      { price: 450, qty: 2 },
    ])
    expect(p.avgPrice).toBe(425_000)
  })

  it('stops at the limit', () => {
    const p = preview(book, { side: Side.Buy, limit: 420, qty: 10 }, 100)
    expect(p).toMatchObject({ filled: 2, left: 8, capped: false, fee: 4_800 })
  })

  it('values a sell at 1 − price', () => {
    const p = preview({ bids: [{ price: 600, qty: 5 }], asks: [] }, { side: Side.Sell, limit: 550, qty: 5, maxCost: 1_000_000 }, 0)
    expect(p).toMatchObject({ filled: 2, cost: 800_000, avgPrice: 600_000, capped: true })
  })

  it('fills nothing from an empty book', () => {
    expect(preview({ bids: [], asks: [] }, { side: Side.Buy, limit: 999, qty: 1 }, 100)).toMatchObject({ filled: 0, left: 1, avgPrice: undefined })
  })
})
