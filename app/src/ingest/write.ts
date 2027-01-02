import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type Payload,
  type PayloadRequest,
} from 'payload'

import { OFFICIAL_UPLOAD_CONTEXT } from '../fields/officialChange'
import { prewarmVersionArtifacts, replaceVersionArtifacts } from '../jobs/prewarmVersionArtifacts'
import { updateDerivedAttachments } from '../lib/derivedDocumentSave'
import { relId } from '../lib/relId'
import { replaceSeries } from '../lib/replaceSeries'
import { nextMajorForPlan } from '../lib/semver'
import { sql } from '@payloadcms/db-postgres'

import {
  lockRows,
  onCommitAwaited,
  poolDb,
  rowsOf,
  sqlIdList,
  takeAdvisoryLock,
  txDb,
} from '../lib/txDb'
import { planSeries } from '../lib/versionSeries'
import { IngestError } from './errors'
import { addVersionDocumentIds, adoptVersionIdentity, newLessonBindings } from './planIdentity'
import { LESSON_BUNDLE_VERSIONS, planResolver, rejectDuplicates } from './prepare'
import { latestRelease, type ReleaseRow } from './releaseAncestry'
import { confirmationRequired, type PlanUpdate } from './releaseDecision'
import { withReleaseFingerprint } from './releaseFingerprintContext'
import {
  checkNumberClaims,
  newPlanDecisions,
  planDocumentIdClaims,
  releasePreview,
} from './releasePreview'
import { taxonomyKey } from './taxonomy'
import { createApprovedTaxonomy } from './taxonomyRecords'
import type {
  CreatedTaxonomy,
  CreatedTaxonomyRecord,
  IngestRejection,
  IngestReq,
  IngestResult,
  Prepared,
  RestampedVersion,
} from './types'

const LESSON_PLANS = 'lesson-plans'

/**
 * Serialize concurrent ingests per subject-grade: `SELECT … FOR UPDATE` on the subject_grades rows
 * inside the write transaction (audit 2026-07-06 #2). Without it, two simultaneous uploads of the
 * same NEW non-empty substrand_id both preflight to "no existing plan" and both create Official
 * 1.0.0 plans — every later upload of that sub-strand then hits the duplicate-plan ambiguity guard.
 *
 * ⚑ The ascending-order and tx-bound-connection mechanics now live in `lib/txDb.ts`'s `lockRows`.
 * This function had hand-rolled them, and its fallback to the pool meant that an unresolvable
 * transaction session produced a lock holding NOTHING while ingest proceeded as though serialised —
 * the docblock's old claim that "outside a transaction the lock is a harmless no-op" was true only
 * of the no-op, not of the harmlessness. `lockRows` fails closed; every caller was checked to run
 * inside a transaction (this one via `initTransaction` in `writePrepared`).
 *
 * Kept as a named function rather than inlined: it is the documented seam for the wiring spec, since
 * true concurrency can't be pinned in a unit test.
 */
export async function lockSubjectGrades(
  payload: Payload,
  transactionID: PayloadRequest['transactionID'],
  subjectGradeIds: number[],
): Promise<void> {
  await lockRows({ payload, transactionID }, 'subject_grades', subjectGradeIds)
}

/**
 * `upload` set = the release rules (web upload and supported import): release decisions, the
 * token-bound Official confirmation and automatic Official moves. Unset = the dev CLI's atomic
 * import, which never moves an existing plan's Official.
 */
