import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { APIError, type PayloadRequest } from 'payload'
import { positiveIntEnv } from './env'

type Tracking = { clients: Map<string, string> }
const KEY = Symbol.for('lesson3.loginClients')
const REQUEST_TOKEN = 'x-lesson3-login-request'
type Capacity = { active: Set<string>; total: number }
const CAPACITY = Symbol.for('lesson3.loginCapacity')
const globals = globalThis as unknown as Record<symbol, Capacity | undefined>
// Share admission state even if Next loads this module in separate server chunks.
const capacity = (globals[CAPACITY] ??= { active: new Set(), total: 0 })

/**
 * The unit a budget belongs to. One IPv6 subscriber is routinely handed a whole /64, so keying the
 * full address would let a single connection mint fresh budgets at will; group it by /64 instead.
 */
export function clientKey(address: string): string {
  if (isIP(address) !== 6) return address
  let ip = address.split('%')[0].toLowerCase()
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip)
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number)
    ip = `${ip.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail === undefined ? [] : tail ? tail.split(':') : []
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':')}::/64`
}

/**
 * The address this HTTP request came from: the socket's own peer, or the caller a trusted proxy
 * (`AUTH_TRUSTED_PROXY_CIDRS`) named (`scripts/login-client.mjs`). Undefined without the tracker.
 */
export function requestClient(headers: Pick<Headers, 'get'> | undefined): string | undefined {
  const tracking = (globalThis as unknown as Record<symbol, Tracking | undefined>)[KEY]
  const token = headers?.get(REQUEST_TOKEN)
  return token ? tracking?.clients.get(token) : undefined
}

export function loginClient(req: PayloadRequest, target: string): string {
  const token = req.headers?.get(REQUEST_TOKEN)
  const client = requestClient(req.headers)
  if (client) return createHash('sha256').update(clientKey(client)).digest('hex')
  // In-process scripts are trusted callers, not anonymous HTTP requests. Reauthentication passes
  // the original headers so a web caller cannot use this fallback through the settings endpoint.
  if (req.payloadAPI === 'local' && !token) {
    return `local:${createHash('sha256').update(target).digest('hex')}`
  }
  throw new APIError('Sign-in is unavailable — the server needs its client-address tracker.', 503)
}

/** No queues and no leaked capacity, even when authentication throws or the caller disconnects. */
export async function withLoginCapacity<T>(
  req: PayloadRequest,
  target: string,
  work: () => Promise<T>,
  options?: { perTarget: boolean },
): Promise<T> {
  const client = loginClient(req, target)
  // Teachers can share a school network while claiming different codes. The total cap still
  // applies to all sign-ins. One client can claim up to two different accounts at a time.
  const prefix = `${client}:`
  const key = options?.perTarget
    ? prefix + createHash('sha256').update(target).digest('hex')
    : client
  if (
    capacity.active.has(key) ||
    (options?.perTarget &&
      [...capacity.active].filter((active) => active.startsWith(prefix)).length >= 2)
  )
    throw new APIError('Sign-in is busy — please try again shortly.', 429)
  if (capacity.total >= positiveIntEnv('LOGIN_MAX_CONCURRENT', 4)) {
    throw new APIError('Sign-in is busy — please try again shortly.', 503)
  }
  capacity.active.add(key)
  capacity.total++
  try {
    return await work()
  } finally {
    capacity.active.delete(key)
    capacity.total--
  }
}
