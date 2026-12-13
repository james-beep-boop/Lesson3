import type { User } from '@/payload-types'

/**
 * Staff sign in to the `users` collection (`admin.user`), and that is the only login the app knows how
 * to authorize today (SPEC §8).
 *
 * ⚑ SIGNED IN IS NOT STAFF. A student user type is expected as its own Payload auth collection. Its
 * login would also arrive as `req.user`, and Payload stamps every authenticated principal with the
 * `collection` it signed in to. So the gates where a person enters the app ask THIS, never
 * `Boolean(req.user)` or `req.user as User`: a login from any other collection counts as signed out
 * until someone grants it access on purpose. Without it, every "self" check (`user.id === id`) would
 * let a student whose id equals a teacher's act as that teacher, because ids are per collection.
 *
 * A principal with no `collection` is refused too: a hand-made user that forgot it must fail closed.
 * (Payload's Local API fills `collection` in from `admin.user` when a caller passes a bare user.)
 *
 * Kept free of imports beyond the type, so client components may use it too.
 */
export const STAFF_COLLECTION = 'users'

export const staffUser = (user: unknown): User | null =>
  user != null &&
  typeof user === 'object' &&
  (user as { collection?: unknown }).collection === STAFF_COLLECTION
    ? (user as User)
    : null

export const isStaffUser = (user: unknown): user is User => staffUser(user) !== null