export async function writePrepared(
  payload: Payload,
  preparedIn: Prepared[],
  upload?: {
    confirmOfficial?: string
    planUpdate?: PlanUpdate
    uploaderId?: number
    deferPrewarm?: (versionId: number) => void
    recordCreatedTaxonomy?: (created: CreatedTaxonomyRecord[]) => void
  },
  transaction?: IngestReq,
): Promise<{
  bundles: IngestResult[]
  created: CreatedTaxonomy[]
  /** With the caller's `transaction`, the caller replaces these versions' files once it commits. */
  restamped: RestampedVersion[]
}> {
  // Phase 2 — write all bundles in one transaction.
  // Ingest writes system-owned fields, so share the transaction without the authenticated user.
  const req: IngestReq = {
    payload,
    transactionID: transaction?.transactionID,
    // ⚑ The uploader is recorded after the commit (`recordUploaderAfterCommit`), never inside the
    // write: a foreign key to the uploader's account would hold that row for the whole transaction.
    context: { [OFFICIAL_UPLOAD_CONTEXT]: null },
  }
  const restamped: RestampedVersion[] = []
  let written: { bundles: IngestResult[]; created: CreatedTaxonomy[] }
  if (!transaction) await initTransaction(req)
  const prewarm = upload?.deferPrewarm ?? ((id: number) => prewarmVersionArtifacts(req, id))
  try {
    if (preparedIn.some((p) => p.identity)) await takeAdvisoryLock(req, 'aresPlanIdentity')
    // Approved new taxonomy first, so a failed write below leaves no orphan Subject/SubjectGrade.
    // Its advisory lock precedes the row locks below (LOCK ORDER, `lib/txDb.ts`).
    const toCreate = [
      ...new Map(
        preparedIn
          .filter((p) => p.subjectGrade == null)
          .map((p) => [taxonomyKey(p.taxonomy), p.taxonomy]),
      ).values(),
    ]
    const { ids, created } =
      toCreate.length > 0
        ? await createApprovedTaxonomy(payload, req, toCreate)
        : { ids: new Map<string, number>(), created: [] }
    const prepared = preparedIn.map((p) => ({
      ...p,
      subjectGrade: p.subjectGrade ?? ids.get(taxonomyKey(p.taxonomy))!,
    }))
    // Serialize against concurrent ingests of the same subject-grade BEFORE any read/write, then
    // re-resolve each file's plan inside the transaction: the preflight lookup above ran outside
    // it, so a concurrent upload committing between preflight and here could otherwise duplicate a
    // "new" sub-strand's plan (audit 2026-07-06 #2). Post-lock, the re-check is race-free.
    await lockSubjectGrades(
      payload,
      req.transactionID,
      prepared.map((p) => p.subjectGrade),
    )
    // LOCK ORDER: R2 identity → taxonomy advisory → sorted subject-grades → sorted plans. Re-resolve even
    // known plans after the subject-grade lock; no preview or id survives as a write authority.
    const resolver = planResolver(req)
    for (const p of prepared) Object.assign(p, await resolver.resolve(p))
    await lockRows(req, 'lesson_plans', [
      ...resolver.lockIds(),
      ...prepared.flatMap(({ existingPlanId }) => (existingPlanId == null ? [] : [existingPlanId])),
    ])
    const locked = planResolver(req)
    for (const p of prepared) {
      const target = await locked.resolve(p)
      if (target.existingPlanId !== p.existingPlanId)
        throw new IngestError(`The plan for ${p.label ?? p.name} changed. Check the upload again.`)
      Object.assign(p, target)
    }
    const duplicates: IngestRejection[] = []
    rejectDuplicates(prepared, duplicates, false)
    if (duplicates[0]) throw new IngestError(duplicates[0].error)
    const [claimed] = await planDocumentIdClaims({ ...req, user: transaction?.user }, prepared)
    if (claimed) throw new IngestError(claimed.error)
    const {
      preview: official,
      refused,
      rejected,
    } = await releasePreview(payload, upload ? prepared : prepared.filter((p) => p.identity), req)
    if (rejected[0]) throw new IngestError(rejected[0].error)
    if (refused[0]) throw refused[0]
    const [occupied] = checkNumberClaims(prepared, official)
    if (occupied) throw new IngestError(occupied.error)
    const newPlans = newPlanDecisions(prepared)
    if (
      upload &&
      confirmationRequired(official, upload.confirmOfficial, upload.planUpdate, newPlans)
    )
      throw new IngestError('The Official preview changed before writing. Check the files again.')
    // Some identified uploads need no Official confirmation, including a release waiting on a
    // teacher's Official. A changed name match must still never write into a different plan.
    const changedTarget = prepared.find(
      (p, i) => p.identity && p.existingPlanId !== preparedIn[i].existingPlanId,
    )
    if (changedTarget)
      throw new IngestError(
        `The plan for ${changedTarget.label ?? changedTarget.name} changed. Check the upload again.`,
      )
    if (!upload && official.some((entry) => entry.retirement))
      throw new IngestError(
        'Confirm the lesson retirement in Manage → Upload lesson plans, presentations and documents.',
      )
    // Only existing plans receiving a release need ancestry. Read their metadata together, after
    // the locks and confirmation checks, rather than once per file in the write loop. A preceding
    // write cannot change a later file's predecessor because the batch targets each plan once.
    const revisionPlanIds = [
      ...new Set(
        prepared.flatMap((p) => {
          if (p.existingPlanId == null) return []
          // Match the write loop's first decision, including legacy plans with repeated file names.
          const decision = official.find((o) => o.file === p.name && o.plan === p.existingPlanId)
          if (upload?.planUpdate === 'replace' && decision?.willMove) return []
          return decision && decision.decision !== 'new' ? [] : [p.existingPlanId]
        }),
      ),
    ]
    const ancestryByPlan = new Map<number, ReleaseRow[]>()
    if (revisionPlanIds.length > 0) {
      const { docs: history } = await payload.find({
        collection: 'lesson-bundle-versions',
        where: { lessonPlan: { in: revisionPlanIds } },
        pagination: false,
        depth: 0,
        select: {
          lessonPlan: true,
          semver: true,
          round: true,
          author: true,
          sourceVersion: true,
          mergedFrom: true,
          meta: true,
        },
        req,
      })
      for (const v of history) {
        const planId = relId(v.lessonPlan)!
        const rows = ancestryByPlan.get(planId) ?? []
        rows.push({
          id: v.id,
          semver: v.semver,
          round: v.round,
          author: relId(v.author),
          source: relId(v.sourceVersion),
          second: relId(v.mergedFrom),
          substrandId: v.meta?.substrand_id ?? null,
        })
        ancestryByPlan.set(planId, rows)
      }
    }
    const results: IngestResult[] = []
    for (const {
      name,
      data,
      subjectGrade,
      substrandId,
      warnings,
      release,
      fingerprint,
      existingPlanId,
      binding,
      identity,
    } of prepared) {
      const decision = official.find((o) => o.file === name && o.plan === existingPlanId)
      const newBindings = identity
        ? newLessonBindings(
            binding,
            identity,
            decision?.retirement?.retirements.map(({ lessonId }) => lessonId),
          )
        : null
      const bindingUpdate = identity
        ? { aresUnitId: identity.unitId, ...(newBindings ? { aresLessons: newBindings } : {}) }
        : {}
      if (
        existingPlanId != null &&
        identity &&
        (!decision || decision.adoption || decision.decision === 'new') &&
        (!binding?.aresUnitId || newBindings)
      ) {
        await payload.update({
          collection: 'lesson-plans',
          id: existingPlanId,
          data: bindingUpdate,
          req,
        })
      }
      const kept = decision?.adoption ?? decision?.documentIds
      if (kept && identity) {
        const official = decision!.currentOfficial === kept.id
        if (decision!.adoption)
          await adoptVersionIdentity(
            req,
            kept.id,
            fingerprint,
            identity,
            decision!.adoption.release,
          )
        if (identity.documents) await addVersionDocumentIds(req, kept.id, identity.documents)
        restamped.push({ id: kept.id, official })
        results.push({
          file: name,
          id: decision!.plan,
          title: data.title,
          subjectGrade,
          semver: kept.semver,
          official,
          action: 'identified',
          warnings,
        })
        continue
      }
      if (decision && decision.decision !== 'new') continue
      if (existingPlanId != null) {
        const movesOfficial = Boolean(upload && decision?.willMove)
        const versionData = decision?.renumbering
          ? { ...data, lessonKeys: decision.renumbering.lessonKeys }
          : data
        if (decision?.renumbering) await updateDerivedAttachments(req, decision.renumbering.updates)
        let semver: string
        let versionId: number
        if (movesOfficial && upload?.planUpdate === 'replace') {
          semver = '1.0.0'
          const localReq = await createLocalReq({ req }, payload)
          const replacement = await withReleaseFingerprint(
            localReq,
            fingerprint,
            () =>
              replaceSeries(localReq, planSeries, existingPlanId, {
                data: versionData,
                parentData: { title: data.title },
              }),
            release,
          )
          versionId = replacement.versionId
        } else {
          // The dev CLI allocates the next major without moving Official.
          semver =
            decision?.incomingSemver ?? (await nextMajorForPlan(payload, existingPlanId, req))
          const predecessor = latestRelease(
            ancestryByPlan.get(existingPlanId) ?? [],
            identity ? null : substrandId,
          )
          const version = await withReleaseFingerprint(
            req,
            fingerprint,
            () =>
              payload.create({
                collection: LESSON_BUNDLE_VERSIONS,
                data: {
                  ...versionData,
                  lessonPlan: existingPlanId,
                  subjectGrade,
                  semver,
                  sourceVersion: predecessor?.id ?? null,
                } as never,
                req,
              }),
            release,
          )
          versionId = Number(version.id)
          if (movesOfficial) {
            await payload.update({
              collection: LESSON_PLANS,
              id: existingPlanId,
              data: { officialVersion: versionId, title: data.title } as never,
              overrideAccess: true,
              req,
            })
          }
        }
        if (!movesOfficial && decision?.retirement)
          await updateDerivedAttachments(req, decision.retirement.updates)
        if (movesOfficial) await prewarm(versionId)
        results.push({
          file: name,
          id: existingPlanId,
          title: data.title,
          subjectGrade,
          semver,
          official: movesOfficial,
          outcome: movesOfficial ? 'officialMoved' : 'officialKept',
          previousSemver: decision?.previousSemver,
          reason: decision?.reason,
          releaseDate: release?.date ?? null,
          action: 'revised',
          warnings,
        })
        continue
      }

      // NEW plan: version 1.0.0, made Official immediately (ingest order: plan → version → pointer).
      //
      // ⚠️ LOAD-BEARING: caller access DENIES both creates below outright — `lessonPlanCreate` and
      // `lessonBundleVersionCreate` are `() => false` (`access/versioning.ts`), so a bare plan with
      // no Official pointer cannot be minted and a provenance-less version cannot be created.
      // Ingest is the only sanctioned way either row is born, and it gets through because the LOCAL
      // API defaults `overrideAccess` to TRUE. `overrideAccess: true` is passed EXPLICITLY below so
      // that stays visible at the point of risk rather than riding a library default.
      //
      // (Corrected 2026-07-21: an earlier version of this comment claimed the creates succeed
      // because `req` carries no `user`, and that attaching one would cause a 403. That is wrong —
      // `overrideAccess` is what bypasses access, independently of `req.user`. The absence of a user
      // matters for a DIFFERENT reason: `hooks/fieldSplit.ts` treats a user-less request as a system
      // path and lets it write system-owned fields. Both facts are load-bearing; they are not the
      // same fact.)
      const plan = await payload.create({
        collection: LESSON_PLANS,
        data: {
          title: data.title,
          subjectGrade,
          ...bindingUpdate,
        } as never,
        overrideAccess: true, // explicit: caller access is `() => false` (see the note above)
        req,
      })
      const version = await withReleaseFingerprint(
        req,
        fingerprint,
        () =>
          payload.create({
            collection: LESSON_BUNDLE_VERSIONS,
            data: {
              ...data,
              lessonPlan: plan.id,
              subjectGrade,
              semver: '1.0.0',
            } as never,
            overrideAccess: true, // explicit: caller access is `() => false` (see the note above)
            req,
          }),
        release,
      )
      await payload.update({
        collection: LESSON_PLANS,
        id: plan.id,
        data: {
          officialVersion: version.id,
        } as never,
        req,
      })
      // Pre-warm docx+pdf for the new Official (teacher-first track T1). Ingest is a system path
      // (no req.user), so the lesson-plans prewarm hook deliberately does not fire — this explicit
      // opt-in queues warming. A folder import defers it until the unit commits.
      await prewarm(Number(version.id))
      results.push({
        file: name,
        id: plan.id,
        title: data.title,
        subjectGrade,
        semver: '1.0.0',
        official: true,
        action: 'created',
        warnings,
      })
    }
    await recordUploaderAfterCommit(
      req,
      results
        .filter(({ action, outcome }) => action === 'created' || outcome === 'officialMoved')
        .map(({ id }) => id),
      upload?.uploaderId,
    )
    if (!transaction) await commitTransaction(req)
    upload?.recordCreatedTaxonomy?.(created)
    written = {
      bundles: results,
      created: created.map(({ subject, grade, newSubject }) => ({ subject, grade, newSubject })),
    }
  } catch (e) {
    if (!transaction) await killTransaction(req)
    throw e
  }
  if (!transaction)
    for (const { id, official } of restamped) await replaceVersionArtifacts(req, id, official)
  return { ...written, restamped }
}

