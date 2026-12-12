import type { Payload } from 'payload'
import { isEditorFor, isSiteAdmin, toId } from '../../access'
import { releaseMajor } from '../../ingest/releaseAncestry'
import type { LessonBundleVersion, User } from '../../payload-types'
import { relId } from '../relId'
import { compareVersionOrder } from '../semver'

type Source = Pick<LessonBundleVersion, 'id' | 'lessonPlan' | 'subjectGrade' | 'semver'>
export type DraftCombineSuggestion = { id: number; semver: string; kind: 'release' | 'descendant' }

/**
 * Shared-history ingested releases take priority; other suggestions must descend from the source.
 *
 * ⚑ A SYSTEM READ FOR THE HISTORY, THE CALLER'S RULE FOR WHAT IS OFFERED (issue 770). The caller has
 * already opened `source` with the person's own access. The plan's versions are read without it so a
 * REPLACED version still links the draft to the new Official: after a replace, the old Official is
 * hidden from everyone but Site administrators, yet it is the shared ancestor of a teacher's draft
 * and the new 1.0.0. Only a version the person may read is ever suggested.
 */
export async function findDraftCombineSuggestion(
  payload: Payload,
  source: Source,
  user: User,
): Promise<DraftCombineSuggestion | null> {
  const planId = relId(source.lessonPlan)
  if (planId === null || !source.semver || !isEditorFor(user, toId(source.subjectGrade)))
    return null
  const { docs } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: planId } },
    select: {
      round: true,
      semver: true,
      lineage: true,
      author: true,
      mergedFrom: true,
      replacedAt: true,
    },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const current = docs.find((version) => version.id === source.id)
  if (!current) return null
  const present = new Set(docs.map((version) => version.id))
  const ancestors = new Set([source.id, ...(current.lineage ?? [])].filter((id) => present.has(id)))
  const readable = (version: { replacedAt?: string | null }) =>
    !version.replacedAt || isSiteAdmin(user)
  const from = { round: current.round, semver: source.semver }
  let best: (DraftCombineSuggestion & { round?: number | null }) | null = null
  let bestIsRelease = false
  for (const version of docs) {
    if (
      version.id === source.id ||
      !version.semver ||
      !readable(version) ||
      compareVersionOrder(version, from) <= 0 ||
      ![version.id, ...(version.lineage ?? [])].some((id) => ancestors.has(id))
    )
      continue
    const isRelease =
      releaseMajor({
        semver: version.semver,
        author: relId(version.author),
        second: relId(version.mergedFrom),
      }) !== null
    if (!isRelease && !version.lineage?.includes(source.id)) continue
    if (
      !best ||
      (isRelease && !bestIsRelease) ||
      (isRelease === bestIsRelease && compareVersionOrder(version, best) > 0)
    ) {
      best = {
        id: version.id,
        semver: version.semver,
        round: version.round,
        kind: isRelease ? 'release' : 'descendant',
      }
      bestIsRelease = isRelease
    }
  }
  return best && { id: best.id, semver: best.semver, kind: best.kind }
}
