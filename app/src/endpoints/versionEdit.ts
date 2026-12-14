/**
 * Version edit endpoints (Stage 2 editing model), mounted on `lesson-bundle-versions`:
 *
 *   - POST /:id/save-as-new   — write the editor's submitted content as a NEW candidate version of this
 *                                plan (field-split enforced vs the source); never moves the Official
 *                                pointer. The source stays an immutable snapshot.
 *   - POST /:id/make-official — point this version's plan at it (move `officialVersion`; no content copy).
 *
 * AUTHORIZATION is enforced HERE (state-changing POSTs, CSRF-guarded by the SameSite=Lax cookie):
 *   - save-as-new: a teacher with editing access, or an admin for the version's subject-grade (edits under editing access are prose-only).
 *   - make-official: Subject/Site Admin only (designating Official is an admin action).
 * A caller without the required role gets 403.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { json, refreshCaller } from './respond'
import { isEditorFor, isStaffUser, isSubjectAdminFor, toId } from '../access'
import { canDeleteVersionDoc } from '../access/versioning'
import { applyEditorFieldSplit, type FieldSplitPolicy } from '../hooks/fieldSplit'
import { VERSION_EDITOR_KEYS } from '../hooks/bundleVersion'
import { isOfficialVersion } from '../hooks/versionSeries'
import { parsePreviewForm } from './previewParse'
import { readSaveRecoveryToken } from './recoveryParse'
import { retire } from '../lib/editRecovery/kernel'
import { isSemverConflict, nextSemverForPlan } from '../lib/semver'
import { lockRows } from '../lib/txDb'
import { relId } from '../lib/relId'
import { isReplacedVersion } from '../lib/replaceSeries'
import { allowDraftBaseRead } from '../lib/versionReadAccess'
import { countUsage } from '../lib/usageCounts'
import { stripIds } from '../lib/stripIds'
import { findReadableVersion, nullOnNotVisible } from '../lib/readBundle'
import { deckSeries, planSeries, type VersionSeries } from '../lib/versionSeries'
import { PREWARM_AFTER_COMMIT, prewarmDeckArtifacts } from '../jobs/prewarmDeckArtifacts'
import { generatableFieldErrors } from '../ingest/validateGeneratable'
// `comparableContent` is the no-op guard's canonical form: applied identically to the merged
// submission and the source, so ONE definition decides what counts as "the same content".
import { comparableContent, DROP_KEYS } from '../lib/versionContent'
import {
  checkDerivedSave,
  nextLessonKeys,
  updateDerivedAttachments,
} from '../lib/derivedDocumentSave'
import { lessonStructureChanged, type DocumentSnapshot } from '../lib/derivedLessonEffects'
import type { DeckVersion, LessonBundleVersion, User } from '../payload-types'

/** How many times to retry `save-as-new` when two concurrent saves race for the same next semver. */
const SEMVER_CONFLICT_RETRIES = 4

/**
 * A `save-as-new` whose edit-recovery retirement failed its precondition (§7 case 20).
 *
 * ⚑ **Its entire purpose is to be UNRETRYABLE**, which is what makes it a distinct type rather than a
 * bare `APIError(…, 409)`. A semver conflict means "someone took the version number, recompute and go
 * again" — retrying is correct and invisible. A recovery conflict means "another tab captured newer
 * work after you built this request", and no retry can fix that: the token is fixed at request time,
 * so every attempt re-runs the SAME failing precondition. Retrying is therefore pointless work and a
 * category error, four extra transactions ending in the same 409.
 *
 * ⚑ Stated precisely, because an earlier version of this comment overclaimed: a retry would NOT
 * destroy the newer capture — the CAS keeps refusing it, which is the fencing working. The reason to
 * refuse the retry is that "retry" means "the conflict may have cleared", and for a stale token it
 * provably has not. The two conflicts arrive at the same `catch` and must never be confused there.
 *
 * The kernel returns `{ ok: false }` rather than throwing a database error, so this could not be
 * mistaken for a semver conflict by accident today. It is a named type anyway, and the retry guard
 * tests for it explicitly, because "these cannot collide" is a property of the current
 * implementation and not of the control flow — and the cost of being wrong is deleted work.
 */
