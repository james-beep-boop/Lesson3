import type { Payload } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { SupportingFile, User } from '../payload-types'
import {
  attachedLessonNumber,
  attachmentNeedsRepair,
  lessonAttachmentSelect,
} from './derivedLessonEffects'
import { distinctIds, relId } from './relId'
import { lessonDisplayName } from './substrand'

export type CleanupDocument = {
  id: number
  title: string
  filename: string | null
  kind: SupportingFile['kind']
  planId: number
  substrand: string
  gradeId: number
  grade: string
  lesson: number | null
  unlinked: boolean
  uploaded: string
  size: number | null
}

type StoredDocument = CleanupDocument & { contentHash: string | null }

export type DuplicateDocuments = {
  key: string
  reason: 'attachment' | 'content'
  files: CleanupDocument[]
}

export const newestFirst = (a: CleanupDocument, b: CleanupDocument) =>
  b.uploaded.localeCompare(a.uploaded) || b.id - a.id

// The ordinary collection read serves the school library. Cleanup needs the narrower delete scope
// and must also include files whose lesson was removed. Project only the metadata the lists use.
export async function readCleanupDocuments(
  payload: Payload,
  user: User,
): Promise<StoredDocument[]> {
  const siteAdmin = isSiteAdmin(user)
  const grades = subjectGradeIdsByRole(user, ['subjectAdmin'])
  if (!siteAdmin && !grades.length) return []
  const read = { depth: 0, pagination: false, overrideAccess: true } as const
  const { docs: files } = await payload.find({
    ...read,
    collection: 'supporting-files',
    where: {
      kind: { not_equals: 'deck-art' },
      ...(siteAdmin ? {} : { 'lessonPlan.subjectGrade': { in: grades } }),
    },
    select: {
      title: true,
      filename: true,
      kind: true,
      lessonPlan: true,
      lessonKey: true,
      lessonNumber: true,
      createdAt: true,
      filesize: true,
      contentHash: true,
    },
  })
  if (!files.length) return []
  const { docs: plans } = await payload.find({
    ...read,
    collection: 'lesson-plans',
    where: {
      id: { in: distinctIds(files.map((file) => relId(file.lessonPlan))) },
      ...(siteAdmin ? {} : { subjectGrade: { in: grades } }),
    },
    select: { title: true, subjectGrade: true, officialVersion: true },
  })
  if (!plans.length) return []
  const officialIds = distinctIds(plans.map((plan) => relId(plan.officialVersion)))
  const [{ docs: versions }, { docs: subjectGrades }] = await Promise.all([
    officialIds.length
      ? payload.find({
          ...read,
          collection: 'lesson-bundle-versions',
          where: { id: { in: officialIds } },
          select: { ...lessonAttachmentSelect, meta: { substrand_name: true } },
        })
      : { docs: [] },
    payload.find({
      ...read,
      collection: 'subject-grades',
      where: { id: { in: distinctIds(plans.map((plan) => relId(plan.subjectGrade))) } },
      select: { displayName: true },
    }),
  ])
  const plansById = new Map(plans.map((plan) => [plan.id, plan]))
  const versionsById = new Map(versions.map((version) => [version.id, version]))
  const gradesById = new Map(subjectGrades.map((grade) => [grade.id, grade.displayName]))
  return files.flatMap((file) => {
    const plan = plansById.get(relId(file.lessonPlan) ?? -1)
    const gradeId = relId(plan?.subjectGrade)
    if (!plan || gradeId == null) return []
    const version = versionsById.get(relId(plan.officialVersion) ?? -1)
    const unlinked = attachmentNeedsRepair(file, version)
    const lesson =
      version && file.lessonKey ? attachedLessonNumber(file, version) : (file.lessonNumber ?? null)
    return [
      {
        id: file.id,
        title: file.title,
        filename: file.filename ?? null,
        kind: file.kind,
        planId: plan.id,
        substrand: lessonDisplayName(version?.meta?.substrand_name, plan.title),
        gradeId,
        grade: gradesById.get(gradeId) || `Subject grade ${gradeId}`,
        lesson,
        unlinked,
        uploaded: file.createdAt,
        size: file.filesize ?? null,
        contentHash: file.contentHash ?? null,
      },
    ]
  })
}

export function findDocumentRows(files: StoredDocument[]): CleanupDocument[] {
  return files.map(({ contentHash: _hash, ...file }) => file)
}

export function groupDuplicateDocuments(files: StoredDocument[]): DuplicateDocuments[] {
  const byAttachment = new Map<string, StoredDocument[]>()
  const byContent = new Map<string, StoredDocument[]>()
  const add = (groups: Map<string, StoredDocument[]>, key: string, file: StoredDocument) => {
    const group = groups.get(key)
    if (group) group.push(file)
    else groups.set(key, [file])
  }
  for (const file of files) {
    if (!file.unlinked)
      add(byAttachment, JSON.stringify([file.planId, file.lesson, file.kind]), file)
    if (file.contentHash) add(byContent, file.contentHash, file)
  }
  const groups = (map: Map<string, StoredDocument[]>, reason: DuplicateDocuments['reason']) =>
    [...map.values()]
      .filter((group) => group.length > 1)
      .map((group) => {
        const sorted = group.sort(newestFirst)
        return {
          key: `${reason}:${sorted[0].id}`,
          reason,
          files: findDocumentRows(sorted),
        }
      })
      .sort((a, b) => newestFirst(a.files[0], b.files[0]))
  return [...groups(byAttachment, 'attachment'), ...groups(byContent, 'content')]
}
