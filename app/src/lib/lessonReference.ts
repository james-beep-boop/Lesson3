/**
 * The saved-version label and display shape shared by Messages and Discussions. Client-safe.
 *
 * A reference names one of two things (issue 654): a lesson plan version, or a presentation (deck)
 * version. Both kinds share this shape, the stored label, and the one resolver
 * (`resolveLessonReferences.ts`); only the label's wording and where the link lands differ.
 */
import { lessonDisplayName } from './substrand'

export interface ReferenceView {
  label: string
  /** Null when the referenced version is gone or not readable; never fall back to Official. */
  lessonHref: string | null
  /** Only present when both the version and its recorded source are readable. */
  compareHref: string | null
  /** True for a presentation version; absent for a lesson plan version. */
  presentation?: boolean
}

export const versionReferenceLabel = (version: {
  meta?: { substrand_name?: string | null } | null
  title?: string | null
  semver?: string | null
}): string =>
  `${lessonDisplayName(version.meta?.substrand_name, version.title)} · v${version.semver ?? '?'}`

/** "Chemicals of Life · Lesson 1 presentation (1.0.2)": the plan's name, the lesson, the version. */
export const presentationReferenceLabel = ({
  planName,
  lessonNumber,
  semver,
}: {
  planName: string
  lessonNumber: number
  semver?: string | null
}): string => `${planName} · Lesson ${lessonNumber} presentation (${semver ?? '?'})`

/**
 * Where a presentation reference lands: the lesson plan page, scrolled to that lesson's row, with its
 * Presentation menu open on the referenced presentation version (`lessons/[id]/page.tsx`).
 * `planVersionId`, when known (an emailed presentation), is the lesson plan version its file was
 * made with: the page still shows the Official version, but that menu's downloads are made with it,
 * so the reader gets the file that was sent.
 */
export const presentationHref = (
  planId: number,
  lessonNumber: number,
  deckVersionId: number,
  planVersionId?: number,
): string =>
  `/lessons/${planId}?presentation=${deckVersionId}` +
  `${planVersionId == null ? '' : `&planVersion=${planVersionId}`}#lesson-${lessonNumber}`
