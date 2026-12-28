import type { Payload } from 'payload'

import type { DeckArtKey } from '../../decks/art'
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

const read = { pagination: false, depth: 0, overrideAccess: true, showHiddenFields: true } as const
// Keep only a batch of full presentation specs in memory, and bound concurrent cache reads.
const BATCH_SIZE = 32

async function readPictures(payload: Payload, keys: DeckArtKey[]) {
  if (!keys.length) return []
  const { docs } = await payload.find({
    collection: 'supporting-files',
    where: {
      kind: { equals: 'deck-art' },
      lessonPlan: { in: [...new Set(keys.map(({ lessonPlan }) => lessonPlan))] },
      title: { in: [...new Set(keys.map(({ artId }) => artId))] },
      lessonNumber: { exists: true },
    },
    select: { lessonPlan: true, lessonKey: true, lessonNumber: true, title: true },
    sort: '-id',
    ...read,
  })
  return docs
}

/** Check the files teachers would open, without rendering anything. */
export async function countNotPreparedItems(
  payload: Payload,
  planIds: number[],
  deckIds: number[],
) {
  if (!planIds.length && !deckIds.length) return 0
  const { docs: plans } = deckIds.length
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
  const { docs: planVersions } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { id: { in: [...new Set([...planIds, ...distinctIds([...officialByPlan.values()])])] } },
    select: {
      meta: { unitId: true, documents: true, substrand_id: true },
      ...lessonAttachmentSelect,
      ...noAssessment,
    },
    ...read,
  })
  const planByVersion = new Map(planVersions.map((version) => [version.id, version]))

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
      select: { lessonPlan: true, lessonNumber: true, lessonKey: true, substrandId: true },
      ...read,
    })
    const deckById = new Map(decks.map((deck) => [deck.id, deck]))
    const items = versions.flatMap((version) => {
      const deck = deckById.get(relId(version.deck) ?? 0)
      const planId = relId(deck?.lessonPlan)
      const planVersion = planByVersion.get(officialByPlan.get(planId ?? 0) ?? 0)
      const shown = deck && planVersion && deckOnPlanVersion(deck, planVersion)
      if (planId == null || !planVersion || !shown) return []
      try {
        const { spec } = deckBuildInputs({ payload }, version)
        return [
          {
            versionId: version.id,
            planVersionId: planVersion.id,
            lessonNumber: shown.lessonNumber,
            documents: spec.documents,
            pictureKeys: deckPictureKeys(planId, shown.lessonNumber, spec, planVersion),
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
          // Same match and newest-first order as findDeckArt. A keyed picture follows its
          // lesson when renumbered. A picture with no key uses the lesson number.
          pictures: pictureKeys.map((key) => ({
            file:
              pictures.find(
                (picture) =>
                  relId(picture.lessonPlan) === key.lessonPlan &&
                  picture.title === key.artId &&
                  (picture.lessonKey == null
                    ? picture.lessonNumber === key.lessonNumber
                    : key.lessonKeys?.includes(picture.lessonKey)),
              ) ?? null,
          })),
        })
        const formats = await Promise.all([hasArtifact(pptxKey), hasArtifact(pdfKey)])
        return formats.every(Boolean)
      }),
    )
    prepared += results.filter(Boolean).length
  }
  return planIds.length + deckIds.length - prepared
}
