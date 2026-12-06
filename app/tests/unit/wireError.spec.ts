/**
 * Plain-language error messages (issue #632): every failed request a teacher or administrator sees
 * becomes a sentence that says what happened and what to do next — never the browser's raw TypeError
 * text and never a bare status code such as "(500)".
 */
import { describe, expect, it } from 'vitest'

import {
  caughtErrorMessage,
  DOCUMENT_LOCKED_MESSAGE,
  documentLockedMessage,
  failureMessage,
  NETWORK_ERROR_MESSAGE,
  passwordFailureMessage,
  NO_PERMISSION_MESSAGE,
  readBody,
  SERVER_ERROR_MESSAGE,
  SESSION_ENDED_MESSAGE,
  statusMessage,
  TOO_LARGE_MESSAGE,
  responseErrorMessage,
  wireErrorMessage,
  WRONG_PASSWORD_MESSAGE,
} from '@/lib/wireError'

const FALLBACK = "Couldn't save your changes. Please try again."

const payloadError = (status: number, message?: string) =>
  Response.json(message === undefined ? {} : { errors: [{ message }] }, { status })
const html = (status: number) =>
  new Response('<html><body>Bad gateway</body></html>', {
    status,
    headers: { 'content-type': 'text/html' },
  })

/** The texts browsers put on the TypeError `fetch` rejects with when no response arrives. */
const BROWSER_NETWORK_TEXTS = [
  'Failed to fetch',
  'Load failed',
  'NetworkError when attempting to fetch resource.',
  'fetch failed',
]

/** Nothing a person reads may carry a status code or a JavaScript error name. */
function expectPlain(message: string) {
  expect(message).not.toMatch(/\b[1-5]\d\d\b/)
  expect(message).not.toMatch(/TypeError|SyntaxError|TimeoutError|Failed to fetch|Load failed/)
  expect(message).not.toMatch(/NetworkError|fetch failed/)
  expect(message).toMatch(/[.!?]$/)
}

