import type { Payload } from 'payload'

import { releaseFingerprint } from '../lib/identity/releaseFingerprint'
import { relId } from '../lib/relId'
import { contractDrift } from './contract'
import { IngestError } from './errors'
import {
  currentUnboundPlans,
  incomingIdentity,
  legacyPlanBinding,
  resolvePlanBinding,
  type PlanBinding,
} from './planIdentity'
import { checkNumberClaims } from './releasePreview'
import {
  classifyMissingTaxonomy,
  taxonomyKey,
  unusedTaxonomyApprovals,
  type MissingTaxonomy,
  type TaxonomyKey,
} from './taxonomy'
import {
  declinedMessage,
  missingTaxonomyMessage,
  resolveTaxonomy,
  type ResolvedTaxonomy,
} from './taxonomyRecords'
import { rawToBundle, type IngestBundleData } from './toBundle'
import type {
  CreatedTaxonomyRecord,
  IngestItem,
  IngestRejection,
  IngestReq,
  Prepared,
} from './types'
import { deliverableWarnings, validateGeneratable } from './validateGeneratable'

export const LESSON_BUNDLE_VERSIONS = 'lesson-bundle-versions'

/** The sub-strand identity within a subject-grade: `META.substrand_id`, trimmed ('' = absent). */
const substrandIdOf = (raw: Record<string, unknown>): string => {
  const meta = (raw.META ?? {}) as Record<string, unknown>
  return typeof meta.substrand_id === 'string' ? meta.substrand_id.trim() : ''
}

/**
 * Resolve the existing lesson plan a re-upload belongs to (SPEC §7). Identity is
 * `(subjectGrade, META.substrand_id)`: query the subject-grade's versions carrying that substrand_id
 * and fold to their distinct parent plans. Returns the plan id to attach to as the next MAJOR
 * version, or `null` for no match → create a NEW plan (1.0.0 Official). An empty substrand_id can't
 * be matched, so it is always treated as new. **>1 matching plan** (legacy duplicates from before
 * this feature) THROWS `IngestError` here — the caller has no other response to ambiguity than to
 * fail pre-flight, so owning the throw keeps the return a plain `number | null`.
 */
async function findExistingPlan(
  payload: Payload,
  subjectGrade: number,
  substrandId: string,
  req: IngestReq,
): Promise<number | null> {
  if (!substrandId) return null
  const { docs } = await payload.find({
    collection: LESSON_BUNDLE_VERSIONS,
    where: {
      and: [
        { subjectGrade: { equals: subjectGrade } },
        // ⚑ NOT `equals`: the lookup key is TRIMMED, but the stored META keeps the file's value
        // losslessly, so a padded ` 77.2 ` never equalled its own re-import and every upload made a
        // new plan (audit F-C40-001). `contains` narrows the candidates (it can only over-match);
        // the trim-equality filter below is the actual identity test, and also matches records
        // already stored padded.
        { 'meta.substrand_id': { contains: substrandId } },
      ],
    },
    depth: 0,
    pagination: false,
    select: { lessonPlan: true, meta: { substrand_id: true } },
    req,
  })
  const matching = docs.filter((d) => d.meta?.substrand_id?.trim() === substrandId)
  const planIds = [
    ...new Set(matching.map((d) => relId(d.lessonPlan)).filter((id): id is number => id != null)),
  ]
  if (planIds.length > 1) {
    throw new IngestError(
      `sub-strand ${JSON.stringify(substrandId)} matches ${planIds.length} existing lesson plans ` +
        `(#${planIds.join(', #')}) in this subject-grade — resolve the duplicate before re-ingesting.`,
    )
  }
  return planIds[0] ?? null
}

