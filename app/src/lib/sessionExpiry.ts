import type { User } from '../payload-types'

/** The end of the session this request signed in with (ISO 8601); null when it cannot be found. */
export function sessionExpiry(user: User & { _sid?: unknown }): string | null {
  const session = user.sessions?.find((s) => s.id === user._sid)
  const expiresAt = session ? Date.parse(session.expiresAt) : NaN
  return Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null
}