class RecoveryConflictError extends APIError {
  constructor() {
    super(
      'Your draft changed in another tab while this save was in flight — reload before saving.',
      409,
    )
  }
}

/** Internal control flow only: the endpoint serializes its own response after rollback. */
class VersionUnavailableError extends APIError {
  constructor(readonly unavailable: 'source' | 'secondParent') {
    super('Version not found', 404)
  }
}

/** Endpoint-owned JSON survives Payload error formatting and identifies no inaccessible content. */
const unavailableVersion = (unavailable: 'source' | 'secondParent'): Response =>
  json({ errors: [{ message: 'Version not found' }], unavailable }, 404)

type Snapshot = (LessonBundleVersion | DeckVersion) &
  Record<string, unknown> & { title?: string | null }

async function readVersion(
  req: PayloadRequest,
  series: VersionSeries,
  id: string | number,
  user: User,
  identityOnly = false,
): Promise<Snapshot | null> {
  if (series === planSeries) {
    return (await findReadableVersion(req.payload, {
      id,
      user,
      req,
      ...(identityOnly
        ? { select: { lessonPlan: true, subjectGrade: true, round: true, meta: { unitId: true } } }
        : {}),
    })) as Snapshot | null
  }
  try {
    return (await req.payload.findByID({
      collection: series.versions,
      id,
      req,
      user,
      overrideAccess: false,
      depth: 0,
      select: { [series.parentKey]: true, subjectGrade: true, round: true },
    })) as Snapshot
  } catch (error) {
    return nullOnNotVisible(error)
  }
}

/** Load the version with the caller's READ access, then require `role` authority for its grade. */
async function authorize(
  req: PayloadRequest,
  role: 'editor' | 'admin',
  series: VersionSeries,
): Promise<Snapshot> {
  if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
  const id = req.routeParams?.id as string | undefined
  if (!id) throw new APIError('Missing version id', 400)

  const version = await readVersion(req, series, id, req.user as User)
  if (!version) throw new VersionUnavailableError('source')
  const sgId = toId(version.subjectGrade as never)
  const ok =
    role === 'admin'
      ? isSubjectAdminFor(req.user as User, sgId)
      : isEditorFor(req.user as User, sgId)
  if (!ok) throw new APIError('Not allowed', 403)
  if (role === 'admin' || series === planSeries) return version

  // A fork must preserve the system fields which caller-access reads redact.
  const complete = await req.payload.findByID({
    collection: series.versions,
    id: version.id,
    depth: 0,
    req,
    overrideAccess: true,
    showHiddenFields: true,
    disableErrors: true,
  })
  if (!complete) throw new VersionUnavailableError('source')
  return complete as Snapshot
}

/**
 * POST /:id/save-as-new — save the editor's current form content as a NEW candidate version of this
 * plan (Stage 2 editing model). Does NOT move the Official pointer — designating Official is a separate
 * admin-only action (`make-official`). Authorship is enforced server-side: the submitted content
 * is run through `applyEditorFieldSplit` against THIS version as the source; a Subject/Site Admin's
 * edits pass through. ⚑ THE TWO KINDS OF TEACHER EDIT ARE NOT TREATED ALIKE, and this line said
 * "ignored" for both until 2026-08-29: a **META or other non-prose VALUE** change is indeed ignored —
 * restored from the source, secure by default, no error — but a **STRUCTURAL** change (array
 * cardinality or order) is **REJECTED**: `fieldSplit.ts`'s first guard throws `Forbidden`, so the save
 * fails rather than saving a corrected document. That difference is the whole reason the editor
 * offering Add Lesson / Duplicate / Remove to a teacher is a defect worth fixing — the refusal lands
 * after they have done the work. Body: multipart with
 * a `data` field carrying the JSON nested bundle (same shape the preview endpoint accepts).
 *
 * Returns the new version + the source's identity so the client can offer to delete the source (only
 * when it is NOT the live Official — that guard is the client's, but `sourceIsOfficial` is computed here).
 */
