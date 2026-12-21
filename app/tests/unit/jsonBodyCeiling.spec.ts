/**
 * The shared JSON body ceiling — `readJsonBody` (`src/endpoints/respond.ts`) and the rule that every
 * endpoint reading a body goes through it.
 *
 * WHY THIS FILE EXISTS. "No request may make the process allocate an unbounded body" was opt-in:
 * an author had to know to call `assertDeclaredBodyWithin` before `req.json()`. Two endpoints did
 * not — `emailVersion` (a body read after only the rate bucket) and `userAssignments` (a body read
 * before ANY authorization beyond "signed in", and with no rate bucket at all). Both were live for a
 * year and survived an audit. `markMessagesRead.ts` even carried a hand-written survey of which
 * siblings were guarded, and that survey was WRONG on the day it was written — which is the whole
 * argument for a structural guard over a documented one (`docs/archive/NEXT-SESSION.md`).
 *
 * Test both boundaries: an oversized declaration must cost zero reads, and an oversized stream
 * must stop at the first chunk that crosses the limit even without an accurate declaration.
 *
 * DB-free and Payload-boot-free → runs in `test:unit`.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'
import ts from 'typescript'

import { forgotPasswordQueuedEndpoint } from '../../src/endpoints/forgotPassword.js'
import { protectedLoginEndpoint } from '../../src/endpoints/login.js'
import {
  hasJsonContentType,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
} from '../../src/endpoints/respond.js'
import { MAX_MARK_READ_BODY_BYTES, readMarkReadIds } from '../../src/endpoints/markMessagesRead.js'
import { readEmailRecipient } from '../../src/endpoints/emailVersion.js'
import { readAssignmentBody } from '../../src/endpoints/userAssignments.js'
import { jsonBody, statusOf } from '../helpers/fakeReq.js'

const LOGIN_LIMIT = 16 * 1024
const encoder = new TextEncoder()

function streamedRequest(chunks: string[], headers: Headers) {
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    const next = chunks.shift()
    if (next === undefined) controller.close()
    else controller.enqueue(encoder.encode(next))
  })
  const init = {
    method: 'POST',
    headers,
    body: new ReadableStream({ pull }, { highWaterMark: 0 }),
    duplex: 'half',
  }
  return { req: new Request('http://lesson3.local', init), pull }
}

describe('account endpoints enforce actual request bytes', () => {
  const jsonType = 'application/json'
  const formType = 'multipart/form-data; boundary=maandalio'
  const cases = [
    { path: 'login', handler: protectedLoginEndpoint.handler, type: jsonType },
    { path: 'login', handler: protectedLoginEndpoint.handler, type: formType },
    { path: 'forgot-password', handler: forgotPasswordQueuedEndpoint.handler, type: jsonType },
    { path: 'forgot-password', handler: forgotPasswordQueuedEndpoint.handler, type: formType },
  ] as const

  describe.each(cases)('$path with $type', ({ handler, type }) => {
    it.each([null, '1'])(
      'stops at the first oversized chunk with Content-Length %s',
      async (length) => {
        const headers = new Headers({ 'Content-Type': type })
        if (length !== null) headers.set('Content-Length', length)
        const start =
          type === jsonType
            ? '{"padding":"'
            : '--maandalio\r\nContent-Disposition: form-data; name="_payload"\r\n\r\n{"padding":"'
        const end = type === jsonType ? '"}' : '"}\r\n--maandalio--\r\n'
        const chunks = [start + ' '.repeat(LOGIN_LIMIT - start.length - 1), 'é', end]
        const { req, pull } = streamedRequest(chunks, headers)

        expect(await statusOf(() => handler(req as never))).toBe(413)
        expect(pull).toHaveBeenCalledTimes(2)
        expect(req.body?.locked).toBe(false)

        // A later read of the same request must not consume the suffix the 413 left behind.
        expect(await statusOf(() => handler(req as never))).toBe(400)
        expect(pull).toHaveBeenCalledTimes(2)
      },
    )
  })
})

describe('forgot-password keeps its strict JSON errors', () => {
  it.each([
    ['{', 'Invalid JSON body.'],
    ['', 'Invalid JSON body.'],
    ['null', 'Missing email.'],
    ['{}', 'Missing email.'],
  ])('returns 400 for %j', async (body, message) => {
    const { req } = streamedRequest([body], new Headers({ 'Content-Type': 'application/json' }))
    await expect(forgotPasswordQueuedEndpoint.handler(req as never)).rejects.toMatchObject({
      status: 400,
      message,
    })
  })
})

describe('multipart sign-in errors', () => {
  it.each([
    ['missing multipart framing', 'application/json', '{}'],
    ['malformed _payload', 'multipart/form-data', '{'],
  ])('keeps the 400 for %s', async (_label, type, body) => {
    const form = new FormData()
    form.set('_payload', body)
    const source = type === 'multipart/form-data' ? new Response(form) : null
    const req = new Request('http://lesson3.local', {
      method: 'POST',
      headers: source?.headers ?? { 'Content-Type': 'multipart/form-data' },
      body: source ? await source.arrayBuffer() : body,
    })
    await expect(protectedLoginEndpoint.handler(req as never)).rejects.toMatchObject({
      status: 400,
      message: 'Enter your email and password.',
    })
  })
})

describe('JSON-only requests', () => {
  it.each(['application/json', 'Application/JSON; charset=utf-8'])('accepts %s', (type) => {
    expect(hasJsonContentType(new Headers({ 'content-type': type }))).toBe(true)
  })

  it.each(['text/plain', 'multipart/form-data', 'application/json-other'])('refuses %s', (type) => {
    expect(hasJsonContentType(new Headers({ 'content-type': type }))).toBe(false)
  })

  it('refuses a missing content type', () => {
    expect(hasJsonContentType(new Headers())).toBe(false)
  })
})

describe('readJsonBody — the ceiling', () => {
  it('413s when Content-Length exceeds the cap, WITHOUT reading the body', async () => {
    const { req, pull } = streamedRequest(['{}'], new Headers({ 'Content-Length': '1025' }))

    expect(await statusOf(() => readJsonBody(req, 1024))).toBe(413)
    expect(
      pull,
      'the body must never be read once the header disqualifies it',
    ).not.toHaveBeenCalled()
  })

  it('allows a body exactly AT the cap', async () => {
    const body = { a: 'é' }
    await expect(
      readJsonBody(jsonBody(body), encoder.encode(JSON.stringify(body)).length),
    ).resolves.toEqual(body)
  })

  it('parses when the header is absent', async () => {
    const { req } = streamedRequest(['{"a":', '1}'], new Headers())
    await expect(readJsonBody(req, 1024)).resolves.toEqual({ a: 1 })
  })

  it('carries the caller’s message on the 413', async () => {
    await expect(readJsonBody(jsonBody({}, 99), 1, 'Upload too large')).rejects.toThrow(
      'Upload too large',
    )
  })
})

describe('readJsonBody — an unreadable body is null', () => {
  it('does not parse a valid JSON suffix from a partially read body', async () => {
    const { req, pull } = streamedRequest([' '.repeat(1025), '{"a":1}'], new Headers())
    const reader = req.body!.getReader()
    await reader.read()
    reader.releaseLock()

    await expect(readJsonBody(req, 1024)).resolves.toBeNull()
    expect(pull).toHaveBeenCalledTimes(1)
  })

  it('is null when the JSON is malformed', async () => {
    const { req } = streamedRequest(['{'], new Headers())
    await expect(readJsonBody(req, 1024)).resolves.toBeNull()
  })

  it('is null when the stream errors, and releases the lock', async () => {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        controller.error(new Error('request disconnected'))
      },
    })
    await expect(readJsonBody({ headers: new Headers(), body }, 1024)).resolves.toBeNull()
    expect(body.locked).toBe(false)
  })

  it('is null when the request has no body', async () => {
    await expect(readJsonBody({ headers: new Headers() }, 1024)).resolves.toBeNull()
  })

  it('is null for a body of literal null', async () => {
    await expect(readJsonBody(jsonBody(null), 1024)).resolves.toBeNull()
  })
})

/**
 * Every endpoint body reader, asserted through its own entry point rather than through the helper.
 *
 * The point is the WIRING: a reader that stopped calling `readJsonBody` — or called it after the
 * parse — passes the helper's own tests and fails here. `readMarkReadIds` is covered in more depth
 * by `markReadBody.spec.ts`; it is repeated in this table because a table with a hole in it is how
 * the missing guards survived the last audit.
 */
