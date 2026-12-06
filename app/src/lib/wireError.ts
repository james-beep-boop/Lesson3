/**
 * Plain-language error messages for the App's client code (issue #632).
 *
 * Every message a teacher or administrator sees after a failed request should be a sentence that says
 * what happened and what to do next. Two things used to leak through instead: the browser's raw
 * `TypeError` text when the connection dropped (`Failed to fetch`, `Load failed`, `NetworkError when
 * attempting to fetch resource`), and bare status codes appended to a terse fallback (`Update failed
 * (500)`). Offline and flaky-network schools see the first one daily.
 *
 * Two entry points, one per way a request fails:
 * - {@link responseErrorMessage} — a `Response` came back but was not ok.
 * - {@link caughtErrorMessage} — something threw; `fetch` throws before any response when the network
 *   is down, and callers throw `new Error(await responseErrorMessage(…))` for the other case.
 *
 * Server messages are kept wherever they say something specific: Payload serialises a thrown
 * `APIError` as `{ errors: [{ message }] }` and Lesson3's endpoints write those for people. The
 * exceptions: every 401 says the session ended (a password prompt that knows a password was asked
 * for uses {@link passwordFailureMessage}), and a 403 or 5xx keeps only a message that gives a reason,
 * so stock labels (`Forbidden`, `Not allowed`, `Internal Server Error`) and technical diagnostics give
 * way to the plain sentence for their status.
 *
 * Sign-in and reset-password do NOT use this: they branch on status codes on purpose so that no
 * message reveals whether an account exists.
 */

export const NETWORK_ERROR_MESSAGE = "Can't reach the server. Check your connection and try again."
export const SESSION_ENDED_MESSAGE = 'Your session has ended. Please sign in again.'
export const NO_PERMISSION_MESSAGE = "You don't have permission to do that."
export const TOO_LARGE_MESSAGE = 'That file is too large to upload.'
export const SERVER_ERROR_MESSAGE = 'Something went wrong on our side. Please try again.'

/**
 * What a delete says when Payload refuses it with 423 because someone has the document open in the
 * editing form (DECISIONS 2026-10-24 "Native document locks", decision 3). Deleting it from under them
 * would make their save fail, so the App honours the lock; it replaces Payload's raw "locked by another
 * user" text with something a teacher can act on. Since audit F-C22-002 a lock exists only when someone
 * genuinely has the document open, and it lapses five minutes after they stop editing.
 */
export const DOCUMENT_LOCKED_MESSAGE =
  'Someone is editing this right now. Try again in a few minutes.'

/** The fixed sentence for a status whose meaning does not depend on the body (423, 413), or null. */
const fixedStatusMessage = (status: number): string | null =>
  status === 423 ? DOCUMENT_LOCKED_MESSAGE : status === 413 ? TOO_LARGE_MESSAGE : null

/**
 * {@link DOCUMENT_LOCKED_MESSAGE} for a 423, otherwise null so the caller's own handling runs. For the
 * call sites that name a lock from the headers alone, before reading the body.
 */
export const documentLockedMessage = (response: Response): string | null =>
  response.status === 423 ? DOCUMENT_LOCKED_MESSAGE : null

/**
 * What `endpoints/reauthenticate.ts` throws, with a 401, when a password confirmation (Manage →
 * System features Save, ARES import) got the wrong password. Only those prompts show it; see
 * {@link passwordFailureMessage}.
 */
export const WRONG_PASSWORD_MESSAGE = 'That password is not correct.'

/**
 * Texts that name a status rather than a reason, compared without case or a final full stop:
 * Payload's stock texts for 403 and 500 (installed `@payloadcms/translations` en, `routeError` and
 * `formatErrors`, including the diagnostic it sends when Payload itself failed to start),
 * HTTP reason phrases, Lesson3's own bare `Forbidden` / `Not allowed` labels, and the export job's
 * stock failure (`endpoints/exportVersion.ts`, 502). The plain sentence for the status replaces them.
 */