export const saveVersionEndpoint = (
  series: VersionSeries,
  {
    policy,
    validate = generatableFieldErrors,
    compare = comparableContent,
    refuse,
    fits,
  }: {
    policy?: FieldSplitPolicy
    validate?: (content: Record<string, unknown>) => { path: string; message: string }[]
    compare?: (content: Record<string, unknown>) => string
    /** Why this save must not happen, compared with its source (presentations: links), or null. */
    refuse?: (source: Record<string, unknown>, merged: Record<string, unknown>) => string | null
    /**
     * What stops this content being built, compared with its source, as plain lines with the first
     * one as the heading (presentations: the builder's fit check, issue 656); empty when nothing.
     */
    fits?: (
      req: PayloadRequest,
      source: Record<string, unknown>,
      merged: Record<string, unknown>,
    ) => Promise<string[]>
  } = {},
): Endpoint => ({
  path: '/:id/save-as-new',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    let source: Snapshot
    // A draft whose base an upload replaced still saves (issue 770): only this source, never the
    // version it is combined with, may be read as the caller's draft base.
    allowDraftBaseRead(req, req.routeParams?.id)
    try {
      source = await authorize(req, 'editor', series)
    } catch (e) {
      if (e instanceof VersionUnavailableError) return unavailableVersion(e.unavailable)
      throw e
    }
    const planId = toId(source[series.parentKey] as never)
    if (planId == null) throw new APIError(`Version has no ${series.label}`, 409)

    // Body guards (Content-Length pre-check, byte cap, JSON + object-shape) shared with the preview
    // parser — this is an authenticated endpoint accepting large nested content. The form is returned
    // alongside the candidate because `req.formData()` is single-consumption and the edit-recovery
    // token is a separate field on it (see `readSaveRecoveryToken`).
    //
    // ⚑ `parsed` is released as soon as the token is read. The `FormData` holds the raw `data` string
    // — up to `MAX_PREVIEW_JSON_BYTES` (4 MB) — and this binding is in scope for every await below:
    // the field split, both canonicalisations, the transaction, the create, the retire, the delete,
    // the commit, and up to five retry attempts. Before this endpoint needed the form, that string
    // became collectable when `parsePreviewCandidate` returned.
    //
    // Stated as what it is: an explicit release of a large reference that is dead after this line,
    // costing one line. NOT a measured regression — whether V8 actually retains a captured-but-unused
    // binding across awaits depends on its liveness analysis, and that was not profiled here.
    let parsed: { candidate: Record<string, unknown>; form: FormData } | null =
      await parsePreviewForm(req)
    const edited = parsed.candidate

    // OPTIONAL (design §8 / the PR-1 contract): no token ⇒ the pre-existing save behaviour, retiring
    // nothing. Both fields ⇒ retirement is mandatory below. Exactly one ⇒ 400, thrown in here.
    const recoveryToken = readSaveRecoveryToken(parsed.form)
    const derivedConfirmation = parsed.form.get('derivedConfirmation')
    const mergeValues = parsed.form.getAll('mergeParent')
    if (series !== planSeries && mergeValues.length) {
      throw new APIError('Combining versions is available for lesson plans.', 400)
    }
    const mergeParent = mergeValues.length ? relId(mergeValues[0]) : null
    if (
      mergeValues.length > 1 ||
      (mergeValues.length && mergeValues[0] !== '' && mergeParent === null)
    ) {
      throw new APIError('Choose two versions to combine.', 400)
    }
    if (mergeParent === source.id) {
      throw new APIError('Choose a different version to combine with.', 400)
    }
    if (mergeParent !== null && req.query?.deleteSource === 'true') {
      throw new APIError(
        'Combining versions keeps both original versions. Turn off source deletion and try again.',
        400,
      )
    }
    parsed = null

    // Stale-source guard (mandatory): the submitted base `updatedAt` must be present, valid, and MATCH
    // the source's current value. A missing/garbage base is rejected (400) rather than silently skipped —
    // this is the write boundary, so the contract is enforced, not optional. Any mismatch → 409, reload
    // before branching. We reject a base that is NEWER than the source too, not just older: a forged
    // future timestamp (e.g. "2999-…") must not be a way to slip past the reload-before-branching
    // contract with stale form state. ISO-millisecond timestamps round-trip exactly, so equality is the
    // correct contract; there is no serialization slack to tolerate.
    const baseMs = Date.parse(String(edited.updatedAt ?? ''))
    const srcMs = Date.parse(String(source.updatedAt))
    if (!Number.isFinite(baseMs)) {
      throw new APIError('Missing or invalid base version timestamp — reload before saving.', 400)
    }
    if (Number.isFinite(srcMs) && baseMs !== srcMs) {
      throw new APIError('This version changed since you opened it — reload before saving.', 409)
    }

    // Enforce prose-only: overlay the submitted prose onto THIS version (the source) and preserve
    // its admin/structure fields. Plan admins (and the system) pass through unchanged; a presentation
    // restricts every role (`deckFieldSplit`). Cardinality/order
    // changes by a teacher with editing access are rejected inside the helper.
    const merged = applyEditorFieldSplit({
      data: { ...edited, subjectGrade: toId(source.subjectGrade as never) },
      originalDoc: source,
      operation: 'update',
      req,
      editorTopLevelKeys: VERSION_EDITOR_KEYS,
      policy,
    }) as Record<string, unknown>

    // Before the row ids go: a presentation's link check compares slide order by them.
    const refusal = refuse?.(source, merged)
    if (refusal) throw new APIError(refusal, 400)

    // Strip identity/version metadata + row ids so the new candidate gets fresh ones (as fork does).
    const content = stripIds(
      Object.fromEntries(Object.entries(merged).filter(([k]) => !DROP_KEYS.has(k))),
    ) as Record<string, unknown>

    // Own this response: production Payload error formatting can omit a thrown error's data.
    // The collection hook retains the same authoritative check for every other creation path.
    const problems = validate(content)
    if (problems.length) {
      return json(
        { errors: [{ message: 'Fix the following before saving.', data: { errors: problems } }] },
        400,
      )
    }

    // No-op guard (user decision 2026-07-17): identical content must not mint a new version — there
    // is no reason for two byte-identical snapshots. `comparableContent` normalizes the merged
    // submission and the SOURCE identically, so the equality below is exactly "same content".
    // 400, not 409: the request is well-formed, it just asks for nothing. The client disables Save
    // on a pristine form; this is the authoritative backstop (it also catches typed-then-reverted
    // content the client can't see).
    const mergedComparable = compare(merged)
    if (
      mergedComparable === compare(source) &&
      (series !== planSeries ||
        !lessonStructureChanged(
          (source as LessonBundleVersion).lessons ?? [],
          (merged as DocumentSnapshot).lessons ?? [],
        ))
    ) {
      throw new APIError(
        'No changes to save — the content is identical to the version you opened.',
        400,
      )
    }

    // After the no-op guard, so an unchanged form costs no build. Owned JSON, like `validate`.
    const unfit = (await fits?.(req, source, merged)) ?? []
    if (unfit.length) {
      return json(
        {
          errors: [
            {
              message: unfit[0],
              data: { errors: unfit.map((message) => ({ path: '', message })) },
            },
          ],
        },
        400,
      )
    }

    // Create the candidate and (optionally) delete the source in ONE DB transaction, so "replace this
    // draft with my edits" is genuinely atomic: if either step fails, nothing persists. The Official is
    // never deleted (re-checked + `enforceOfficialNotDeletable` backstop); deletion skipped if Official.
    //
    // Retry on a `(lessonPlan, semver)` conflict: a concurrent save on the same plan may grab the next
    // patch first, poisoning this transaction. We can't recompute inside the aborted transaction (Postgres
    // requires a rollback first), so each attempt is its OWN transaction — kill, recompute the semver
    // against freshly-committed state, and try again. Integrity was always safe (the index rejects the
    // dup); this just turns a rare 500 into a transparent retry.
    const deleteSource = req.query?.deleteSource === 'true'

    // Delete-source permission (IA redesign 2026-07-01, mirrors `lessonBundleVersionDelete`): admins in
    // scope may delete any source; a teacher with editing access only a source THEY authored. The delete below runs via
    // overrideAccess inside the transaction, so the rule is enforced here; when not permitted the save
    // still succeeds and the source is simply kept (`sourceDeleted: false` reports it).
    // Never a replaced source (issue 770): a draft whose base an upload replaced is saved from that
    // base, and the base leaves only through Manage → Replaced plans and presentations.
    const caller = req.user as User
    const mayDeleteSource =
      !source.replacedAt &&
      (isSubjectAdminFor(caller, toId(source.subjectGrade as never)) ||
        (toId(source.author as never) != null && toId(source.author as never) === caller.id))

    for (let attempt = 0; ; attempt++) {
      const shouldCommit = await initTransaction(req)
      try {
        // Native deletion takes the same plan lock. Every save rechecks its source after waiting;
        // a concurrent deletion must be a controlled 404, not a failed foreign-key insert.
        await lockRows(req, series.table, [planId])
        const callerAfterLock = await refreshCaller(req)
        if (!isEditorFor(callerAfterLock, toId(source.subjectGrade))) {
          throw new APIError('Not allowed', 403)
        }
        const parents: ['source' | 'secondParent', number][] = [['source', source.id]]
        if (mergeParent !== null) parents.push(['secondParent', mergeParent])
        // Issue 770: a save is numbered within the round of the version it starts from, and a
        // Combine result goes into the newer of its two versions' rounds.
        let round = 1
        for (const [label, parentId] of parents) {
          const parent = await readVersion(req, series, parentId, callerAfterLock, true)
          if (!parent) throw new VersionUnavailableError(label)
          round = Math.max(round, (parent as { round?: number | null }).round ?? 1)
          if (relId(parent[series.parentKey]) !== planId) {
            throw new APIError(`Both versions must belong to the same ${series.label}.`, 400)
          }
          if (!isEditorFor(callerAfterLock, toId(parent.subjectGrade))) {
            throw new APIError('Not allowed', 403)
          }
          if (
            series === planSeries &&
            label === 'source' &&
            ((parent.meta as { unitId?: string | null } | undefined)?.unitId ?? null) !==
              ((source.meta as { unitId?: string | null } | undefined)?.unitId ?? null)
          ) {
            throw new APIError('This version received ARES IDs. Reload it before saving.', 409)
          }
        }
        const isPlan = series === planSeries
        const planSource = source as LessonBundleVersion
        const planCandidate = merged as DocumentSnapshot
        const derived =
          isPlan && isSubjectAdminFor(callerAfterLock, toId(source.subjectGrade))
            ? await checkDerivedSave(req, planId, planSource, planCandidate, mergedComparable)
            : null
        if (derived?.effects.length && derived.confirmation !== derivedConfirmation) {
          await killTransaction(req)
          return json(
            {
              errors: [{ message: 'Confirm the changes to these documents before saving.' }],
              effects: derived.effects,
              derivedConfirmation: derived.confirmation,
            },
            409,
          )
        }
        // overrideAccess: authorship was just enforced via the field-split (same trust model as fork); this
        // also lets a teacher with editing access create a version (the collection create access is admin-only).
        const created = await req.payload.create({
          collection: series.versions,
          data: {
            ...content,
            [series.parentKey]: planId,
            subjectGrade: toId(source.subjectGrade as never),
            round,
            semver: await nextSemverForPlan(req.payload, planId, req, series, round),
            sourceVersion: source.id,
            ...(isPlan
              ? { mergedFrom: mergeParent, lessonKeys: nextLessonKeys(planSource, planCandidate) }
              : {}),
            // Authorship stamp: the authenticated caller saved this candidate. Never taken from the
            // submitted content (DROP_KEYS) — drives the teacher with editing access delete scope ("Your saved versions").
            author: caller.id,
          } as never,
          req,
          overrideAccess: true,
        })
        if (derived) await updateDerivedAttachments(req, derived.updates)

        // ⚑ RETIREMENT RUNS HERE — after the candidate exists, BEFORE the optional source delete,
        // and on the SAME transactional `req` (design §336).
        //
        // ⚑ The genuinely load-bearing constraints are BEFORE THE DELETE and BEFORE THE COMMIT:
        //   - before the delete, because deleting the source cascades its recovery rows away, so a
        //     retirement afterwards would find no row and report a conflict for a save that
        //     succeeded — the precondition would be answering a question about a deleted row
        //   - before the commit, and inside this transaction, so a failure anywhere in the save takes
        //     the retirement with it and the capture survives (case 19)
        //
        // Placing it after the create is deliberate but NOT load-bearing on its own: retiring earlier
        // in the same transaction would still roll back if the create failed. After the create simply
        // keeps the order of events matching the order of the reasoning.
        //
        // `by: 'save-as-new'` selects `requireTransaction` inside the kernel, so this cannot silently
        // run on a pooled connection outside the transaction.
        let retirementToken: { generation: number; revision: number } | undefined
        if (recoveryToken) {
          const retired = await retire(
            req,
            { userId: caller.id, sourceVersionId: source.id, collection: series.versions },
            {
              by: 'save-as-new',
              generation: recoveryToken.generation,
              expectedRevision: recoveryToken.expectedRevision,
            },
          )
          // Throw rather than return: the `catch` below must roll this transaction back, so the new
          // version does not survive a save whose retirement was refused.
          if (!retired.ok) throw new RecoveryConflictError()
          retirementToken = retired.token
        }

        const sourceIsOfficial = await isOfficialVersion(req, planId, source.id, series)
        let sourceDeleted = false
        // Without a checked retirement token an earlier draft may still be unseen. Deleting its
        // source would cascade that draft away even though the tokenless save itself preserves it.
        // ⚑ `mayDeleteSource` saw the source before this save took the plan lock. A replace may have
        // committed while it waited and stamped the source (issue 770, review of #795, R2), so ask
        // again here, under the lock: a replaced source leaves only through Manage → Replaced plans
        // and presentations, with the password, and is kept for its year, never by this delete.
        if (
          deleteSource &&
          recoveryToken &&
          !sourceIsOfficial &&
          mayDeleteSource &&
          !(await isReplacedVersion(req, series, Number(source.id)))
        ) {
          await req.payload.delete({
            collection: series.versions,
            id: source.id,
            overrideAccess: true,
            req,
          })
          sourceDeleted = true
        }

        // Creating a version, retiring its draft, or deleting its source can all wait on DB locks.
        // Recheck AFTER those waits while the entire save can still be rolled back. Checking only
        // editing access is insufficient: a demoted administrator may retain prose editing while
        // losing the right to the structural content already prepared from their earlier snapshot.
        const currentCaller = await refreshCaller(req)
        if (!isEditorFor(currentCaller, toId(source.subjectGrade))) {
          throw new APIError('Not allowed', 403)
        }
        const permittedNow = applyEditorFieldSplit({
          data: { ...edited, subjectGrade: toId(source.subjectGrade) },
          originalDoc: source,
          operation: 'update',
          req,
          editorTopLevelKeys: VERSION_EDITOR_KEYS,
          policy,
        }) as Record<string, unknown>
        if (
          compare(permittedNow) !== mergedComparable ||
          (derived?.effects.length &&
            !isSubjectAdminFor(currentCaller, toId(source.subjectGrade))) ||
          (sourceDeleted && !canDeleteVersionDoc(currentCaller, source))
        )
          throw new APIError('Not allowed', 403)

        if (shouldCommit) await commitTransaction(req)
        // Usage counts (issue 877): a new version of a lesson plan or of one of its presentations,
        // counted against the plan. Not awaited, and it never throws.
        void countUsage(req.payload, caller, 'edit-saved', async () => {
          const plan =
            series === planSeries
              ? planId
              : relId(
                  (
                    await req.payload.findByID({
                      collection: 'decks',
                      id: planId,
                      depth: 0,
                      select: { lessonPlan: true },
                      overrideAccess: true,
                      disableErrors: true,
                    })
                  )?.lessonPlan,
                )
          return plan == null ? [] : [{ planId: plan }]
        })
        return json({
          id: created.id,
          adminUrl: `/admin/collections/${series.versions}/${created.id}`,
          sourceId: source.id,
          sourceLabel: source.title ?? source.semver ?? `v${source.id}`,
          sourceIsOfficial,
          sourceDeleted,
          // Present only when a token was sent — `json` is `JSON.stringify`, which omits an
          // `undefined` value, so the no-token response is byte-identical to what it was before.
          // The client must ADOPT this token (§4's token rule) rather than keep the pair it sent,
          // which this write has just superseded.
          recoveryToken: retirementToken,
        })
      } catch (e) {
        await killTransaction(req)
        if (e instanceof VersionUnavailableError) return unavailableVersion(e.unavailable)
        // ⚑ A recovery conflict is NEVER retried, and it is tested before the semver check rather
        // than relying on the two being distinguishable. The token is fixed at request time, so a
        // retry re-runs an identical, identically-failing precondition — wasted transactions ending
        // in the same 409, not a second chance. §7 case 20 pins the attempt count at one.
        if (e instanceof RecoveryConflictError) throw e
        if (isSemverConflict(e, series) && attempt < SEMVER_CONFLICT_RETRIES) continue
        throw e
      }
    }
  },
})