/**
 * Record the uploader on the plans this write moved, once its transaction has committed (issue 1346).
 *
 * ⚑ WHY NOT INSIDE THE WRITE. `official_changed_by_id` references `users`, so writing it takes
 * `FOR KEY SHARE` on the uploader's account row until the commit. A school's first import is one
 * transaction of 6 to 10 minutes, and Payload saves a user (the new session of a sign-in, the welcome
 * window's choice) as `INSERT … ON CONFLICT (id) DO UPDATE SET id = …`, which takes the row lock that
 * waits for that share lock. The administrator who started the import could not sign in or close the
 * welcome window until it ended (Mark's reports on coordination #297). The write stamps "uploaded by
 * nobody" instead, and this sets the uploader only on rows still exactly as the write left them, so a
 * later Official change is never re-attributed. A failure leaves the plan as an upload without an
 * uploader, which every reader already handles; it is logged.
 */
async function recordUploaderAfterCommit(
  req: IngestReq,
  planIds: number[],
  uploaderId: number | null | undefined,
) {
  if (uploaderId == null || planIds.length === 0) return
  const ids = [...new Set(planIds)]
  const rows = rowsOf(
    await (
      await txDb(req)
    ).execute(sql`
      SELECT id, official_changed_at::text AS "changedAt" FROM lesson_plans
      WHERE id IN (${sqlIdList(ids)})
        AND official_change_source = 'upload' AND official_changed_by_id IS NULL
        AND official_changed_at IS NOT NULL
    `),
  ) as { id: number; changedAt: string }[]
  if (rows.length === 0) return
  const { payload } = req
  onCommitAwaited(req, async () => {
    try {
      for (const { id, changedAt } of rows) {
        await poolDb(payload).execute(sql`
          UPDATE lesson_plans
          SET official_changed_by_id = (SELECT id FROM users WHERE id = ${uploaderId})
          WHERE id = ${id} AND official_change_source = 'upload'
            AND official_changed_by_id IS NULL AND official_changed_at = ${changedAt}::timestamptz
        `)
      }
    } catch (err) {
      payload.logger.error({ err, uploaderId }, 'Could not record who uploaded the lesson plans')
    }
  })
}