describe('responseErrorMessage: a failed Response', () => {
  it.each([
    [401, SESSION_ENDED_MESSAGE],
    [403, NO_PERMISSION_MESSAGE],
    [413, TOO_LARGE_MESSAGE],
    [423, DOCUMENT_LOCKED_MESSAGE],
    [500, SERVER_ERROR_MESSAGE],
    [502, SERVER_ERROR_MESSAGE],
    [503, SERVER_ERROR_MESSAGE],
    [504, SERVER_ERROR_MESSAGE],
  ])('%i with no server message → its plain sentence', async (status, expected) => {
    const message = await responseErrorMessage(payloadError(status), FALLBACK)
    expect(message).toBe(expected)
    expectPlain(message)
  })

  it.each([
    [403, 'You are not allowed to perform this action.', NO_PERMISSION_MESSAGE],
    [403, 'Forbidden', NO_PERMISSION_MESSAGE],
    [500, 'Something went wrong.', SERVER_ERROR_MESSAGE],
    [500, 'An unknown error has occurred.', SERVER_ERROR_MESSAGE],
  ])('%i with Payload’s stock text "%s" → the plain sentence', async (status, stock, expected) => {
    expect(await responseErrorMessage(payloadError(status, stock), FALLBACK)).toBe(expected)
  })

  // Every 401 a signed-out request can get, stock or custom: the session ended, so say so.
  it.each([
    'Unauthorized',
    'Unauthorized, you must be logged in to make this request.',
    'Your sign-in was not accepted for this upload. Sign out, sign in again, and retry.',
    'Sign in to download this file.',
    'Sign in to upload presentations.',
  ])('401 "%s" → your session has ended', async (own) => {
    expect(await responseErrorMessage(payloadError(401, own), FALLBACK)).toBe(SESSION_ENDED_MESSAGE)
  })

  it('401 from a custom endpoint’s `error` field → your session has ended', async () => {
    const res = Response.json({ error: 'You must be signed in.' }, { status: 401 })
    expect(await responseErrorMessage(res, FALLBACK)).toBe(SESSION_ENDED_MESSAGE)
  })

  it('the shared 401 is always the session sentence, even with the wrong-password text', async () => {
    expect(await responseErrorMessage(payloadError(401, WRONG_PASSWORD_MESSAGE), FALLBACK)).toBe(
      SESSION_ENDED_MESSAGE,
    )
  })

  // Only a prompt that asked for the password names a wrong one.
  it.each([
    [401, { errors: [{ message: WRONG_PASSWORD_MESSAGE }] }, WRONG_PASSWORD_MESSAGE],
    [401, { errors: [{ message: 'Unauthorized' }] }, SESSION_ENDED_MESSAGE],
    [401, undefined, SESSION_ENDED_MESSAGE],
    [500, { errors: [{ message: WRONG_PASSWORD_MESSAGE }] }, WRONG_PASSWORD_MESSAGE],
    [503, undefined, SERVER_ERROR_MESSAGE],
    [
      400,
      { errors: [{ message: 'Enter your password to save settings.' }] },
      'Enter your password to save settings.',
    ],
  ])('passwordFailureMessage(%i, %j) → "%s"', (status, body, expected) => {
    expect(passwordFailureMessage(status, body, FALLBACK)).toBe(expected)
  })

  // A rate limiter's page is not a server fault: the caller's "wait" guidance stays.
  it.each([
    ['an HTML page', () => html(429)],
    ['an empty body', () => new Response(null, { status: 429 })],
  ])('an unreadable 429 (%s) keeps the caller’s fallback', async (_kind, reply) => {
    const wait = 'Too many attempts. Wait before trying again.'
    expect(await responseErrorMessage(reply(), wait)).toBe(wait)
  })

  // Technical diagnostics are not reasons, whatever their capitals.
  it.each([
    [500, 'TypeError: Failed to fetch'],
    [500, 'Error: connect ECONNREFUSED 127.0.0.1:5432'],
    [502, 'getaddrinfo ENOTFOUND db'],
    [500, "Cannot read properties of undefined (reading 'id')"],
    [503, 'fetch failed'],
    [500, 'socket hang up'],
    [403, 'ReferenceError: user is not defined'],
  ])('%i with the diagnostic "%s" → the plain sentence', async (status, text) => {
    const message = await responseErrorMessage(payloadError(status, text), FALLBACK)
    expect(message).toBe(status === 403 ? NO_PERMISSION_MESSAGE : SERVER_ERROR_MESSAGE)
    expectPlain(message)
  })

  // A label that only names the status, with or without its number, is no reason at all.
  it.each([
    [502, { message: '502 Bad Gateway' }, SERVER_ERROR_MESSAGE],
    [502, { errors: [{ message: 'Bad Gateway (502)' }] }, SERVER_ERROR_MESSAGE],
    [503, { error: 'HTTP 503 Service Unavailable' }, SERVER_ERROR_MESSAGE],
    [500, { message: 'HTTP/1.1 500 Internal Server Error' }, SERVER_ERROR_MESSAGE],
    [500, { errors: [{ message: 'Error 500' }] }, SERVER_ERROR_MESSAGE],
    [504, { message: '504' }, SERVER_ERROR_MESSAGE],
    [403, { message: '403 Forbidden' }, NO_PERMISSION_MESSAGE],
    [404, { message: '404 Not Found' }, FALLBACK],
    [400, { errors: [{ message: 'Bad Request' }] }, FALLBACK],
    [409, { message: 'Status code 409' }, FALLBACK],
  ])('%i with the status label %j → "%s"', async (status, body, expected) => {
    const message = await responseErrorMessage(Response.json(body, { status }), FALLBACK)
    expect(message).toBe(expected)
    expectPlain(message)
  })

  it.each([
    [400, 'Enter at most 200 characters.'],
    [503, 'No administrator is available to receive the request.'],
    [409, 'Version 1.0.2 was changed by someone else.'],
  ])('%i keeps a reason that holds a number: "%s"', async (status, reason) => {
    expect(await responseErrorMessage(payloadError(status, reason), FALLBACK)).toBe(reason)
  })

  // Reasons written for people are kept, whatever their capitals.
  it.each([
    [403, 'only the subject administrator can grant access.'],
    [503, 'the PDF library is unavailable.'],
    [500, 'Version has no lesson plan'],
  ])('%i keeps the reason "%s"', async (status, reason) => {
    expect(await responseErrorMessage(payloadError(status, reason), FALLBACK)).toBe(reason)
  })

  // Terse labels and raw exception texts are not explanations: the plain sentence replaces them.
  it.each([
    [403, 'Not allowed', NO_PERMISSION_MESSAGE],
    [403, 'Forbidden.', NO_PERMISSION_MESSAGE],
    [403, 'not allowed', NO_PERMISSION_MESSAGE],
    [500, 'Internal Server Error', SERVER_ERROR_MESSAGE],
    [500, 'connect ECONNREFUSED 127.0.0.1:5432', SERVER_ERROR_MESSAGE],
    [502, 'Bad Gateway', SERVER_ERROR_MESSAGE],
    [502, 'Export failed — please try again.', SERVER_ERROR_MESSAGE],
    [503, 'Service Unavailable', SERVER_ERROR_MESSAGE],
    [504, 'Gateway Timeout', SERVER_ERROR_MESSAGE],
  ])('%i with the terse "%s" → the plain sentence', async (status, terse, expected) => {
    const message = await responseErrorMessage(payloadError(status, terse), FALLBACK)
    expect(message).toBe(expected)
    expectPlain(message)
  })

  it.each([
    [403, 'Only the subject administrator can grant editing access.'],
    [403, 'Versions are immutable — save your changes as a new version instead.'],
    // A reason without a final full stop is still a reason: it names the role that is needed.
    [403, 'Forbidden — Site administrator only'],
    [500, 'Version has no lesson plan'],
    [502, 'Could not make a PDF of this presentation. Try again.'],
    [503, 'No administrator is available to receive the request.'],
    [400, 'Enter a name.'],
    [404, 'That lesson plan no longer exists.'],
    [409, 'Someone else changed this account. Reload and try again.'],
    [429, 'You have sent too many messages today.'],
  ])('%i keeps the server’s own message', async (status, own) => {
    expect(await responseErrorMessage(payloadError(status, own), FALLBACK)).toBe(own)
  })

  it('reads a custom endpoint’s `error` string too', async () => {
    const res = Response.json(
      { error: 'Email is not configured on this installation.' },
      { status: 503 },
    )
    expect(await responseErrorMessage(res, FALLBACK)).toBe(
      'Email is not configured on this installation.',
    )
  })

  it.each([413, 423])(
    '%i always says its own sentence, whatever the server sent',
    async (status) => {
      const message = await responseErrorMessage(
        payloadError(status, 'locked by another user'),
        FALLBACK,
      )
      expect(message).not.toBe('locked by another user')
      expectPlain(message)
    },
  )

  it.each([400, 404, 409, 422])(
    '%i with a readable body but no message → the caller’s fallback, no status',
    async (status) => {
      const message = await responseErrorMessage(payloadError(status), FALLBACK)
      expect(message).toBe(FALLBACK)
      expectPlain(message)
    },
  )

  it.each([400, 404, 500, 502])(
    '%i with an unreadable (HTML) body → server error',
    async (status) => {
      const message = await responseErrorMessage(html(status), FALLBACK)
      expect(message).toBe(SERVER_ERROR_MESSAGE)
      expectPlain(message)
    },
  )

  // The headers alone decide these, so a body that stalls on a weak connection cannot hold them up.
  it.each([
    [423, DOCUMENT_LOCKED_MESSAGE],
    [413, TOO_LARGE_MESSAGE],
  ])('%i is its fixed sentence whatever the body says', async (status, expected) => {
    const res = payloadError(status, 'Document locked by another user')
    expect(await responseErrorMessage(res, FALLBACK)).toBe(expected)
  })

  it('a proxy’s 413 HTML page still names the file size', async () => {
    expect(await responseErrorMessage(html(413), FALLBACK)).toBe(TOO_LARGE_MESSAGE)
  })

  it('never appends a status to the fallback (the old "Update failed (500)")', async () => {
    for (const status of [400, 401, 403, 404, 409, 413, 422, 423, 429, 500, 502, 503]) {
      for (const res of [payloadError(status), html(status)]) {
        expectPlain(await responseErrorMessage(res, FALLBACK))
      }
    }
  })
})

