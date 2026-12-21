import type { Access, FieldAccess, PayloadRequest } from 'payload'
import type { User } from '@/payload-types'
import { hasRegisteredUsers } from '@/lib/firstUserBootstrap'
import { staffUser } from './staffUser'

export { isStaffUser, staffUser, STAFF_COLLECTION } from './staffUser'

/**
 * Authorization helpers and access functions (SPEC §8, §5).
 *
 * Roles:
 *  - Site Administrator  — global; `roles` includes 'siteAdmin'. Can do everything.
 *  - Subject Administrator — per subject-grade; an `assignments[]` row with role
 *    'subjectAdmin'. Structural + admin-only fields, mark official, scoped role mgmt.
 *  - editing access — per subject-grade; an `assignments[]` row with role 'editor'. Prose values.
 *  - Teacher — any authenticated user with no grant. View/export only (implicit default).
 *
 * `req.user` is the full user document (the JWT strategy re-fetches it via findByID),
 * so `roles` and `assignments` are always present here. Relationships inside
 * `assignments` are populated to the auth depth (default 0 → raw IDs); `toId`
 * normalizes ID-or-object so callers don't care which.
 */

export type Assignment = NonNullable<User['assignments']>[number]
type SubjectGradeRef = Assignment['subjectGrade']

export const toId = (ref: SubjectGradeRef | null | undefined): number | undefined => {
  if (ref == null) return undefined
  return typeof ref === 'object' ? ref.id : ref
}

/** Every access function here reads the caller through this: a non-staff login is signed out. */
const asUser = staffUser

export const isSiteAdmin = (user: Pick<User, 'roles'> | null | undefined): boolean =>
  Boolean(user?.roles?.includes('siteAdmin'))

const assignmentsForSubjectGrade = (
  user: User | null | undefined,
  subjectGradeId: number | undefined,
): Assignment[] => {
  if (!user?.assignments || subjectGradeId == null) return []
  return user.assignments.filter((a) => toId(a.subjectGrade) === subjectGradeId)
}

/** Site admin, or holds a Subject Admin grant for this subject-grade. */
export const isSubjectAdminFor = (
  user: User | null | undefined,
  subjectGradeId: number | undefined,
): boolean =>
  isSiteAdmin(user) ||
  assignmentsForSubjectGrade(user, subjectGradeId).some((a) => a.role === 'subjectAdmin')

/** Site admin, Subject Admin, or a teacher with editing access for this subject-grade (anyone who may edit prose). */
export const isEditorFor = (
  user: User | null | undefined,
  subjectGradeId: number | undefined,
): boolean =>
  isSiteAdmin(user) ||
  assignmentsForSubjectGrade(user, subjectGradeId).some(
    (a) => a.role === 'subjectAdmin' || a.role === 'editor',
  )

/** Holds a Subject Admin grant for at least one subject-grade. */
export const isSubjectAdminForAny = (user: User | null | undefined): boolean =>
  Boolean(user?.assignments?.some((a) => a.role === 'subjectAdmin'))

export const canReadUsageCounts = (user: User | null | undefined): boolean =>
  isSiteAdmin(user) || isSubjectAdminForAny(user)

/** Distinct subject-grade ids where the user holds any of the given roles. */
export const subjectGradeIdsByRole = (
  user: User | null | undefined,
  roles: Assignment['role'][],
): number[] => {
  if (!user?.assignments) return []
  const ids = user.assignments
    .filter((a) => roles.includes(a.role))
    .map((a) => toId(a.subjectGrade))
    .filter((id): id is number => id != null)
  return [...new Set(ids)]
}

// ---------------------------------------------------------------------------
// Collection-level access
// ---------------------------------------------------------------------------

/** Any signed-in STAFF user (see `staffUser`); a login from another collection is signed out. */
export const authenticated: Access = ({ req: { user } }) => asUser(user) !== null

export const siteAdminOnly: Access = ({ req: { user } }) => isSiteAdmin(asUser(user))

