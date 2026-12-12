import {
  APIError,
  ValidationError,
  type CollectionBeforeDeleteHook,
  type CollectionBeforeValidateHook,
  type FieldHook,
  type PayloadRequest,
} from 'payload'

import { relId } from '../lib/relId'
import { isReplacedVersion, REPLACED_DELETE_CONTEXT } from '../lib/replaceSeries'
import { lockRows } from '../lib/txDb'
import { planSeries, type VersionSeries } from '../lib/versionSeries'

const pointerError = (series: VersionSeries, message: string, req: PayloadRequest) =>
  new ValidationError(
    { collection: series.parent, errors: [{ message, path: 'officialVersion' }] },
    req.t,
  )

export async function isOfficialVersion(
  req: PayloadRequest,
  parentId: number,
  versionId: number | string,
  series: VersionSeries = planSeries,
): Promise<boolean> {
  const parent = await req.payload.findByID({
    collection: series.parent,
    id: parentId,
    depth: 0,
    select: { officialVersion: true },
    overrideAccess: true,
    req,
  })
  return relId(parent.officialVersion) === relId(versionId)
}

export function guardOfficialDeletion(series: VersionSeries): CollectionBeforeDeleteHook {
  return async ({ id, req }) => {
    const version = (await req.payload.findByID({
      collection: series.versions,
      id,
      depth: 0,
      select: { [series.parentKey]: true },
      overrideAccess: true,
      req,
    })) as unknown as Record<string, unknown>
    const parentId = relId(version[series.parentKey])
    if (parentId == null) return
    const deleting = req.context[series.parent] as Set<string> | undefined
    if (deleting?.has(String(parentId))) return

    // ⚑ SERIALISE against a concurrent promotion BEFORE the read that decides. Do not remove this
    // without reading the whole comment — two of the three locks originally written for this race WERE
    // removed as unprovable (DECISIONS 2026-08-14), and this is the one that is load-bearing. It serves
    // plans and decks alike: the same guard is wired as `guardOfficialDeletion(planSeries)` and
    // `guardOfficialDeletion(deckSeries)`.
    //
    // THE RACE. Two authorized admins, no attacker, no operator error:
    //
    //   1. A deletes version V. This guard reads the parent's `officialVersion`, sees W, and allows the
    //      delete because V ≠ W.
    //   2. B promotes V. `make-official` moves the pointer to V and commits.
    //   3. A's delete commits. The FK is `ON DELETE SET NULL`, so the pointer B just set is nulled.
    //
    // The parent then has NO Official version: a plan vanishes from the library (which lists plans via
    // their Official version) and the snapshot B approved is gone. A deck is in the same position —
    // `decks.official_version_id` is also `ON DELETE SET NULL`.
    //
    // Step 1's READ is the vulnerable half, and the database does not protect it: a plain `SELECT`
    // under READ COMMITTED does not block on another transaction's uncommitted `UPDATE` — it returns
    // the OLD value. Locking first makes this guard wait for an in-flight promotion and then read what
    // was actually committed.
    //
    // The PARENT row is what gets locked, not the version, because the pointer lives on the parent — and
    // a lock on the version would leave two versions of the same parent racing each other.
    //
    // Deliberately AFTER the stand-down above: a parent being deleted in this same request has no
    // pointer left to protect, and locking it there would be pure contention.
    //
    // Re-entrance is safe: `make-official?deletePrevious=true` runs its version delete inside its own
    // transaction, so this re-locks a row that transaction already holds — a no-op to Postgres, not a
    // self-deadlock. And `lockRows` REFUSES to run outside a transaction rather than falling back to
    // the pool, where `FOR UPDATE` is released immediately and would hold nothing while looking exactly
    // like protection.
    //
    // Pinned for plans by `tests/int/officialPointerLock.int.spec.ts` (watched going red against a
    // reverted lock). There is no deck case of that spec yet.
    await lockRows(req, series.table, [parentId])
    if (await isOfficialVersion(req, parentId, id, series)) {
      throw new APIError(
        'This version is Official and cannot be deleted. Make another version Official first.',
        409,
      )
    }
    // Issue 770, under the same lock (review of #795, R2). The delete's access check
    // (`deletableVersionsWhere`) leaves replaced versions out, but Payload makes it before this hook
    // waits for the lock, so a replace that committed meanwhile is only seen here. A replaced version
    // leaves only through the archive (`deleteReplaced`), which keeps it for its year and asks for
    // the password; no other delete — native, Save's delete-the-source, Make Official's
    // delete-previous — may shorten that to Recently deleted's 30 days.
    if (
      !req.context[REPLACED_DELETE_CONTEXT] &&
      (await isReplacedVersion(req, series, Number(id)))
    ) {
      throw new APIError(
        'This version was replaced by an upload. It is kept under Manage → Replaced plans and presentations.',
        409,
      )
    }
  }
}