const GENERIC_SERVER_MESSAGES = new Set([
  'something went wrong',
  'an unknown error has occurred',
  'an unknown error occurred',
  'an error has occurred',
  'there was an error initializing payload',
  'you are not allowed to perform this action',
  'you are not allowed to access this page',
  'forbidden',
  'not allowed',
  'unauthorized',
  'internal server error',
  'bad gateway',
  'service unavailable',
  'gateway timeout',
  'export failed — please try again',
])

/**
 * Technical diagnostics rather than reasons written for people: an exception's name and text
 * (`TypeError: Failed to fetch`, `Cannot read properties of undefined`), a system error code
 * (`connect ECONNREFUSED 127.0.0.1:5432`), a browser's network text, or an address and port.
 */
const TECHNICAL_PATTERNS = [
  /^\s*\w*(?:Error|Exception)\b/,
  /\bE[A-Z]{3,}\b/,
  /\b(?:failed to fetch|fetch failed|load failed|networkerror|socket hang up)\b/i,
  /\b(?:cannot read propert|is not a function|is not defined|unexpected token)/i,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b|:\d{2,5}\b/i,
]

/**
 * Whether a 403 or 5xx message gives a reason. Anything but a stock text or a technical diagnostic
 * does, whatever its capitals or final punctuation ("No administrator is available to receive the
 * request.", "Forbidden — Site administrator only", "only the subject administrator can grant
 * access.").
 */
const isSpecific = (message: string): boolean => {
  const text = message.trim()
  return (
    !GENERIC_SERVER_MESSAGES.has(text.replace(/[.!?]+$/, '').toLowerCase()) &&
    !TECHNICAL_PATTERNS.some((pattern) => pattern.test(text))
  )
}

/** HTTP reason phrases, in the form {@link isStatusLabel} compares them. */
const HTTP_REASON_PHRASES = new Set([
  'bad request',
  'unauthorized',
  'payment required',
  'forbidden',
  'not found',
  'method not allowed',
  'not acceptable',
  'request timeout',
  'conflict',
  'gone',
  'payload too large',
  'content too large',
  'request entity too large',
  'unsupported media type',
  'unprocessable entity',
  'unprocessable content',
  'locked',
  'too many requests',
  'internal server error',
  'not implemented',
  'bad gateway',
  'service unavailable',
  'gateway timeout',
])

/**
 * Whether a message only names a status, with or without its number: `502 Bad Gateway`, `Bad
 * Gateway (502)`, `HTTP 503 Service Unavailable`, `Error 500`, `404`. A proxy or a stock server
 * writes these; they say nothing the status does not, so the message is treated as absent. A reason
 * that happens to hold a number ("Enter at most 200 characters.") is not a label and is kept.
 */
