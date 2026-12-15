import { headers } from 'next/headers'
import type { Payload } from 'payload'

/**
 * This server's own addresses for one page render: the host the reader used (as the browser sent it,
 * or as the school's proxy passed it on) and the configured `SERVER_URL`. `isOutsideAddress`
 * (`lib/outsideLink.ts`) treats a link to any of them as inside.
 */
export async function thisServerAddresses(payload: Payload): Promise<string[]> {
  const sent = await headers()
  return [sent.get('host'), sent.get('x-forwarded-host'), payload.config.serverURL].filter(
    (value): value is string => Boolean(value),
  )
}
