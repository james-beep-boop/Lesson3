import {
  APIError,
  ValidationError,
  type CollectionBeforeDeleteHook,
  type CollectionBeforeValidateHook,
  type PayloadRequest,
} from 'payload'

import { relId } from '../lib/relId'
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

    // ⚑ NO EXPLICIT PARENT LOCK HERE, DELIBERATELY — and the reason is worth keeping, because "lock
    // both sides of a race" is the obvious instinct and it is wrong on this side.
    //
    // A pointer move ends in an `UPDATE` of the parent row (`lesson_plans` or `decks`), and that
    // statement takes the row's write lock on its own. Adding an explicit lock here would only move the
    // same acquisition earlier, widening the window the row is held while this hook does its validation
    // reads — pure contention for no additional guarantee. It was written, and then removed when the
    // test meant to justify it passed just as happily with it gone: the test was observing Postgres's
    // own row lock, not the hook's.
    //
    // The asymmetry is the whole point. The DELETE side has no such statement — its guard decides from
    // a plain `SELECT`, which under READ COMMITTED reads straight past an uncommitted `UPDATE` — so the
    // lock is load-bearing there and only there. See `guardOfficialDeletion` above, which carries the
    // full race. No test can pin this omission: `tests/int/officialPointerLock.int.spec.ts` asserts only
    // that the DELETE waits, and its closing ⚑ records why the promotion-side case was discarded (it
    // passed with the lock reverted). A re-added lock here would not turn anything red, which is why
    // this comment has to say so.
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
    if (version.replacedAt) {
      throw pointerError(series, `A replaced version cannot be made Official.`, req)
    }
    const parentId = relId(originalDoc?.id)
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
