import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'

import { isSiteAdmin } from '../access'
import { attachmentAtUpload } from '../hooks/derivedDocumentAttachment'
import type { PlanUpdate } from '../ingest/releaseDecision'
import { PREWARM_AFTER_COMMIT } from '../jobs/prewarmDeckArtifacts'
import {
  attachmentNeedsRepair,
  attachmentSubstrandMatches,
  lessonKeysAt,
  type DocumentSnapshot,
} from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { replaceSeries } from '../lib/replaceSeries'
import { compareVersionOrder, nextSemverFrom } from '../lib/semver'
import { lockRows, txDb } from '../lib/txDb'
import { deckSeries, isImportedDeckVersion } from '../lib/versionSeries'
import type { Deck, DeckVersion } from '../payload-types'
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
 *
 * A new presentation starts at Official 1.0.0. A changed one is KEPT (issue 772, operator decision
 * 2026-12-12): its id, uid and lesson attachment stay, and nobody's version or draft is touched.
 * `update` says how the incoming presentation comes in: Replace starts again at 1.0.0 through the
 * shared `replaceSeries`, Add makes it the next whole version. Either way it becomes Official only
 * over an imported Official; over a person's Official it waits as the next whole version, as a
 * lesson plan does. Returns the version written and whether it is Official: the caller prewarms
 * an Official one after its commit.
 */
export async function writeImportDeck(
  req: PayloadRequest,
  target: DeckTarget,
  spec: DeckImportSpec,
  existing?: { deck: Deck; update: PlanUpdate },
  trustedFolder?: boolean,
): Promise<{ deckId: number; versionId: number; semver: string; official: boolean }> {
  if (!existing) return createImportDeck(req, target, spec)
  if (!trustedFolder && !isSiteAdmin(req.user)) throw new APIError(replacePresentationRefusal, 403)
  if (relId(existing.deck.lessonPlan) !== target.lessonPlan)
    throw new APIError('A presentation stays with the lesson it was uploaded for.', 409)
  await lockRows(req, 'decks', [existing.deck.id])
  const deck = await req.payload.findByID({
    collection: 'decks',
    id: existing.deck.id,
    depth: 0,
    overrideAccess: true,
    req,
  })
  await keepAttachment(req, deck, target)
  const history = await deckImportHistory(req, deck)
  const data = {
    spec: storeDeckSpec(spec.raw),
    ...(spec.aids ? storeDeckAids(spec.aids) : {}),
  }
  const context = { [DECK_IMPORT_CONTENT]: { raw: spec.raw, aids: spec.aids } }
  const importFingerprint = deckImportFingerprint(spec)
  if (history.officialImported && existing.update === 'replace') {
    const { versionId } = await replaceSeries(req, deckSeries, deck.id, {
      data,
      context,
      parentData: { title: spec.title, importFingerprint },
      // The caller prewarms the new version after its commit, not the Decks hook before it.
      parentContext: { [PREWARM_AFTER_COMMIT]: true },
    })
    return { deckId: deck.id, versionId, semver: '1.0.0', official: true }
  }
  const semver = history.nextMajor
  const version = await req.payload
    .create({
      collection: 'deck-versions',
      data: {
        ...data,
        deck: deck.id,
        subjectGrade: relId(deck.subjectGrade),
        semver,
        sourceVersion: history.latestImport?.id ?? null,
      } as never,
      context,
      overrideAccess: true,
      req,
    })
    .finally(() => {
      delete req.context[DECK_IMPORT_CONTENT]
    })
  const official = history.officialImported
  // The fingerprint follows the newest import even when it waits, so the same file is "already here".
  await req.payload
    .update({
      collection: 'decks',
      id: deck.id,
      data: official
        ? { title: spec.title, importFingerprint, officialVersion: version.id }
        : { importFingerprint },
      context: { [PREWARM_AFTER_COMMIT]: true },
      overrideAccess: true,
      req,
    })
    .finally(() => {
      delete req.context[PREWARM_AFTER_COMMIT]
    })
  return { deckId: deck.id, versionId: version.id, semver, official }
}

