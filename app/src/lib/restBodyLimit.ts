/**
 * The body limit on Payload's own REST routes (issue 1182), applied by the REST gate
 * (`app/(payload)/api/[...slug]/route.ts`).
 *
 * Payload has no limit for a JSON body: it reads the whole of it into memory, and does so before it
 * checks who may write. (Its multipart uploads do have limits.) Lesson3's own endpoints read their
 * bodies through their own limits, some far larger than this one (a setup ZIP), so they are left alone.
 */
import { APIError, type Plugin, type SanitizedConfig } from 'payload'

/** The same size as an unsaved-draft or preview body: a whole lesson plan fits, with room to spare. */
export const MAX_REST_BODY_BYTES = 4_000_000

const MESSAGE = 'Request body too large'

/**
 * Marks every endpoint this project configures. Plugins run BEFORE Payload adds its own endpoints to
 * the same lists, and nothing in the built config tells the two apart afterwards. An endpoint without
 * the mark is limited, so a new Payload route is covered without anyone listing it.
 */
export const markOwnEndpoints: Plugin = (config) => {
  for (const { endpoints } of [config, ...(config.collections ?? []), ...(config.globals ?? [])]) {
    for (const endpoint of endpoints || []) {
      endpoint.custom = { ...endpoint.custom, limitsOwnBody: true }
    }
  }
  return config
}

const samePath = (pattern: string, segments: string[]): boolean => {
  const parts = pattern.split('/').filter(Boolean)
  return (
    parts.length === segments.length &&
    parts.every((part, i) => part[0] === ':' || part.toLowerCase() === segments[i].toLowerCase())
  )
}

/** `slug` is the route's own parameter, which is what Payload finds the endpoint from. */
function isLimited(request: Request, slug: string[], config: SanitizedConfig): boolean {
  const { headers, method } = request
  // Payload reads the body of a POST marked as a GET itself, before it looks for the endpoint.
  if (
    method === 'POST' &&
    (headers.get('X-Payload-HTTP-Method-Override') === 'GET' ||
      headers.get('X-HTTP-Method-Override') === 'GET')
  ) {
    return true
  }
  const collection = config.collections.find((each) => each.slug === slug[0])
  const global =
    slug[0] === 'globals' ? config.globals.find((each) => each.slug === slug[1]) : undefined
  const { endpoints } = collection ?? global ?? config
  const path = slug.slice(collection ? 1 : global ? 2 : 0)
  const own = (endpoints || []).some(
    (endpoint) =>
      endpoint.custom?.limitsOwnBody === true &&
      endpoint.method === method.toLowerCase() &&
      samePath(endpoint.path, path),
  )
  if (own) return false
  // The same content-type test Payload uses to choose its multipart reader, which has upload limits.
  const [contentType] = (headers.get('Content-Type') ?? '').split(';', 1)
  return !(collection?.upload && contentType.includes('multipart/'))
}

/** Passes `body` on unbuffered, and fails it at the first chunk that crosses the limit. */
function countedBody(body: ReadableStream<Uint8Array>, onTooLarge: () => void) {
  const reader = body.getReader()
  let size = 0
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { value, done } = await reader.read()
        if (done) return controller.close()
        size += value.byteLength
        if (size > MAX_REST_BODY_BYTES) {
          onTooLarge()
          // The source is not cancelled: that can close the socket before the 413 is sent (respond.ts).
          throw new APIError(MESSAGE, 413)
        }
        controller.enqueue(value)
      },
      cancel: (reason) => reader.cancel(reason),
    },
    // Read nothing until Payload asks for it.
    { highWaterMark: 0 },
  )
}

/** Runs `handler` on the request, answering 413 instead when a limited body is too large. */
export async function withRestBodyLimit(
  request: Request,
  slug: string[],
  config: SanitizedConfig,
  handler: (request: Request) => Promise<Response>,
): Promise<Response> {
  if (!request.body || !isLimited(request, slug, config)) return handler(request)

  // The rest of the body is never read, so the connection cannot be used again. Without saying so, the
  // client's next request can fail with a connection reset.
  const refuse = () =>
    Response.json(
      { errors: [{ message: MESSAGE }] },
      { status: 413, headers: { 'Cache-Control': 'no-store', Connection: 'close' } },
    )
  if (Number(request.headers.get('Content-Length')) > MAX_REST_BODY_BYTES) return refuse()

  let tooLarge = false
  // From its parts, because Next.js's request cannot be copied (see `classroomServerCall`).
  const init = {
    method: request.method,
    headers: request.headers,
    body: countedBody(request.body, () => (tooLarge = true)),
    signal: request.signal,
    duplex: 'half',
  }
  try {
    const response = await handler(new Request(request.url, init))
    // Payload may report the failed read as another error, so the answer is decided here.
    return tooLarge ? refuse() : response
  } catch (error) {
    if (tooLarge) return refuse()
    throw error
  }
}
