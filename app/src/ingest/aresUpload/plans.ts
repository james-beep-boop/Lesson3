import type { PayloadRequest } from 'payload'
import { isSiteAdmin, isSubjectAdminFor } from '../../access'
import { canonicalJson } from '../../lib/canonicalJson'
import { distinctIds, relId } from '../../lib/relId'
import { checkPlanUpload, newPlanDecisions, validatePlanContent, writePrepared } from '../index'
import { previewToken } from '../releaseDecision'
import { retirementMessage } from '../lessonRetirements'
import type { LessonBundleVersion } from '../../payload-types'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import { addRow, planLabel, trackPlan, type PlanDestination, type UploadKind } from './types'

const filePlanId = (id: string) => -Number(id)

type DestinationLesson = Pick<
  NonNullable<LessonBundleVersion['lessons']>[number],
  'title' | 'lessonId'
>

export function planDestination(
  version: { meta?: LessonBundleVersion['meta']; lessons?: DestinationLesson[] | null },
  target: Pick<PlanDestination, 'id' | 'official' | 'subjectGrade' | 'from'> & { title: string },
): PlanDestination {
  const { meta, lessons } = version
  return {
    ...target,
    unitId: meta?.unitId ?? undefined,
    lessonIds: lessons?.map(({ lessonId }) => lessonId ?? null),
    subject: meta?.subject ?? '',
    grade: meta?.grade ?? 0,
    title: meta?.substrand_name ?? target.title,
    substrandId: meta?.substrand_id?.trim() ?? '',
    prefix: meta?.filePrefix ?? '',
    outputDir: meta?.outputDir ?? '',
    lessons: (lessons ?? []).map(({ title }, index) => ({ number: index + 1, title: title ?? '' })),
  }
}

/** What a read needs: the Payload instance, and the request only when there is one (a transaction). */
export type ReadRequest = Pick<PayloadRequest, 'payload'> & Partial<PayloadRequest>

export async function loadOfficialPlans(req: ReadRequest) {
  const { payload } = req
  const { docs: plans } = await payload.find({
    collection: 'lesson-plans',
    where: { officialVersion: { exists: true } },
    select: { officialVersion: true, subjectGrade: true, title: true, aresUnitId: true },
    sort: 'id',
    pagination: false,
    depth: 0,
    req,
  })
  const ids = distinctIds(plans.map((p) => relId(p.officialVersion)))
  if (!ids.length) return []
  const { docs } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { id: { in: ids } },
    select: {
      meta: {
        subject: true,
        grade: true,
        substrand_id: true,
        substrand_name: true,
        filePrefix: true,
        outputDir: true,
        unitId: true,
      },
      lessons: { title: true, lessonId: true },
    },
    pagination: false,
    depth: 0,
    req,
  })
  const versions = new Map(docs.map((v) => [v.id, v]))
  const destinations: PlanDestination[] = []
  for (const plan of plans) {
    const official = relId(plan.officialVersion)
    const version = official == null ? undefined : versions.get(official)
    if (!version) continue
    destinations.push({
      ...planDestination(version, {
        id: plan.id,
        official,
        title: plan.title,
        subjectGrade: relId(plan.subjectGrade),
      }),
      boundUnitId: plan.aresUnitId || undefined,
    })
  }
  return destinations
}

