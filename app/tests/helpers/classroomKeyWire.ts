/**
 * Requests with Classroom Navigator's school key, for `tests/http`.
 *
 * ⚑ "FROM THE SCHOOL SERVER ITSELF" is the port Docker publishes on the server's loopback address alone
 * (`lib/serverOnlyPort.ts`). The test runner reaches it over the Compose network, which
 * `docker-compose.test.yml` trusts as a proxy, so it names the caller with `X-Forwarded-For: 127.0.0.1`
 * and a loopback `Host`. The same request on the main port is a device that forges both. What the
 * published ports really let through, from the server and from its network address, is checked in
 * `scripts/test-restore-db-stack.sh`. `fetch` cannot set `Host`, so this uses `node:http`.
 */
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'

import { sql } from '@payloadcms/db-postgres'
import { expect } from 'vitest'

import { drizzleOf } from './db'
import { HTTP_BASE } from './httpWire'

export const MAKE = '/api/v1/classroom/key'

export type Headers = Record<string, string>
export type Answer = { status: number; headers: IncomingHttpHeaders; text: string }

const SERVER: Headers = { Host: '127.0.0.1:13001', 'X-Forwarded-For': '127.0.0.1' }
const SERVER_ONLY = new URL(HTTP_BASE)
SERVER_ONLY.port = '13001'
export const MAIN = new URL(HTTP_BASE)
export const cookie = (token: string): Headers => ({ Cookie: `payload-token=${token}` })
export const withKey = (key: string): Headers => ({
  Authorization: `classroom-keys API-Key ${key}`,
})

/** One request, from the server itself unless `headers` or `base` says otherwise. */
export function send(
  method: string,
  path: string,
  headers: Headers = {},
  body?: unknown,
  base = SERVER_ONLY,
): Promise<Answer> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: base.hostname,
        port: base.port || 80,
        path,
        method,
        headers: {
          ...SERVER,
          ...(payload === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          ...headers,
        },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (text += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

/** Make the school key from the server itself; it replaces any earlier one. */
export async function makeClassroomKey(siteAdminToken: string): Promise<string> {
  const res = await send('POST', MAKE, cookie(siteAdminToken))
  expect(res.status, res.text).toBe(201)
  return (JSON.parse(res.text) as { key: string }).key
}

export const removeClassroomKeys = (payload: Parameters<typeof drizzleOf>[0]) =>
  drizzleOf(payload).execute(sql`DELETE FROM classroom_keys`)
