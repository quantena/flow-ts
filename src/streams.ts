// The monitor's streams: the ticker (Server-Sent Events, read over fetch so
// it runs in browsers and Node alike) and the feed (a WebSocket). Both
// reconnect until closed, backing off from 0.5 s to 30 s; on reconnecting,
// the ticker sends the latest of everything again, and the feed is
// subscribed again to its topics, which send their whole state first.

import { decode, type FeedMsg, type Topic } from './feed.js'
import type { TickerEvent } from './types.js'

export type Status = 'open' | 'reconnecting' | 'closed'

export interface StreamOptions {
  /** ends the stream */
  signal?: AbortSignal | undefined
  /** called as the connection opens, drops, or ends */
  onStatus?: ((s: Status) => void) | undefined
  /** fetch to call with, for the ticker; the global one by default */
  fetch?: typeof fetch | undefined
}

const minBackoff = 500
const maxBackoff = 30_000

/** The ticker at monitor base url: price and touch events. */
export async function* ticker(url: string, opts: StreamOptions = {}): AsyncGenerator<TickerEvent> {
  const f = opts.fetch ?? fetch
  let backoff = minBackoff
  try {
    while (!opts.signal?.aborted) {
      try {
        const init: RequestInit = { headers: { Accept: 'text/event-stream' } }
        if (opts.signal) init.signal = opts.signal
        const res = await f(`${url}/ticker`, init)
        if (!res.ok || !res.body) throw new Error(`ticker: ${res.status}`)
        opts.onStatus?.('open')
        for await (const e of events(res.body)) {
          backoff = minBackoff
          yield e
        }
      } catch (e) {
        if (opts.signal?.aborted) return
        void e // dropped: reconnect
      }
      opts.onStatus?.('reconnecting')
      await sleep(backoff, opts.signal)
      backoff = Math.min(backoff * 2, maxBackoff)
    }
  } finally {
    opts.onStatus?.('closed')
  }
}

/** Parses an SSE stream into ticker events; other events and comments are skipped. */
export async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<TickerEvent> {
  const reader = body.getReader()
  const text = new TextDecoder()
  let buf = ''
  let event = ''
  let data = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      buf += text.decode(value, { stream: true })
      let i: number
      while ((i = buf.search(/\r\n|\r|\n/)) >= 0) {
        if (buf[i] === '\r' && i === buf.length - 1) break // maybe \r\n, split
        const line = buf.slice(0, i)
        buf = buf.slice(buf[i] === '\r' && buf[i + 1] === '\n' ? i + 2 : i + 1)
        if (line === '') {
          if ((event === 'price' || event === 'touch') && data) {
            yield { ...(JSON.parse(data) as object), type: event } as TickerEvent
          }
          event = ''
          data = ''
        } else if (line.startsWith('event:')) {
          event = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          data += line.slice(line[5] === ' ' ? 6 : 5)
        }
        // comments (":…") and other fields are ignored
      }
    }
  } finally {
    reader.releaseLock()
    await body.cancel().catch(() => {})
  }
}

/**
 * A connection to the monitor's feed. Iterate it for messages; subscribe
 * and unsubscribe at any time, also before it opens. Messages queue until
 * read.
 */
export class Feed implements AsyncIterable<FeedMsg> {
  readonly #url: string
  readonly #opts: StreamOptions
  readonly #topics = new Map<string, Topic>()
  readonly #queue: FeedMsg[] = []
  #wake: (() => void) | undefined
  #ws: WebSocket | undefined
  #closed = false
  #backoff = minBackoff
  #error: Error | undefined

  constructor(url: string, opts: StreamOptions = {}) {
    this.#url = url
    this.#opts = opts
    opts.signal?.addEventListener('abort', () => this.close(), { once: true })
    this.#connect()
  }

  subscribe(t: Topic): void {
    this.#topics.set(key(t), t)
    this.#send('subscribe', t)
  }

  unsubscribe(t: Topic): void {
    this.#topics.delete(key(t))
    this.#send('unsubscribe', t)
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#ws?.close()
    this.#opts.onStatus?.('closed')
    this.#notify()
  }

  async *[Symbol.asyncIterator](): AsyncIterator<FeedMsg> {
    for (;;) {
      const m = this.#queue.shift()
      if (m) {
        yield m
        continue
      }
      if (this.#error) throw this.#error
      if (this.#closed) return
      await new Promise<void>((r) => (this.#wake = r))
    }
  }

  #connect(): void {
    if (this.#closed) return
    const ws = new WebSocket(this.#url)
    this.#ws = ws
    ws.onopen = () => {
      this.#backoff = minBackoff
      this.#opts.onStatus?.('open')
      for (const t of this.#topics.values()) this.#send('subscribe', t)
    }
    ws.onmessage = (e: MessageEvent) => {
      try {
        this.#queue.push(decode(String(e.data)))
      } catch (err) {
        this.#error = err as Error // the protocol changed: stop
        this.close()
      }
      this.#notify()
    }
    ws.onclose = () => {
      if (this.#closed || this.#ws !== ws) return
      this.#opts.onStatus?.('reconnecting')
      setTimeout(() => this.#connect(), this.#backoff)
      this.#backoff = Math.min(this.#backoff * 2, maxBackoff)
    }
  }

  #send(op: 'subscribe' | 'unsubscribe', t: Topic): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify({ op, ...t }))
  }

  #notify(): void {
    const w = this.#wake
    this.#wake = undefined
    w?.()
  }
}

function key(t: Topic): string {
  return 'market' in t ? `${t.channel}:${t.market}` : 'address' in t ? `${t.channel}:${t.address.toLowerCase()}` : t.channel
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })
}
