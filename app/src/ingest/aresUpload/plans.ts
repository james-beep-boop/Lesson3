import type { PayloadRequest } from 'payload'
import { isSiteAdmin } from '../../access'
import { canonicalJson } from '../../lib/canonicalJson'
import { distinctIds, relId } from '../../lib/relId'
import { checkPlanUpload, validatePlanContent, writePrepared } from '../index'
import { previewToken } from '../releaseDecision'
import type { LessonBundleVersion } from '../../payload-types'
import { addRow, planLabel, trackPlan, type PlanDestination, type UploadKind } from './types'

const filePlanId = (id: string) => -Number(id)

type DestinationLesson = Pick<
  NonNullable<LessonBundleVersion['lessons']>[number],
  'title' | 'lessonId'
>

export function planDestination(
  version: { meta?: LessonBundleVersion['meta']; lessons?: DestinationLesson[] | null },
  target: Pick<PlanDestination, 'id' | 'official' | 'subjectGrade' | 'from'> & { title: string },
  withIdentity?: true,
): PlanDestination {
  const { meta, lessons } = version
  return {
    ...target,
    ...(withIdentity
      ? { unitId: meta?.unitId ?? undefined, lessonIds: lessons?.map(({ lessonId }) => lessonId) }
      : {}),
    subject: meta?.subject ?? '',
    grade: meta?.grade ?? 0,
    title: meta?.substrand_name ?? target.title,
    substrandId: meta?.substrand_id?.trim() ?? '',
    prefix: meta?.filePrefix ?? '',
    outputDir: meta?.outputDir ?? '',
    lessons: (lessons ?? []).map(({ title }, index) => ({ number: index + 1, title: title ?? '' })),
  }
}

export async function loadOfficialPlans(req: PayloadRequest, withIdentity?: true) {
  const { payload } = req
  const { docs: plans } = await payload.find({
    collection: 'lesson-plans',
    where: { officialVersion: { exists: true } },
    select: { officialVersion: true, subjectGrade: true, title: true },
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
        ...(withIdentity ? { unitId: true } : {}),
      },
      lessons: { title: true, ...(withIdentity ? { lessonId: true } : {}) },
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
    destinations.push(
      planDestination(
        version,
        {
          id: plan.id,
          official,
          title: plan.title,
          subjectGrade: relId(plan.subjectGrade),
        },
        withIdentity,
      ),
    )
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
    const sentence = 'This appears to be an ARES lesson plan.'
    if (!ctx.folder && !isSiteAdmin(ctx.req.user)) {
      for (const { file } of files)
        addRow(ctx, file, {
          status: 'refused',
          denied: true,
          sentence,
          detail: 'Only a site administrator can upload lesson plans.',
        })
      return
    }

    const items = files.map(({ file }) => ({
      name: file.id,
      label: file.file,
      release: file.release,
      setId: file.set,
      extract: () => file.json!,
    }))
    const { base, prepared, official, refused } = await checkPlanUpload(
      ctx.req,
      items,
      ctx.choices.taxonomy,
    )
    ctx.missing = base.missing
    const errors = new Map(base.rejected.map(({ file, error }) => [file, error]))
    for (const failure of refused) {
      if (failure.setId) ctx.refusedSets.set(failure.setId, failure.message)
    }
    ctx.signatures.push(official)
    for (const { file } of files) {
      const error = errors.get(file.id) ?? ctx.refusedSets.get(file.set)
      if (error) addRow(ctx, file, { status: 'refused', sentence, detail: error })
    }
    for (const plan of prepared) {
      const file = files.find(({ file }) => file.id === plan.name)!.file
      const decision = official.find((item) => item.file === plan.name)
      const destination = planDestination(
        plan.data as Pick<LessonBundleVersion, 'meta' | 'lessons'>,
        {
          id: plan.existingPlanId ?? filePlanId(file.id),
          from: file.id,
          official: decision?.currentOfficial ?? null,
          subjectGrade: plan.subjectGrade,
          title: plan.data.title,
        },
        ctx.folder,
      )
      trackPlan(ctx, destination)
      ctx.signatures.push([destination.id, destination.subjectGrade])
      const description = `This appears to be the lesson plan for ${planLabel(destination)}.`
      if (decision?.adoption) {
        addRow(ctx, file, {
          status: 'new',
          sentence: description,
          detail: decision.reason,
          warnings: plan.warnings,
        })
        continue
      }
      if (decision && decision.decision !== 'new') {
        addRow(ctx, file, {
          status: 'unchanged',
          sentence: description,
          detail: decision.reason,
          warnings: plan.warnings,
          display:
            decision.decision === 'olderNotImported'
              ? { olderRelease: true }
              : { detail: decision.reason.replace(/^Unchanged — /, '') },
        })
        continue
      }
      const detail = !decision
        ? 'Adds version 1.0.0 as Official.'
        : decision.willMove
          ? `Changes Official from version ${decision.previousSemver} to ${decision.incomingSemver}. All saved versions stay in the history.`
          : `Adds version ${decision.incomingSemver}. ${
              decision.previousSemver ? `Version ${decision.previousSemver} stays Official. ` : ''
            }${decision.reason}`
      addRow(ctx, file, {
        status: decision?.willMove ? 'replace' : 'new',
        sentence: description,
        detail,
        warnings: [
          ...plan.warnings,
          ...(plan.release ? [`ARES release ${plan.release.id} dated ${plan.release.date}.`] : []),
          ...(decision?.olderContent
            ? [`This file matches the older version ${decision.olderContent}.`]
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

    ctx.write.push(async (tx, selected) => {
      const writing = prepared.filter((plan) => selected.has(plan.name))
      if (!writing.length) return
      const result = await writePrepared(
        tx.req.payload,
        writing,
        {
          confirmOfficial: previewToken(official.filter(({ file }) => selected.has(file))),
          deferPrewarm: ctx.folder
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
