/**
 * The first check on the port only the school server can reach (`serverOnlyPort.ts`; issue 1090). Docker
 * hands a call to a port published on the server's loopback address to the container from the container
 * network's gateway; without Docker it comes from a loopback address. All of these must hold:
 *
 * 1. The caller's address is this server: the same address the sign-in limits use
 *    (`requestClient`), so `AUTH_TRUSTED_PROXY_CIDRS` counts and a header from anyone else does not.
 *    This turns away the other containers.
 * 2. Every address in `X-Forwarded-For` is this server too, WHETHER OR NOT the proxy is trusted, and
 * 3. no other header a proxy adds is present: a proxy on the server passes on somebody else's request.
 * 4. `Host` is a loopback name. A browser cannot forge it, so a page from another website that points
 *    its own name at 127.0.0.1 gets nothing.
 *
 * ⚑ NEVER ENOUGH ON THE MAIN PORT. There a device on the school network can arrive from the gateway too,
 * and a program can write any `Host`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'

import { requestClient } from './loginProtection'

const PROXY_HEADERS = ['forwarded', 'via', 'x-real-ip', 'cf-connecting-ip']
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i

const plainAddress = (address: string): string => address.trim().replace(/^::ffff:(?=\d+\.)/i, '')

const isLoopback = (address: string): boolean =>
  address === '::1' || (isIP(address) === 4 && address.startsWith('127.'))

/** The default gateway in Linux's `/proc/net/route` (little-endian hex), or null. */
export function defaultGateway(routes: string): string | null {
  for (const line of routes.split('\n').slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/)
    if (destination !== '00000000' || !/^[0-9a-f]{8}$/i.test(gateway ?? '')) continue
    if (gateway === '00000000') continue
    return Buffer.from(gateway, 'hex').reverse().join('.')
  }
  return null
}

/**
 * The gateway, only inside a Docker container: on a plain machine the default gateway is the school's
 * router, not this server. Unreadable means no gateway, so only loopback counts.
 */
function dockerGateway(): string | null {
  try {
    return existsSync('/.dockerenv')
      ? defaultGateway(readFileSync('/proc/net/route', 'utf8'))
      : null
  } catch {
    return null
  }
}

export function isFromThisServer(
  headers: Pick<Headers, 'get' | 'has'>,
  gateway: string | null = dockerGateway(),
): boolean {
  const isThisServer = (address: string) => isLoopback(address) || address === gateway
  const client = requestClient(headers)
  if (!client || !isThisServer(client)) return false
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded !== null && !forwarded.split(',').map(plainAddress).every(isThisServer))
    return false
  if (PROXY_HEADERS.some((name) => headers.has(name))) return false
  return LOOPBACK_HOST.test(headers.get('host') ?? '')
}
