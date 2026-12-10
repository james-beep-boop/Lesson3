import type { CollectionBeforeDeleteHook, CollectionConfig } from 'payload'

/**
 * Edit recovery (SPEC §5/§13, design in `docs/DESIGN-working-drafts.md`) — a per-user, per-source
 * capture of UNSAVED prose edits, so an idle-timeout logout stops destroying work in progress. One
 * row per user and source version in either collection. The row holds an active capture or its
 * retirement marker. The interface calls an active capture a draft (SPEC §5).
 *
 * ⚑ **What the compound unique index does and does NOT do.** It enforces one row per
 * `(user, sourceVersion)` and gives `start`'s upsert its conflict target. It does **not** enforce the
 * protocol's central rule that *capture never inserts*:
 *
 *   - a capture INSERTing when no row exists would SUCCEED — the index sees no duplicate, and the
 *     explicit-start step would have been silently optional;
 *   - a capture UPDATEing a RETIRED row would also succeed — resurrection, which is the exact thing
 *     retirement markers exist to prevent.
 *
 * Only capture's update-only SQL (`WHERE … retired_at IS NULL AND revision = $expected`) and its
 * regression case (§7 case 15) prevent those. Do not read the index as protection and write an
 * upsert here: an earlier revision of the design called capture an "upsert" and thereby undid the
 * whole protocol. `start` is the ONLY insert-or-reactivate path.
 *
 * **Access is closed on all four operations, and each closure carries its own reason** (SPEC §5):
 *
 *   - `create`/`update` — `start` needs an atomic upsert and `capture` an atomic CAS; Payload's
 *     default REST offers neither, so both go through endpoints that authorize first and then write
 *     with `overrideAccess`.
 *   - `read` — closing it makes "lost editing access ⇒ cannot restore" STRUCTURAL rather than
 *     incidental. The restore prompt reads through an endpoint that re-runs authorization.
 *   - `delete` — stops an owner erasing their own retirement marker, which would let a retired
 *     capture be recreated.
 *
 * Nothing client-facing, so it is hidden from the admin panel entirely (§13 minimal UI). Site Admins
 * see existence and metadata through `GET /:id/recovery/meta`, never content.
 *
 * ⚑ Tests that assert this closure MUST pass `overrideAccess: false` **and** an explicit `user` —
 * Payload's Local API defaults `overrideAccess` to true and would bypass every function below,
 * passing vacuously. House pattern: the docblock of `tests/int/access.int.spec.ts`.
 *
 * The deletion hooks remove recovery rows before deleting a user or source version (§7 cases
 * 17–18). Each version hook also runs when deleting a parent or replacing a deck on import. A delete
 * that skips them fails on a database constraint rather than orphaning a row (EDIT_RECOVERY_CHECKS).
 */

/**
 * Cascade: remove recovery rows pointing at a parent BEFORE the parent row goes, inside the parent
 * delete's transaction (`req`) and with `overrideAccess` (collection `delete` is closed to everyone).
 *
 * These rows are DELETED, not retired. Retirement is a tombstone for a source that still exists, to
 * fence resurrection of a live pair; once the parent is gone the pair can never recur, so there is
 * nothing left to fence and a tombstone would only leak that the user had been editing.
 */
const cascadeDeleteRecoveryBy =
  (field: 'sourceVersion' | 'deckVersion' | 'user'): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    await req.payload.delete({
      collection: 'edit-recovery',
      where: { [field]: { equals: id } },
      depth: 0,
      // `payload.delete` by `where` SELECTs the matching documents before deleting them, and these
      // rows carry up to MAX_CAPTURE_BYTES of jsonb. Excluding `content` keeps the whole capture from
      // being parsed into a JS object and immediately discarded — inside the save-as-new transaction,
      // on the version the user was just editing, which is exactly the row most likely to be large.
      // (`id` is not a selectable key: Payload always returns it.)
      select: { content: false },
      overrideAccess: true,
      req,
    })
  }

/** beforeDelete on `lesson-bundle-versions` — per row even for bulk deletes, so plan deletion is
 *  covered transitively (§7 case 17). */
export const cascadeDeleteVersionRecovery = cascadeDeleteRecoveryBy('sourceVersion')
export const cascadeDeleteDeckVersionRecovery = cascadeDeleteRecoveryBy('deckVersion')
/** beforeDelete on `users` (§7 case 18). */
export const cascadeDeleteUserRecovery = cascadeDeleteRecoveryBy('user')