export const saveAsNewEndpoint = saveVersionEndpoint(planSeries)

/**
 * POST /:id/make-official — move this version's plan pointer to it (no content copy). Optionally, with
 * `?deletePrevious=true`, atomically delete the version that WAS Official (now superseded) in the same
 * handler — so "promote this and drop the old one" is one operation. The new Official is never the one
 * deleted; a no-op if the plan had no previous Official.
 *
 * `?expectedPreviousOfficialId=` is a stale-state guard, REQUIRED whenever `deletePrevious=true`
 * (400 absent, 409 mismatch): the delete-previous consent the user gave was ABOUT the version that
 * was Official when their page rendered. If another admin moved the pointer since, deleting the
 * now-current previous would destroy a version nobody agreed to lose. Mandatory server-side so the
 * safety never depends on which client calls the API (Codex audit 2026-07-01 #2 + round-2 #1).
 */
export const promoteVersionEndpoint = (series: VersionSeries): Endpoint => ({
  path: '/:id/make-official',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    let version: Snapshot
    try {
      version = await authorize(req, 'admin', series)
    } catch (error) {
      if (error instanceof VersionUnavailableError) return unavailableVersion(error.unavailable)
      throw error
    }
    const planId = toId(version[series.parentKey] as never)
    if (planId == null) throw new APIError(`Version has no ${series.label}`, 409)

    // Pointer move + optional cleanup in ONE transaction, so promote-and-delete-previous is atomic
    // (a failed cleanup rolls back the pointer move rather than leaving a half-applied promotion).
    const deletePrevious = req.query?.deletePrevious === 'true'
    const expectedPreviousRaw = req.query?.expectedPreviousOfficialId
    // The destructive half requires naming its object — mandatory, so a scripted/direct API caller
    // gets the same protection as the UI (which always sends it; '' when the plan had no Official).
    if (deletePrevious && expectedPreviousRaw == null) {
      throw new APIError(
        'expectedPreviousOfficialId is required when deleting the previous Official version.',
        400,
      )
    }
    const shouldCommit = await initTransaction(req)
    try {
      // ⚑ LOCK THE PARENT FIRST (issue 770, review of #795, R2). The previous Official read just below
      // decides what the optional delete removes. Read before the lock, it could be the Official a
      // replace was retiring in a transaction still in flight: the consent check would pass on the
      // stale pointer, and the delete would remove a version the replace had just archived. Locked
      // first, a concurrent replace commits before this reads, the pointer has moved, and the
      // stale-consent check below refuses with a 409.
      await lockRows(req, series.table, [planId])
      // Capture the current (about-to-be-previous) Official before moving the pointer.
      const planBefore = (await req.payload.findByID({
        collection: series.parent,
        id: planId,
        depth: 0,
        overrideAccess: true,
        req,
      })) as { officialVersion?: unknown }
      const previousOfficialId = toId(planBefore.officialVersion as never)

      // Stale-consent check (the required param was validated above). The promotion itself is not
      // gated — it is idempotent-safe and re-runnable; only the delete is irreversible.
      if (deletePrevious && String(expectedPreviousRaw) !== String(previousOfficialId ?? '')) {
        throw new APIError(
          'The Official version changed since you loaded this page — reload before deleting the previous version.',
          409,
        )
      }

      // Field access (`canSetOfficialVersion`) + `validateOfficialVersionPointer` gate/validate this.
      // A presentation's new Official is prewarmed below, after the commit, not by the Decks hook.
      await req.payload
        .update({
          collection: series.parent,
          id: planId,
          data: { officialVersion: version.id } as never,
          context: { [PREWARM_AFTER_COMMIT]: true },
          req,
          overrideAccess: false,
          user: req.user,
        })
        .finally(() => {
          delete req.context[PREWARM_AFTER_COMMIT]
        })

      // The previous Official is now non-Official → deletable (and only now). Skip if it is the one we
      // just promoted or there was none.
      let previousDeleted = false
      if (
        deletePrevious &&
        previousOfficialId != null &&
        String(previousOfficialId) !== String(version.id)
      ) {
        // Under the lock taken above. A replace never leaves its stamped version Official, so this
        // is a backstop: a replaced version is never removed by this delete.
        if (await isReplacedVersion(req, series, previousOfficialId)) {
          throw new APIError(
            'The previous Official was replaced by an upload, so it is kept under Manage → Replaced plans and presentations. Reload the page.',
            409,
          )
        }
        await req.payload.delete({
          collection: series.versions,
          id: previousOfficialId,
          overrideAccess: true,
          req,
        })
        previousDeleted = true
      }

      // The plan update (and optional deletion) may have waited after the opening authorization.
      // Refuse before committing, rolling back the pointer, cleanup and follower changes together.
      if (!isSubjectAdminFor(await refreshCaller(req), toId(version.subjectGrade))) {
        throw new APIError('Not allowed', 403)
      }
      if (shouldCommit) await commitTransaction(req)
      // Queued here, once committed, for a presentation (issue 653; the Decks hook is told to skip).
      if (shouldCommit && series === deckSeries) {
        await prewarmDeckArtifacts(req.payload, { versions: [Number(version.id)] })
      }
      return json({ ok: true, officialVersion: version.id, previousOfficialId, previousDeleted })
    } catch (e) {
      await killTransaction(req)
      throw e
    }
  },
})

export const makeOfficialEndpoint = promoteVersionEndpoint(planSeries)