/**
 * Who may use the Payload admin panel (SPEC §5): Site Admins + anyone holding a subject-grade
 * assignment (editing access / Subject Admin). Plain Teachers (authenticated, no grant) are excluded.
 * Exposed as a plain `User` predicate so "The App" nav can reuse the *same* rule — keeping the
 * Admin link's visibility tracking panel access exactly (no forbidden controls, §13).
 */
export const canUseAdminPanel = (user: User | null | undefined): boolean =>
  isSiteAdmin(user) || Boolean(user?.assignments?.length)

/**
 * The user's displayed *type* — one of three (DESIGN-user-model-language, 2026-07-29). This is
 * presentation only; the authorization model is unchanged.
 *
 *   'Site administrator' | 'Subject-grade administrator' | 'Teacher'
 *
 * "Editor" is deliberately NOT a type: an `editor` grant is a per-subject-grade *capability*, not a
 * governance role, so an editor-only user falls through to **Teacher** and their grant surfaces
 * separately as an "editing access" scope line (see `editingAccessScopeIds`). Governance roles
 * (site / subject-grade admin) stay named types. Sentence case throughout (approved 2026-07-29).
 */
export type UserTypeLabel = 'Site administrator' | 'Subject-grade administrator' | 'Teacher'

export const userTypeLabel = (user: User | null | undefined): UserTypeLabel => {
  if (isSiteAdmin(user)) return 'Site administrator'
  if (user?.assignments?.some((a) => a.role === 'subjectAdmin'))
    return 'Subject-grade administrator'
  return 'Teacher'
}

/** Subject-grade ids the user administers (role `subjectAdmin`) — the "Administrator:" scope line. */
export const adminScopeIds = (user: User | null | undefined): number[] =>
  subjectGradeIdsByRole(user, ['subjectAdmin'])

/**
 * Subject-grade ids where the user's grant is `editor` — feeds the "Editing access:" scope line.
 * NOT guaranteed disjoint from `adminScopeIds`: the demote path (`hooks/userRoles.ts`) can rewrite a
 * `subjectAdmin` row to `editor`, leaving a same-subject-grade admin+editor pair. Disjointness is
 * enforced at the display layer (`lib/accessScopes.ts` drops administered ids from the editing list),
 * so a subject-grade you administer shows only under "Administrator:" — callers that render both
 * lines must dedupe there, not assume it here.
 */
export const editingAccessScopeIds = (user: User | null | undefined): number[] =>
  subjectGradeIdsByRole(user, ['editor'])

export const canManageUsers = (user: User | null | undefined): boolean =>
  isSiteAdmin(user) || isSubjectAdminForAny(user)

export const canManageCurriculum = (user: User | null | undefined): boolean => isSiteAdmin(user)

export const canImportDecks = (user: User | null | undefined): boolean =>
  isSiteAdmin(user) || isSubjectAdminForAny(user)

// `access.admin` must return a plain boolean (not a Where query), so it has a narrower
// signature than collection `Access`.
export const adminPanelAccess = ({ req: { user } }: { req: PayloadRequest }): boolean =>
  canUseAdminPanel(asUser(user))

// ---------------------------------------------------------------------------
// Users collection access
// ---------------------------------------------------------------------------

/** Directory read = names-only roster for ALL authenticated users (SPEC §8 as amended 2026-07-02):
 *  messaging's user picker needs "any user may message any user" (§10). This is the DELIBERATE
 *  relaxation the 2026-07-01 tightening anticipated — collection-level only. What keeps it
 *  names-only is field access: `email` (emailReadAccess), `roles` (siteAdminField) and
 *  `assignments` (assignmentsReadField) are stripped for non-admins. Server-side decisions on
 *  admin-only fields must keep using trusted projections (DECISIONS 2026-07-02 round 3). */
/**
 * Users create = OPEN self-registration (user decision 2026-07-09, SPEC §8) or Site-Admin people
 * management. Anonymous visitors may create an account only AFTER initial setup (rate-capped in
 * hooks/authRateLimit; `roles`/`assignments` are create-gated at field level, so a hostile signup
 * body strips to a plain Teacher). User #1 must use Payload's native first-register operation, which
 * bypasses collection access, auto-verifies the account, and is transactionally one-shot. This
 * prevents ordinary signup from stranding an unverified first Site Administrator on a no-email box.
 * An AUTHENTICATED non-admin has no business creating users.
 */