/** Role scope is checked against the version's grade, which must agree with its parent. */
export function guardVersionSubjectGrade(series: VersionSeries): CollectionBeforeValidateHook {
  return async ({ data, originalDoc, req }) => {
    if (!data) return data
    const parentId = relId(data[series.parentKey] ?? originalDoc?.[series.parentKey])
    const grade = relId(data.subjectGrade ?? originalDoc?.subjectGrade)
    // Required-field validation handles an omitted relationship.
    if (parentId == null || grade == null) return data

    const parent = await req.payload.findByID({
      collection: series.parent,
      id: parentId,
      depth: 0,
      select: { subjectGrade: true },
      overrideAccess: true,
      req,
    })
    const parentGrade = relId(parent.subjectGrade)
    if (parentGrade != null && parentGrade !== grade) {
      throw new ValidationError(
        {
          collection: series.versions,
          errors: [
            {
              message: `Version subject-grade must match its ${series.label}.`,
              path: 'subjectGrade',
            },
          ],
        },
        req.t,
      )
    }
    return data
  }
}

/**
 * Update payloads whose `officialVersion` the caller did NOT send (issue 770, review of #795, R3/R4).
 *
 * ⚑ PAYLOAD FILLS EVERY UNSENT FIELD FROM THE DOCUMENT IT READ before the collection `beforeValidate`
 * hooks run (field `beforeValidate` merges the original document into `data`). So by the time
 * `guardOfficialPointer` sees `data`, a title-only update looks exactly like one that names the
 * pointer, and the filled value is what this request read BEFORE it waited for the row lock. A bulk
 * update that read the old Official, then waited while a replace committed, would carry that now
 * replaced version and be refused as if it had asked to make it Official (or, unrefused, write it
 * back). The field hook below runs before that fill, while an unsent key is still `undefined`, and
 * records the payload here; `guardOfficialPointer` then drops the key, so the database keeps the
 * pointer that is committed when the row lock is granted. A write that names the pointer, even with
 * its old value, is still checked under the lock and refused when that version was replaced (R3).
 */
const unsentPointer = new WeakSet<object>()

/** Field `beforeValidate` hook for a parent's `officialVersion`; wire it on plans and decks. */
export const notePointerUnsent: FieldHook = ({ operation, siblingData }) => {
  if (operation === 'update' && siblingData && siblingData.officialVersion === undefined) {
    unsentPointer.add(siblingData)
  }
  return undefined
}

