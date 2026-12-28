import type { Payload } from 'payload'

import { artRowMatches, pickNewestArt, type DeckArtKey } from '../../decks/artMatch'
import {
  deckArtifactKeys,
  deckBuildInputs,
  deckInputFields,
  deckPictureKeys,
} from '../../decks/renderVersion'
import { hasArtifact } from '../../generator/artifactCache'
import { isExportReady, versionScope } from '../../generator/exportArtifacts'
import {
  deckOnPlanVersion,
  lessonAttachmentSelect,
  noAssessment,
} from '../../lib/derivedLessonEffects'
import { distinctIds, relId } from '../../lib/relId'
import type { Deck } from '../../payload-types'

const read = { pagination: false, depth: 0, overrideAccess: true, showHiddenFields: true } as const
// Keep only a batch of full presentation specs in memory, and bound concurrent cache reads.
const BATCH_SIZE = 32
const deckAttachment = {
  lessonPlan: true,
  lessonNumber: true,
  lessonKey: true,
  substrandId: true,
} as const

async function readPictures(payload: Payload, keys: DeckArtKey[]) {
  if (!keys.length) return []
  const { docs } = await payload.find({
    collection: 'supporting-files',
    where: {
      kind: { equals: 'deck-art' },
      lessonPlan: { in: [...new Set(keys.map(({ lessonPlan }) => lessonPlan))] },
      title: { in: [...new Set(keys.map(({ artId }) => artId))] },
    },
    select: { lessonPlan: true, lessonKey: true, lessonNumber: true, title: true },
    ...read,
  })
  return docs
}

async function readPlanInputs(payload: Payload, planIds: number[] = [], includeDecks = true) {
  const { docs: plans } = includeDecks
    ? await payload.find({
        collection: 'lesson-plans',
        where: { officialVersion: { exists: true } },
        select: { officialVersion: true },
        ...read,
      })
    : { docs: [] }
  const officialByPlan = new Map(
    plans.map(({ id, officialVersion }) => [id, relId(officialVersion)]),
  )
  const officialIds = distinctIds([...officialByPlan.values()])
  const { docs: planVersions } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { id: { in: [...new Set([...planIds, ...officialIds])] } },
    select: {
      meta: { unitId: true, documents: true, substrand_id: true },
      ...lessonAttachmentSelect,
      ...noAssessment,
    },
    ...read,
  })
  const planByVersion = new Map(planVersions.map((version) => [version.id, version]))
  const attached = (deck: Pick<Deck, keyof typeof deckAttachment>) => {
    const planId = relId(deck.lessonPlan)
    if (planId == null) return null
    const planVersion = planByVersion.get(officialByPlan.get(planId) ?? 0)
    const shown = planVersion && deckOnPlanVersion(deck, planVersion)
    return planVersion && shown ? { planId, planVersion, lessonNumber: shown.lessonNumber } : null
  }
  return { officialIds, planByVersion, attached }
}

/** Official materials staff can open from Lessons, including ones already on a seeded server. */
export async function readPreparationTargets(payload: Payload) {
  const [{ officialIds, attached }, { docs: decks }] = await Promise.all([
    readPlanInputs(payload),
    payload.find({
      collection: 'decks',
      where: { officialVersion: { exists: true } },
      select: { officialVersion: true, ...deckAttachment },
      ...read,
    }),
  ])
  return {
    plans: officialIds,
    decks: distinctIds(
      decks.filter((deck) => attached(deck)).map((deck) => relId(deck.officialVersion)),
    ),
  }
}

/** Check the files teachers would open, without rendering anything. */
export async function checkPreparedItems(payload: Payload, planIds: number[], deckIds: number[]) {
  let total = planIds.length + deckIds.length
  if (!total) return { total, notPreparedCount: 0 }
  const { planByVersion, attached } = await readPlanInputs(payload, planIds, deckIds.length > 0)

  let prepared = 0
  for (let i = 0; i < planIds.length; i += BATCH_SIZE) {
    const results = await Promise.all(
      planIds.slice(i, i + BATCH_SIZE).map(async (id) => {
        const version = planByVersion.get(id)
        if (!version) return false
        const scope = versionScope(id, version.meta)
        const formats = await Promise.all([
          isExportReady({ scope, kind: 'docx' }),
          isExportReady({ scope, kind: 'pdf' }),
        ])
        return formats.every(Boolean)
      }),
    )
    prepared += results.filter(Boolean).length
  }

  for (let i = 0; i < deckIds.length; i += BATCH_SIZE) {
    const { docs: versions } = await payload.find({
      collection: 'deck-versions',
      where: { id: { in: deckIds.slice(i, i + BATCH_SIZE) } },
      select: { deck: true, ...deckInputFields },
      ...read,
    })
    if (!versions.length) continue
    const { docs: decks } = await payload.find({
      collection: 'decks',
      where: { id: { in: distinctIds(versions.map(({ deck }) => relId(deck))) } },
      select: deckAttachment,
      ...read,
    })
    const deckById = new Map(decks.map((deck) => [deck.id, deck]))
    const items = versions.flatMap((version) => {
      const deck = deckById.get(relId(version.deck) ?? 0)
      if (!deck) return []
      const attachment = attached(deck)
      if (!attachment) {
        // A saved target can predate this filter or lose its lesson while preparation is running.
        total--
        return []
      }
      const { planId, planVersion, lessonNumber } = attachment
      try {
        const { spec } = deckBuildInputs({ payload }, version)
        return [
          {
            versionId: version.id,
            planVersionId: planVersion.id,
            lessonNumber,
            documents: spec.documents,
            pictureKeys: deckPictureKeys(planId, lessonNumber, spec, planVersion),
          },
        ]
      } catch (err) {
        payload.logger.warn(
          { err, versionId: version.id },
          'Could not read presentation cache keys after school setup',
        )
        return []
      }
    })
    const pictures = await readPictures(
      payload,
      items.flatMap(({ pictureKeys }) => pictureKeys),
    )
    const results = await Promise.all(
      items.map(async ({ pictureKeys, ...inputs }) => {
        const { pptxKey, pdfKey } = deckArtifactKeys({
          ...inputs,
          pictures: pictureKeys.map((key) => ({
            file:
              pickNewestArt(
                pictures.filter(
                  (picture) =>
                    relId(picture.lessonPlan) === key.lessonPlan &&
                    picture.title === key.artId &&
                    artRowMatches(picture, key),
                ),
              ) ?? null,
          })),
        })
        const formats = await Promise.all([hasArtifact(pptxKey), hasArtifact(pdfKey)])
        return formats.every(Boolean)
      }),
    )
    prepared += results.filter(Boolean).length
  }
  return { total, notPreparedCount: total - prepared }
}
