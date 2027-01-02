/**
 * What a message or a discussion post may reference, read on the server (issue 654): a lesson plan
 * version, or a presentation (deck) version. One lookup for both kinds, used by the Messages hook, the
 * discussion hooks and the two compose pages' prefill, so the read rule and the label are written once.
 *
 * ⚑ READ AS THE CALLER. With a `user`, every row is read with that user's access, and only Payload's
 * 404/403 become `null` ("you cannot see it"); any other failure propagates (`nullOnNotVisible`, the
 * rule `validateContextLink` learned the hard way). Without one, it is a trusted Local-API path
 * (fixtures, scripts) and reads with system access, as the hooks always did.
 */
import { APIError, type Payload, type PayloadRequest } from 'payload'

import { storedSlideNames } from '../components/DeckEditor/slideNames'
import type { User } from '../payload-types'
import { deckOnPlanVersion, lessonAttachmentSelect } from './derivedLessonEffects'
import { presentationReferenceLabel, versionReferenceLabel } from './lessonReference'
import { findReadableVersion, nullOnNotVisible } from './readBundle'
import { relId } from './relId'
import { lessonDisplayName } from './substrand'
import { lessonKeyAt } from './usageCounts'

type ReferenceKind = 'version' | 'deckVersion'

interface ReferenceTarget {
  kind: ReferenceKind
  id: number
  /** The lesson plan the version belongs to. */
  planId: number | null
  /** The presentation the version belongs to; null for a lesson plan version. */
  deckId: number | null
  /** The server-derived label stored with the reference. */
  label: string
  /** The presentation's lesson number; null for a lesson plan version. */
  lessonNumber: number | null
  /** The lessons a post may be about, with their permanent keys: a presentation has only its own. */
  lessons: ReferenceLesson[]
  /** The presentation version's slides, named as its editor names them; empty for a lesson plan. */
  slides: string[]
}

interface ReferenceLesson {
  number: number
  title: string
  /** The key the usage counts use for this lesson (`lessonKeyAt`), the same across versions. */
  key: string | null
}

type RecordedLesson = { refLesson?: number | null; refLessonKey?: string | null }

/**
 * Whether two records of a presentation's lesson name the same lesson. An administrator can attach a
 * presentation to another lesson, which keeps its versions. The permanent key tells that from a lesson
 * that only got another number. Without a key, the number is all there is.
 */
export const samePresentationLesson = (a: RecordedLesson, b: RecordedLesson): boolean =>
  (a.refLessonKey ?? a.refLesson ?? null) === (b.refLessonKey ?? b.refLesson ?? null)

/**
 * The one reference a message or post may carry. Both kinds at once is refused: a topic or message
 * holds at most one reference (issue 654).
 */
export function chooseReference(
  version: unknown,
  deckVersion: unknown,
): { kind: ReferenceKind; value: unknown } | null {
  const given = (value: unknown) => value != null && value !== ''
  if (given(version) && given(deckVersion)) {
    throw new APIError('Reference a lesson version or a presentation, not both.', 400)
  }
  if (given(version)) return { kind: 'version', value: version }
  if (given(deckVersion)) return { kind: 'deckVersion', value: deckVersion }
  return null
}

/**
 * The referenced version, its plan and its label; null when it is missing or not readable, or when
 * `rawId` is not an id at all (`relId`: a positive integer within Postgres's `integer` range), which
 * is never sent to the database.
 */
export async function findReferenceTarget(
  payload: Payload,
  {
    kind,
    id: rawId,
    user,
    req,
  }: { kind: ReferenceKind; id: unknown; user: User | null; req?: PayloadRequest },
): Promise<ReferenceTarget | null> {
  const id = relId(rawId)
  if (id == null) return null
  const access = user ? { overrideAccess: false, user } : { overrideAccess: true }
  if (kind === 'version') {
    const select = {
      lessonPlan: true,
      title: true,
      semver: true,
      meta: { substrand_name: true },
      ...lessonAttachmentSelect,
    } as const
    const version = user
      ? await findReadableVersion(payload, { id, user, req, select })
      : await payload
          .findByID({
            collection: 'lesson-bundle-versions',
            id,
            depth: 0,
            req,
            select,
            ...access,
          })
          .catch(nullOnNotVisible)
    if (!version) return null
    return {
      kind,
      id: version.id,
      planId: relId(version.lessonPlan),
      deckId: null,
      label: versionReferenceLabel(version),
      lessonNumber: null,
      lessons: (version.lessons ?? []).flatMap(({ number, title }) =>
        number == null
          ? []
          : [{ number, title: title?.trim() ?? '', key: lessonKeyAt(version, number) }],
      ),
      slides: [],
    }
  }

  const read = { depth: 0, req, ...access } as const
  const version = await payload
    .findByID({
      collection: 'deck-versions',
      id,
      select: { deck: true, semver: true, spec: { slides: { title: true } } },
      ...read,
    })
    .catch(nullOnNotVisible)
  const deckId = relId(version?.deck)
  const deck =
    deckId == null
      ? null
      : await payload
          .findByID({
            collection: 'decks',
            id: deckId,
            select: { lessonPlan: true, lessonNumber: true, lessonKey: true, substrandId: true },
            ...read,
          })
          .catch(nullOnNotVisible)
  const planId = relId(deck?.lessonPlan)
  const plan =
    planId == null
      ? null
      : await payload
          .findByID({
            collection: 'lesson-plans',
            id: planId,
            select: { title: true, officialVersion: true },
            ...read,
          })
          .catch(nullOnNotVisible)
  if (!version || !deck || deck.lessonNumber == null || !plan) return null
  // The plan's name as the lesson reference shows it: the Official version's sub-strand name.
  const officialId = relId(plan.officialVersion)
  const official =
    officialId == null
      ? null
      : await payload
          .findByID({
            collection: 'lesson-bundle-versions',
            id: officialId,
            select: {
              meta: { substrand_name: true, substrand_id: true },
              ...lessonAttachmentSelect,
            },
            ...read,
          })
          .catch(nullOnNotVisible)
  // ⚑ Null when the Official version no longer has this presentation's lesson. The number then names
  // some other lesson there, so its key must not be looked up by number: the post would count toward
  // that lesson for good.
  const shown = official && deckOnPlanVersion(deck, official)
  const lessonNumber = shown?.lessonNumber ?? deck.lessonNumber
  return {
    kind,
    id: version.id,
    planId: plan.id,
    deckId,
    lessonNumber,
    lessons: [
      {
        number: lessonNumber,
        title: '',
        // The Official version's key, so a post here and one on the lesson plan name the same lesson.
        key: (shown && lessonKeyAt(official!, lessonNumber)) ?? deck.lessonKey ?? null,
      },
    ],
    slides: storedSlideNames(version.spec),
    label: presentationReferenceLabel({
      planName: lessonDisplayName(official?.meta?.substrand_name, plan.title),
      lessonNumber,
      semver: version.semver,
    }),
  }
}