export const lessonPlans: UploadKind = {
  checks: {
    'lesson-plan': ({ json }) => {
      if (!Array.isArray(json?.LESSONS)) return 'The lesson plan fields are missing.'
      try {
        validatePlanContent(json)
        return null
      } catch (error) {
        return {
          candidateError:
            error instanceof Error ? error.message : 'The lesson plan could not be read.',
        }
      }
    },
  },
  async preflight(ctx, files) {
    const sentence = 'Lesson plan.'
    const siteUpload = ctx.folder || isSiteAdmin(ctx.req.user)
    const planUpdate = siteUpload ? ctx.choices.planUpdate : undefined

    const items = files.map(({ file }) => ({
      name: file.id,
      label: file.file,
      release: file.release,
      setId: file.set,
      extract: () => file.json!,
    }))
    const { base, prepared, official, refused, subjectGradeOf, planLocks } = await checkPlanUpload(
      ctx.req,
      items,
      siteUpload ? ctx.choices.taxonomy : undefined,
      ctx.createdHere,
    )
    if (siteUpload) ctx.missing = base.missing
    const errors = new Map(base.rejected.map(({ file, error }) => [file, error]))
    const refusedSets = new Map(refused.map((failure) => [failure.setId, failure.message]))
    const filesById = new Map(files.map(({ file }) => [file.id, file]))
    if (siteUpload || ctx.background) {
      for (const [setId, error] of refusedSets) {
        if (setId) ctx.refusedSets.set(setId, error)
      }
    }
    if (siteUpload) ctx.locks.plans.push(...planLocks)
    ctx.signatures.push(official)
    const newPlans = newPlanDecisions(prepared)
    if (newPlans.length) ctx.signatures.push(newPlans)
    for (const { file } of files) {
      const error = errors.get(file.id) ?? refusedSets.get(file.set)
      if (error && (siteUpload || isSubjectAdminFor(ctx.req.user, subjectGradeOf.get(file.id))))
        addRow(ctx, file, { status: 'refused', sentence, detail: error })
    }
    const pendingTaxonomy = new Set(base.missing.flatMap(({ files }) => files))
    for (const plan of prepared) {
      const file = filesById.get(plan.name)!
      const decision = official.find((item) => item.file === plan.name)
      if (
        !siteUpload &&
        !(decision?.retirement && isSubjectAdminFor(ctx.req.user, plan.subjectGrade ?? undefined))
      )
        continue
      const destination = planDestination(
        plan.data as Pick<LessonBundleVersion, 'meta' | 'lessons'>,
        {
          id: plan.existingPlanId ?? filePlanId(file.id),
          from: file.id,
          official: decision?.currentOfficial ?? null,
          subjectGrade: plan.subjectGrade,
          title: plan.data.title,
        },
      )
      const previousNumbers =
        decision?.retirement?.previousNumbers ?? decision?.renumbering?.previousNumbers
      if (decision?.willMove && previousNumbers) destination.previousNumbers = previousNumbers
      ctx.setup?.matches(file.id, { kind: 'plan', plan: destination })
      trackPlan(ctx, destination)
      ctx.signatures.push([
        destination.id,
        pendingTaxonomy.has(file.id) ? null : destination.subjectGrade,
      ])
      const description = `Lesson plan: ${planLabel(destination)}.`
      // The release and the documents a plan leaves out are information, not problems: they go in
      // the row's details, so a plan that needs nothing still folds into its group's line.
      const notes = (detail: string, release?: boolean) =>
        [
          detail,
          release && plan.release
            ? `From ARES release ${plan.release.id}, dated ${plan.release.date}.`
            : '',
          plan.warnings.length ? `${TECHNICAL_DETAILS} ${plan.warnings.join(' ')}` : '',
        ]
          .filter(Boolean)
          .join(' ')
      if (decision?.adoption) {
        if (decision.adoption.id === destination.official) ctx.plans.push(destination)
        addRow(ctx, file, {
          status: 'new',
          sentence: description,
          detail: notes(decision.reason),
        })
        continue
      }
      if (decision && decision.decision !== 'new') {
        addRow(ctx, file, {
          status: decision.decision === 'replacedNotImported' ? 'refused' : 'unchanged',
          sentence: description,
          detail: notes(decision.reason),
          display: decision.decision === 'olderNotImported' ? { olderRelease: true } : undefined,
        })
        continue
      }
      const detail = !decision
        ? 'Added as the Official lesson plan (version 1.0.0).'
        : decision.willMove
          ? `This becomes the new Official version (${decision.incomingSemver}). Earlier versions are kept.`
          : decision.previousSemver
            ? `A teacher's version is Official, so this comes in as version ${decision.incomingSemver} for the subject-grade administrator.`
            : `Saved as version ${decision.incomingSemver}. It becomes Official when the subject-grade administrator chooses.`
      const saved = decision?.savedVersions ?? 0
      addRow(ctx, file, {
        status: decision?.willMove || decision?.retirement ? 'replace' : 'new',
        sentence: description,
        detail: notes(detail, true),
        ...(plan.requires ? { requires: plan.requires } : {}),
        ...(siteUpload && decision?.willMove
          ? {
              planUpdate: {
                nextVersion: decision.incomingSemver,
                details: {
                  'add-version': notes(detail, true),
                  replace: notes(
                    `Replaces the Official (version ${decision.previousSemver}) with a new version 1.0.0.${
                      saved === 0
                        ? ''
                        : ` ${saved} saved ${saved === 1 ? 'version stays' : 'versions stay'}, marked 'Based on an older plan'.`
                    }`,
                    true,
                  ),
                },
              },
            }
          : {}),
        ...(decision?.retirement ? { individual: true, retirement: true } : {}),
        warnings: [
          ...(decision?.retirement?.retirements.map(retirementMessage) ?? []),
          ...(decision?.olderContent
            ? [`This file is the same as an older version here (${decision.olderContent}).`]
            : []),
        ],
      })
      // A new plan or an Official update can provide lesson destinations in this upload.
      const current = ctx.plans.find(({ id }) => id === destination.id)
      if (
        (!decision || decision.willMove) &&
        (!current || canonicalJson(current) !== canonicalJson({ ...destination, from: undefined }))
      )
        ctx.plans.push(destination)
    }
    if (!siteUpload) {
      for (const { file } of files) {
        if (ctx.rows.has(file.id)) continue
        addRow(ctx, file, {
          status: 'refused',
          denied: true,
          sentence,
          detail:
            'Only a Site administrator can upload lesson plans, except one that retires a lesson in a subject and grade you administer.',
        })
      }
    }

    ctx.write.push(async (tx, selected) => {
      const writing = prepared
        .filter((plan) => selected.has(plan.name))
        .map((plan) => {
          const date = filesById.get(plan.name)?.setupFileDate
          return date ? { ...plan, data: { ...plan.data, setupFileDate: date } } : plan
        })
      if (!writing.length) return
      const result = await writePrepared(
        tx.req.payload,
        writing,
        {
          confirmOfficial: previewToken(
            official.filter(({ file }) => selected.has(file)),
            planUpdate,
            newPlanDecisions(writing),
          ),
          planUpdate,
          uploaderId: siteUpload && !ctx.folder ? ctx.req.user?.id : undefined,
          recordCreatedTaxonomy: (created) => tx.createdTaxonomy.push(...created),
          deferPrewarm:
            ctx.folder || ctx.setup
              ? (id) => {
                  tx.planVersions.push(id)
                }
              : undefined,
        },
        tx.req,
      )
      for (const bundle of result.bundles) {
        tx.ids.set(filePlanId(bundle.file), { plan: bundle.id, subjectGrade: bundle.subjectGrade })
      }
      tx.messages.bundles.push(...result.bundles)
      tx.created.push(...result.created)
    })
  },
}
