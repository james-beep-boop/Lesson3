import type { Payload } from 'payload'

import { documentIdHolders, otherHolder } from '../decks/versionIdentity'
import { lessonAttachmentSelect, type LessonForDocuments } from '../lib/derivedLessonEffects'
import { formatDay } from '../lib/formatDate'
import { releaseFingerprint } from '../lib/identity/releaseFingerprint'
import { relId } from '../lib/relId'
import { compareVersionOrder, nextSemverFrom } from '../lib/semver'
import { TECHNICAL_DETAILS } from '../lib/technicalDetails'
import type { LessonBundleVersion } from '../payload-types'
import { IngestError } from './errors'
import { LessonSetRefused, type AresRelease } from './lessonManifest'
import { previewLessonRetirements } from './lessonRetirements'
import {
  bringsDocumentIds,
  checkIdentityAdoption,
  refuseRetiredLesson,
  sameDocumentIds,
  sameLessonIds,
  type AresPlanIdentity,
} from './planIdentity'
import {
  decideRelease,
  officialDecision,
  type OfficialPreview,
  type ReleaseDecision,
  type ReleaseVersion,
} from './releaseDecision'
import { previewRenumberedAttachments } from './renumberAttachments'
import type { IngestReq, Prepared } from './types'

/** Before checking duplicates, drop files with no possible claim. After release checks, only
 * files that will actually bind the saved plan can free its number. */
export function checkNumberClaims(prepared: Prepared[], official?: OfficialPreview[]) {
  const decisions = new Map(official?.map((entry) => [entry.plan, entry]))
  const claims = new Map<number, string>()
  for (const p of prepared) {
    if (!p.identity || p.existingPlanId == null || p.binding?.aresUnitId) continue
    const decision = decisions.get(p.existingPlanId)
    if (!official || decision?.decision === 'new' || decision?.adoption)
      claims.set(p.existingPlanId, p.name)
  }
  const rejected: { item: Prepared; error: string }[] = []
  for (const p of prepared) {
    const matches = p.numberMatches ?? []
    const occupied = matches.filter((id) => !claims.has(id))
    if (occupied.length) {
      const error =
        occupied.length === 1
          ? `The saved plan at sub-strand ${p.substrandId} has a different name. Check which plan belongs to this ARES unit ID before uploading again.`
          : `sub-strand ${JSON.stringify(p.substrandId)} matches ${occupied.length} existing lesson plans (#${occupied.join(', #')}) in this subject-grade — resolve the duplicate before re-ingesting.`
      rejected.push({ item: p, error })
    } else {
      p.requires = matches.length
        ? [...new Set(matches.map((id) => claims.get(id)!))].sort()
        : undefined
    }
  }
  return rejected
}

/** Refuse both files in a batch with a shared ID, and any file whose ID belongs to another document. */
export async function planDocumentIdClaims(req: IngestReq, prepared: Prepared[]) {
  const claims = prepared.flatMap((item) =>
    Object.entries(item.identity?.documents ?? {}).map(([kind, id]) => ({ item, kind, id })),
  )
  const seen = new Map<string, (typeof claims)[number]>()
  const rejected = new Map<Prepared, string>()
  const refuse = ({ item, kind, id }: (typeof claims)[number], other: Prepared) => {
    if (rejected.has(item)) return
    rejected.set(
      item,
      `This file and “${other.label ?? other.name}” use the same document ID. Ask whoever made the files. ${TECHNICAL_DETAILS} META.documents.${kind} has ${id}.`,
    )
  }
  for (const claim of claims) {
    const first = seen.get(claim.id)
    if (first) {
      refuse(claim, first.item)
      refuse(first, claim.item)
    } else seen.set(claim.id, claim)
  }
  const holders = await documentIdHolders(req, claims)
  for (const { item, kind, id } of claims) {
    if (rejected.has(item)) continue
    const other = otherHolder(holders, { kind, id }, { plan: item.existingPlanId })
    if (!other) continue
    const differentPlan = other.plan != null && other.plan !== item.existingPlanId
    const owner =
      other.file != null
        ? 'A supporting document'
        : other.deck != null
          ? 'A document in a saved presentation'
          : differentPlan
            ? `A document in another saved lesson plan${other.name ? ` (“${other.name}”)` : ''}`
            : 'A different document in this lesson plan'
    const retry = differentPlan
      ? ' If the saved lesson plan is the wrong one, delete it and upload again.'
      : ''
    rejected.set(
      item,
      `${owner} already uses this document ID. Ask whoever made the files.${retry} ${TECHNICAL_DETAILS} META.documents.${kind} has ${id}, already used for ${other.kind}.`,
    )
  }
  return [...rejected].map(([item, error]) => ({ item, error }))
}

