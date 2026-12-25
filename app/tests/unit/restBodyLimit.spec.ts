/**
 * The body limit on Payload's own REST routes (`src/lib/restBodyLimit.ts`, issue 1182), against the
 * BUILT config: which routes it covers is decided from there. The wire proof is in
 * tests/http/discussions.http.spec.ts and tests/http/supportingFiles.http.spec.ts.
 */
import type { Endpoint, SanitizedConfig } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { MAX_REST_BODY_BYTES, withRestBodyLimit } from '../../src/lib/restBodyLimit'

const CHUNK = new Uint8Array(1_000_000)
const JSON_TYPE = { 'Content-Type': 'application/json' }
const MULTIPART = { 'Content-Type': 'multipart/form-data; boundary=x' }

let config: SanitizedConfig
// Importing the whole Payload config can cross vitest's 5 s default (see generatedSurfaces.spec.ts).
beforeAll(async () => {
  config = await (await import('../../src/payload.config')).default
}, 30_000)

/** A request with a chunked body of `chunks` megabytes, wrapped as Next.js hands it to a route. */
function streamed(path: string, chunks: number, headers: HeadersInit, method = 'POST') {
  let sent = 0
  const cancel = vi.fn()
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (sent++ < chunks) controller.enqueue(CHUNK)
    else controller.close()
  })
  const init = {
    method,
    headers,
    body: new ReadableStream({ pull, cancel }, { highWaterMark: 0 }),
    duplex: 'half',
  }
  const request = new Proxy(new Request(`http://school.example.test/api${path}`, init), {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { request, pull, cancel }
}

const readAll = async (request: Request) =>
  Response.json({ bytes: (await request.arrayBuffer()).byteLength })

const send = (request: Request, path: string, handler = readAll) =>
  withRestBodyLimit(request, path.split('/').filter(Boolean), config, handler)

const status = async (path: string, headers: HeadersInit = JSON_TYPE, method = 'POST') =>
  (await send(streamed(path, 5, headers, method).request, path)).status

describe("Payload's own routes", () => {
  it.each([
    ['POST', '/discussion-topics'],
    ['PATCH', '/discussion-topics'],
    ['PATCH', '/lesson-bundle-versions/7'],
    ['POST', '/lesson-plans/access/7'],
    ['POST', '/users/reset-password'],
    ['POST', '/globals/system-settings'],
    ['POST', '/supporting-files'],
    // Collections Payload adds itself, one of them with endpoints of its own.
    ['POST', '/payload-preferences/nav'],
    ['POST', '/payload-locked-documents'],
  ])('refuses %s %s past the limit', async (method, path) => {
    expect(await status(path, JSON_TYPE, method)).toBe(413)
  })

  it('refuses on Content-Length without calling Payload or reading the body', async () => {
    const { request, pull } = streamed('/discussion-topics', 5, {
      ...JSON_TYPE,
      'Content-Length': String(MAX_REST_BODY_BYTES + 1),
    })
    const handler = vi.fn(readAll)
    expect((await send(request, '/discussion-topics', handler)).status).toBe(413)
    expect(handler).not.toHaveBeenCalled()
    expect(pull).not.toHaveBeenCalled()
  })

  it('stops at the first chunk over the limit, and leaves the socket open for the answer', async () => {
    const { request, pull, cancel } = streamed('/discussion-topics', 50, JSON_TYPE)
    const response = await send(request, '/discussion-topics')
    expect(response.status).toBe(413)
    expect(response.headers.get('connection')).toBe('close')
    expect(await response.json()).toEqual({ errors: [{ message: 'Request body too large' }] })
    expect(pull).toHaveBeenCalledTimes(5)
    expect(cancel).not.toHaveBeenCalled()
  })

  // As Payload's preference routes do: a failed read becomes an empty value, which is then saved.
  it.each(['/payload-preferences/nav', '/discussion-topics'])(
    'never lets %s carry on after a read that was refused',
    async (path) => {
      const save = vi.fn()
      const { request } = streamed(path, 5, JSON_TYPE)
      const response = await send(request, path, async (limited) => {
        await limited.json().catch(() => ({}))
        save()
        return new Response(null)
      })
      expect(response.status).toBe(413)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(save).not.toHaveBeenCalled()
    },
  )

  it('passes on a body exactly at the limit, with the method, address and headers', async () => {
    const path = '/discussion-topics'
    const { request } = streamed(path, 4, {
      ...JSON_TYPE,
      Cookie: 'payload-token=abc',
      Origin: 'http://school.example.test',
      'Sec-Fetch-Site': 'same-origin',
    })
    const response = await send(request, path, async (limited) => {
      expect(limited.method).toBe('POST')
      expect(limited.url).toBe(request.url)
      expect([...limited.headers]).toEqual([...request.headers])
      return readAll(limited)
    })
    expect(await response.json()).toEqual({ bytes: MAX_REST_BODY_BYTES })
  })

  it("keeps an error that is not the limit's", async () => {
    const { request } = streamed('/discussion-topics', 1, JSON_TYPE)
    const failing = () => Promise.reject(new Error('database is down'))
    await expect(send(request, '/discussion-topics', failing)).rejects.toThrow('database is down')
  })

  it('passes a request with no body on untouched', async () => {
    const request = new Request('http://school.example.test/api/users/logout', { method: 'POST' })
    const handler = vi.fn(async (_request: Request) => new Response(null))
    await send(request, '/users/logout', handler)
    expect(handler.mock.lastCall![0]).toBe(request)
  })
})

// Payload runs these endpoints without looking at the body, so a count during the read never happens.
describe('a body Payload ignores', () => {
  const TEXT = { 'Content-Type': 'text/plain' }
  const IGNORED: [string, string, Record<string, string>][] = [
    ['DELETE', '/supporting-files/7', JSON_TYPE],
    ['DELETE', '/supporting-files/7', MULTIPART],
    ['DELETE', '/lesson-plans', JSON_TYPE],
    ['DELETE', '/payload-preferences/nav', JSON_TYPE],
    ['POST', '/lesson-plans/7/duplicate', TEXT],
    ['POST', '/users/logout', {}],
    ['PATCH', '/lesson-plans/7', { 'Content-Type': 'Application/JSON' }],
    ['POST', '/payload-jobs/run', { ...TEXT, 'X-HTTP-Method-Override': 'GET' }],
  ]

  it.each(IGNORED)('refuses %s %s (%j) before the endpoint runs', async (method, path, headers) => {
    const { request, pull } = streamed(path, 50, headers, method)
    const handler = vi.fn(async (_request: Request) => new Response(null))
    expect((await send(request, path, handler)).status).toBe(413)
    expect(pull).toHaveBeenCalledTimes(5)
    expect(handler).not.toHaveBeenCalled()
  })

  it.each(IGNORED)('still runs %s %s (%j) when it is small', async (method, path, headers) => {
    const { request } = streamed(path, 1, headers, method)
    const handler = vi.fn(async (_request: Request) => new Response(null))
    expect((await send(request, path, handler)).status).toBe(200)
    expect(handler).toHaveBeenCalledOnce()
    expect(handler.mock.lastCall![0].method).toBe(method)
  })

  it('does not count a preference as ignored, whatever its type: Payload reads them all', async () => {
    const path = '/payload-preferences/nav'
    const response = await send(streamed(path, 1, TEXT).request, path)
    expect(await response.json()).toEqual({ bytes: CHUNK.length })
  })
})

describe('multipart bodies', () => {
  it('are left to Payload’s upload limits on an upload collection only', async () => {
    expect(await status('/supporting-files', MULTIPART)).toBe(200)
    expect(await status('/supporting-files/7', MULTIPART, 'PATCH')).toBe(200)
    expect(await status('/discussion-topics', MULTIPART)).toBe(413)
  })
})

describe("Lesson3's own endpoints", () => {
  /** Every endpoint this project configures, by the address and method it answers. */
  const configured = () => {
    const at = (prefix: string, endpoints: false | Endpoint[]) =>
      (endpoints || [])
        .filter((endpoint) => endpoint.custom?.limitsOwnBody)
        .map(({ method, path }) => ({ method, path: prefix + path.replace(/:\w+/g, '7') }))
    return [
      ...at('', config.endpoints),
      ...config.collections.flatMap(({ slug, endpoints }) => at(`/${slug}`, endpoints)),
      ...config.globals.flatMap(({ slug, endpoints }) => at(`/globals/${slug}`, endpoints)),
    ].filter(({ method }) => method !== 'get')
  }

  it('get their request as it came, every one of them', async () => {
    const endpoints = configured()
    expect(endpoints).toEqual(
      expect.arrayContaining([
        // The setup ZIP, the update file and the folder import, all far over this limit.
        { method: 'post', path: '/setup' },
        { method: 'post', path: '/update-control/upload' },
        { method: 'post', path: '/ares-upload' },
        { method: 'post', path: '/lesson-bundle-versions/7/save-as-new' },
        { method: 'post', path: '/users/login' },
        { method: 'post', path: '/globals/system-settings/save' },
      ]),
    )
    for (const { method, path } of endpoints) {
      const { request } = streamed(path, 5, MULTIPART, method.toUpperCase())
      const handler = vi.fn(async (_request: Request) => new Response(null))
      expect((await send(request, path, handler)).status, `${method} ${path}`).toBe(200)
      expect(handler.mock.lastCall![0], `${method} ${path}`).toBe(request)
    }
  })

  it('close the connection when their own limit refuses a body', async () => {
    const path = '/lesson-bundle-versions/7/recovery'
    const refuse = async () => Response.json({}, { status: 413 })
    const response = await send(streamed(path, 5, JSON_TYPE).request, path, refuse)
    expect(response.headers.get('connection')).toBe('close')
  })

  // Payload reads such a body itself, before it looks for the endpoint.
  it.each(['X-Payload-HTTP-Method-Override', 'X-HTTP-Method-Override'])(
    'are limited when %s asks Payload to run the POST as a GET',
    async (name) => {
      expect(await status('/ares-upload', { ...JSON_TYPE, [name]: 'GET' })).toBe(413)
    },
  )
})
