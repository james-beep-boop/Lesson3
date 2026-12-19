/**
 * Server-side session helpers for "The App" frontend (SPEC §2).
 *
 * Auth is Payload's: `payload.auth({ headers })` reads the request cookie and returns the
 * logged-in user (or null). Teachers authenticate here even though they're excluded from
 * `/admin`. Pages call `requireUser()` to gate access; data queries pass `{ user,
 * overrideAccess: false }` so the same access control as everywhere else applies.
 */
import { cache } from 'react'
import { headers as nextHeaders } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'

import { staffUser } from '@/access/staffUser'
import { CHOOSE_PASSWORD_PATH } from './initialPassword'
import type { User } from '@/payload-types'

// `cache` dedupes within a single request render: the layout and the page both resolve the
// session, but `payload.auth` (cookie verify + user lookup) then runs only once per request.
//
// ⚑ STAFF ONLY. A login from any auth collection other than `users` (a future student login) comes
// back as `user: null`, so every page, `requireUser` and `requireUserOrNotFound` treat it as signed
// out until someone grants it access on purpose (access/staffUser.ts, SPEC §8).
export const getSessionBeforePasswordChange = cache(
  async (): Promise<{ payload: Payload; user: User | null }> => {
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: await nextHeaders() })
    return { payload, user: staffUser(user) }
  },
)

export async function getSession(): ReturnType<typeof getSessionBeforePasswordChange> {
  const session = await getSessionBeforePasswordChange()
  if (session.user?.mustChangePassword) redirect(CHOOSE_PASSWORD_PATH)
  return session
}

/** Like getSession, but redirects to /login when there's no authenticated user. */
export async function requireUser(): Promise<{ payload: Payload; user: User }> {
  const { payload, user } = await getSession()
  if (!user) redirect('/login')
  return { payload, user }
}

/**
 * For a page about ONE private item (a lesson plan, a comparison, a discussion): a signed-out visitor
 * gets the not-found page, which offers Sign in (issue 631). It looks the same whether the item exists
 * or was deleted, so a link never tells a signed-out visitor which items exist.
 */
export async function requireUserOrNotFound(): Promise<{ payload: Payload; user: User }> {
  const { payload, user } = await getSession()
  if (!user) notFound()
  return { payload, user }
}