const replacedPlanMessage = (date: string) =>
  `This is the plan that was replaced on ${formatDay(date)}. Nothing was imported.`

/**
 * Each existing plan's release decision and Official preview, from metadata only: one query for the
 * plans and one for their histories, however many files. Fingerprints identify ARES releases,
 * irrespective of teacher saves. A reused release id refuses its whole set; that comes back as data
 * so pre-flight can drop the set and the locked write can abort, each by its own policy.
 */
export async function releasePreview(
  payload: Payload,
  prepared: Prepared[],
  req: IngestReq,
): Promise<{
  preview: OfficialPreview[]
  refused: LessonSetRefused[]
  rejected: { item: Prepared; error: string }[]
}> {
  // Initial 1.0.0 creation replaces no Official, so only existing plans belong in the preview.
  const existing = prepared.filter((p) => p.existingPlanId != null)
  if (existing.length === 0) return { preview: [], refused: [], rejected: [] }
  const planIds = [...new Set(existing.map((p) => p.existingPlanId!))]
  const { docs: plans } = await payload.find({
    collection: 'lesson-plans',
    where: { id: { in: planIds } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
    select: { officialVersion: true, round: true },
  })
  const { docs: versions } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { in: planIds } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
    showHiddenFields: true, // the document IDs
    req,
    select: {
      lessonPlan: true,
      semver: true,
      round: true,
      replacedAt: true,
      releaseFingerprint: true,
      aresReleaseId: true,
      aresReleaseDate: true,
      aresIdentityReleaseId: true,
      aresIdentityReleaseDate: true,
      ...(existing.some((p) => p.identity)
        ? { ...lessonAttachmentSelect, meta: { unitId: true, documents: true, substrand_id: true } }
        : {}),
    },
  })
  const officialOf = new Map(plans.map((plan) => [plan.id, relId(plan.officialVersion)]))
  const roundOf = new Map(plans.map((plan) => [plan.id, plan.round ?? 1]))
  const historyOf = new Map<
    number,
    ((typeof versions)[number] & Pick<LessonBundleVersion, 'meta' | 'lessons' | 'lessonKeys'>)[]
  >()
  for (const v of versions) {
    const plan = relId(v.lessonPlan)!
    const history = historyOf.get(plan)
    if (history) history.push(v)
    else historyOf.set(plan, [v])
  }
  const refused = new Map<string | undefined, LessonSetRefused>()
  const rejected: { item: Prepared; error: string }[] = []
  const entries: { setId?: string; entry: OfficialPreview }[] = []
  for (const p of existing) {
    const planId = p.existingPlanId!
    const history = historyOf.get(planId) ?? []
    let decision = decideRelease(history, p.fingerprint, p.release)
    if (decision.action === 'conflict') {
      // The set's first conflict names it, as the report has always done.
      if (!refused.has(p.setId))
        refused.set(
          p.setId,
          new LessonSetRefused(
            decision.version!.replacedAt
              ? replacedPlanMessage(decision.version!.replacedAt)
              : `This lesson set says it is ARES release ${p.release!.id}, but its contents differ from the ${p.release!.id} release already here (e.g. '${p.data.title}', version ${decision.version!.semver}). Nothing from this set was imported.`,
            p.setId,
          ),
        )
      continue
    }
    let adoption: OfficialPreview['adoption']
    let documentIds: OfficialPreview['documentIds']
    let retiring: string[] | undefined
    if (p.identity && decision.action !== 'replacedNotImported') {
      try {
        ;({ decision, adoption, documentIds, retiring } = await previewIdentity(
          req,
          p,
          p.identity,
          history,
          decision,
        ))
      } catch (error) {
        if (!(error instanceof IngestError)) throw error
        rejected.push({ item: p, error: error.message })
        continue
      }
    }
    const official = history.find((v) => v.id === officialOf.get(planId))
    const move = officialDecision(official)
    const willMove = decision.action === 'new' && move.willMove
    const retirement = retiring?.length
      ? await previewLessonRetirements(
          req,
          planId,
          retiring,
          history
            .filter((v) => v.meta?.unitId && v.releaseFingerprint)
            .sort((a, b) => compareVersionOrder(b, a)),
          official,
          p.data.lessons as LessonForDocuments[],
          move.willMove,
        )
      : undefined
    const renumbering =
      p.identity && official && decision.action === 'new'
        ? await previewRenumberedAttachments(
            req,
            planId,
            official,
            p.substrandId,
            p.data.lessons as LessonForDocuments[],
          )
        : undefined
    entries.push({
      setId: p.setId,
      entry: {
        file: p.name,
        plan: planId,
        title: p.data.title,
        // The next whole version within the plan's current round (issue 770).
        incomingSemver: nextSemverFrom(
          history.filter((v) => (v.round ?? 1) === (roundOf.get(planId) ?? 1)).map((v) => v.semver),
          'major',
        ),
        currentOfficial: officialOf.get(planId) ?? null,
        previousSemver: official?.semver ?? null,
        // A deleted account can leave a saved version with no author. Only imports have fingerprints.
        ...(willMove ? { savedVersions: history.filter((v) => !v.releaseFingerprint).length } : {}),
        release: p.release ?? null,
        fingerprint: p.fingerprint,
        decision: decision.action,
        willMove,
        reason: adoption
          ? `Saves the ARES IDs on version ${adoption.semver}.`
          : documentIds
            ? `You already have this exact plan (version ${documentIds.semver}). Its document IDs are added to that version. Nothing else changes.`
            : decision.action === 'alreadyHere'
              ? `You already have this exact plan (version ${decision.version!.semver}). Nothing changes.`
              : decision.action === 'olderNotImported'
                ? `You already have a newer ARES release (dated ${decision.newestDate}). This older one (dated ${p.release!.date}) is skipped.`
                : decision.action === 'replacedNotImported'
                  ? replacedPlanMessage(decision.version!.replacedAt!)
                  : move.reason,
        olderContent: decision.olderContent?.semver ?? null,
        ...(p.identity ? { identity: p.identity, adoption } : {}),
        ...(documentIds ? { documentIds } : {}),
        ...(retirement ? { retirement } : {}),
        ...(renumbering ? { renumbering } : {}),
      },
    })
  }
  return {
    // A refused set contributes nothing, including files decided before its conflict was found.
    preview: entries.filter((e) => !refused.has(e.setId)).map((e) => e.entry),
    refused: [...refused.values()],
    rejected,
  }
}

