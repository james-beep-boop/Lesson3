/**
 * The port only the school server itself can reach (issue 1090; contract
 * `docs/CLASSROOM-MANAGER-API.md` §7, SPEC §8). Classroom Navigator's school key is made and used
 * only through it.
 *
 * ⚑ WHY A SECOND PORT. The main port is published to the school network, and Docker can show a device
 * there (over IPv6, or behind a Wi-Fi hotspot the server runs) as the same gateway address a call from
 * the server itself has. Nothing in such a request says where it began. This port is published on the
 * server's loopback address alone (`127.0.0.1:…:13001` in `docker-compose.yml` and
 * `deploy/online/compose.template.yaml`), so the operating system refuses everyone else.
 *
 * It passes each request to the app's own port with a pass that this process made up and never shows,
 * so the app knows how the request came in. A caller who sends that header on the main port has to
 * guess 32 random bytes. `isFromThisServer` is asked first: it turns away the app's own Docker network,
 * and a reverse proxy someone points at this port by mistake.
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { pipeline } from 'node:stream'

import { isFromThisServer } from './fromThisServer'
import { CLASSROOM_APP_NAME } from './productName'

export const SERVER_ONLY_PORT = 13001
const PASS_HEADER = 'x-lesson3-server-only'

// Next.js loads this file separately for start-up and for the routes, in one process.
const PASS = Symbol.for('lesson3.serverOnlyPass')
const globals = globalThis as unknown as Record<symbol, string | undefined>

export const cameByServerOnlyPort = (headers: Pick<Headers, 'get'>): boolean =>
  globals[PASS] !== undefined && headers.get(PASS_HEADER) === globals[PASS]

/** `appPort` is read for each request: `next dev` sets `PORT` only once it listens. */
export function startServerOnlyPort(
  port: number = SERVER_ONLY_PORT,
  appPort: () => number = () => Number(process.env.PORT) || 3000,
): Server {
  const pass = (globals[PASS] ??= randomBytes(32).toString('hex'))
  const server = createServer((req, res) => {
    const refuse = (status: number, error: string) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ error }))
    }
    const { headers } = req
    const allowed = isFromThisServer({
      get: (name) => headers[name]?.toString() ?? null,
      has: (name) => headers[name] !== undefined,
    })
    if (!allowed) return refuse(403, 'not_from_server')

    const forwarded = request(
      {
        host: '127.0.0.1',
        port: appPort(),
        method: req.method,
        path: req.url,
        headers: { ...headers, [PASS_HEADER]: pass },
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        pipeline(answer, res, () => {})
      },
    )
    forwarded.on('error', () => {
      if (res.headersSent) res.destroy()
      else refuse(502, 'unavailable')
    })
    res.on('close', () => forwarded.destroy())
    req.pipe(forwarded)
  })
  server.on('error', (error) =>
    console.error(
      `${CLASSROOM_APP_NAME}’s port could not open; its school key will not work.`,
      error,
    ),
  )
  // In a container Docker decides who can reach it; without one, loopback keeps the network out.
  server.listen(port, existsSync('/.dockerenv') ? '0.0.0.0' : '127.0.0.1')
  return server
}