async function createImportDeck(req: PayloadRequest, target: DeckTarget, spec: DeckImportSpec) {
  const deck = await req.payload.create({
    collection: 'decks',
    data: { ...target, title: spec.title, importFingerprint: deckImportFingerprint(spec) },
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
  return { deckId: deck.id, versionId: version.id, semver: '1.0.0', official: true }
}

/**
 * The kept presentation's lesson attachment, set as a new presentation for this lesson would have
 * had it before issue 772 (when a replacement deleted the presentation and created a new one). A
 * tracked one keeps its lesson and gains the lesson's permanent ARES key when there is one. An
 * untracked one moves to the lesson's number in this upload, keyed when the Official plan keys it.
 * The fields are fixed for every API write, so this is SQL, as `updateDerivedAttachments` is.
 */
async function keepAttachment(req: PayloadRequest, deck: Deck, target: DeckTarget) {
  let next: { substrandId: string; lessonNumber: number; lessonKey: string | null }
  if (deck.lessonKey && deck.lessonNumber != null) {
    const attachment = deck.lessonKey.startsWith('ares:')
      ? null
      : await attachmentAtUpload(req, target.lessonPlan, target.lessonNumber)
    next = {
      substrandId: deck.substrandId,
      lessonNumber: deck.lessonNumber,
      lessonKey: attachment?.key?.startsWith('ares:') ? attachment.key : deck.lessonKey,
    }
  } else {
    const attachment = await attachmentAtUpload(req, target.lessonPlan, target.lessonNumber)
    next = {
      substrandId: target.substrandId,
      lessonNumber: target.lessonNumber,
      lessonKey:
        attachment?.key && attachment.version.meta?.substrand_id?.trim() === target.substrandId
          ? attachment.key
          : null,
    }
  }
  if (
    next.substrandId === deck.substrandId &&
    next.lessonNumber === deck.lessonNumber &&
    next.lessonKey === (deck.lessonKey ?? null)
  )
    return
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`UPDATE decks
    SET substrand_id = ${next.substrandId}, lesson_number = ${next.lessonNumber},
        lesson_key = ${next.lessonKey}, updated_at = now()
    WHERE id = ${deck.id}`)
}

type HistoryVersion = Pick<
  DeckVersion,
  'id' | 'semver' | 'round' | 'author' | 'sourceVersion' | 'releaseFingerprint' | 'replacedAt'
>

/**
 * What an upload of a changed presentation does to an existing one (issue 772). The upload's check
 * reads it for the review, and the writer reads it again under the presentation's row lock.
 */
export async function deckImportHistory(
  req: PayloadRequest,
  deck: Pick<Deck, 'id' | 'officialVersion' | 'round'>,
) {
  const { docs } = await req.payload.find({
    collection: 'deck-versions',
    where: { deck: { equals: deck.id } },
    select: {
      semver: true,
      round: true,
      author: true,
      sourceVersion: true,
      releaseFingerprint: true,
      replacedAt: true,
    },
    sort: 'id',
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
  })
  const versions = docs as HistoryVersion[]
  const official = versions.find(({ id }) => id === relId(deck.officialVersion))
  const round = deck.round ?? 1
  const imports = versions
    .filter((version) => !version.replacedAt && isImportedDeckVersion(version))
    .sort(compareVersionOrder)
  return {
    versions,
    official,
    /** Only an imported Official is taken over; a person's Official stays, as for lesson plans. */
    officialImported: Boolean(official && isImportedDeckVersion(official)),
    /** The next whole version in the presentation's current round. */
    nextMajor: nextSemverFrom(
      versions.filter((version) => (version.round ?? 1) === round).map(({ semver }) => semver),
      'major',
    ),
    /** The newest import in sight: a new version's source, so Combine finds the shared ancestor. */
    latestImport: imports.at(-1),
    /** Versions people saved, including those whose author's account is gone. */
    people: versions.filter((version) => !isImportedDeckVersion(version)).length,
  }
}