describe('responseErrorMessage settles when the body does, as every caller did before #632', () => {
  it.each([413, 423, 401, 500])('a %i waits for its body to be read', async (status) => {
    let finish!: () => void
    const res = new Response(
      new ReadableStream({
        start(controller) {
          finish = () => controller.close()
        },
      }),
      { status },
    )
    let settled = false
    const pending = responseErrorMessage(res, FALLBACK).then((message) => {
      settled = true
      return message
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    finish()
    expectPlain(await pending)
  })

  it('documentLockedMessage names a lock from the headers alone', () => {
    expect(documentLockedMessage(new Response(null, { status: 423 }))).toBe(DOCUMENT_LOCKED_MESSAGE)
    expect(documentLockedMessage(new Response(null, { status: 409 }))).toBeNull()
  })
})

describe('Payload’s own diagnostics are not reasons', () => {
  it.each([
    ['errors[0]', { errors: [{ message: 'There was an error initializing Payload' }] }],
    ['a top-level message', { message: 'There was an error initializing Payload.' }],
    ['formatErrors’ unknown', { errors: [{ message: 'An unknown error occurred.' }] }],
  ])('a 500 carrying it in %s → the server sentence', async (_where, body) => {
    const message = await responseErrorMessage(Response.json(body, { status: 500 }), FALLBACK)
    expect(message).toBe(SERVER_ERROR_MESSAGE)
  })

  it('a 403 "You are not allowed to access this page." → the permission sentence', async () => {
    const res = payloadError(403, 'You are not allowed to access this page.')
    expect(await responseErrorMessage(res, FALLBACK)).toBe(NO_PERMISSION_MESSAGE)
  })
})

// The Discussion screens keep their messages: #632 leaves them out of scope.
describe('wireErrorMessage: the original helper, unchanged for Discussions', () => {
  it('keeps the server’s message, even Payload’s stock text', async () => {
    expect(
      await wireErrorMessage(payloadError(500, 'Something went wrong.'), 'Could not post'),
    ).toBe('Something went wrong.')
  })

  it('falls back with the status when there is no message', async () => {
    expect(await wireErrorMessage(html(502), 'Could not post')).toBe('Could not post (502)')
  })
})

describe('failureMessage: a body the caller already read', () => {
  it('treats `undefined` as unreadable and a parsed object as readable', () => {
    expect(failureMessage(404, undefined, FALLBACK)).toBe(SERVER_ERROR_MESSAGE)
    expect(failureMessage(404, {}, FALLBACK)).toBe(FALLBACK)
    expect(
      failureMessage(404, { errors: [{ message: 'That lesson plan was deleted.' }] }, FALLBACK),
    ).toBe('That lesson plan was deleted.')
  })
})

describe('statusMessage: from the status alone', () => {
  it.each([
    [401, SESSION_ENDED_MESSAGE],
    [403, NO_PERMISSION_MESSAGE],
    [413, TOO_LARGE_MESSAGE],
    [423, DOCUMENT_LOCKED_MESSAGE],
    [404, FALLBACK],
    [500, SERVER_ERROR_MESSAGE],
    [502, SERVER_ERROR_MESSAGE],
  ])('%i → "%s", with no status number', (status, expected) => {
    const message = statusMessage(status, FALLBACK)
    expect(message).toBe(expected)
    expectPlain(message)
  })
})

describe('readBody: the headers arrived, then the body failed', () => {
  const brokenOff = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError('network error'))
        },
      }),
    )

  it('returns the body when it reads', async () => {
    expect(await readBody(Response.json({ ok: 1 }).json())).toEqual({ ok: 1 })
  })

  it.each([
    ['json', (res: Response) => res.json()],
    ['blob', (res: Response) => res.blob()],
    ['text', (res: Response) => res.text()],
  ])(
    'a %s body that breaks off → server error, not "can’t reach the server"',
    async (_kind, read) => {
      const caught = await readBody(read(brokenOff())).catch((e: unknown) => e)
      const message = caughtErrorMessage(caught, FALLBACK)
      expect(message).toBe(SERVER_ERROR_MESSAGE)
      expectPlain(message)
    },
  )

  it('a Safari-style TypeError from the body read → server error', async () => {
    const caught = await readBody(Promise.reject(new TypeError('Load failed'))).catch(
      (e: unknown) => e,
    )
    expect(caughtErrorMessage(caught, FALLBACK)).toBe(SERVER_ERROR_MESSAGE)
  })

  it.each([
    [
      'AbortSignal.timeout',
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    ],
    ['a timeout Error', Object.assign(new Error('signal timed out'), { name: 'TimeoutError' })],
  ])(
    'a body still arriving when %s fires → server error, not "can’t reach the server"',
    async (_kind, timeout) => {
      const caught = await readBody(Promise.reject(timeout)).catch((e: unknown) => e)
      const message = caughtErrorMessage(caught, FALLBACK)
      expect(message).toBe(SERVER_ERROR_MESSAGE)
      expectPlain(message)
    },
  )

  it('lets the caller’s own abort through so its handling still runs', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError')
    await expect(readBody(Promise.reject(abort))).rejects.toBe(abort)
  })
})