describe('every endpoint body reader refuses an oversized body before reading it', () => {
  const READERS: [string, (req: never) => Promise<unknown>, number][] = [
    ['readMarkReadIds', readMarkReadIds, MAX_MARK_READ_BODY_BYTES],
    ['readEmailRecipient', readEmailRecipient, MAX_CONTROL_BODY_BYTES],
    ['readAssignmentBody', readAssignmentBody, MAX_CONTROL_BODY_BYTES],
  ]

  it.each(READERS)('%s 413s without reading', async (_name, read, cap) => {
    const { req, pull } = streamedRequest(
      ['{}'],
      new Headers({ 'Content-Length': String(cap + 1) }),
    )

    expect(await statusOf(() => read(req as never))).toBe(413)
    expect(
      pull,
      'the body must never be read once the header disqualifies it',
    ).not.toHaveBeenCalled()
  })

  it.each(READERS)('%s accepts a body exactly AT its cap', async (_name, read, cap) => {
    const { req, pull } = streamedRequest(
      ['{}'.padEnd(cap)],
      new Headers({ 'Content-Length': String(cap) }),
    )

    // The reader's own field validation may still reject the body.
    expect(await statusOf(() => read(req as never))).not.toBe(413)
    expect(pull, 'a body at the cap must be read').toHaveBeenCalled()
  })
})

