/**
 * "From the school server itself" (issue 1090, `lib/fromThisServer.ts`): the rule that decides where
 * Classroom Navigator's school key may be made and used. Every line of the rule has a case here
 * that passes only because of that line.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { defaultGateway, isFromThisServer } from '../../src/lib/fromThisServer'

const GATEWAY = '172.18.0.1'
const clients = new Map<string, string>()
;(globalThis as unknown as Record<symbol, unknown>)[Symbol.for('lesson3.loginClients')] = {
  clients,
}
afterEach(() => clients.clear())

/** A request the login-client tracker saw arriving from `client`, as Next.js hands it on. */
function from(client: string | null, headers: Record<string, string> = {}): Headers {
  if (client) clients.set('token', client)
  return new Headers({
    host: 'localhost:3001',
    ...(client ? { 'x-lesson3-login-request': 'token', 'x-forwarded-for': client } : {}),
    ...headers,
  })
}

describe('defaultGateway', () => {
  const HEADER = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n'

  it('reads the default route’s gateway, wherever it is in the table', () => {
    const local = 'eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n'
    const byDefault = 'eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\n'
    expect(defaultGateway(HEADER + byDefault + local)).toBe(GATEWAY)
    expect(defaultGateway(HEADER + local + byDefault)).toBe(GATEWAY)
  })

  it.each([
    ['an empty file', ''],
    ['no default route', `${HEADER}eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n`],
    ['a default route with no gateway', `${HEADER}eth0\t00000000\t00000000\t0001\t0\t0\t0\t0\n`],
    ['a line it cannot read', `${HEADER}eth0 00000000 nonsense\n\n`],
  ])('finds none in %s', (_label, table) => {
    expect(defaultGateway(table)).toBeNull()
  })
})

describe('isFromThisServer', () => {
  it.each([
    ['the Docker gateway', GATEWAY],
    ['loopback', '127.0.0.1'],
    ['another loopback address', '127.0.1.1'],
    ['IPv6 loopback', '::1'],
  ])('accepts %s', (_label, client) => {
    expect(isFromThisServer(from(client), GATEWAY)).toBe(true)
  })

  it('accepts the IPv4-in-IPv6 form Next.js puts in the header', () => {
    expect(
      isFromThisServer(from(GATEWAY, { 'x-forwarded-for': `::ffff:${GATEWAY}` }), GATEWAY),
    ).toBe(true)
  })

  it.each(['localhost', 'LOCALHOST:3001', '127.0.0.1:3001', '[::1]:3001'])(
    'accepts the Host %s',
    (host) => {
      expect(isFromThisServer(from(GATEWAY, { host }), GATEWAY)).toBe(true)
    },
  )

  it.each([
    ['a device on the school network', '192.168.1.20'],
    ['another container', '172.18.0.5'],
    ['an address that only starts like loopback', '127.example'],
    ['an IPv6 device', 'fe80::1'],
  ])('refuses %s, even when it says it is loopback', (_label, client) => {
    expect(isFromThisServer(from(client), GATEWAY)).toBe(false)
    expect(isFromThisServer(from(client, { 'x-forwarded-for': '127.0.0.1' }), GATEWAY)).toBe(false)
  })

  it('refuses the gateway address when there is no Docker gateway', () => {
    expect(isFromThisServer(from(GATEWAY), null)).toBe(false)
    expect(isFromThisServer(from('127.0.0.1'), null)).toBe(true)
  })

  it('refuses a request whose address nothing recorded', () => {
    expect(isFromThisServer(from(null), GATEWAY)).toBe(false)
    expect(isFromThisServer(from(null, { 'x-lesson3-login-request': 'forged' }), GATEWAY)).toBe(
      false,
    )
  })

  // A proxy on the server also arrives from the gateway. Untrusted, only the header names the visitor.
  it.each(['203.0.113.9', `203.0.113.9, ${GATEWAY}`, `${GATEWAY}, 203.0.113.9`, 'unknown', ''])(
    'refuses a visitor a proxy on the server passed on (X-Forwarded-For: "%s")',
    (forwarded) => {
      expect(isFromThisServer(from(GATEWAY, { 'x-forwarded-for': forwarded }), GATEWAY)).toBe(false)
    },
  )

  it.each(['forwarded', 'via', 'x-real-ip', 'cf-connecting-ip'])(
    'refuses a request carrying %s',
    (name) => {
      expect(isFromThisServer(from(GATEWAY, { [name]: '127.0.0.1' }), GATEWAY)).toBe(false)
    },
  )

  it.each([
    'ares.local:3001',
    '192.168.1.10:3001',
    'localhost.example.org',
    'example.org',
    'localhost@example.org',
    '',
  ])('refuses the Host "%s"', (host) => {
    expect(isFromThisServer(from(GATEWAY, { host }), GATEWAY)).toBe(false)
  })

  it('refuses a request with no Host', () => {
    const headers = from(GATEWAY)
    headers.delete('host')
    expect(isFromThisServer(headers, GATEWAY)).toBe(false)
  })
})
