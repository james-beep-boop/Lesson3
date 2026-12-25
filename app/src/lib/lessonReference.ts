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

/** The label a presentation reference keeps when its version is gone and no label was stored. */
export const UNNAMED_PRESENTATION_LABEL = 'A presentation'

/** What a lesson plan reference is called when no label was stored. */
export const UNNAMED_VERSION_LABEL = 'A lesson version'

/**
 * Whether a stored reference label is a presentation's: the shape `presentationReferenceLabel` writes,
 * or the unnamed one. Deleting a presentation version clears the reference itself (`SET NULL`), so
 * its server-written label is then all that says what it was. A lesson label always ends
 * "· v<version>" (`versionReferenceLabel`), so the two cannot be mistaken for each other.
 */
export const isPresentationLabel = (label: string | null | undefined): boolean =>
  label === UNNAMED_PRESENTATION_LABEL || /· Lesson \d+ presentation \([^()]*\)$/.test(label ?? '')

/**
 * The parts of a stored label, for a place that shows them apart: the plan's name, the lesson number a
 * presentation's label carries, and the version. Null for a part the label does not have. A name can
 * hold a line break, which `[^]` matches and `.` does not.
 */
export function splitReferenceLabel(label: string): {
  name: string
  lesson: number | null
  version: string | null
} {
  const known = (version: string) => (version === '?' ? null : version)
  const presentation = /^([^]+) · Lesson (\d+) presentation \(([^()]*)\)$/.exec(label)
  if (presentation) {
    const [, name, lesson, version] = presentation
    return { name, lesson: Number(lesson), version: known(version) }
  }
  const plan = /^([^]+) · v(\S+)$/.exec(label)
  if (plan) return { name: plan[1], lesson: null, version: known(plan[2]) }
  return { name: label, lesson: null, version: null }
}

/**
 * Where a presentation reference lands: the lesson plan page, scrolled to that lesson's row, with its
 * Presentation menu open on the referenced presentation version (`lessons/[id]/page.tsx`), or
 * the real slide preview when the reference names a slide (numbered from 1).
 * `planVersionId`, when known (an emailed presentation), is the lesson plan version its file was
 * made with: the page still shows the Official version, but that menu's downloads are made with it,
 * so the reader gets the file that was sent.
 */
export const presentationHref = (
  planId: number,
  lessonNumber: number,
  deckVersionId: number,
  planVersionId?: number,
  slide?: number | null,
): string =>
  `/lessons/${planId}?presentation=${deckVersionId}` +
  `${planVersionId == null ? '' : `&planVersion=${planVersionId}`}` +
  `${slide == null ? '' : `&slide=${slide}`}#lesson-${lessonNumber}`