/**
 * The extracted readers still answer as their endpoints did — the guard was added around the
 * existing validation, not in place of it.
 */
describe('the extracted readers keep their 400s', () => {
  it('readEmailRecipient rejects a missing or malformed recipient', async () => {
    expect(await statusOf(() => readEmailRecipient(jsonBody({}) as never))).toBe(400)
    expect(
      await statusOf(() => readEmailRecipient(jsonBody({ to: 'a@b.test\nBcc: c@d' }) as never)),
    ).toBe(400)
  })

  it('readEmailRecipient returns the parsed address', async () => {
    await expect(
      readEmailRecipient(jsonBody({ to: 'teacher@school.test' }) as never),
    ).resolves.toBe('teacher@school.test')
  })

  it('readAssignmentBody rejects a missing subjectGradeId, then a missing consent token', async () => {
    expect(await statusOf(() => readAssignmentBody(jsonBody({}) as never))).toBe(400)
    expect(await statusOf(() => readAssignmentBody(jsonBody({ subjectGradeId: 7 }) as never))).toBe(
      400,
    )
  })

  it('readAssignmentBody returns both fields when both are well formed', async () => {
    const at = '2026-08-15T10:00:00.000Z'
    await expect(
      readAssignmentBody(jsonBody({ subjectGradeId: '7', expectedUpdatedAt: at }) as never),
    ).resolves.toEqual({ subjectGradeId: 7, expectedUpdatedAt: at })
  })
})

