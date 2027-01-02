import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'

import { isSiteAdmin, staffUser } from '../access'
import { attachmentAtUpload } from '../hooks/derivedDocumentAttachment'
import { IngestError, staleUpload } from '../ingest/errors'
import type { PlanUpdate } from '../ingest/releaseDecision'
import { PREWARM_AFTER_COMMIT } from '../jobs/prewarmDeckArtifacts'
import {
  attachmentNeedsRepair,
  attachmentSubstrandMatches,
  lessonKeysAt,
  type DocumentSnapshot,
} from '../lib/derivedLessonEffects'
import { formatDay } from '../lib/formatDate'
import { deckReleaseFingerprint } from '../lib/identity/deckReleaseFingerprint'
import { relId } from '../lib/relId'
import { replaceSeries } from '../lib/replaceSeries'
import { compareVersionOrder, heldSemvers, nextSemverFrom } from '../lib/semver'
import { lockRows, txDb } from '../lib/txDb'
import { deckSeries, isImportedDeckVersion } from '../lib/versionSeries'
import type { Deck, DeckVersion } from '../payload-types'
import { deckImportFingerprint, type DeckImportSpec } from './importFiles'
import { comparableDeckContent, storeDeckAids, storeDeckSpec } from './storage'
import type { DeckDocuments } from './spec'
import { DECK_IMPORT_CONTENT, refuseTakenDocumentIds } from './versionIdentity'

type DeckTarget = {
  lessonPlan: number
  subjectGrade: number
  substrandId: string
  lessonNumber: number
}

export const replacePresentationRefusal =
  'Only a Site administrator can replace an existing presentation.'

export const replacedPresentationMessage = (date: string) =>
  `This is the presentation that was replaced on ${formatDay(date)}. Nothing was imported.`

/**
 * Why a changed picture is not stored while its presentation waits behind a person's Official
 * (issue 772): pictures belong to the lesson, so the new bytes would change what that Official shows
 * before the subject-grade administrator chooses the new version.
 */
export const heldPictureMessage = (artId: string, lesson: string) =>
  `Picture ${artId} is not changed yet. A teacher's version is the Official presentation for ${lesson} and uses the picture already here. Upload the presentation and this picture again after the subject-grade administrator makes the new version Official.`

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
  existing?: { deck: Deck; update: PlanUpdate; expectedSemver?: string },
  trustedFolder?: boolean,
): Promise<{ deckId: number; versionId: number; semver: string; official: boolean }> {
  await refuseTakenDocumentIds(req, spec, existing?.deck.id)
  if (!existing) return createImportDeck(req, target, spec)
  if (!trustedFolder && !isSiteAdmin(staffUser(req.user)))
    throw new APIError(replacePresentationRefusal, 403)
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
  const history = await deckImportHistory(req, deck)
  const replace = history.officialImported && existing.update === 'replace'
  const semver = replace ? '1.0.0' : history.nextMajor
  // A held version can be purged even while the upload holds the presentation's row lock.
  if (existing.expectedSemver !== undefined && semver !== existing.expectedSemver)
    throw new IngestError(staleUpload)
  // Old files can't creep back by any upload route: refused here, under the presentation's lock.
  const replaced = await replacedDeckVersion(req, history.versions, spec)
  if (replaced) throw new APIError(replacedPresentationMessage(replaced.replacedAt!), 409)
  await keepAttachment(req, deck, target)
  const data = {
    spec: storeDeckSpec(spec.raw),
    aresReleaseDate: spec.aresReleaseDate,
    setupFileDate: spec.setupFileDate,
    ...(spec.aids ? storeDeckAids(spec.aids) : {}),
  }
  const context = { [DECK_IMPORT_CONTENT]: { raw: spec.raw, aids: spec.aids } }
  const importFingerprint = deckImportFingerprint(spec)
  if (replace) {
    const { versionId } = await replaceSeries(req, deckSeries, deck.id, {
      data,
      context,
      parentData: { title: spec.title, importFingerprint, ...parentDocuments(spec) },
      // The caller prewarms the new version after its commit, not the Decks hook before it.
      parentContext: { [PREWARM_AFTER_COMMIT]: true },
    })
    return { deckId: deck.id, versionId, semver, official: true }
  }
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
        ? {
            title: spec.title,
            importFingerprint,
            ...parentDocuments(spec),
            officialVersion: version.id,
          }
        : { importFingerprint, ...parentDocuments(spec) },
      context: { [PREWARM_AFTER_COMMIT]: true },
      overrideAccess: true,
      req,
    })
    .finally(() => {
      delete req.context[PREWARM_AFTER_COMMIT]
    })
  return { deckId: deck.id, versionId: version.id, semver, official }
}

/** The presentation's own IDs follow its newest import that has them, as its fingerprint does. */
const parentDocuments = ({ raw }: DeckImportSpec) =>
  raw.documents ? { documents: raw.documents as DeckDocuments } : {}