const isStatusLabel = (message: string): boolean => {
  const core = message
    .toLowerCase()
    .replace(/\b(?:http(?:\/\d(?:\.\d)?)?|status|code)\b|\b[1-5]\d\d\b/g, ' ')
    .replace(/[()[\]:.!?,—–-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^error\b\s*/, '')
  return core === '' || HTTP_REASON_PHRASES.has(core)
}

/** The server's own message: Payload's `errors[0].message`, or a custom endpoint's `error`/`message`. */
function serverMessage(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const { errors, error, message } = body as {
    errors?: unknown
    error?: unknown
    message?: unknown
  }
  const first = Array.isArray(errors) ? (errors[0] as { message?: unknown } | undefined) : undefined
  for (const candidate of [first?.message, error, message]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate
  }
  return undefined
}

/**
 * The message for a failed response whose body has already been read. `body` is the parsed JSON, or
 * `undefined` when it could not be parsed (an HTML page from a proxy, a truncated reply).
 *
 * An unreadable 429 is the exception to "unreadable means a server fault": a rate-limiting proxy's
 * page is not a fault, and "Please try again" while the limit holds is wrong, so the caller's own
 * fallback (which says to wait) is kept.
 */
export function failureMessage(status: number, body: unknown, fallback: string): string {
  const fixed = fixedStatusMessage(status)
  if (fixed) return fixed
  if (status === 401) return SESSION_ENDED_MESSAGE
  const message = serverMessage(body)
  const own = message && !isStatusLabel(message) ? message : undefined
  const specific = own && isSpecific(own) ? own : undefined
  if (status === 403) return specific ?? NO_PERMISSION_MESSAGE
  if (status >= 500 || (body === undefined && status !== 429))
    return specific ?? SERVER_ERROR_MESSAGE
  return own ?? fallback
}

/**
 * {@link failureMessage} at a prompt that asked for the user's password: a 401 carrying
 * {@link WRONG_PASSWORD_MESSAGE} says the password was wrong; any other 401 still means signed out.
 */
export function passwordFailureMessage(status: number, body: unknown, fallback: string): string {
  return status === 401 && serverMessage(body) === WRONG_PASSWORD_MESSAGE
    ? WRONG_PASSWORD_MESSAGE
    : failureMessage(status, body, fallback)
}

/**
 * The message from the status alone, for a caller that rejects as soon as the headers arrive and
 * does not wait for the body. The server's own words are not available, so the fallback stands in
 * for them.
 */
export const statusMessage = (status: number, fallback: string): string =>
  failureMessage(status, {}, fallback)

/**
 * The message for a failed `Response`, or the caller's fallback when the server gave no reason.
 * Never throws: an unparseable body is still a failure the user needs named.
 */
export async function responseErrorMessage(response: Response, fallback: string): Promise<string> {
  // Always reads the body first, as every caller did before #632, so a failure settles when it did.
  const body: unknown = await response.json().catch(() => undefined)
  return failureMessage(response.status, body, fallback)
}

/**
 * The message inside a failed Payload REST response, or the fallback with the status appended. The
 * original helper, kept unchanged for the Discussion screens, which issue #632 leaves as they are.
 * Everything else uses {@link responseErrorMessage}.
 */
export async function wireErrorMessage(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    errors?: { message?: string }[]
  } | null
  return body?.errors?.[0]?.message || `${fallback} (${response.status})`
}

/**
 * Read the body of a response whose headers already arrived, e.g. `await readBody(res.json())`.
 * The browser rejects a body that breaks off mid-transfer with a `TypeError` — the same class `fetch`
 * uses when no response arrives at all — so without this {@link caughtErrorMessage} would say the
 * server could not be reached. A response did arrive; its body could not be read, which is
 * {@link SERVER_ERROR_MESSAGE}. That includes an `AbortSignal.timeout` firing while the body is still
 * arriving: the server answered, so "can't reach the server" would be wrong. Only a caller's own
 * cancellation (`AbortError`, e.g. a newer search replacing this one) passes through unchanged so its
 * handling still runs.
 */
export async function readBody<T>(read: Promise<T>): Promise<T> {
  try {
    return await read
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new Error(SERVER_ERROR_MESSAGE)
  }
}

/**
 * The message for a caught error. `fetch` rejects with a `TypeError` when no response arrives (the
 * text differs per browser), and with a `TimeoutError` when an `AbortSignal.timeout` fires; both mean
 * the server could not be reached. (A body that fails after the headers arrived goes through
 * {@link readBody} first.) A `SyntaxError` is a body that could not be parsed — a captive portal's
 * HTML page in place of JSON. Any other `Error` carries a message the App wrote (usually from
 * {@link responseErrorMessage}) and is shown as is.
 */
export function caughtErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TypeError) return NETWORK_ERROR_MESSAGE
  if (error instanceof Error && error.name === 'TimeoutError') return NETWORK_ERROR_MESSAGE
  if (error instanceof SyntaxError) return SERVER_ERROR_MESSAGE
  if (error instanceof Error && error.message) return error.message
  return fallback
}
