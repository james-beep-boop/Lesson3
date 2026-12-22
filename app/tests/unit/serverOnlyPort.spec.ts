/**
 * The port only the school server can reach (issue 1090, `lib/serverOnlyPort.ts`), over real sockets:
 * what it passes on, what it turns away, and that the app can tell its requests from any others. That
 * Docker publishes it on the server's loopback address alone, and what a device on the network gets, is
 * proved on a real stack in `scripts/test-restore-db-stack.sh`.
 */
import { readFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { installLoginClientTracking } from '../../scripts/login-client.mjs'
import {
  cameByServerOnlyPort,
  SERVER_ONLY_PORT,
  startServerOnlyPort,
} from '../../src/lib/serverOnlyPort'

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string }
const portOf = (server: Server) => (server.address() as AddressInfo).port
const listening = (server: Server) =>
  server.listening ? undefined : new Promise((resolve) => server.once('listening', resolve))

let app: Server
let serverOnly: Server
let seen: Seen[] = []

beforeAll(async () => {
  installLoginClientTracking('')
  // The app's own port: notes each request and answers with two cookies, as a sign-out does.
  app = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body })
      res.writeHead(201, { 'Set-Cookie': ['a=1', 'b=2'], 'Content-Type': 'text/plain' })
      res.end('made')
    })
  }).listen(0, '127.0.0.1')
  await listening(app)
  serverOnly = startServerOnlyPort(0, () => portOf(app))
  await listening(serverOnly)
})
afterAll(() => {
  app.close()
  serverOnly.close()
})
beforeEach(() => {
  seen = []
})

function send(port: number, headers: Record<string, string> = {}, body = '') {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>(
    (resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, method: 'POST', path: '/api/v1/classroom/key?x=1', headers },
        (res) => {
          let text = ''
          res.on('data', (chunk) => (text += chunk))
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }))
        },
      )
      req.on('error', reject)
      req.end(body)
    },
  )
}
const passed = (headers: IncomingHttpHeaders) =>
  cameByServerOnlyPort({ get: (name) => headers[name]?.toString() ?? null })

it('passes a request and its answer on whole, marked as come by this port', async () => {
  const res = await send(portOf(serverOnly), { Cookie: 'payload-token=abc' }, '{"a":1}')
  expect(res).toMatchObject({ status: 201, text: 'made' })
  expect(res.headers['set-cookie']).toEqual(['a=1', 'b=2'])
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({
    method: 'POST',
    url: '/api/v1/classroom/key?x=1',
    body: '{"a":1}',
    headers: { cookie: 'payload-token=abc' },
  })
  expect(passed(seen[0]!.headers)).toBe(true)
  // The pass never leaves the server.
  expect(JSON.stringify(res)).not.toContain(String(seen[0]!.headers['x-lesson3-server-only']))
})

it('does not take a request on the app’s own port for one of these, whatever it says', async () => {
  await send(portOf(app), { Host: '127.0.0.1:13001', 'X-Forwarded-For': '127.0.0.1' })
  await send(portOf(app), { 'X-Lesson3-Server-Only': 'a guess' })
  expect(seen.map(({ headers }) => passed(headers))).toEqual([false, false])
})

it.each<Record<string, string>>([
  { 'X-Forwarded-For': '192.168.1.20' },
  { Via: '1.1 proxy' },
  { Host: 'ares.local:13001' },
])('turns away a request with %o before the app sees it', async (headers) => {
  const res = await send(portOf(serverOnly), headers)
  expect(res.status).toBe(403)
  expect(JSON.parse(res.text)).toEqual({ error: 'not_from_server' })
  expect(res.headers['cache-control']).toBe('no-store')
  expect(seen).toEqual([])
})

it('answers 502 when the app does not answer', async () => {
  const port = startServerOnlyPort(0, () => 1)
  await listening(port)
  try {
    expect((await send(portOf(port))).status).toBe(502)
  } finally {
    port.close()
  }
})

it('says so and leaves the app running when its port is taken', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const second = startServerOnlyPort(portOf(serverOnly))
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce())
  expect(second.listening).toBe(false)
  expect((await send(portOf(serverOnly))).status).toBe(201)
  error.mockRestore()
})

it('is published on the server’s loopback address alone', () => {
  const root = process.env.LESSON3_REPO_ROOT ?? join(__dirname, '..', '..', '..')
  const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8')
  const published = compose.match(new RegExp(`^ *- ".*:${SERVER_ONLY_PORT}"$`, 'gm'))
  expect(published?.map((line) => line.trim())).toEqual([
    `- "127.0.0.1:1\${LESSON3_HTTP_PORT:-3001}:${SERVER_ONLY_PORT}"`,
  ])
})