async function createImportDeck(req: PayloadRequest, target: DeckTarget, spec: DeckImportSpec) {
  const deck = await req.payload.create({
    collection: 'decks',
    data: {
      ...target,
      title: spec.title,
      importFingerprint: deckImportFingerprint(spec),
      ...parentDocuments(spec),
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
        aresReleaseDate: spec.aresReleaseDate,
        setupFileDate: spec.setupFileDate,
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
  const id = String(deck.id)
  const held = await heldSemvers(req, deckSeries, new Map([[id, round]]))
  const imports = versions
    .filter((version) => !version.replacedAt && isImportedDeckVersion(version))
    .sort(compareVersionOrder)
  const latestImport = imports.at(-1)
  const officialImported = Boolean(official && isImportedDeckVersion(official))
  // The versions the Official was saved from, back to its import.
  const basedOn = new Set<number>()
  for (let at = official; at && !basedOn.has(at.id);) {
    basedOn.add(at.id)
    const source = relId(at.sourceVersion)
    at = versions.find(({ id }) => id === source)
  }
  return {
    versions,
    official,
    /** Only an imported Official is taken over; a person's Official stays, as for lesson plans. */
    officialImported,
    /**
     * The newest import waits for the subject-grade administrator: a person's version is Official
     * and was not saved from it. Its changed pictures are held, as they would change that Official.
     */
    waiting: Boolean(
      latestImport && official && !officialImported && !basedOn.has(latestImport.id),
    ),
    /** The next whole version in the presentation's current round. */
    nextMajor: nextSemverFrom(
      [
        ...versions.filter((version) => (version.round ?? 1) === round).map(({ semver }) => semver),
        ...(held.get(id) ?? []),
      ],
      'major',
    ),
    /** The newest import in sight: a new version's source, so Combine finds the shared ancestor. */
    latestImport,
    /** Versions people saved, including those whose author's account is gone. */
    people: versions.filter((version) => !isImportedDeckVersion(version)).length,
  }
}

/**
 * Everything a presentation's import fingerprint hashes, read from a stored version: the spec and the
 * teacher aids without IDs, and the aids file's note on why the lesson has no aids, which
 * `comparableDeckContent` does not read (review R4): an upload that changes only the note is a new
 * import. An empty note is the same as none.
 */
const IMPORT_IDENTITY_FIELDS = { spec: true, aids: true, aidsNoAidReason: true } as const
const importIdentity = (content: Record<string, unknown>) =>
  JSON.stringify([comparableDeckContent(content), content.aidsNoAidReason || null])

const incomingIdentity = (spec: Pick<DeckImportSpec, 'raw' | 'aids'>) =>
  importIdentity({
    spec: storeDeckSpec(spec.raw),
    ...(spec.aids ? storeDeckAids(spec.aids) : {}),
  })

/**
 * The presentation's newest import still here, hidden fields included, when these files are it, so an
 * upload changes nothing but may add document IDs (issues 772 and 1201); otherwise null.
 * The deck's import fingerprint follows the newest import, but deleting that version (a waiting one a
 * subject-grade administrator turned down) leaves the fingerprint behind. The files are therefore
 * also compared with the newest surviving import's stored content, by everything the fingerprint
 * hashes (`importIdentity`); otherwise a retry would be "already here", write nothing, and decide
 * whether to hold its pictures from an older import.
 */
export async function matchingNewestImport(
  req: PayloadRequest,
  deck: Pick<Deck, 'importFingerprint'>,
  history: Pick<Awaited<ReturnType<typeof deckImportHistory>>, 'latestImport'>,
  spec: DeckImportSpec,
) {
  if (!history.latestImport || deck.importFingerprint !== deckImportFingerprint(spec)) return null
  const stored = await req.payload.findByID({
    collection: 'deck-versions',
    id: history.latestImport.id,
    select: IMPORT_IDENTITY_FIELDS,
    depth: 0,
    overrideAccess: true,
    // IDs and a check for understanding's answers are hidden fields; the comparison needs them all.
    showHiddenFields: true,
    req,
  })
  return importIdentity(stored as never) === incomingIdentity(spec) ? stored : null
}

/**
 * The replaced (archived) import that these files are, if any (issue 772). A replace overwrites the
 * presentation's import fingerprint, so an archived version is matched by its own release
 * fingerprint, or, for one imported before release fingerprints, by its stored content.
 */
export async function replacedDeckVersion(
  req: PayloadRequest,
  versions: HistoryVersion[],
  spec: Pick<DeckImportSpec, 'raw' | 'aids'>,
) {
  const archived = versions.filter((version) => version.replacedAt)
  const fingerprint = deckReleaseFingerprint(spec.raw, spec.aids)
  const released = archived.find((version) => version.releaseFingerprint === fingerprint)
  if (released) return released
  const older = archived.filter((version) => !version.releaseFingerprint)
  if (!older.length) return undefined
  const { docs } = await req.payload.find({
    collection: 'deck-versions',
    where: { id: { in: older.map(({ id }) => id) } },
    select: IMPORT_IDENTITY_FIELDS,
    pagination: false,
    depth: 0,
    overrideAccess: true,
    // IDs and a check for understanding's answers are hidden fields; the comparison needs them all.
    showHiddenFields: true,
    req,
  })
  const content = incomingIdentity(spec)
  const match = docs.find((doc) => importIdentity(doc as never) === content)
  return match && older.find(({ id }) => id === match.id)
}
