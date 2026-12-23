/**
 * The body limit on Payload's own REST routes (issue 1182), applied by the REST gate
 * (`app/(payload)/api/[...slug]/route.ts`).
 *
 * Payload has no limit for a JSON body: it reads the whole of it into memory, and does so before it
 * checks who may write. (Its multipart uploads do have limits.) Lesson3's own endpoints read their
 * bodies through their own limits, some far larger than this one (a setup ZIP), so they are left alone.
 */
import type { Plugin, SanitizedConfig } from 'payload'

import { PREFERENCES_SLUG } from '../access/generatedSurfaces'

/** The same size as an unsaved-draft or preview body: a whole lesson plan fits, with room to spare. */
export const MAX_REST_BODY_BYTES = 4_000_000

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

/** Payload runs such a POST as a GET, and reads its body itself before it looks for the endpoint. */
const isReadByPost = ({ headers, method }: Request): boolean =>
  method === 'POST' &&
  (headers.get('X-Payload-HTTP-Method-Override') === 'GET' ||
    headers.get('X-HTTP-Method-Override') === 'GET')

/** The content type as Payload compares it when it chooses how to read a body. */
const contentType = ({ headers }: Request): string =>
  (headers.get('Content-Type') ?? '').split(';', 1)[0]

/** `slug` is the route's own parameter, which is what Payload finds the endpoint from. */
function isLimited(request: Request, slug: string[], config: SanitizedConfig): boolean {
  if (isReadByPost(request)) return true
  const { method } = request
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
  // An upload is left to the limits of Payload's multipart reader, which a DELETE never reaches.
  return !(collection?.upload && method !== 'DELETE' && contentType(request).includes('multipart/'))
}

/**
 * Will Payload read this body? The conditions are those of the installed `handleEndpoints` and
 * `addDataAndFileToRequest`. Any other body is ignored and the endpoint runs without it, so only a
 * count made beforehand can stop a DELETE from deleting. Saving a preference reads every type.
 */
function payloadReads(request: Request, slug: string[]): boolean {
  if (isReadByPost(request)) {
    return ['application/json', 'application/x-www-form-urlencoded'].includes(
      request.headers.get('Content-Type') ?? '',
    )
  }
  if (request.method === 'DELETE') return false
  const type = contentType(request)
  return type === 'application/json' || type.includes('multipart/') || slug[0] === PREFERENCES_SLUG
}

/**
 * Passes `body` on unbuffered. At the first chunk over the limit it calls `onTooLarge` and stops there
 * for good: it does not fail, because Payload's preference routes ignore a failed read and would save
 * an empty value. The source is not cancelled either: that can close the socket before the 413 is
 * sent (`readBoundedBody` in endpoints/respond.ts).
 */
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
          return new Promise<never>(() => {})
        }
        controller.enqueue(value)
      },
      cancel: (reason) => reader.cancel(reason),
    },
    // Read nothing until Payload asks for it.
    { highWaterMark: 0 },
  )
}

type Handler = (request: Request) => Promise<Response>

const tooLarge = () =>
  Response.json(
    { errors: [{ message: 'Request body too large' }] },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  )

function runLimited(
  request: Request,
  source: ReadableStream<Uint8Array>,
  slug: string[],
  handler: Handler,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const body = countedBody(source, () => resolve(tooLarge()))
    const run = async () => {
      const reads = payloadReads(request, slug)
      if (!reads) await body.pipeTo(new WritableStream())
      // From its parts, because Next.js's request cannot be copied (see `classroomServerCall`).
      const init = {
        method: request.method,
        headers: request.headers,
        body: reads ? body : undefined,
        signal: request.signal,
        duplex: 'half',
      }
      return handler(new Request(request.url, init))
    }
    run().then(resolve, reject)
  })
}

/** Runs `handler` on the request, answering 413 instead when a limited body is too large. */
export async function withRestBodyLimit(
  request: Request,
  slug: string[],
  config: SanitizedConfig,
  handler: Handler,
): Promise<Response> {
  let response: Response
  if (!request.body || !isLimited(request, slug, config)) response = await handler(request)
  else if (Number(request.headers.get('Content-Length')) > MAX_REST_BODY_BYTES)
    response = tooLarge()
  else response = await runLimited(request, request.body, slug, handler)

  // Whoever refused it, here or an endpoint's own limit, left the rest of the body unread, so the
  // connection cannot be used again. Unless told, the client's next request can stall or be reset.
  if (response.status === 413) response.headers.set('Connection', 'close')
  return response
}