export function planResolver(req: IngestReq) {
  const byGrade = new Map<number, Awaited<ReturnType<typeof currentUnboundPlans>>>()
  return {
    async resolve({
      subjectGrade,
      substrandId,
      data,
      identity,
    }: Pick<Prepared, 'subjectGrade' | 'substrandId' | 'data' | 'identity'>) {
      let binding: PlanBinding | null = null
      let numberMatches: number[] | undefined
      if (identity) {
        binding = await resolvePlanBinding(req, identity, subjectGrade)
        if (!binding && subjectGrade !== null) {
          let current = byGrade.get(subjectGrade)
          if (!current) {
            current = await currentUnboundPlans(req, subjectGrade)
            byGrade.set(subjectGrade, current)
          }
          const name = (data.meta as { substrand_name?: string }).substrand_name?.trim()
          const named = name ? current.filter((entry) => entry.name === name) : []
          if (named.length > 1)
            throw new IngestError(
              `Sub-strand name ${JSON.stringify(name)} matches ${named.length} existing lesson plans in this subject-grade. Resolve the duplicate before uploading again.`,
            )
          binding = named[0]?.plan ?? null
          // A same-name plan at this number would already have matched above.
          if (!binding && substrandId)
            numberMatches = current
              .filter((entry) => entry.number === substrandId)
              .map(({ plan }) => plan.id)
        }
      } else if (subjectGrade !== null) {
        binding = await legacyPlanBinding(
          req,
          await findExistingPlan(req.payload, subjectGrade, substrandId, req),
        )
      }
      return { binding, existingPlanId: binding?.id ?? null, numberMatches }
    },
    lockIds: () => [...byGrade.values()].flatMap((entries) => entries.map(({ plan }) => plan.id)),
  }
}

/** The two plan content gates shared by both upload flows and the CLI. */
export function validatePlanContent(raw: Record<string, unknown>): IngestBundleData {
  const drift = contractDrift(raw)
  const data = rawToBundle(raw)
  const problems = validateGeneratable(data)
  if (drift.length > 0 || problems.length > 0) {
    throw new IngestError(
      [
        ...(drift.length ? [`contract drift:\n    - ${drift.join('\n    - ')}`] : []),
        ...(problems.length ? [`not generatable:\n    - ${problems.join('\n    - ')}`] : []),
      ].join('\n'),
    )
  }
  return data
}

/** Ask only about the missing taxonomy that surviving files still need. */
export const narrowMissing = (missing: MissingTaxonomy[], kept: Prepared[]): MissingTaxonomy[] => {
  const names = new Set(kept.map((p) => p.name))
  return missing
    .map((m) => ({ ...m, files: m.files.filter((f) => names.has(f)) }))
    .filter((m) => m.files.length > 0)
}

/**
 * Read-only validation shared by the atomic CLI and partial web upload.
 *
 * `approvals` (web only): undefined = the Site Administrator has not been asked yet, so any offerable
 * missing taxonomy is reported for review before any write. An array = their
 * answer: approved items' files are prepared with `subjectGrade: null` (created at write time), the
 * rest are rejected, and an approval the files do not need is refused outright.
 */