/**
 * ⚑ THE DRIFT GUARD — the only assertion here that constrains code not yet written.
 *
 * Everything above proves today's readers are guarded. It does nothing about the endpoint someone
 * adds next quarter, which is precisely how `emailVersion` and `userAssignments` came to be
 * unguarded: the rule lived in reviewers' heads and in a docblock survey that was already wrong.
 *
 * The rule enforced: inside `src/endpoints`, a member call named `json()` — i.e. a raw body read —
 * may appear only in the files below, each of which must itself call `assertDeclaredBodyWithin`.
 * Everyone else goes through `readJsonBody`, where the ceiling is not optional.
 *
 * AST rather than a regex, per `envTemplateParity.spec.ts`, whose header records three successive
 * regex versions each shipping a bypass. Parse only — no type checker — so it stays fast and DB-free.
 *
 * ⚑ STATED HONESTLY: this is a SYNTACTIC rule and sees only a direct `something.json()`. A request
 * aliased into another variable, destructured (`const { json } = req`), or handed to a helper outside
 * this directory is beyond its reach. It raises the floor for the ordinary case; it is not a proof.
 */
describe('no endpoint reads a body outside the guarded readers', () => {
  const ENDPOINTS_DIR = new URL('../../src/endpoints/', import.meta.url).pathname

  // The recovery reader has its own declared-size check.
  const ALLOWED = ['recoveryParse.ts']

  const parse = (file: string) =>
    ts.createSourceFile(
      file,
      readFileSync(join(ENDPOINTS_DIR, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )

  /** Every function called in the file, by the name at the call site (`f()` and `x.f()` alike). */
  const callsIn = (src: ts.SourceFile): string[] => {
    const found: string[] = []
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        if (ts.isPropertyAccessExpression(callee)) found.push(callee.name.text)
        else if (ts.isIdentifier(callee)) found.push(callee.text)
      }
      ts.forEachChild(node, walk)
    }
    walk(src)
    return found
  }

  /**
   * Object names whose `.json()` writes a response instead of reading a request. Kept as an explicit
   * list rather than a capitalisation heuristic: a new builder makes this file go red ONCE, visibly,
   * which is the right direction for a guard to fail in.
   */
  const RESPONSE_BUILDERS = ['Response', 'NextResponse']

  /**
   * Raw body reads: a MEMBER call named `json` — `req.json()`, `req.json?.()`, `req?.json()` — on
   * anything that is not a response builder.
   *
   * Two distinctions are load-bearing, and both were found by this test failing rather than by
   * reasoning:
   *   - member vs identifier: `json(...)` imported from `respond.ts` is how nearly every handler here
   *     returns its response, so matching the bare name would flag all of them;
   *   - the builder exclusion: `Response.json(...)` is a static that sends the response.
   *
   * Deliberately broad otherwise. Any other `x.json()` is reported, even if `x` turns out not to be a
   * request — a false positive costs one line on this list, a false negative costs an unbounded read.
   */
  const rawBodyReadsIn = (src: ts.SourceFile): string[] => {
    const found: string[] = []
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = ts.isNonNullExpression(node.expression)
          ? node.expression.expression
          : node.expression
        if (
          (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
          nameOfAccess(callee) === 'json' &&
          !(
            ts.isIdentifier(callee.expression) && RESPONSE_BUILDERS.includes(callee.expression.text)
          )
        ) {
          found.push(callee.getText())
        }
      }
      ts.forEachChild(node, walk)
    }
    walk(src)
    return found
  }

  const nameOfAccess = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : ''

  const FILES = readdirSync(ENDPOINTS_DIR).filter((f) => f.endsWith('.ts'))

  it('finds the endpoint sources at all', () => {
    // Guards the guard: a moved directory would otherwise make every case below vacuously pass.
    expect(FILES.length).toBeGreaterThan(10)
    expect(FILES).toEqual(expect.arrayContaining(ALLOWED))
  })

  it.each(FILES.filter((f) => !ALLOWED.includes(f)))('%s does not call json() directly', (file) => {
    expect(
      rawBodyReadsIn(parse(file)),
      `${file} reads a raw body — use readJsonBody(req, max) so the ceiling is not optional`,
    ).toEqual([])
  })

  it.each(ALLOWED)('%s is allowed its own read only because it guards it', (file) => {
    expect(
      callsIn(parse(file)),
      `${file} is on the raw-read allowlist and must call assertDeclaredBodyWithin`,
    ).toContain('assertDeclaredBodyWithin')
  })
})
