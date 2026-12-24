import { Forbidden, type CollectionAfterReadHook, type CollectionConfig } from 'payload'
import type { User } from '../payload-types'

import {
  adminPanelAccess,
  assignmentsReadField,
  assignmentsUpdateField,
  canManageUsers,
  emailReadAccess,
  selfOrSiteAdminField,
  siteAdminField,
  siteAdminOnly,
  staffUser,
  usersCollectionCreate,
  usersCollectionRead,
  usersCollectionUpdate,
} from '../access'
import {
  autoDemotePriorSubjectAdmins,
  enforceAssignmentScope,
  stampAssignmentProvenance,
  grantSiteAdminToFirstUser,
  guardLastSiteAdmin,
  guardLastSiteAdminOnDelete,
  guardPasswordChange,
  guardPendingTeacherGrants,
  lockDeletingUser,
  refuseDisabledLogin,
} from '../hooks/userRoles'
import {
  closeGrantedEditingRequests,
  deleteUserEditingRequests,
} from '../hooks/editingAccessRequests'
import { choosePasswordEndpoint } from '../endpoints/choosePassword'
import { WRITE_PASSWORD_CHANGE_FLAG } from '../lib/initialPassword'
import { lockRows } from '../lib/txDb'
import { protectedLoginEndpoint } from '../endpoints/login'
import { refuseBlankPassword } from '../hooks/blankPassword'
import { equalizeLoginPasswordWork } from '../hooks/loginPasswordWork'
import { rateLimitAuthOperations } from '../hooks/authRateLimit'
import { refreshMutationAuthority } from '../hooks/mutationAuthority'
import { preserveAccountDisabledWire } from '../errors/AccountDisabled'
import {
  queueAccountConfirmationEmail,
  suppressInlineConfirmationEmail,
} from '../hooks/accountConfirmation'
import { isHttpsServerUrl } from '../lib/publicPosture'
import { countSignIn } from '../lib/usageCounts'
import {
  assignEditorEndpoint,
  assignSubjectAdminEndpoint,
  unassignEditorEndpoint,
  unassignSubjectAdminEndpoint,
} from '../endpoints/userAssignments'
import {
  revealResetLinkEndpoint,
  setSignInDisabledEndpoint,
  setSiteAdminEndpoint,
} from '../endpoints/userAdminActions'
import { userSearchEndpoint } from '../endpoints/userSearch'
import { approveAccountsEndpoint } from '../endpoints/approveAccounts'
import { verifyEmailThrottledEndpoint } from '../endpoints/verifyEmail'
import { forgotPasswordQueuedEndpoint } from '../endpoints/forgotPassword'
import { redeemResetCodeEndpoint } from '../endpoints/resetCode'
import { firstSignInEndpoint } from '../endpoints/firstSignIn'
import { tourSeenEndpoint } from '../endpoints/tourSeen'
import { saveTeachingSubjectsEndpoint } from '../endpoints/saveTeachingSubjects'
import { importTeachersEndpoint, newTeacherCodesEndpoint } from '../endpoints/teacherImport'
import { cascadeDeleteUserFavorites } from './Favorites'
import { cascadeDeleteUserRecovery } from './EditRecovery'
import { cascadeDeleteUserMessages } from './Messages'
import { cascadeDeleteUserParticipation } from './DiscussionParticipation'
import { cascadeDeleteUserNotes } from './FeedbackNotes'
import { originInstallationField, worldwideIdField } from '../fields/identity'
import { keepDeletedStaffName } from '../lib/deletedStaff'

// Payload fills array fields with [] after field read access has removed them.
const omitPrivateGrantReads: CollectionAfterReadHook<User> = async ({
  doc,
  overrideAccess,
  req,
}) => {
  if (!overrideAccess && !(await emailReadAccess({ id: doc.id, req }))) {
    delete doc.adminGrantReads
    delete doc.editingToursSeen
  }
  return doc
}

/**
 * Users + roles (SPEC §8).
 *
 *  - `roles` (global): contains 'siteAdmin' for Site Administrators. Empty for everyone else.
 *  - `assignments` (per subject-grade): each row grants 'subjectAdmin' or 'editor' for one
 *    SubjectGrade. A user with neither a site-admin role nor any assignment is a Teacher
 *    (view/export only) — the implicit default.
 *
 * Security fixes over the scaffold default: admin-panel access is gated (editors/subject
 * admins/site admins only, not teachers); the title is `name`, not `email`; `email` is
 * readable only by its owner and site admins.
 */
