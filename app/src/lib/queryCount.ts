/**
 * Env-gated SQL query count per request — `QUERY_COUNT=1` (issue 948, for `scripts/bench-pages.mjs`).
 *
 * Why this exists: two slow Manage spots (#938, #890) were only found by people, because test
 * databases are small. A page that runs one query per row is fast on ten rows and slow on a school's
 * thousands, so the timing script records how many queries each page ran as well as how long it took.
 *
 * How it counts: Drizzle calls its `logger.logQuery` once for every query it sends, in the caller's
 * own async context, including queries inside a transaction (the pool's own `query` does not see
 * those). Each HTTP request gets its own counter through `AsyncLocalStorage`, entered when Node
 * publishes `http.server.request.start`, so the background job runner's queries never land on a page.
 * When the response closes, one `query count` line goes to the app log (path, status, queries, ms).
 * `RENDER_TIMINGS` records also carry `queries` (the count so far) while this is on.
 *
 * Off is the default and costs nothing: `queryCountLogger` returns undefined, so Drizzle runs with
 * no logger exactly as before, and `watchRequestQueries` subscribes to nothing.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Logger as DrizzleLogger } from 'drizzle-orm'
import type { Payload } from 'payload'

/** `sql` is there only when a test asked for the statements themselves ({@link countQueries}). */
type Counter = { queries: number; sql?: string[] }
type State = { storage: AsyncLocalStorage<Counter>; watching: boolean }

/** Header the timing script sends so it can find its own request's line in the log. */
export const BENCH_ID_HEADER = 'x-bench-id'
const BENCH_ID = /^[\w-]{1,64}$/

// ⚑ On `globalThis`: Next bundles this module into several server chunks, and every copy must count
// into the same per-request store.
const KEY = Symbol.for('lesson3.queryCount')
const shared = globalThis as typeof globalThis & { [KEY]?: State }

function state(): State {
  shared[KEY] ??= { storage: new AsyncLocalStorage<Counter>(), watching: false }
  return shared[KEY]
}

const enabled = () => process.env.QUERY_COUNT === '1'

/** The `logger` for the Postgres adapter: undefined (no logger at all) unless QUERY_COUNT=1. */
export function queryCountLogger(): DrizzleLogger | undefined {
  if (!enabled()) return undefined
  const { storage } = state()
  return {
    logQuery(query) {
      const counter = storage.getStore()
      if (!counter) return
      counter.queries++
      counter.sql?.push(query)
    },
  }
}

/** The current request's query count so far, or undefined when counting is off or outside a request. */
export function currentQueryCount(): number | undefined {
  return shared[KEY]?.storage.getStore()?.queries
}

/**
 * The SQL queries `run` sends, counted on its own counter, and their text without the values: an
 * integration test's page render, which has no HTTP request (issue 1015). Fails loudly when counting is off, so a test cannot pass on 0.
 */
export async function countQueries<T>(
  run: () => Promise<T>,
): Promise<{ result: T; queries: number; sql: string[] }> {
  if (!enabled()) throw new Error('countQueries needs QUERY_COUNT=1 set before Payload starts')
  const counter = { queries: 0, sql: [] as string[] }
  const result = await state().storage.run(counter, run)
  return { result, ...counter }
}

/** Start one counter per HTTP request and log each request's count when it closes. Once per process. */
export function watchRequestQueries(logger: Payload['logger']): void {
  if (!enabled()) return
  const current = state()
  if (current.watching) return
  current.watching = true
  subscribe('http.server.request.start', (message) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse }
    const path = (request.url ?? '').split('?')[0]
    // Static files run no queries; leave them out of the log.
    if (path.startsWith('/_next/')) return
    const counter: Counter = { queries: 0 }
    // Node publishes this event just before it emits `request` in the same synchronous step, so the
    // app's handler and everything it awaits run inside this store.
    current.storage.enterWith(counter)
    const started = performance.now()
    const header = request.headers[BENCH_ID_HEADER]
    const benchId = typeof header === 'string' && BENCH_ID.test(header) ? header : undefined
    response.once('close', () => {
      // The path only: a query string may carry a token.
      logger.info(
        {
          method: request.method,
          path,
          status: response.statusCode,
          queries: counter.queries,
          ms: Math.round(performance.now() - started),
          ...(benchId ? { benchId } : {}),
        },
        'query count',
      )
    })
  })
}
