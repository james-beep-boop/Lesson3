import { APIError, type PayloadRequest } from 'payload'

import { isSiteAdmin } from '../access'
import { attachmentAtUpload } from '../hooks/derivedDocumentAttachment'
import { PREWARM_AFTER_COMMIT } from '../jobs/prewarmDeckArtifacts'
import {
  attachmentNeedsRepair,
  attachmentSubstrandMatches,
  lessonKeysAt,
  type DocumentSnapshot,
} from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { deckReleaseFingerprint } from '../lib/identity/deckReleaseFingerprint'
import type { Deck } from '../payload-types'
import { deckImportFingerprint, type DeckImportSpec } from './importFiles'
import { storeDeckAids, storeDeckSpec } from './storage'
import { DECK_IMPORT_CONTENT } from './versionIdentity'

export type DeckTarget = {
  lessonPlan: number
  subjectGrade: number
  substrandId: string
  lessonNumber: number
}

export const replacePresentationRefusal =
  'Only a Site administrator can replace an existing presentation.'

/** A saved deck fingerprint is current only while that imported version survives in Official's history. */
export async function importDeckIsCurrent(
  req: PayloadRequest,
  deck: Pick<Deck, 'id' | 'officialVersion'>,
  spec: DeckImportSpec,
) {
  const fingerprint = deckReleaseFingerprint(spec.raw, spec.aids)
  const { docs: imported } = await req.payload.find({
    collection: 'deck-versions',
    where: {
      and: [{ deck: { equals: deck.id } }, { releaseFingerprint: { equals: fingerprint } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  const officialId = relId(deck.officialVersion)
  if (!imported.length || officialId == null) return false
  const official = await req.payload.findByID({
    collection: 'deck-versions',
    id: officialId,
    select: { releaseFingerprint: true, lineageKeys: true },
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  })
  return (
    !!official &&
    (official.releaseFingerprint === fingerprint || official.lineageKeys?.includes(fingerprint))
  )
}

export async function findImportDeck(
  req: PayloadRequest,
  { lessonPlan, subjectGrade, substrandId, lessonNumber }: DeckTarget,
  official: DocumentSnapshot | null,
) {
  const keys = official ? lessonKeysAtNumber(official, lessonNumber) : []
  const { docs } = await req.payload.find({
    collection: 'decks',
    where: {
      or: [
        {
          subjectGrade: { equals: subjectGrade },
          substrandId: { equals: substrandId },
          lessonNumber: { equals: lessonNumber },
        },
        ...(keys.length
          ? [
              {
                lessonPlan: { equals: lessonPlan },
                lessonKey: { in: keys },
                lessonNumber: { exists: true },
              },
            ]
          : []),
      ],
    },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  const numbered = docs.find(
    (deck) => deck.substrandId === substrandId && deck.lessonNumber === lessonNumber,
  )
  const linked = docs.find(
    (deck) =>
      relId(deck.lessonPlan) === lessonPlan &&
      deck.lessonKey &&
      keys.includes(deck.lessonKey) &&
      attachmentSubstrandMatches(deck, official),
  )
  if (linked) return linked
  if (numbered?.lessonKey && relId(numbered.lessonPlan) === lessonPlan) {
    throw new APIError(
      attachmentNeedsRepair(numbered, official)
        ? 'A presentation without a matching lesson uses this number. Reattach or delete it in Manage before uploading.'
        : 'A presentation for a different lesson uses this number. Make the saved lesson order Official before uploading.',
      409,
    )
  }
  return numbered
}

function lessonKeysAtNumber(version: DocumentSnapshot, lessonNumber: number) {
  return lessonKeysAt(
    version,
    version.lessons?.findIndex(({ number }) => number === lessonNumber) ?? -1,
  )
}

/**
 * Trusted writer. The caller holds the destination locks and has approved any replacement.
 * trustedFolder is set only by the server folder importer, which gets approval at the terminal.
 * Returns the new deck and its Official version, which the caller prewarms after its commit.
 */
export async function writeImportDeck(
  req: PayloadRequest,
  target: DeckTarget,
  spec: DeckImportSpec,
  existing?: Deck,
  trustedFolder?: true,
) {
  const tracked = existing?.lessonKey && existing.lessonNumber != null ? existing : undefined
  const attachment =
    tracked && !tracked.lessonKey?.startsWith('ares:')
      ? await attachmentAtUpload(req, target.lessonPlan, target.lessonNumber)
      : null
  if (existing) {
    if (!trustedFolder && !isSiteAdmin(req.user))
      throw new APIError(replacePresentationRefusal, 403)
    await req.payload.delete({
      collection: 'decks',
      id: existing.id,
      overrideAccess: true,
      req,
    })
  }
  const deck = await req.payload.create({
    collection: 'decks',
    data: {
      ...target,
      ...(tracked
        ? {
            substrandId: tracked.substrandId,
            lessonKey: attachment?.key?.startsWith('ares:') ? attachment.key : tracked.lessonKey,
            lessonNumber: tracked.lessonNumber,
          }
        : {}),
      title: spec.title,
      importFingerprint: deckImportFingerprint(spec),
    },
    overrideAccess: true,
    req,
  })
  const version = await req.payload
    .create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: target.subjectGrade,
        semver: '1.0.0',
        spec: storeDeckSpec(spec.raw),
        ...(spec.aids ? storeDeckAids(spec.aids) : {}),
      } as never,
      context: { [DECK_IMPORT_CONTENT]: { raw: spec.raw, aids: spec.aids } },
      overrideAccess: true,
      req,
    })
    .finally(() => {
      // Payload merges context into the shared request. Later creates must not inherit it.
      delete req.context[DECK_IMPORT_CONTENT]
    })
  // The caller prewarms the new version after its commit, not the Decks hook before it.
  await req.payload
    .update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
      context: { [PREWARM_AFTER_COMMIT]: true },
      overrideAccess: true,
      req,
    })
    .finally(() => {
      delete req.context[PREWARM_AFTER_COMMIT]
    })
  return { deckId: deck.id, versionId: version.id }
}