async function previewIdentity(
  req: IngestReq,
  p: Prepared,
  identity: AresPlanIdentity,
  history: (ReleaseVersion & Pick<LessonBundleVersion, 'meta' | 'lessons'>)[],
  decision: ReleaseDecision,
): Promise<
  Pick<OfficialPreview, 'adoption' | 'documentIds'> & {
    decision: ReleaseDecision
    retiring?: string[]
  }
> {
  const equal = history.filter((v) => v.releaseFingerprint === p.fingerprint && v.meta?.unitId)
  const bindings = p.binding?.aresLessons ?? []
  const retiring = bindings
    .filter((row) => !row.retired && !identity.lessonIds.includes(row.lessonId))
    .map(({ lessonId }) => lessonId)
  const retired = bindings.find((row) => row.retired && identity.lessonIds.includes(row.lessonId))
  const checkRetainedCopy = retired
    ? !p.release
    : retiring.length > 0 && !(p.release && decision.action === 'alreadyHere')
  if (checkRetainedCopy) {
    // Recognise a retained copy with the same content and IDs. A new named release cannot
    // restore a retired ID, even when it repeats the content of that older snapshot.
    // Releases first: only a release can be given document IDs, never a person's equal copy of it.
    // A person's copy is recognised only with the file's own document IDs (or neither has any), as
    // when they upload their own export. Without that, their wording could hide a new ARES release.
    // A replaced plan's release is not a copy to match: `decideRelease` has already judged those.
    const candidates = history
      .filter(
        (v) =>
          sameLessonIds(v, identity) &&
          (v.releaseFingerprint ? !v.replacedAt : sameDocumentIds(v, identity)),
      )
      .sort((a, b) => Number(!a.releaseFingerprint) - Number(!b.releaseFingerprint))
    for (const candidate of candidates) {
      const fingerprint =
        candidate.releaseFingerprint ??
        releaseFingerprint({
          ...(await req.payload.findByID({
            collection: 'lesson-bundle-versions',
            id: candidate.id,
            depth: 0,
            req,
          })),
        })
      if (fingerprint === p.fingerprint) return sameRelease(candidate, identity)
    }
  }
  if (
    retired &&
    decision.action !== 'olderNotImported' &&
    !(
      p.release &&
      decision.action === 'alreadyHere' &&
      history.some((v) => v.id === decision.version!.id && sameLessonIds(v, identity))
    )
  )
    refuseRetiredLesson(retired.lessonId)
  // The fingerprint deliberately cannot detect an exchange of IDs on otherwise identical rows.
  if (equal.length && !equal.some((v) => sameLessonIds(v, identity))) {
    throw new IngestError(
      'ARES ID conflict. The lesson IDs do not match the same content already saved. Check the ID on each lesson in the upstream file.',
    )
  }
  // A file can add identity to the latest release even if a manifest calls it a new release.
  // For a legacy version, remember that manifest's ID and date so future uploads honour its release
  // ID and age. A file with document IDs needs no such record: its unit, lesson and document IDs
  // match the version again on the next upload, whatever the manifest calls it.
  let adoptionRelease: AresRelease | undefined
  if (decision.action === 'new') {
    const withoutManifest = decideRelease(history, p.fingerprint)
    const same = history.find((v) => v.id === withoutManifest.version?.id)
    if (withoutManifest.action === 'alreadyHere' && same) {
      if (!same.meta?.unitId) {
        decision = withoutManifest
        adoptionRelease = p.release
      } else if (identity.documents && sameLessonIds(same, identity)) {
        decision = withoutManifest
      }
    }
  }
  if (decision.action === 'alreadyHere') {
    const version = history.find((v) => v.id === decision.version!.id)!
    if (!version.meta?.unitId) {
      await checkIdentityAdoption(req, version.id, p.fingerprint)
      return {
        decision,
        adoption: { id: version.id, semver: version.semver, release: adoptionRelease },
      }
    }
    if (!sameLessonIds(version, identity)) {
      throw new IngestError(
        'The lesson IDs do not match this saved release. Check the ID on each lesson in the upstream file.',
      )
    }
    return sameRelease(version, identity)
  }
  return { decision, retiring: decision.action === 'new' ? retiring : undefined }
}

/** The file is this saved version: same content, unit and lesson IDs. It may still bring its
 * document IDs, which only a release takes. Different document IDs are refused. */
function sameRelease(
  version: ReleaseVersion & Pick<LessonBundleVersion, 'meta'>,
  identity: AresPlanIdentity,
) {
  const adds = bringsDocumentIds(version, identity) && version.releaseFingerprint
  return {
    decision: { action: 'alreadyHere' as const, version },
    ...(adds ? { documentIds: { id: version.id, semver: version.semver } } : {}),
  }
}

/** New identified plans also contribute to confirmation, including any claims they rely on. */
export function newPlanDecisions(prepared: Prepared[]) {
  return prepared
    .flatMap(({ name, fingerprint, identity, release, requires, existingPlanId }) =>
      identity && existingPlanId === null
        ? [{ name, fingerprint, identity, release, requires }]
        : [],
    )
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.fingerprint.localeCompare(b.fingerprint) ||
        a.identity.unitId.localeCompare(b.identity.unitId),
    )
}
