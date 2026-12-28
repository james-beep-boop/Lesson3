/**
 * QUERY_COUNT=1 per-request SQL query count (`lib/queryCount.ts`, issue 948).
 *
 * Off (the default) it must add no work: no Drizzle logger (so the Postgres adapter runs exactly as
 * before), no subscriber on Node's HTTP channel and no shared state. On, each request counts only its
 * own queries, across awaits and alongside another request, and logs one line when it closes.
 *
 * ⚑ The tests run in order: the "off" one must come before anything turns counting on, because the
 * HTTP subscriber stays for the life of the process, as it does in the app.
 */
import { channel } from 'node:diagnostics_channel'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Payload } from 'payload'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import {
  BENCH_ID_HEADER,
  countQueries,
  currentQueryCount,
  queryCountLogger,
  watchRequestQueries,
} from '@/lib/queryCount'
import { startRenderTimings } from '@/lib/renderTimings'

const requestStart = channel('http.server.request.start')
const KEY = Symbol.for('lesson3.queryCount')

function recordingLogger() {
  const lines: { fields: Record<string, unknown>; message: string }[] = []
  const logger = {
    info: (fields: Record<string, unknown>, message: string) => lines.push({ fields, message }),
  } as unknown as Payload['logger']
  return { logger, lines }
}

afterEach(() => vi.unstubAllEnvs())

describe('query count: off by default', () => {
  it('gives the Postgres adapter no logger, subscribes to nothing and keeps no state', () => {
    for (const value of [undefined, '', '0', 'true']) {
      if (value === undefined) delete process.env.QUERY_COUNT
      else vi.stubEnv('QUERY_COUNT', value)
      const { logger, lines } = recordingLogger()
      expect(queryCountLogger()).toBeUndefined()
      watchRequestQueries(logger)
      expect(requestStart.hasSubscribers).toBe(false)
      expect((globalThis as Record<symbol, unknown>)[KEY]).toBeUndefined()
      expect(currentQueryCount()).toBeUndefined()
      expect(lines).toEqual([])
    }
  })

  it('refuses to count a test run, so a query-count test cannot pass on zero', async () => {
    delete process.env.QUERY_COUNT
    const run = vi.fn(async () => 'page')
    await expect(countQueries(run)).rejects.toThrow('QUERY_COUNT=1')
    expect(run).not.toHaveBeenCalled()
    expect((globalThis as Record<symbol, unknown>)[KEY]).toBeUndefined()
  })
})

describe('query count: wiring', () => {
  it('is the Postgres adapter logger and is started in onInit, both gated by the same flag', () => {
    const config = readFileSync(new URL('../../src/payload.config.ts', import.meta.url), 'utf8')
    const adapter = config.slice(config.indexOf('db: postgresAdapter('))
    expect(adapter).toMatch(
      /^db: postgresAdapter\(\{\s+pool: \{[^}]*\},[^]*?logger: queryCountLogger\(\),/,
    )
    expect(config).toContain('watchRequestQueries(payload.logger)')
  })
})

describe('query count: QUERY_COUNT=1', () => {
  let server: Server | undefined
  afterAll(() => server?.close())

  it('counts each request on its own and logs it when the response closes', async () => {
    vi.stubEnv('QUERY_COUNT', '1')
    const { logger, lines } = recordingLogger()
    const drizzle = queryCountLogger()!
    watchRequestQueries(logger)
    watchRequestQueries(logger) // a second call must not log every request twice
    expect(requestStart.hasSubscribers).toBe(true)

    // Outside any request (the job runner, start-up) a query is not counted anywhere.
    drizzle.logQuery('select 1', [])
    expect(currentQueryCount()).toBeUndefined()

    const seenInRender: number[] = []
    server = createServer(async (request, response) => {
      const queries = Number(new URL(request.url!, 'http://x').searchParams.get('queries'))
      for (let index = 0; index < queries; index++) {
        // Queries after awaits, timers and in parallel all belong to this request.
        await sleep(index % 3)
        await Promise.all([Promise.resolve().then(() => drizzle.logQuery('select', []))])
      }
      if (request.url!.startsWith('/render')) {
        vi.stubEnv('RENDER_TIMINGS', '1')
        startRenderTimings('/render').report(logger)
        seenInRender.push(currentQueryCount()!)
      }
      response.end('ok')
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const get = (path: string, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${port}${path}`, { headers }).then((response) => response.text())

    await Promise.all([
      get('/page-a?queries=7&token=secret', { [BENCH_ID_HEADER]: 'run-1' }),
      get('/page-b?queries=3', { [BENCH_ID_HEADER]: 'bad id with spaces' }),
      get('/_next/static/chunk.js?queries=2'),
    ])
    await get('/render?queries=4')
    await sleep(50) // the 'close' event follows the last byte

    const counts = lines.filter(({ message }) => message === 'query count')
    const byPath = Object.fromEntries(counts.map(({ fields }) => [fields.path, fields]))
    expect(Object.keys(byPath).sort()).toEqual(['/page-a', '/page-b', '/render'])
    expect(byPath['/page-a']).toMatchObject({ method: 'GET', status: 200, queries: 7 })
    expect(byPath['/page-a'].benchId).toBe('run-1')
    expect(byPath['/page-b']).toMatchObject({ queries: 3 })
    expect(byPath['/page-b']).not.toHaveProperty('benchId')
    expect(byPath['/render']).toMatchObject({ queries: 4 })
    expect(counts).toHaveLength(3)

    const render = lines.find(({ message }) => message === 'render timings')
    expect(render?.fields).toMatchObject({ route: '/render', queries: 4 })
    expect(seenInRender).toEqual([4])
  })
})

describe('query count: one run outside a request (integration tests)', () => {
  it('counts only the queries of its own run, across awaits and in parallel', async () => {
    vi.stubEnv('QUERY_COUNT', '1')
    const drizzle = queryCountLogger()!
    const query = async (n: number) => {
      for (let index = 0; index < n; index++) {
        await sleep(index % 2)
        drizzle.logQuery('select', [])
      }
    }
    const [a, b] = await Promise.all([
      countQueries(async () => {
        await Promise.all([query(2), query(3)])
        return 'a'
      }),
      countQueries(() => query(4)),
    ])
    // And the text of each one.
    expect(a).toEqual({ result: 'a', queries: 5, sql: Array(5).fill('select') })
    expect(b.queries).toBe(4)
    // Outside a run nothing is counted.
    drizzle.logQuery('select', [])
    expect(currentQueryCount()).toBeUndefined()
  })
})
