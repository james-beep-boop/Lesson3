import {
  APIError,
  AuthenticationError,
  createLocalReq,
  logoutOperation,
  type PayloadRequest,
} from 'payload'
import { withLoginCapacity } from '../lib/loginProtection'
import { WRONG_PASSWORD_MESSAGE } from '../lib/wireError'
import { NOT_A_SIGN_IN } from '../lib/usageCounts'
import type { User } from '../payload-types'

/** The session id a freshly minted Payload JWT carries — the token never leaves this module. */
function sessionIdOf(token: string | undefined): string {
  const segment = token?.split('.')[1]
  const sid = segment
    ? (JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as { sid?: unknown }).sid
    : undefined
  if (typeof sid !== 'string' || sid === '') {
    // Fail closed: a session we cannot name is a session we cannot revoke, so nothing is saved.
    throw new Error('re-authentication produced a session without an id; refusing to continue')
  }
  return sid
}

/**
 * Confirm the caller's password with Payload's own login, then revoke the session that login minted.
 *
 * ⚑ PAYLOAD'S LOGIN, NOT A COPY OF ITS HASH CHECK (operator decision 2026-10-09). The password
 * comparison is not exported, and re-implementing it would duplicate security-sensitive code an
 * upgrade could silently diverge from. `payload.login` retains native verification, session handling
 * and `refuseDisabledLogin`, with the same client-scoped budgets and password-work equalization as
 * the sign-in endpoint. The original server-owned headers preserve the HTTP client's identity.
 *
 * Its own request prevents `loginOperation` from replacing the endpoint's `req.user`. Running it
 * before the caller’s write transaction keeps password work outside its locks.
 *
 * ⚑ THE MINTED SESSION IS REVOKED AT ONCE. `useSessions` is on, so every login adds a session; its token
 * is never sent anywhere, and revoking it (Payload's own `logoutOperation`, which drops exactly
 * `req.user._sid`) means a Save leaves the account's sessions as it found them. If that revoke fails,
 * the Save fails with it.
 */
export async function reauthenticate(req: PayloadRequest, password: string): Promise<void> {
  const email = (req.user as User).email
  let result: Awaited<ReturnType<PayloadRequest['payload']['login']>>
  try {
    const loginReq = await createLocalReq({ req: { headers: req.headers } }, req.payload)
    result = await withLoginCapacity(loginReq, email, () =>
      req.payload.login({
        collection: 'users',
        data: { email, password },
        depth: 0,
        req: loginReq,
        // Checks a password; nobody signs in (usage counts, issue 877).
        context: { [NOT_A_SIGN_IN]: true },
      }),
    )
  } catch (err) {
    // Reword only credential failures; throttling, overload and disabled-account guidance survive.
    if (err instanceof AuthenticationError) {
      throw new APIError(WRONG_PASSWORD_MESSAGE, 401)
    }
    throw err
  }

  const sid = sessionIdOf(result.token)
  const revokeReq = await createLocalReq(
    { user: { ...result.user, collection: 'users', _sid: sid } as never },
    req.payload,
  )
  await logoutOperation({ collection: req.payload.collections.users, req: revokeReq })
}

export async function reauthenticateUpload(req: PayloadRequest, password: unknown) {
  if (typeof password !== 'string' || !password.trim() || Buffer.byteLength(password) > 16 * 1024)
    throw new APIError('Enter your current password to replace files.', 400)
  await reauthenticate(req, password)
}
