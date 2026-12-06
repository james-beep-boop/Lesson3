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
 * - {@link wireErrorMessage} — a `Response` came back but was not ok.
 * - {@link caughtErrorMessage} — something threw; `fetch` throws before any response when the network
 *   is down, and callers throw `new Error(await wireErrorMessage(…))` for the other case.
 *
 * Server messages are kept wherever they say something specific: Payload serialises a thrown
 * `APIError` as `{ errors: [{ message }] }` and Lesson3's endpoints write those for people. Only the
 * framework's generic placeholders are replaced, because they say nothing a teacher can act on.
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

/** {@link DOCUMENT_LOCKED_MESSAGE} for a 423, otherwise null so the caller's own handling runs. */
export const documentLockedMessage = (response: Response): string | null =>
  response.status === 423 ? DOCUMENT_LOCKED_MESSAGE : null

/**
 * Payload's and HTTP's stock texts for 401, 403 and 500 (installed `@payloadcms/translations` en and
 * `routeError`). They name the status, not the reason, so the plain sentence for that status replaces
 * them. Anything else the server sent — "That password is not correct.", "No administrator is available
 * to receive the request." — is specific and kept.
 */
const GENERIC_SERVER_MESSAGES = new Set([
  'Something went wrong.',
  'An unknown error has occurred.',
  'An error has occurred.',
  'Unauthorized',
  'Unauthorized, you must be logged in to make this request.',
  'You are not allowed to perform this action.',
  'Forbidden',
  'Internal Server Error',
])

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
 */
export function failureMessage(status: number, body: unknown, fallback: string): string {
  if (status === 423) return DOCUMENT_LOCKED_MESSAGE
  if (status === 413) return TOO_LARGE_MESSAGE
  const own = serverMessage(body)
  const specific = own && !GENERIC_SERVER_MESSAGES.has(own) ? own : undefined
  if (status === 401) return specific ?? SESSION_ENDED_MESSAGE
  if (status === 403) return specific ?? NO_PERMISSION_MESSAGE
  if (status >= 500 || body === undefined) return specific ?? SERVER_ERROR_MESSAGE
  return own ?? fallback
}

/**
 * The message for a failed `Response`, or the caller's fallback when the server gave no reason.
 * Never throws: an unparseable body is still a failure the user needs named.
 */
export async function wireErrorMessage(response: Response, fallback: string): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined)
  return failureMessage(response.status, body, fallback)
}

/**
 * The message for a caught error. `fetch` rejects with a `TypeError` when no response arrives (the
 * text differs per browser), and with a `TimeoutError` when an `AbortSignal.timeout` fires; both mean
 * the server could not be reached. A `SyntaxError` is a body that could not be read — a captive portal's
 * HTML page in place of JSON. Any other `Error` carries a message the App wrote (usually from
 * {@link wireErrorMessage}) and is shown as is.
 */
export function caughtErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TypeError) return NETWORK_ERROR_MESSAGE
  if (error instanceof Error && error.name === 'TimeoutError') return NETWORK_ERROR_MESSAGE
  if (error instanceof SyntaxError) return SERVER_ERROR_MESSAGE
  if (error instanceof Error && error.message) return error.message
  return fallback
}
