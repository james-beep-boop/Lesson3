import type { SupportingFile } from '@/payload-types'
import { attachedLessonNumber, type DocumentSnapshot } from './derivedLessonEffects'

export const SUPPORTING_FILE_KINDS = [
  { value: 'quick-check', label: 'Quick Check' },
  { value: 'answer-key', label: 'Answer Key' },
  { value: 'student-materials', label: 'Student Materials' },
  { value: 'materials-teacher-key', label: 'Materials Teacher Key' },
  { value: 'assessment-materials', label: 'Assessment Materials' },
  { value: 'deck-art', label: 'Presentation picture' },
  { value: 'other', label: 'Other' },
] as const

export type SupportingFileLink = Pick<SupportingFile, 'id' | 'title' | 'kind' | 'lessonNumber'> & {
  filename: string
}

export function supportingDownloadName(title: string, filename: string) {
  const extension = filename.match(/\.[^.]+$/)?.[0] ?? ''
  return title.toLowerCase().endsWith(extension) ? title : title + extension
}

export const supportingFileLinkSelect = {
  title: true,
  kind: true,
  lessonNumber: true,
  lessonKey: true,
  filename: true,
} as const

/** Keep each stored file with its lesson as plans are revised. */
export function supportingFileLinks(
  files: Pick<SupportingFile, 'id' | keyof typeof supportingFileLinkSelect>[] = [],
  lessonCount: number,
  layout?: DocumentSnapshot | null,
): SupportingFileLink[] {
  return files.flatMap(({ id, title, kind, filename, lessonKey, lessonNumber }) => {
    if (!filename) return []
    if (!lessonKey)
      return lessonNumber == null || lessonNumber <= lessonCount
        ? [{ id, title, kind, filename, lessonNumber }]
        : []
    const attached = layout && attachedLessonNumber({ lessonKey, lessonNumber }, layout)
    return attached == null ? [] : [{ id, title, kind, filename, lessonNumber: attached }]
  })
}