export const Users: CollectionConfig = {
  slug: 'users',
  // No native editing locks: no Take over UI here, so a lock could only block App actions
  // (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  auth: {
    // Abuse budgets belong to clients, never to an account an attacker can name.
    maxLoginAttempts: 0,
    // 2-hour inactivity window (a comfortable work session; was 15 min — too short in practice,
    // 2026-07-04). With admin.autoRefresh off (the default), the admin shows a "Stay logged in?"
    // prompt ~1 min before expiry and force-logs-out at expiry if unattended — so a walked-away
    // session (even with the tab open) still clears itself. Active editors get one prompt per
    // window; explicit Log Out is immediate. IdleLogout enforces the deadline on stale tabs.
    tokenExpiration: 7200,
    // Secure derives from the public posture (Phase 5 A5): an https SERVER_URL means the auth
    // cookie refuses plaintext transport — Codex #1's "Secure-cookie check" made structural.
    // Internal hosts (SERVER_URL empty/http) keep today's behavior; sameSite stays Payload's
    // Lax default (the CSRF property the mark-read POST relies on).
    cookies: { secure: isHttpsServerUrl(process.env.SERVER_URL) },
    // NOTE: there is deliberately no `forgotPassword.generateEmailHTML` here any more (L3-R1,
    // 2026-07-20). The reset email is no longer sent inline by the operation — the shadowing
    // `forgotPasswordQueuedEndpoint` runs it with `disableEmail: true` and hands delivery to the
    // retrying `passwordResetEmail` job, which now owns the template. Re-adding a generator here
    // would be dead code on the app's own path (the endpoint disables it), so if you need to change
    // the reset email, change `jobs/passwordResetEmail.ts`.
    // Payload enforces confirmation for login and JWTs and generates the verification token.
    // Delivery, when selected, belongs to the accountConfirmationEmail job.
    verify: true,
  },
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'roles'],
    // "Users", not "People" (D1, docs/archive/DESIGN-manage-accordion-2026-08-16.md). The three TYPE labels
    // (Teacher / Subject-grade administrator / Site administrator) are unchanged — this is the noun
    // for the collection, and it stays accurate when students arrive as their own collection (D8).
    group: 'Users',
    hidden: ({ user }) => !canManageUsers(user as User),
    components: {
      views: {
        list: { Component: '@/components/RedirectToManage#RedirectUsersToManage' },
      },
    },
  },
  access: {
    admin: adminPanelAccess,
    read: usersCollectionRead,
    // Open self-registration or Site-Admin people management — policy + rationale live with
    // their read/update siblings in access/index.ts (usersCollectionCreate, 2026-07-09).
    create: usersCollectionCreate,
    update: usersCollectionUpdate,
    delete: siteAdminOnly,
    unlock: siteAdminOnly,
  },
  hooks: {
    afterRead: [omitPrivateGrantReads],
    // Payload's production error formatter can lose custom `APIError.data` across Next server chunks
    // when its `instanceof APIError` check sees a different constructor identity. Repair only the
    // public ACCOUNT_DISABLED marker after formatting; the real-network test pins the exact result.
    afterError: [preserveAccountDisabledWire],
    // Throttle the unauthenticated auth surface (SPEC §11 "generation, auth"): login and
    // forgot-password mail budgets and client-scoped login budgets. See hooks/authRateLimit.
    beforeOperation: [
      suppressInlineConfirmationEmail,
      rateLimitAuthOperations,
      equalizeLoginPasswordWork,
      refuseBlankPassword,
      refreshMutationAuthority,
    ],
    // ⚑ `beforeLogin` runs in BOTH `login` and `resetPassword` (the latter inline, before it signs
    // the token — verified in auth/operations/resetPassword.js:113). One hook, two entry points;
    // see `refuseDisabledLogin` for why that is intended rather than incidental.
    beforeLogin: [
      refuseDisabledLogin,
      ({ req, user }) => {
        // Native login and password reset both run this hook. The first sign-in endpoint
        // clears the pending flag inside the same transaction that sets the new password.
        if ((user as User).firstSignInPending === true) throw new Forbidden(req.t)
        return user
      },
    ],
    // Usage counts (issue 877): every session Payload issues counts as a sign-in (lib/usageCounts).
    afterLogin: [countSignIn],
    afterLogout: [
      async ({ req }) => {
        // Payload reads and writes a full user snapshot to remove the current session.
        const caller = staffUser(req.user)
        if (caller?.mustChangePassword) await lockRows(req, 'users', [caller.id])
      },
    ],
    // ⚑ `guardLastSiteAdmin` runs LAST of the beforeChange hooks, so the other three do their work
    // before the shared advisory key is taken. That is ordering hygiene, NOT a hold-duration
    // optimisation — `pg_advisory_xact_lock` releases at commit, so the key is held across the
    // UPDATE and afterChange regardless (see its docblock). It still fires on the disable endpoint's
    // `overrideAccess: true` write: overrideAccess bypasses access control, not hooks.
    beforeChange: [
      grantSiteAdminToFirstUser,
      guardPasswordChange,
      guardPendingTeacherGrants,
      enforceAssignmentScope,
      // After the guard: no point stamping provenance onto a write that is about to be refused.
      // Before `guardLastSiteAdmin`, which its own comment says must stay last.
      stampAssignmentProvenance,
      guardLastSiteAdmin,
    ],
    afterChange: [
      autoDemotePriorSubjectAdmins,
      closeGrantedEditingRequests,
      queueAccountConfirmationEmail,
    ],
    // A user's favorites and messages are personal rows with NOT NULL user FKs — cascade them, or
    // the delete 23502s (same shape as the lesson-plan cascades). See collections/Favorites and
    // collections/Messages.
    beforeDelete: [
      // Before the cascades: refusing the delete must happen before its children are removed.
      guardLastSiteAdminOnDelete,
      // Then lock the account's row, so no cascade below can be outrun by a concurrent insert.
      lockDeletingUser,
      deleteUserEditingRequests,
      cascadeDeleteUserFavorites,
      cascadeDeleteUserMessages,
      cascadeDeleteUserRecovery,
      // Discussion participation is personal state; forum POSTS survive with `author` cleared.
      cascadeDeleteUserParticipation,
      cascadeDeleteUserNotes,
      keepDeletedStaffName,
    ],
  },
  endpoints: [
    protectedLoginEndpoint,
    // Lazy, paginated Site-Admin directory for Manage → Users (D11). Registered before the dynamic
    // account-action routes so `/search` is unambiguously a collection endpoint, never a user id —
    // an ORDER dependency, and therefore pinned by `tests/unit/userSearchWiring.spec.ts` rather than
    // left to this comment.
    userSearchEndpoint,
    approveAccountsEndpoint,
    importTeachersEndpoint,
    newTeacherCodesEndpoint,
    firstSignInEndpoint,
    choosePasswordEndpoint,
    // The signed-in user records a welcome tour as finished or skipped on their own account (issue 730).
    tourSeenEndpoint,
    saveTeachingSubjectsEndpoint,
    // Narrow, freshness-guarded editing-access grant/removal for the Manage Editors widget — replaces the
    // widget's full-array PATCH (lost-update hazard on authorization data). See endpoints/userAssignments.
    assignEditorEndpoint,
    unassignEditorEndpoint,
    // Site-Admin-only appointment / vacating of a subject-grade's administrator (D6a). Same freshness
    // token and lock order as the editor routes; the role is baked into the route, never read from
    // the body — see endpoints/userAssignments.
    assignSubjectAdminEndpoint,
    unassignSubjectAdminEndpoint,
    // Shadows Payload's native POST /forgot-password so the response cannot differ between a
    // registered and an unknown address (L3-R1). Delivery moves to the retrying job below.
    forgotPasswordQueuedEndpoint,
    // SHADOWS the native POST /verify/:id (custom endpoints match first) to add the site-global
    // rate cap the native op has no hook seam for. See endpoints/verifyEmail.
    verifyEmailThrottledEndpoint,
    // Site-Admin account actions (D5/D13a). Each authorizes the caller, then writes with
    // `overrideAccess: true` because the fields involved are system-set — see endpoints/userAdminActions.
    revealResetLinkEndpoint,
    // Public: trades an administrator-issued short code + email for that reset token (2026-11-01).
    redeemResetCodeEndpoint,
    setSiteAdminEndpoint,
    setSignInDisabledEndpoint,
  ],
  fields: [
    {
      name: 'teaches',
      type: 'relationship',
      relationTo: 'subject-grades',
      hasMany: true,
      admin: { hidden: true },
      access: {
        read: ({ req, id }) => staffUser(req.user)?.id === id && id != null,
        create: () => false,
        update: () => false,
      },
    },
    {
      name: 'teachingGridCompleted',
      type: 'checkbox',
      defaultValue: false,
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
    },
    // Welcome state can reveal administrator roles and grants. Keep it private like email.
    {
      name: 'siteWelcomeRead',
      type: 'checkbox',
      defaultValue: false,
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
    },
    {
      name: 'adminWelcomeDeferredAt',
      type: 'date',
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
    },
    {
      name: 'adminGrantReads',
      type: 'array',
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
      fields: [
        { name: 'subjectGradeId', type: 'number', required: true },
        { name: 'grantedAt', type: 'date', required: true },
      ],
    },
    // The welcome tours this account has finished or skipped (issue 730), so they count on every
    // device. Written only by the user themselves through POST /api/users/:id/tour-seen.
    {
      name: 'tourSeenAt',
      type: 'date',
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
    },
    {
      name: 'editingToursSeen',
      type: 'array',
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
      fields: [{ name: 'subjectGradeId', type: 'number', required: true }],
    },
    // Retain the old columns for restore compatibility; the login hook clears old lock state.
    {
      name: 'loginAttempts',
      type: 'number',
      defaultValue: 0,
      hidden: true,
      access: { create: () => false, update: () => false },
    },
    {
      name: 'lockUntil',
      type: 'date',
      hidden: true,
      access: { create: () => false, update: () => false },
    },
    // Short one-time reset code, minted beside the reset link (2026-11-01) for a teacher on a laptop
    // with no phone: they type their email and the code on Forgot password. Only a hash is stored;
    // system-written by `reveal-reset-link` and `redeem-reset-code` only. See endpoints/resetCode.
    {
      name: 'resetCodeHash',
      type: 'text',
      hidden: true,
      access: { create: () => false, update: () => false },
    },
    {
      name: 'resetCodeExpiresAt',
      type: 'date',
      hidden: true,
      access: { create: () => false, update: () => false },
    },
    {
      name: 'resetCodeAttempts',
      type: 'number',
      defaultValue: 0,
      hidden: true,
      access: { create: () => false, update: () => false },
    },
    {
      name: 'mustChangePassword',
      type: 'checkbox',
      defaultValue: false,
      admin: { hidden: true },
      access: { read: emailReadAccess, create: () => false, update: () => false },
      hooks: {
        // Also protect writes where native Payload operations use overrideAccess.
        beforeChange: [
          ({ context, previousValue }) =>
            context[WRITE_PASSWORD_CHANGE_FLAG] ?? previousValue ?? false,
        ],
      },
    },
    // Null for other accounts, true until an imported Teacher has a password.
    {
      name: 'firstSignInPending',
      type: 'checkbox',
      admin: { hidden: true },
      access: { read: siteAdminField, create: () => false, update: () => false },
    },
    ...(
      [
        { name: 'firstSignInHash', type: 'text' },
        { name: 'firstSignInNonce', type: 'text' },
        { name: 'firstSignInExpiresAt', type: 'date' },
        { name: 'firstSignInAttempts', type: 'number' },
      ] as const
    ).map((field) => ({
      ...field,
      hidden: true,
      access: { read: () => false, create: () => false, update: () => false },
    })),
    // A person's permanent worldwide id is read like their email: themselves and Site Administrators
    // only, so the Users API cannot be used to list everyone's durable identifiers (2026-10-19).
    worldwideIdField(emailReadAccess),
    // The installation the account was created on (2026-10-29) — the person's home school once
    // schools sync. Read like the uid.
    originInstallationField(emailReadAccess),
    {
      name: 'name',
      type: 'text',
      required: true,
      label: 'Display name',
      admin: { description: 'Shown next to versions you save.' },
      access: { update: selfOrSiteAdminField },
    },
    {
      // Override the auth-provided email field to add field-level read privacy (SPEC §8).
      name: 'email',
      type: 'email',
      access: {
        read: emailReadAccess,
        // Site-Admin-only since email verification (Codex 2026-07-10): Payload verifies only on
        // CREATE — an update neither clears `_verified` nor mints a token, so a self-service
        // change would let a verified account claim any unregistered address without proving
        // ownership. Changing an address is a Site-Admin action until a re-verify flow exists.
        update: siteAdminField,
      },
    },
    {
      // Override auth.verify's `_verified` base field: Payload's default gives EVERY authenticated
      // user create/read/update on it (defaultAccess, verified in installed
      // auth/baseFields/verification.js). Open registration made the create axis load-bearing
      // (same lesson as `roles` below, 2026-07-09): a signup body carrying `_verified: true` must
      // strip, or verification is self-service. The verify op itself writes via db.updateOne and
      // registerFirstUser via overrideAccess, so neither is affected by this gate.
      name: '_verified',
      type: 'checkbox',
      access: {
        create: siteAdminField,
        read: emailReadAccess, // self or Site Admin — verification status is personal, like email
        update: siteAdminField, // manual verify = Site-Admin repair action
      },
    },
    {
      /**
       * Sign-in disabled — the normal offboarding action (D13a). Disabling preserves attribution
       * where deleting destroys it irreversibly, so this is the presented default and deletion the
       * deliberate secondary choice.
       *
       * ⚑ EVERY ACCESS AXIS IS STATED SEPARATELY, and that is not verbosity. An earlier plan draft
       * said this field "follows `_verified`" — but `_verified` directly above is THREE different
       * rules, and summarising them as one is how the partial-disablement defect got in.
       *
       *   create  `() => false`      Nobody is created disabled. An account is disabled AFTER it
       *                              exists, so there is no create path to permit — which also
       *                              answers "does 'the endpoint is the only writer' include
       *                              creation?": there is nothing to include.
       *   read    `emailReadAccess`  Self or Site Admin. Account status is personal, exactly like
       *                              `_verified` and `email`.
       *   update  `() => false`      SYSTEM-SET. The disable endpoint is the only writer.
       *
       * ⚑ THE UPDATE AXIS IS THE LOAD-BEARING ONE, and `siteAdminField` would be WRONG here even
       * though a Site Admin is the only person who may disable anyone. Payload's base `sessions`
       * field carries `update: () => false` (`auth/baseFields/sessions.js`, verified), so only an
       * `overrideAccess: true` path can clear sessions. If this flag were ordinarily PATCHable, a
       * Site Admin could flip it through generic REST or the native document view and **no session
       * clearing would happen** — an account disabled on paper whose holder stays signed in for up
       * to two hours. Partial disablement is worse than none, because every UI reports success.
       *
       * The freshness-guarded endpoint therefore sets this and `sessions: []` atomically, with
       * `overrideAccess: true`, AFTER authorizing the caller.
       */
      name: 'signInDisabled',
      type: 'checkbox',
      defaultValue: false,
      access: {
        create: () => false,
        read: emailReadAccess,
        update: () => false,
      },
      admin: {
        description:
          'Set from Manage. Disabling signs the user out immediately and blocks future sign-in; their authored versions are untouched.',
      },
    },
    {
      // Override auth.verify's `_verificationToken` base field ONLY to index it (Codex
      // 2026-07-10): the public verify endpoint looks a token up per request, and without an
      // index every bogus token scans the users table. Base access (create/update: () => false),
      // hidden, and the token-clearing hook all survive the merge — this adds one key.
      name: '_verificationToken',
      type: 'text',
      index: true,
    },
    {
      name: 'roles',
      type: 'select',
      hasMany: true,
      options: [{ label: 'Site administrator', value: 'siteAdmin' }],
      defaultValue: [],
      saveToJWT: true,
      admin: {
        description: 'Gives this person full access to the system.',
      },
      access: {
        // Only site admins may grant/revoke the global admin role. `create` matters since open
        // registration (2026-07-09): the collection create gate no longer implies a trusted
        // caller, so a signup body's `roles` must strip here (first-user bootstrap still works —
        // grantSiteAdminToFirstUser runs AFTER the strip). System paths bypass via overrideAccess.
        create: siteAdminField,
        read: siteAdminField,
        update: siteAdminField,
      },
    },
    {
      name: 'assignments',
      type: 'array',
      label: 'Subject-grade access',
      labels: { singular: 'Assignment', plural: 'Assignments' },
      admin: {
        description:
          'Grant editing access, or Subject-grade administrator access, for each subject and grade.',
      },
      access: {
        // Grants are not public: with the names-only roster relaxation (SPEC §8, 2026-07-02) the
        // collection read gate no longer hides them, so the field guard must.
        read: assignmentsReadField,
        // Like `roles` above: open registration makes the create axis load-bearing too.
        create: assignmentsUpdateField,
        // Entry gate; enforceAssignmentScope constrains which rows a subject admin may change.
        update: assignmentsUpdateField,
      },
      fields: [
        {
          name: 'subjectGrade',
          type: 'relationship',
          relationTo: 'subject-grades',
          required: true,
        },
        {
          name: 'role',
          type: 'select',
          required: true,
          options: [
            // Labels are display-only (DESIGN-user-model-language, 2026-07-29); the stored VALUES
            // ('subjectAdmin' / 'editor') are unchanged — renaming them would force a migration for
            // zero user benefit. 'editor' surfaces to users as "editing access", not a type.
            { label: 'Subject-grade administrator', value: 'subjectAdmin' },
            { label: 'Editing access', value: 'editor' },
          ],
        },
        /**
         * ⚑ PROVENANCE (2026-08-19, operator decision). Who granted this row, and when.
         *
         * It exists because of what is about to become possible: a Subject Administrator handing
         * administration of their own subject-grade to a colleague, without a Site Administrator in
         * the loop. That transfer is IRREVERSIBLE to the person making it — only a Site Administrator
         * can undo it — and until now nothing recorded who did it. `docs/DECISIONS.md`'s D6a audit
         * query says so explicitly: it "cannot distinguish a legitimate Site-Admin grant from a
         * self-appointment", because the data does not carry the answer.
         *
         * ⚑ ON EVERY ROW, not just `subjectAdmin` ones. Editing-access grants are the far more
         * frequent thing an audit actually asks about ("who gave this teacher edit rights on Biology
         * G10?"), the migration costs the same either way, and a field that exists for one role
         * invites a second migration the first time someone asks about the other.
         *
         * ⚑ SYSTEM-WRITTEN ONLY. `update`/`create` are `() => false` so no client can forge them; the
         * value is stamped by `stampAssignmentProvenance` in `hooks/userRoles.ts`, which runs after
         * field access has already stripped anything a caller tried to send. Same division as
         * `signInDisabled`: the schema cannot express "only this path may write it", so the field
         * access says no to everyone and the hook is the one writer.
         *
         * Nullable with no backfill: every row that predates this knows nothing about its own origin,
         * and inventing a grantor would be worse than admitting that. The UI must therefore read a
         * null as "unknown", never as "nobody".
         *
         * ⚑ SCOPED TO THE LIFE OF THE ROW, which is the honest limit of this design. Provenance is a
         * projection of current state, not a history: revoke an assignment and the record of who
         * granted it is deleted with it, so "did somebody appoint themselves?" is answerable only
         * while the appointment still stands. That is the same class of limitation as the migration's
         * `ON DELETE set null` note (delete the grantor's account and the surviving row degrades to
         * "unknown"), one layer up. Answering it after the fact needs an append-only grant log, where
         * a revocation is an event rather than a deletion — deliberately not built now, because a
         * collection, migration, access rules and read surface are a large multiple of what was asked
         * for, and the row-level fields answer the D6a audit query as it is actually posed.
         */
        {
          name: 'grantedBy',
          type: 'relationship',
          // ⚑ `maxDepth: 0` IS LOAD-BEARING, not tidiness. This is a self-referential relationship on
          // a field inside `req.user`, which the JWT strategy loads on EVERY authenticated request at
          // `collection.auth.depth` — and Payload never defaults that, so `afterRead` falls back to
          // `config.defaultDepth`, which is 2 (verified in the installed 3.87.1 source, not recalled).
          // At depth 2 each request would populate the grantor's document, and then that grantor's own
          // `grantedBy` in turn: one to two extra batched `users` SELECTs per request, forever, for a
          // value nothing reads populated (`lib/editorGroups.ts` queries at `depth: 0`). Capping it
          // here makes `shouldPopulate` falsy in `relationshipPopulationPromise`, so no query is
          // issued and the value stays an id — which is also what `stampAssignmentProvenance`'s
          // carry-forward relies on. It does not change the generated types (`configToJSONSchema`
          // ignores `maxDepth`), so nothing needs regenerating.
          maxDepth: 0,
          relationTo: 'users',
          admin: { readOnly: true },
          access: { create: () => false, update: () => false },
        },
        {
          name: 'grantedAt',
          type: 'date',
          admin: { readOnly: true },
          access: { create: () => false, update: () => false },
        },
      ],
    },
  ],
}
