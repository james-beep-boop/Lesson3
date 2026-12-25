/**
 * Request stand-ins for the DB-free body-guard unit specs.
 *
 * Dependency-free on purpose: these are used from `vitest.unit.config.mts` specs, which boot no
 * Payload and open no database.
 */

/** Request properties backed by a real JSON byte stream for custom endpoint tests. */
export function jsonBody(value: unknown, contentLength?: number) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (contentLength !== undefined) headers.set('Content-Length', String(contentLength))
  const source = new Request('http://lesson3.local', {
    method: 'POST',
    body: JSON.stringify(value),
    headers,
  })
  return { headers: source.headers, body: source.body }
}

/**
 * The status an APIError carries, or `undefined` when the call resolved.
 *
 * Kept because the guards throw Payload's `APIError` rather than rejecting with a plain value, and
 * asserting `.status` is what distinguishes a 413 from a 400 that happens to also throw.
 */
export const statusOf = async (run: () => unknown): Promise<number | undefined> => {
  try {
    await run()
    return undefined
  } catch (e) {
    return (e as { status?: number }).status
  }
}
