import { describe, expect, it, vi } from 'vitest'
import { Feed, decode, events, ticker, type FeedMsg, type Status, type TickerEvent } from '../src/index.js'

function stream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(c) {
      for (const s of chunks) c.enqueue(enc.encode(s))
      c.close()
    },
  })
}

async function all<T>(it: AsyncIterable<T>, n = Infinity): Promise<T[]> {
  const out: T[] = []
  for await (const v of it) {
    out.push(v)
    if (out.length >= n) break
  }
  return out
}

describe('ticker', () => {
  it('parses events across chunks', async () => {
    const got = await all(
      events(
        stream([
          ': stream\n\nevent: price\ndata: {"asset":"BTC","price":"97000.12","time":"t"}\n',
          '\nevent: other\ndata: {}\n\nevent: touch\r',
          '\ndata: {"market":5,"bid":480,"ask":null,"time":"t"}\r\n\r\n',
        ]),
      ),
    )
    expect(got).toEqual<TickerEvent[]>([
      { type: 'price', asset: 'BTC', price: '97000.12', time: 't' },
      { type: 'touch', market: 5, bid: 480, ask: null, time: 't' },
    ])
  })

  it('reconnects until aborted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      let calls = 0
      const fetch = (async () => {
        calls++
        if (calls === 2) return new Response('down', { status: 503 })
        return new Response(stream([`event: price\ndata: {"asset":"BTC","price":"${calls}","time":"t"}\n\n`]))
      }) as typeof globalThis.fetch
      const statuses: Status[] = []
      const ac = new AbortController()
      const it = ticker('http://monitor', { fetch, signal: ac.signal, onStatus: (s) => statuses.push(s) })[Symbol.asyncIterator]()
      expect((await it.next()).value).toMatchObject({ price: '1' })
      const next = it.next()
      await vi.advanceTimersByTimeAsync(500 + 1000) // the stream ended; then a refusal
      expect((await next).value).toMatchObject({ price: '3' })
      ac.abort()
      const end = it.next()
      await vi.advanceTimersByTimeAsync(500)
      expect((await end).done).toBe(true)
      expect(statuses).toEqual(['open', 'reconnecting', 'reconnecting', 'open', 'reconnecting', 'closed'])
    } finally {
      vi.useRealTimers()
    }
  })
})

// a WebSocket stand-in the feed connects through
class FakeSocket {
  static OPEN = 1
  static all: FakeSocket[] = []
  readyState = 0
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  send(s: string) {
    this.sent.push(JSON.parse(s))
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  receive(v: unknown) {
    this.onmessage?.({ data: JSON.stringify(v) })
  }
}

describe('feed', () => {
  it('decodes messages', () => {
    expect(decode('{"type":"fill","seq":3,"market":5,"side":2,"price":550,"qty":1,"role":"maker","pnl":-20}')).toMatchObject({ type: 'fill', pnl: -20 })
    expect(() => decode('{"type":"nope"}')).toThrow('unknown message type')
  })

  it('subscribes again on reconnecting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    vi.stubGlobal('WebSocket', FakeSocket)
    try {
      const f = new Feed('ws://monitor/feed')
      f.subscribe({ channel: 'book', market: 5 }) // before it opens
      const [first] = FakeSocket.all.splice(0)
      first!.open()
      f.subscribe({ channel: 'markets' })
      f.unsubscribe({ channel: 'markets' })
      expect(first!.sent).toEqual([
        { op: 'subscribe', channel: 'book', market: 5 },
        { op: 'subscribe', channel: 'markets' },
        { op: 'unsubscribe', channel: 'markets' },
      ])
      first!.receive({ type: 'book', seq: 1, market: 5, bids: [], asks: [] })

      first!.close() // dropped
      await vi.advanceTimersByTimeAsync(500)
      const [second] = FakeSocket.all.splice(0)
      second!.open()
      expect(second!.sent).toEqual([{ op: 'subscribe', channel: 'book', market: 5 }])
      second!.receive({ type: 'book', seq: 2, market: 5, bids: [], asks: [] })

      const it = f[Symbol.asyncIterator]()
      const got: FeedMsg[] = [(await it.next()).value, (await it.next()).value]
      expect(got.map((m) => m.type === 'book' && m.seq)).toEqual([1, 2])
      const end = it.next()
      f.close()
      expect((await end).done).toBe(true)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(FakeSocket.all).toEqual([]) // closed: no reconnect
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