/** Keep one Official version and ensure it belongs to this parent, even on partial updates. */
export function guardOfficialPointer(series: VersionSeries): CollectionBeforeValidateHook {
  return async ({ data, operation, originalDoc, req }) => {
    // ⚑ THE REMAINING CHECKS COMPARE THE PARENT AGAINST ITS *STORED* OFFICIAL VERSION, so they must run
    // whenever this request can move either side of that comparison — not only when it mentions the
    // pointer. Plans and decks both: `validateOfficialVersionPointer` is `guardOfficialPointer(planSeries)`
    // and Decks.ts wires `guardOfficialPointer(deckSeries)`.
    //
    // This used to read `if (!data?.officialVersion) return data`, which was inconsistent with its own
    // neighbour: the subject-grade comparison below already consults `originalDoc` because it knows an
    // update can be PARTIAL. The early return did not. So a request carrying ONLY `subjectGrade`
    // returned here untouched, and the parent could move to a different subject-grade while its Official
    // version still belonged to the old one — exactly the state the last check in this function exists
    // to prevent, reachable by omitting a field rather than by setting one. Pinned for plans, with this
    // guard in isolation, by `tests/unit/officialPointerPartialUpdate.spec.ts` ("REJECTS moving the plan
    // to another subject-grade when only subjectGrade is submitted").
    //
    // ⚑ THAT SCENARIO IS NO LONGER REACHABLE, and this disjunct is now defence in depth rather than the
    // thing catching it. The parent's own immutability check runs first in the same `beforeValidate`
    // array and rejects ANY changed subject-grade outright: `enforcePlanSubjectGradeImmutable`
    // (hooks/lessonPlan.ts) for plans, and the first function in Decks.ts for decks. So a request
    // arriving here with the key present provably carries the stored value. Keep the disjunct — it is
    // what still holds if that check is ever removed — but do not spend time re-deriving why it fires:
    // read the ⚑ on `enforcePlanSubjectGradeImmutable` first. That the immutability hook rejects the
    // move first, in the real collection chain, is pinned for plans by
    // `tests/int/planIdentityImmutable.int.spec.ts` (its assertions name that hook's error, so this
    // guard refusing the same move cannot pass for it). No deck test pins the deck check's order.
    //
    // ⚑ `'x' in data`, NOT `??`. The distinction is load-bearing twice over:
    //   - An explicit `officialVersion: null` is a system CLEAR (an authenticated clear passes this
    //     check and is rejected just below; fixture teardown, `purgeMarked` in tests/helpers/fixtures.ts,
    //     clears without a user via overrideAccess). `??` would read that null as "not
    //     mentioned" and fall back to the stored pointer, so every clear fetched and validated the very
    //     version it was about to unpoint. `purgeMarked` clears up to 200 plans per `Promise.all`, so
    //     that was hundreds of pointless reads per test run.
    //   - A request touching NEITHER key cannot change any input to either comparison, so its answer is
    //     whatever the previous validated write established. Skipping it is closed inductively: both
    //     sides are gated — the parent side by the immutability check above, the version side by
    //     `guardVersionSubjectGrade` plus the parent and grade fields being system-only on versions.
    //     That saves a read on every ordinary edit (a title, a visibility or a slug change on a plan),
    //     which are interactive admin paths.
    //   Pinned by `tests/unit/officialPointerPartialUpdate.spec.ts` (DB-free; both cases, plans).
    if (data && operation === 'update' && unsentPointer.has(data)) delete data.officialVersion
    if (!data || !('officialVersion' in data || 'subjectGrade' in data)) return data
    // System teardown can explicitly clear a pointer. Ingest sets it after creating the snapshot.
    if (
      operation === 'update' &&
      req.user &&
      'officialVersion' in data &&
      !relId(data.officialVersion)
    ) {
      throw pointerError(
        series,
        `A ${series.label} must keep one Official version; the pointer cannot be cleared.`,
        req,
      )
    }
    if (operation === 'create' && req.user && data.officialVersion) {
      throw pointerError(
        series,
        `A new ${series.label} cannot set an Official version on create; create a version under it first.`,
        req,
      )
    }

    const ref = 'officialVersion' in data ? data.officialVersion : originalDoc?.officialVersion
    if (!ref) return data
    const id = relId(ref)
    if (!id) throw pointerError(series, 'Official version must reference a saved version.', req)

    // ⚑ LOCK THE PARENT BEFORE READING THE CANDIDATE, whenever this update writes the pointer (issue
    // 770, review of #795, R3). This was once deliberately lock-free: the parent `UPDATE` takes the
    // row's write lock on its own, and for the checks below that was enough, because everything they
    // compare is either on the parent row or immutable. `replacedAt` is neither. A replace stamps the
    // OLD versions inside its own transaction, under this same parent lock, and the stamp is invisible
    // to a plain read here until it commits. Without the lock, an overlapping pointer write (the bulk
    // update route takes no early lock) reads the candidate unstamped, waits on the row for the
    // replace to commit, and then points Official at the archived version. Locking first makes this
    // guard wait for the replace and read what it committed. It also covers a write that merely
    // repeats the stored pointer, which a replace has just moved away from a now-replaced version.
    //
    // Only an update that names the pointer pays for it; a create has no parent row yet, and a
    // request that touches only `subjectGrade` does not write the pointer. Pinned by
    // `tests/int/replaceSeries.int.spec.ts` ("an overlapping pointer write …"), which fails with the
    // lock removed.
    const parentId = relId(originalDoc?.id)
    if (operation === 'update' && parentId && 'officialVersion' in data) {
      await lockRows(req, series.table, [parentId])
    }
    const version = (await req.payload.findByID({
      collection: series.versions,
      id,
      depth: 0,
      select: { [series.parentKey]: true, subjectGrade: true, replacedAt: true },
      overrideAccess: true,
      req,
    })) as unknown as Record<string, unknown>
    // Issue 770: a replaced version is never Official again — no route makes it one, the repair form
    // and make-official included. Scope limit of the issue: there is no way back by design.
    // Only a write of the pointer is refused here: a request that did not send it keeps whatever
    // is committed (see `notePointerUnsent`), so the stale copy it read says nothing about it.
    if (version.replacedAt && 'officialVersion' in data) {
      throw pointerError(series, `A replaced version cannot be made Official.`, req)
    }
    if (parentId && relId(version[series.parentKey]) !== parentId) {
      throw pointerError(series, `Official version must belong to this ${series.label}.`, req)
    }
    const grade = relId(data.subjectGrade ?? originalDoc?.subjectGrade)
    if (grade && relId(version.subjectGrade) !== grade) {
      throw pointerError(
        series,
        `Official version must match this ${series.label} subject-grade.`,
        req,
      )
    }
    return data
  }
}

/** Delete the snapshots within the parent deletion's transaction. */
export async function deleteSeriesVersions(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number | string,
): Promise<void> {
  const ids = (req.context[series.parent] as Set<string> | undefined) ?? new Set<string>()
  ids.add(String(parentId))
  req.context[series.parent] = ids

  try {
    const result = await req.payload.delete({
      collection: series.versions,
      where: { [series.parentKey]: { equals: parentId } },
      depth: 0,
      overrideAccess: true,
      req,
    })
    if (result.errors.length) throw new APIError('Could not remove the saved versions.', 500)
  } finally {
    ids.delete(String(parentId))
  }
}