/**
 * Database CHECK constraints on `edit_recovery` (SPEC §13; DECISIONS 2026-11-28). Payload fields
 * cannot declare a CHECK, so `payload.config.ts` adds these to the drizzle table in `afterSchemaInit`
 * (dev/test `push` builds them from there) and migration `20261128_060000_edit_recovery_source_check`
 * creates them in production. The expression text is what drizzle-kit reads back from Postgres, so
 * `push` sees no difference; `tests/unit/editRecoverySourceCheck.spec.ts` keeps the migration in step with this.
 *
 *   - `oneSource`: a row belongs to exactly one version, of a plan or of a deck. Both version FKs are
 *     `ON DELETE SET NULL`, so a version delete that skipped the cascade hooks above would otherwise
 *     leave a row with no source, which the kernel cannot read back. With this check the delete fails.
 *   - `planMatchesSource`: `lessonPlan` is set exactly for plan rows. It restores the NOT NULL that
 *     plan rows had before deck drafts, and keeps a deck row from carrying a plan id.
 */
export const EDIT_RECOVERY_CHECKS = {
  oneSource: {
    name: 'edit_recovery_one_source_check',
    expression: 'num_nonnulls(source_version_id, deck_version_id) = 1',
  },
  planMatchesSource: {
    name: 'edit_recovery_lesson_plan_check',
    expression: '(source_version_id IS NULL) = (lesson_plan_id IS NULL)',
  },
} as const

/** Every operation closed. Written once and reused so no operation can drift open by omission. */
const closed = () => false

export const EditRecovery: CollectionConfig = {
  slug: 'edit-recovery',
  // No native editing locks: no Take over UI here, so a lock could only block App actions
  // (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  admin: {
    hidden: true,
  },
  indexes: [
    { fields: ['user', 'sourceVersion'], unique: true },
    { fields: ['user', 'deckVersion'], unique: true },
  ],
  access: {
    read: closed,
    create: closed,
    update: closed,
    delete: closed,
  },
  fields: [
    {
      // Only a second-parent id and resolved field keys; bounded and authorized by recovery endpoints.
      name: 'combineContext',
      type: 'json',
    },
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'sourceVersion',
      type: 'relationship',
      relationTo: 'lesson-bundle-versions',
      index: true,
    },
    {
      name: 'deckVersion',
      type: 'relationship',
      relationTo: 'deck-versions',
      index: true,
    },
    {
      // Denormalised from the source version so metadata/cleanup can list by plan without loading
      // every version. Deck captures use only their deckVersion relationship.
      name: 'lessonPlan',
      type: 'relationship',
      relationTo: 'lesson-plans',
      index: true,
    },
    {
      // Server-issued. Fences RETIREMENT across sessions: a retirement carrying a stale generation
      // is refused, so a slow tab cannot retire a session that has since been reactivated.
      name: 'generation',
      type: 'number',
      required: true,
    },
    {
      // Monotonic per write. Fences CONCURRENT WRITES: capture is a compare-and-set on this value,
      // and every advancing write returns the resulting token for the client to adopt.
      name: 'revision',
      type: 'number',
      required: true,
    },
    {
      // Null = active. Set = tombstone, with `content` cleared in the same atomic statement.
      name: 'retiredAt',
      type: 'date',
      index: true,
    },
    {
      // The source's `updatedAt` when this session began. A mismatch at restore means the source
      // moved underneath the capture, so the overlay is view/copy/discard only — never applied.
      name: 'baseUpdatedAt',
      type: 'date',
      required: true,
    },
    {
      // Guards restoring a capture taken under an older field shape. Same rule: view/copy only.
      name: 'schemaVersion',
      type: 'text',
      required: true,
    },
    {
      // A SPARSE MAP OF PROSE LEAVES KEYED BY ROW ID — not a bundle snapshot. Row ids appear only as
      // keys, are validated against the current source on restore, and are never written back as
      // field values. Derived from the `*_PROSE` whitelists in `lib/proseFields.ts`, so admin-only
      // fields (`resourceLinks`, `phase`, `rubric`, answer keys, META…) cannot enter a capture by
      // construction rather than by policy.
      //
      // JSON rather than native nested fields, per the exception AGENTS.md records for exactly this
      // collection: the native-fields rule governs the CONTENT OF RECORD (the bundle), and a sparse
      // overlay of arbitrary row ids has no fixed shape to model. NULL once retired.
      name: 'content',
      type: 'json',
    },
  ],
}