export const usersCollectionCreate: Access = async ({ req }) => {
  const user = asUser(req.user)
  if (user) return isSiteAdmin(user)
  return hasRegisteredUsers(req.payload, req)
}

export const usersCollectionRead: Access = ({ req: { user } }) => asUser(user) !== null

/** Update self, or any user if site admin / a subject admin (field access + the
 *  beforeChange scoping hook then constrain *what* a subject admin may change). */
export const usersCollectionUpdate: Access = ({ req: { user }, id }) => {
  const u = asUser(user)
  if (!u) return false
  if (isSiteAdmin(u)) return true
  if (isSubjectAdminForAny(u)) return true
  return u.id === id
}

// ---------------------------------------------------------------------------
// Field-level access (boolean only)
// ---------------------------------------------------------------------------

/** Email is visible only to the owner and site admins (SPEC §8 email privacy). */
export const emailReadAccess: FieldAccess = ({ req: { user }, id }) => {
  const u = asUser(user)
  if (!u) return false
  return isSiteAdmin(u) || u.id === id
}

/**
 * The ONE carve-out from `emailReadAccess` above: may this user see the addresses of the people in
 * **Manage → Editing access**, so they can tell two identical display names apart before granting or
 * revoking editing access? (SPEC §8, amended 2026-08-02 by operator decision.)
 *
 * It lives here, beside the rule it amends, so that "who can read a user's email?" has ONE place to
 * read rather than two answers in two layers. It is deliberately NOT `emailReadAccess` itself:
 * `users.email` field access stays Site-Admin-or-self, so the REST/Local API and every other surface
 * are unchanged. This predicate gates one trusted (`overrideAccess: true`) projection in the Manage
 * view — see `lib/widgetUser.ts` and `components/AdminDashboard/index.tsx`.
 *
 * ⚑ Named, rather than reusing the general `isAdmin` the Manage view already computes. That boolean
 * also selects copy strings and the author column; gating a privacy decision on it means widening
 * `isAdmin` for a presentational reason would silently widen this disclosure too, with no test
 * failing. A privacy predicate should say what it decides.
 *
 * ⚑ Scope bound, stated because SPEC §8 initially got it wrong: the CURRENT-editors list a Subject
 * Admin sees is scoped to their own subject-grades, but the grant PICKER must list every grantable
 * user, so this necessarily discloses the whole roster's addresses to any administrator. That is
 * inherent to a grant picker, not an implementation slip.
 */
export const mayIdentifyGrantCandidates = (user: User | null | undefined): boolean =>
  isSiteAdmin(user) || subjectGradeIdsByRole(user, ['subjectAdmin']).length > 0

/** Self or site admin may change a personal field (name — email became Site-Admin-only with
 *  verification, 2026-07-10: a self-service change would bypass address ownership). */
export const selfOrSiteAdminField: FieldAccess = ({ req: { user }, id }) => {
  const u = asUser(user)
  if (!u) return false
  return isSiteAdmin(u) || u.id === id
}

export const siteAdminField: FieldAccess = ({ req: { user } }) => isSiteAdmin(asUser(user))

/** Entry gate for editing assignments; the beforeChange hook scopes a subject
 *  admin to only the subject-grades they administer. */
export const assignmentsUpdateField: FieldAccess = ({ req: { user } }) => {
  const u = asUser(user)
  return isSiteAdmin(u) || isSubjectAdminForAny(u)
}

/** Assignments are readable by role managers (Site/Subject Admins) and the user themselves. Before
 *  the 2026-07-02 roster relaxation the collection read gate made this implicit; now that any
 *  authenticated user can read user docs, the field guard is what keeps grants non-public
 *  (SPEC §8: the public roster is display names only). */
export const assignmentsReadField: FieldAccess = ({ req: { user }, id }) => {
  const u = asUser(user)
  if (!u) return false
  return isSiteAdmin(u) || isSubjectAdminForAny(u) || u.id === id
}
