import type { GlobalConfig, GlobalBeforeChangeHook } from 'payload'

import { siteAdminOnly } from '../access'
import { CLASSROOM_APP_NAME } from '../lib/productName'
import { parseSchoolName, MAX_SCHOOL_NAME_LENGTH } from '../lib/schoolName'
import { ARES_SCHOOL_CODE_HINT, normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { normalizeSchoolAddress, SCHOOL_ADDRESS_HINT } from '../lib/schoolAddress'
import { installationIdField } from '../fields/identity'
import { saveSystemSettingsEndpoint } from '../endpoints/systemSettingsSave'
import { SYSTEM_FLAGS, type SystemFlag } from '../lib/systemFlagNames'
import type { User } from '../payload-types'

/**
 * System settings — the runtime capability flags for THIS installation (Manage → System).
 *
 * Design: `docs/archive/DESIGN-system-panel-2026-08-21.md`. The deployment model it sits inside — the env
 * CEILING above these flags, and why a flag is never the ceiling — is D1 of
 * `docs/archive/DESIGN-next-direction-2026-08-19.md` plus sections A–G of
 * `docs/archive/DESIGN-d1-deployment-amendments-2026-08-21.md`. Read those before adding a flag.
 *
 * ⚑ THE PROJECT'S FIRST PAYLOAD GLOBAL. Payload-first: globals are built in, so there is no custom
 * persistence here. Two consequences worth knowing before you extend it:
 *
 *   - `GlobalConfig.access` has **no `create`** (verified in the installed 3.87.1 source) — a global
 *     always exists, and its first write is an update. So `read` + `update` is the whole surface.
 *   - `versions: false`, deliberately. Enabling them would give a free change history, and if that is
 *     ever wanted `drafts` MUST stay false: `draft` is RESERVED in this project (SPEC §13) — it
 *     already means an unofficial saved version, and the Guide tells users their drafts live in
 *     Manage → Your saved versions.
 *
 * The Save endpoint accepts `SAVEABLE_FLAGS` plus the school name, school address, ARES school code
 * and term-date corrections. First-run
 * setup also writes the school details and setup record. The commissioning command
 * `scripts/set-school-name.ts` sets the name under the same lock. The reader for enforcement is
 * `lib/systemFlags.ts` (fail-closed,
 * never cached across requests).
 * `publicLibraryLive` still has no enforcement reader — `PUBLIC_LIBRARY_ENABLED` alone governs public
 * discovery — so it is stored but not saveable. Nothing on the panel renders a switch yet: the
 * Discussions toggle arrives with the forum's UI, never before the feature it controls (the
 * never-render-a-toggle-for-something-absent rule, amendments §D).
 *
 * ⚑ AND WHY THERE ARE NO `studentAccess` / `studentQuiz` COLUMNS. The design doc listed them as
 * flags; on implementation that was wrong. Those features are **not built anywhere**, which is a
 * different state from "present but off" (amendments §D), and a DB column for an unbuilt feature is
 * exactly the "ship functions they will never use" the operator was arguing against. They become
 * facts-with-a-reason in the panel, needing no storage. Add a column when there is something to gate.
 */

/**
 * The flags, as one list, so the field set and the provenance diff cannot disagree.
 *
 * ⚑ `outboundEmail` WAS REMOVED, not renamed (operator decision 2026-08-21, while nothing read it). It
 * failed its own standard — a label asserting what the code does not do. Enqueue-gating leaves
 * already-queued mail to send, so it never was an egress control; and it bundled account verification
 * and password reset, which are how an account stays REACHABLE, with message pings and emailed
 * documents, which are conveniences. Turning it off with open registration live could mint accounts
 * that can never verify and make a reset request look successful while deliberately producing nothing.
 * A narrower notification-only flag may return once that design exists — renaming this one would have
 * preserved a decision nobody had earned. `docs/archive/DESIGN-system-panel-2026-08-21.md` holds the open
 * question.
 */
//
// The list itself lives in `lib/systemFlagNames.ts` (dependency-free, so the endpoint, the reader and a
// client-side panel can import it without a cycle); re-exported here for existing importers.
export { SYSTEM_FLAGS }

/**
 * Record who changed which flag, and when — per flag, not one pair for the whole global.
 *
 * ⚑ PER-FLAG IS THE POINT (operator decision 2026-08-21). "Last change only" was the brief, and a
 * single `changedBy`/`changedAt` pair satisfies it while answering the wrong question: *who last
 * touched settings* rather than *who turned public discovery on*. One row per flag is the same storage
 * class and a migration later.
 *
 * Same shape and the same reasoning as `users.assignments`' `grantedBy`/`grantedAt` (#258): the client
 * cannot send these — field access says no to everyone — and the hook below is the only writer. A null
 * means **unknown**, never **nobody**.
 */
const stampFlagChanges: GlobalBeforeChangeHook = ({ data, originalDoc, req }) => {
  // `!data` alone, matching `stampAssignmentProvenance`'s guard — Payload passes an object here, so
  // the `typeof` half this had was unreachable.
  if (!data) return data

  type Row = { flag: string; enabled: boolean; changedBy?: unknown; changedAt?: string }
  const stored = (originalDoc?.flagChanges ?? []) as Row[]
  const before = (originalDoc?.features ?? {}) as Partial<Record<SystemFlag, boolean>>
  const after = (data.features ?? {}) as Partial<Record<SystemFlag, boolean>>
  const changed = SYSTEM_FLAGS.filter(
    (flag) => flag in after && Boolean(after[flag]) !== Boolean(before[flag]),
  )
  const kept = stored.filter((row) => !changed.includes(row.flag as SystemFlag))
  const actorId = (req.user as User | undefined)?.id

  /**
   * ⚑ ALWAYS REASSIGN `flagChanges`, even when nothing changed — this hook OWNS the field, and an
   * incoming value must never survive.
   *
   * ⚑ THIS IS THE ONLY THING PROTECTING PROVENANCE ON THE TRUSTED PATH, and discovering that is what
   * this rewrite is for. The field access below is `create/update: () => false`, which stops a client
   * writing these keys through the ordinary door — but `overrideAccess: true` bypasses FIELD access as
   * well as collection access, and the Save endpoint writes on exactly that path. So the earlier
   * version, which returned early whenever no flag had moved, let a forged `flagChanges` array through
   * untouched on the one path that will carry real traffic. An int case now pins it.
   *
   * Rebuilding from `originalDoc` rather than trusting `data` also means the endpoint does not have to
   * remember to strip the key: it can pass a whole body and provenance is still ours. That is
   * defence-in-depth for the design's separate requirement that the endpoint validate an explicit flag
   * allowlist rather than passing a body through — belt AND braces, because this one is cheap.
   */
  if (actorId == null) {
    /**
     * ⚑ A CHANGED FLAG LOSES ITS ROW, rather than keeping the old one. This said `= stored`, which
     * preserved the previous row for a flag the very same write had just changed — so provenance
     * asserted the OLD value and named a person who did not make the change. False audit data is worse
     * than none, and this is the record an operator would consult precisely when they distrust the
     * state (operator review, 2026-08-21).
     *
     * `kept` already excludes every changed flag, so an absent row means UNKNOWN — the same meaning a
     * null `changedBy` carries everywhere else in this project. Unchanged flags keep their history,
     * because nothing about them became doubtful.
     *
     * Reachable on seeds and system paths (`overrideAccess: true` with no `user`), which is exactly
     * where nobody is available to attribute a change to.
     */
    data.flagChanges = kept
    return data
  }

  const now = new Date().toISOString()
  data.flagChanges = [
    ...kept,
    ...changed.map((flag) => ({
      flag,
      enabled: Boolean(after[flag]),
      changedBy: actorId,
      changedAt: now,
    })),
  ]
  return data
}

export const SystemSettings: GlobalConfig = {
  slug: 'system-settings',
  // No native editing lock (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  label: 'System settings',
  /**
   * ⚑ NOBODY UPDATES THIS THROUGH THE ORDINARY DOOR — not even a Site Administrator.
   *
   * `update: siteAdminOnly` (what part 1 shipped) made every ceremony the panel specifies OPTIONAL: a
   * Site Administrator could `POST /api/globals/system-settings` — the verb Payload actually routes for
   * a global update; PATCH and PUT 404 — and skip the password
   * re-authentication, the `expectedUpdatedAt` freshness token, the public-exposure acknowledgement and
   * the provenance path. Re-authentication that a plain REST call walks past is UI theatre, so the
   * custom Save endpoint has to be the SOLE writer (operator blocker, 2026-08-21).
   *
   * ⚑ `admin: { hidden: true }` DID NOT DO THIS, and I said it did. Verified in the installed 3.87.1
   * source: `globals/operations/update.js` never consults `admin.hidden` — it gates on `executeAccess`
   * alone. Hiding the global removed the admin FORM and left the API wide open, which is a narrowed
   * surface reported as a closed door.
   *
   * ⚑ AND THE TRUSTED PATH SURVIVES, which is why `() => false` is the right shape rather than a
   * clever predicate. That same line reads `!overrideAccess ? await executeAccess(...) : true`, so
   * `payload.updateGlobal({ overrideAccess: true, user })` bypasses this check entirely — and hooks are
   * NOT access-gated, so `stampFlagChanges` still runs and still stamps the real actor. The future Save
   * endpoint authorizes, rate-limits, re-authenticates and validates FIRST, then writes on that path.
   * Read stays Site-Admin-only for the panel; the enforcement readers are server-only modules that use
   * `overrideAccess: true` because the public route must resolve its flag with no user at all.
   */
  access: { read: siteAdminOnly, update: () => false },
  /**
   * ⚑ `hidden: true`, AND IT STAYS HIDDEN. Without it, Payload's built-in globals UI renders both
   * checkboxes and a Save button at `/admin/globals/system-settings`, reachable from the admin nav —
   * so part 1 would have shipped exactly the thing it claims not to: a live-looking switch that
   * changes nothing, because no reader consults these flags yet (amendments §D, "NEVER RENDER A
   * TOGGLE FOR SOMETHING ABSENT"). `hidden` excludes it from the nav AND the routes (verified in the
   * installed 3.87.1 `GlobalAdminOptions`).
   *
   * ⚑ AND DO NOT REMOVE IT IN PART 2, which is the tempting reading. The Manage → System panel is the
   * intended surface precisely because its Save carries a re-authentication and an `expectedUpdatedAt`
   * freshness token; the built-in form carries neither, so exposing it would leave a second writer
   * that bypasses both and make the re-auth decorative. Access control still gates the global to Site
   * Administrators either way — this is about not offering a route around the ceremony.
   */
  admin: { group: 'System', hidden: true },
  versions: false,
  hooks: { beforeChange: [stampFlagChanges] },
  // The password-confirmed writer for features and school details.
  endpoints: [saveSystemSettingsEndpoint],
  fields: [
    // This installation's worldwide id (2026-10-19, `fields/identity.ts`). Read with the rest of the
    // global (Site Administrators); never written by Save — only by the migration and the reset script.
    installationIdField,
    // Written by the school boot check before starting the app. A pending decision stores the
    // candidate hardware separately so a reboot cannot accept a copied database on its own.
    ...(['hardwareId', 'copiedHardwareId'] as const).map((name) => ({
      name,
      type: 'text' as const,
      admin: { readOnly: true },
      access: { read: () => false, update: () => false },
    })),
    {
      name: 'gettingStarted',
      type: 'group',
      fields: [
        { name: 'finished', type: 'checkbox', defaultValue: false },
        { name: 'panelHidden', type: 'checkbox', defaultValue: false },
        { name: 'download', type: 'checkbox', defaultValue: false },
        { name: 'subjectAdmins', type: 'checkbox', defaultValue: false },
        { name: 'discussions', type: 'checkbox', defaultValue: false },
      ],
    },
    {
      name: 'schoolName',
      type: 'text',
      maxLength: MAX_SCHOOL_NAME_LENGTH,
      hooks: { beforeValidate: [({ value }) => (value == null ? null : parseSchoolName(value))] },
    },
    {
      // The address teachers open on the school Wi-Fi (issue 979), printed on sign-in sheets and
      // reset links. An origin only; empty means "the address the administrator is using now".
      name: 'schoolAddress',
      type: 'text',
      hooks: {
        beforeValidate: [
          ({ value }) => (value == null ? null : (normalizeSchoolAddress(value) ?? value) || null),
        ],
      },
      validate: (value: unknown) =>
        value == null || Boolean(normalizeSchoolAddress(value)) || SCHOOL_ADDRESS_HINT,
    },
    {
      name: 'aresSchoolCode',
      type: 'text',
      label: 'ARES school code',
      hooks: {
        beforeValidate: [
          ({ value }) => (value == null ? null : (normalizeAresSchoolCode(value) ?? value)),
        ],
      },
      validate: (value: unknown) =>
        value == null || normalizeAresSchoolCode(value) !== null || ARES_SCHOOL_CODE_HINT,
    },
    {
      // Store the ID as recorded at setup so deleting that account cannot erase the attribution.
      name: 'setupBy',
      type: 'number',
      admin: { readOnly: true },
      access: { update: () => false },
    },
    {
      name: 'setupAt',
      type: 'date',
      admin: { readOnly: true },
      access: { update: () => false },
    },
    { name: 'setupFinishedAt', type: 'date', admin: { hidden: true } },
    { name: 'setupMaterialsJobId', type: 'number', admin: { hidden: true } },
    { name: 'setupMaterialsSkipped', type: 'checkbox', admin: { hidden: true } },
    { name: 'setupPreparation', type: 'json', admin: { hidden: true } },
    { name: 'setupTeachersAdded', type: 'number', admin: { hidden: true } },
    {
      name: 'features',
      type: 'group',
      admin: {
        description:
          'Runtime capabilities. Each one sits INSIDE a deploy-time env ceiling — a flag can never grant what the environment forbids.',
      },
      fields: [
        {
          name: 'publicLibraryLive',
          type: 'checkbox',
          // ⚑ DEFAULTS TRUE, and that is not carelessness about failing closed. Fail-closed governs a
          // failed READ (absence, error, a stale cache) — not the stored default, which must preserve
          // today's behaviour so the enforcement PR is not a silent outage. And it cannot over-grant:
          // `PUBLIC_LIBRARY_ENABLED` is the ceiling, so on an installation that never set it this
          // value is unreachable regardless.
          defaultValue: true,
          label: 'Public library live',
          admin: {
            description:
              'Serve the public Explore routes. Requires PUBLIC_LIBRARY_ENABLED=1 and SERVER_URL at boot — off by env means these routes 404 whatever this says.',
          },
        },
        {
          name: 'forumEnabled',
          type: 'checkbox',
          // ⚑ DEFAULTS TRUE: the forum is on by default (operator decision 2026-10-09,
          // `docs/archive/DESIGN-discussions-2026-10-09.md` §16.1). Fail-closed governs a failed READ, not this
          // stored default — `lib/systemFlags.ts` turns a failed or absent read into "off". The
          // `20261009_*_add_forum_enabled` migration inserts the singleton row, so on a correct database
          // "absent" cannot happen and the default is what an installation actually gets.
          //
          // ⚑ NO ENV CEILING, unlike `publicLibraryLive` — a deliberate deviation from the panel's pattern
          // (§16.3 item 2): the forum exposes nothing beyond signed-in users and works offline, so a
          // ceiling would only add install-time configuration.
          defaultValue: true,
          label: 'Discussions',
          admin: {
            description:
              'The Discuss forum for signed-in users. Off hides every forum entry point and refuses every forum API, for everyone; forum data is kept.',
          },
        },
        {
          name: 'advancedTools',
          type: 'checkbox',
          // ⚑ DEFAULTS FALSE — Standard mode (operator decision 2026-10-20): less-used tools are hidden
          // until a Site Administrator switches them on. Display only, never authorization: every
          // hidden action keeps its existing permissions and API checks (`lib/advancedTools.ts`).
          // Existing installations also start in Standard; the release notes say so.
          defaultValue: false,
          label: 'Advanced tools',
          admin: {
            description:
              'Shows additional editing and sharing tools. It does not change anyone’s permissions.',
          },
        },
        {
          name: 'emailConfirmation',
          type: 'checkbox',
          defaultValue: false,
          label: 'Confirm new accounts by emailed link',
        },
        {
          // Offline or Online school (issue 897). Display only: Online shows the internet features
          // (online checks for materials and updates, donate buttons, links to outside sites); Offline
          // hides them and labels outside links in lessons "needs internet". Email is not affected.
          // ⚑ DEFAULTS FALSE: a new server chooses at setup (the first-register form requires it).
          // The `online_school` migration set existing servers to true so they keep what they show.
          name: 'onlineSchool',
          type: 'checkbox',
          defaultValue: false,
          label: 'Online school',
        },
        {
          // Classroom Navigator runs at /cbe/ on this same server (issue 1088,
          // docs/CLASSROOM-MANAGER-API.md §4.1). On, the sign-in page offers "Go to Classroom
          // Navigator after signing in" and the account menu a Go to Classroom Navigator button.
          // Display only: it opens nothing on this server and grants nothing.
          // ⚑ DEFAULTS TRUE: almost every school server has Classroom Navigator. The
          // `classroom_manager` migration turns it on for existing servers too. A Site Administrator
          // turns it off on a server without it, such as a test site.
          name: 'classroomManager',
          type: 'checkbox',
          defaultValue: true,
          label: `${CLASSROOM_APP_NAME} is installed on this server`,
        },
      ],
    },
    {
      // This school's changes to the shipped term dates (issue 878, `lib/termDates.ts`), one row per
      // changed term. Written only by the Save endpoint, which checks the whole list
      // (`checkTermCorrections`).
      name: 'termCorrections',
      type: 'array',
      fields: [
        { name: 'year', type: 'number', required: true },
        { name: 'term', type: 'number', required: true },
        // First and last school day, YYYY-MM-DD (Africa/Nairobi).
        { name: 'start', type: 'text', required: true },
        { name: 'end', type: 'text', required: true },
      ],
    },
    {
      name: 'flagChanges',
      type: 'array',
      admin: { readOnly: true, description: 'System-written. The last change to each flag.' },
      // System-only, exactly as `grantedBy`/`grantedAt` are: the schema cannot say "only this path may
      // write it", so field access says no to everyone and `stampFlagChanges` is the one writer.
      access: { create: () => false, update: () => false },
      fields: [
        { name: 'flag', type: 'text', required: true },
        { name: 'enabled', type: 'checkbox' },
        {
          name: 'changedBy',
          type: 'relationship',
          relationTo: 'users',
          // ⚑ `maxDepth: 0` for the reason #258 MEASURED: a relationship into `users` populates on
          // every read at `config.defaultDepth` (2, since Payload never defaults `auth.depth`).
          // Nothing reads this populated.
          maxDepth: 0,
        },
        { name: 'changedAt', type: 'date' },
      ],
    },
  ],
}