describe('caughtErrorMessage: something threw', () => {
  it.each(BROWSER_NETWORK_TEXTS)('fetch’s TypeError "%s" → can’t reach the server', (text) => {
    const message = caughtErrorMessage(new TypeError(text), FALLBACK)
    expect(message).toBe(NETWORK_ERROR_MESSAGE)
    expectPlain(message)
  })

  it('an AbortSignal.timeout firing → can’t reach the server', () => {
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    expect(caughtErrorMessage(timeout, FALLBACK)).toBe(NETWORK_ERROR_MESSAGE)
  })

  it('an unreadable success body (a captive portal’s HTML) → server error, not the parser text', () => {
    let parseError: unknown
    try {
      JSON.parse('<html>')
    } catch (e) {
      parseError = e
    }
    const message = caughtErrorMessage(parseError, FALLBACK)
    expect(message).toBe(SERVER_ERROR_MESSAGE)
    expectPlain(message)
  })

  it('keeps a message the App wrote and threw', () => {
    expect(caughtErrorMessage(new Error(DOCUMENT_LOCKED_MESSAGE), FALLBACK)).toBe(
      DOCUMENT_LOCKED_MESSAGE,
    )
  })

  it('a message the App wrote that happens to hold a number is kept', () => {
    const own = 'Version 3 (draft) was deleted.'
    expect(caughtErrorMessage(new Error(own), FALLBACK)).toBe(own)
  })

  it.each([undefined, null, 'oops', { message: 42 }, new Error('')])(
    'anything else → the fallback (%s)',
    (thrown) => {
      expect(caughtErrorMessage(thrown, FALLBACK)).toBe(FALLBACK)
    },
  )
})

describe('the plain sentences themselves', () => {
  it.each([
    NETWORK_ERROR_MESSAGE,
    SESSION_ENDED_MESSAGE,
    NO_PERMISSION_MESSAGE,
    TOO_LARGE_MESSAGE,
    SERVER_ERROR_MESSAGE,
    DOCUMENT_LOCKED_MESSAGE,
  ])('"%s" is plain', (message) => expectPlain(message))
})