export async function prepareItems(
  payload: Payload,
  items: IngestItem[],
  partial: boolean,
  approvals?: TaxonomyKey[],
  preflightReq: IngestReq = { payload },
  createdHere: ReadonlyMap<string, CreatedTaxonomyRecord> = new Map(),
): Promise<{
  prepared: Prepared[]
  rejected: IngestRejection[]
  subjectGradeOf: Map<string, number>
  planLocks: number[]
  missing: MissingTaxonomy[]
}> {
  // Phase 1 — pre-flight (read-only).
  const prepared: Prepared[] = []
  const resolver = planResolver(preflightReq)
  const rejected: IngestRejection[] = []
  const subjectGradeOf = new Map<string, number>()
  /** Web upload: validated files whose taxonomy is missing, held until classification below. */
  const pending: (Omit<Prepared, 'subjectGrade' | 'existingPlanId' | 'binding'> & {
    subjectExists: boolean
    createdGrade?: number
  })[] = []
  const newSubjects = new Set(
    [...createdHere.values()]
      .filter(({ newSubject }) => newSubject)
      .map(({ subjectId }) => subjectId),
  )
  // Memoize taxonomy resolution across the batch: a directory of sub-strands is typically all one
  // subject-grade, so without this `resolveTaxonomy` re-runs its 2 finds for every file.
  const sgCache = new Map<string, Promise<ResolvedTaxonomy>>()
  const resolveTaxonomyCached = (raw: Record<string, unknown>): Promise<ResolvedTaxonomy> => {
    const meta = (raw.META ?? {}) as Record<string, unknown>
    const cacheKey = `${typeof meta.subject === 'string' ? meta.subject.trim() : ''}::${meta.grade}`
    let hit = sgCache.get(cacheKey)
    if (!hit) {
      hit = resolveTaxonomy(payload, raw, preflightReq)
      sgCache.set(cacheKey, hit)
    }
    return hit
  }
  for (const { name, label, extract, release, setId } of items) {
    let inputValidated = false
    try {
      const raw = await extract()
      const data = validatePlanContent(raw)
      inputValidated = true
      const fingerprint = releaseFingerprint(data as unknown as Record<string, unknown>)
      const resolved = await resolveTaxonomyCached(raw)
      const taxonomy = { subject: resolved.subject, grade: resolved.grade }
      const substrandId = substrandIdOf(raw)
      const subjectGrade = resolved.subjectGradeId
      if (subjectGrade != null) subjectGradeOf.set(name, subjectGrade)
      const candidate = {
        name,
        label,
        release,
        setId,
        data,
        taxonomy,
        substrandId,
        warnings: deliverableWarnings(data),
        fingerprint,
        identity: incomingIdentity(data),
      }
      const resolvedPlan = await resolver.resolve({ ...candidate, subjectGrade })
      const ownGrade = createdHere.get(taxonomyKey(taxonomy))
      // A background import may have created this exact grade in an earlier unit. Keep the
      // original taxonomy decision, while using the saved grade for locks and checking bindings.
      const createdGrade =
        !resolvedPlan.binding &&
        ownGrade?.subjectGradeId === subjectGrade &&
        ownGrade?.subjectId === resolved.subjectId
          ? ownGrade.subjectGradeId
          : undefined
      if (subjectGrade == null || createdGrade !== undefined) {
        if (!partial) {
          throw new IngestError(await missingTaxonomyMessage(payload, resolved, preflightReq))
        }
        pending.push({
          ...candidate,
          numberMatches: resolvedPlan.numberMatches,
          subjectExists: resolved.subjectId != null && !newSubjects.has(resolved.subjectId),
          createdGrade,
        })
        continue
      }
      prepared.push({
        ...candidate,
        subjectGrade,
        ...resolvedPlan,
      })
    } catch (e) {
      // Missing taxonomy and ambiguous identities are input rejections. An unexpected database
      // failure must abort pre-flight, rather than mislabel a valid file and commit only its peers.
      if (partial && inputValidated && !(e instanceof IngestError)) throw e
      rejected.push({ file: name, error: e instanceof Error ? e.message : String(e) })
    }
  }

  // Missing taxonomy (web only): block what may never be created, then apply the approvals — or,
  // before any were given, hold every offered item's files for the confirmation round.
  let missing: MissingTaxonomy[] = []
  let offeredByKey = new Map<string, MissingTaxonomy>()
  if (pending.length > 0) {
    const { docs } = await payload.find({
      collection: 'subjects',
      pagination: false,
      depth: 0,
      select: { name: true },
      req: preflightReq,
    })
    const subjects = docs.filter(({ id }) => !newSubjects.has(id))
    // Reconcile with taxonomy created since each file was resolved (a concurrent upload or Manage):
    // a file whose exact subject now exists is looked up again, so it either resolves normally or
    // waits only on its grade — never "differs from itself only in capitals or spacing".
    const subjectNames = new Set(subjects.map((s) => s.name))
    for (const p of pending.splice(0)) {
      if (p.subjectExists || !subjectNames.has(p.taxonomy.subject)) {
        pending.push(p)
        continue
      }
      try {
        const again = await resolveTaxonomy(payload, { META: { ...p.taxonomy } }, preflightReq)
        if (again.subjectGradeId == null) {
          pending.push({ ...p, subjectExists: true })
          continue
        }
        const { subjectExists: _, ...rest } = p
        const candidate = { ...rest, subjectGrade: again.subjectGradeId }
        subjectGradeOf.set(p.name, again.subjectGradeId)
        prepared.push({ ...candidate, ...(await resolver.resolve(candidate)) })
      } catch (e) {
        if (!(e instanceof IngestError)) throw e
        rejected.push({ file: p.name, error: e.message })
      }
    }
    const { offered, blocked } = classifyMissingTaxonomy(
      pending.map((p) => ({ ...p.taxonomy, file: p.name, subjectExists: p.subjectExists })),
      subjects.map((s) => s.name),
    )
    rejected.push(...blocked)
    missing = offered
    offeredByKey = new Map(offered.map((o) => [taxonomyKey(o), o]))
  }
  if (approvals) {
    // An approval must name something these files need. One for an item that has come to exist
    // since the question was asked creates nothing, so it is harmless and passes.
    const existing = new Set(prepared.map((p) => taxonomyKey(p.taxonomy)))
    const stray = approvals.filter(
      (a) => !offeredByKey.has(taxonomyKey(a)) && !existing.has(taxonomyKey(a)),
    )
    if (stray.length > 0) throw new IngestError(unusedTaxonomyApprovals(stray))
  }
  if (pending.length > 0) {
    const approved = new Set(approvals?.map(taxonomyKey))
    for (const { subjectExists: _, createdGrade, ...p } of pending) {
      const item = offeredByKey.get(taxonomyKey(p.taxonomy))
      if (!item) continue // blocked, already rejected
      if (approvals && !approved.has(taxonomyKey(item))) {
        rejected.push({ file: p.name, error: declinedMessage(item) })
        continue
      }
      prepared.push({
        ...p,
        subjectGrade: createdGrade ?? null,
        existingPlanId: null,
        binding: null,
      })
    }
  }
  const needsConfirmation = !approvals && missing.length > 0

  // Reject every member of an ambiguous group on web uploads; never choose an arbitrary winner.
  // Keyed by the exact (subject, grade) names, which map 1:1 to a subject-grade, so files awaiting
  // new taxonomy are checked too.
  const occupied = checkNumberClaims(prepared)
  rejected.push(...occupied.map(({ item, error }) => ({ file: item.name, error })))
  const blocked = new Set(occupied.map(({ item }) => item))
  const candidates = prepared.filter((p) => !blocked.has(p))
  const duplicates = rejectDuplicates(candidates, rejected, partial)
  const kept = candidates.filter((p) => !duplicates.has(p))
  if (needsConfirmation) missing = narrowMissing(missing, kept)
  return {
    prepared: kept,
    rejected,
    subjectGradeOf,
    planLocks: resolver.lockIds(),
    missing,
  }
}

export function rejectDuplicates(
  prepared: Prepared[],
  rejected: IngestRejection[],
  partial: boolean,
) {
  const seen = new Map<string, Prepared>()
  const duplicates = new Set<Prepared>()
  for (const p of prepared) {
    const keys = [
      ...(p.substrandId && !p.binding?.aresUnitId
        ? [
            `sub-strand ${JSON.stringify(p.substrandId)} in ${p.taxonomy.subject} Grade ${p.taxonomy.grade}`,
          ]
        : []),
      ...(p.existingPlanId == null ? [] : [`saved plan #${p.existingPlanId}`]),
      ...(p.identity ? [p.identity.unitId, ...p.identity.lessonIds] : []),
    ]
    for (const key of keys) {
      const prior = seen.get(key)
      if (!prior) {
        seen.set(key, p)
        continue
      }
      const reject = (file: Prepared, other: Prepared) => {
        if (duplicates.has(file)) return
        rejected.push({
          file: file.name,
          error: `duplicate of "${other.label ?? other.name}" in this batch for ${key}. Check the files and upload again.`,
        })
        duplicates.add(file)
      }
      reject(p, prior)
      if (partial) reject(prior, p)
    }
  }
  return duplicates
}
