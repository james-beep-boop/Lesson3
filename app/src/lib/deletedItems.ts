import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { APIError, createLocalReq, type Payload, type PayloadRequest, type Where } from 'payload'

import { isSiteAdmin, isSubjectAdminFor, staffUser, subjectGradeIdsByRole } from '../access'
import { canDeleteVersionDoc, deletableVersionsWhere } from '../access/versioning'
import { officialAttachmentLayout } from '../hooks/derivedDocumentAttachment'
import type { LessonBundleVersion, User } from '../payload-types'
import type { DeletedSection } from './deletedItemsCopy'
import { deletedItemsRetentionDays } from './deletedItemsRetention'
import { lessonKeysAt } from './derivedLessonEffects'
import { KENYA_TIME_ZONE } from './formatDate'
import { plural } from './plural'
import { relId } from './relId'
import { lockRows, poolDb, rowsOf, sqlIdList, txDb, type DrizzleHandle } from './txDb'
import type { VersionSeries } from './versionSeries'

const DAY_MS = 86_400_000
export const deletedItemsCutoff = () => new Date(Date.now() - deletedItemsRetentionDays * DAY_MS)

export const deletedKinds = [
  'lesson-plans',
  'lesson-bundle-versions',
  'decks',
  'deck-versions',
  'supporting-files',
] as const
type Kind = (typeof deletedKinds)[number]
type Doc = Record<string, unknown> & { id: number }
type Snapshot = Partial<Record<Kind, Doc[]>> & {
  attachment?: { officialVersion: number | null; lessonKey: string | null }
  sourceOf?: number[]
  mergedInto?: number[]
  previousOfficial?: { official_version_id: number | null; changed_at: string | null }
}

type Entry = {
  id: string
  kind: Kind
  subject_grade: number
  author: number | null
  title: string
  semver: string | null
  deleted_by: string | null
  deleted_at: string | Date
}

export type DeletedItem = {
  id: string
  kind: Kind
  title: string
  version: string | null
  deletedBy: string | null
  deletedAt: string
  daysLeft: number
  /** Which table of the Manage panel lists it. */
  section: DeletedSection
  /** "Biology — Grade 10", or null when that subject and grade is gone. */
  subjectGrade: string | null
  /** How many versions a whole lesson plan or presentation holds. */
  versions: number | null
  /** A single version that was the Official one at some time. */
  wasOfficial: boolean
  /** What a supporting file is, for example `student-materials`. */
  documentKind: string | null
  /** Why a restore is already known to be refused. The restore itself always checks again. */
  conflict: string | null
}

const sectionOf: Record<Kind, DeletedSection> = {
  'lesson-plans': 'plans',
  'lesson-bundle-versions': 'plans',
  decks: 'presentations',
  'deck-versions': 'presentations',
  'supporting-files': 'documents',
}

/** The refusal in `restoreDeletedItem.ts`, which the list can tell ahead for a whole lesson plan. */
export const aresUnitInUse = 'An uploaded lesson plan already uses this ARES unit.'

export const canUseRecentlyDeleted = (user: User | null | undefined) =>
  deletableVersionsWhere(user) !== false

/**
 * Whether a held version was a replaced one (issue 770). It came from Manage → Replaced plans and
 * presentations or the one-year purge, both Site-administrator or system actions, and it is restored
 * still replaced: so, like the live one, only a Site administrator sees or restores it.
 */
export function heldReplaced(kind: Kind, snapshot: Snapshot | null | undefined): boolean {
  if (kind !== 'lesson-bundle-versions' && kind !== 'deck-versions') return false
  return Boolean(snapshot?.[kind]?.[0]?.replacedAt)
}

export function canRestoreDeleted(
  user: User | null | undefined,
  kind: Kind,
  subjectGrade: number,
  author: number | null,
  replaced = false,
) {
  if (kind === 'lesson-plans' || kind === 'decks' || replaced) return isSiteAdmin(user)
  if (kind === 'supporting-files') return isSubjectAdminFor(user, subjectGrade)
  return (
    (kind === 'lesson-bundle-versions' || kind === 'deck-versions') &&
    canDeleteVersionDoc(user, { subjectGrade, author })
  )
}

export async function listDeletedItems(req: PayloadRequest): Promise<DeletedItem[]> {
  const user = staffUser(req.user)
  if (!user) return []

  // The held-item scope in canRestoreDeleted, applied before Postgres returns any rows.
  let scope = sql``
  if (!isSiteAdmin(user)) {
    const adminIds = subjectGradeIdsByRole(user, ['subjectAdmin'])
    const editorIds = subjectGradeIdsByRole(user, ['editor'])
    const version = sql`kind IN ('lesson-bundle-versions', 'deck-versions')`
    const grants = []
    if (adminIds.length) {
      grants.push(sql`((${version} OR kind = 'supporting-files')
        AND subject_grade IN (${sqlIdList(adminIds)}))`)
    }
    if (editorIds.length && user.id != null) {
      grants.push(sql`(${version} AND subject_grade IN (${sqlIdList(editorIds)})
        AND author = ${user.id})`)
    }
    if (!grants.length) return []
    scope = sql`AND NOT replaced AND (${sql.join(grants, sql` OR `)})`
  }

  const db = await txDb(req)
  const entries = rowsOf(
    await db.execute(sql`
      SELECT id, kind, title, semver, deleted_by, deleted_at, versions, was_official, document_kind,
        (SELECT display_name FROM subject_grades g WHERE g.id = recently_deleted.subject_grade)
          AS subject_grade_name,
        EXISTS (SELECT 1 FROM lesson_plans p WHERE p.ares_unit_id = recently_deleted.ares_unit_id)
          AS unit_in_use
      FROM recently_deleted WHERE deleted_at > ${deletedItemsCutoff().toISOString()}
      ${scope}
      ORDER BY deleted_at DESC, id
    `),
  ) as (Omit<Entry, 'subject_grade' | 'author'> & {
    versions: number | null
    was_official: boolean
    document_kind: string | null
    subject_grade_name: string | null
    unit_in_use: boolean
  })[]
  const now = Date.now()
  return entries.map((row) => {
    const date = new Date(row.deleted_at)
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      version: row.semver,
      deletedBy: row.deleted_by,
      deletedAt: date.toISOString(),
      daysLeft: Math.max(0, Math.ceil((date.getTime() - now) / DAY_MS + deletedItemsRetentionDays)),
      section: sectionOf[row.kind],
      subjectGrade: row.subject_grade_name,
      versions: row.versions,
      wasOfficial: row.was_official,
      documentKind: row.document_kind,
      conflict: row.unit_in_use ? aresUnitInUse : null,
    }
  })
}

// The day part of the "When" column in Manage → Recently deleted.
const lastDayFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeZone: KENYA_TIME_ZONE,
})

/**
 * Why a subject and grade must stay for now, or null when no held item needs it (issue 1183). A held
 * item goes back under the same subject-grade ID, so deleting that row ends every restore, and
 * creating the subject and grade again gives it a new ID.
 */
export async function heldItemsRefusal(req: PayloadRequest, subjectGrade: number) {
  const db = await txDb(req)
  const [held] = rowsOf(
    await db.execute(sql`
      SELECT count(*) AS count, max(deleted_at) AS latest FROM recently_deleted
      WHERE subject_grade = ${subjectGrade} AND deleted_at > ${deletedItemsCutoff().toISOString()}
    `),
  )
  const count = Number(held.count)
  if (count === 0) return null
  const lastDay = lastDayFormat.format(
    new Date(held.latest as string | Date).getTime() + deletedItemsRetentionDays * DAY_MS,
  )
  return (
    `${plural(count, 'deleted item')} for this subject and grade can still be restored from ` +
    `Manage → Recently deleted, until ${lastDay}. Restore ${count === 1 ? 'it' : 'them'}, or ` +
    'delete this subject and grade after that date.'
  )
}

type HeldVersion = Pick<LessonBundleVersion, 'lessons' | 'createdAt' | 'semver'> & {
  wasOfficial: boolean
}

/**
 * The versions of a plan or presentation that were deleted one by one and are still held. One held
 * inside a whole deleted plan or presentation is left out: that parent is gone too.
 */
export async function heldVersions(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number,
  subjectGrade: number,
): Promise<HeldVersion[]> {
  const db = await txDb(req)
  const member = sql`snapshot -> ${series.versions}::text -> 0`
  const rows = rowsOf(
    await db.execute(sql`
      SELECT ${member} AS version, was_official FROM recently_deleted
      WHERE kind = ${series.versions} AND subject_grade = ${subjectGrade}
        AND ${member} ->> ${series.parentKey}::text = ${String(parentId)}
    `),
  ) as { version: Omit<HeldVersion, 'wasOfficial'>; was_official: boolean }[]
  return rows.map(({ version, was_official: wasOfficial }) => ({ ...version, wasOfficial }))
}

/**
 * Delete the held items that match `where`, for good, and hand off their file names. One statement:
 * a crash leaves retryable work, a backup excludes files already due for unlink, and the cleanup job
 * never sees a queued file whose hold still exists (it would keep the file and drop the entry).
 */
export async function discardHeldItems(
  db: DrizzleHandle,
  where: ReturnType<typeof sql>,
): Promise<number> {
  const [discarded] = rowsOf(
    await db.execute(sql`
    WITH discarded AS (
      DELETE FROM recently_deleted WHERE ${where}
      RETURNING id
    ), queued AS (
      INSERT INTO recently_deleted_file_cleanup (filename)
      SELECT f.filename FROM recently_deleted_files f JOIN discarded d ON d.id = f.item_id
      ON CONFLICT DO NOTHING
    )
    SELECT count(*) AS count FROM discarded
  `),
  )
  return Number(discarded?.count)
}

/** Discard only the hold made by deleting this one record, for a script that cleans up its own. */
export const discardHoldOf = (payload: Payload, kind: Kind, id: number) =>
  discardHeldItems(
    poolDb(payload),
    sql`kind = ${kind} AND snapshot -> ${kind}::text -> 0 ->> 'id' = ${String(id)}`,
  )

// Read the adapter's stored document directly, including hidden system fields and parked
// attachments. The restore path writes the same native fields with the original IDs.
export async function storedDocs(req: PayloadRequest, collection: Kind, where: Where) {
  const { docs } = await req.payload.db.find<Doc>({
    collection,
    where,
    pagination: false,
    limit: 0,
    sort: 'id',
    req,
  })
  return docs
}

function related(req: PayloadRequest, kind: Kind, key: string, id: number) {
  return storedDocs(req, kind, { [key]: { equals: id } })
}

async function one(req: PayloadRequest, kind: Kind, id: number) {
  const [doc] = await related(req, kind, 'id', id)
  if (!doc) throw new APIError('This item is no longer here.', 404)
  return doc
}

// Child hooks still perform their usual cascades. Only the outer delete records the snapshot,
// taken before any FK can clear an Official or ancestry reference within the group.
const covered = new WeakMap<PayloadRequest, Set<string>>()
const started = new WeakMap<
  PayloadRequest,
  { transaction: PayloadRequest['transactionID']; keys: Set<string> }
>()
const docKey = (kind: string, id: number | string) => `${kind}:${id}`

export function finishDeleteHold(req: PayloadRequest, kind: string, id: number | string) {
  const batch = started.get(req)
  if (!batch || batch.transaction !== req.transactionID) return false
  const wasStarted = batch.keys.delete(docKey(kind, id))
  if (!batch.keys.size) started.delete(req)
  return wasStarted
}

async function captureVersionReferences(
  db: DrizzleHandle,
  kind: 'lesson-bundle-versions' | 'deck-versions',
  grade: number,
  root: Doc,
  snapshot: Snapshot,
) {
  const lesson = kind === 'lesson-bundle-versions'
  const table = lesson ? sql`lesson_bundle_versions` : sql`deck_versions`
  const mergedFrom = lesson ? sql`merged_from_id` : sql`NULL`
  const { id } = root
  const mergedMatch = lesson ? sql`OR merged_from_id = ${id}` : sql``
  const live = rowsOf(
    await db.execute(sql`
    SELECT id, source_version_id, ${mergedFrom} AS merged_from_id FROM ${table}
    WHERE source_version_id = ${id} ${mergedMatch}
  `),
  )
  snapshot.sourceOf = live
    .filter((row) => row.source_version_id === id)
    .map((row) => Number(row.id))
  if (lesson) {
    snapshot.mergedInto = live
      .filter((row) => row.merged_from_id === id)
      .map((row) => Number(row.id))
  }

  // A sibling may have been deleted before these reads, including earlier in the same bulk
  // operation. Its hold is already visible and contains the other end of any FK link.
  const member = sql`snapshot -> ${kind}::text -> 0`
  const idArray = JSON.stringify([id])
  const sourceParent = sql`(snapshot -> 'sourceOf') @> ${idArray}::jsonb`
  const mergeParent = sql`(snapshot -> 'mergedInto') @> ${idArray}::jsonb`
  const prior = rowsOf(
    await db.execute(sql`
    SELECT ${member} ->> 'id' AS id, ${member} ->> 'sourceVersion' AS source,
      ${member} ->> 'mergedFrom' AS merged, ${sourceParent} AS source_parent,
      ${mergeParent} AS merge_parent
    FROM recently_deleted WHERE kind = ${kind} AND subject_grade = ${grade}
      AND (${member} ->> 'sourceVersion' = ${String(id)} OR ${member} ->> 'mergedFrom' = ${String(id)}
        OR ${sourceParent} OR ${mergeParent})
  `),
  )
  for (const row of prior) {
    if (row.source_parent && root.sourceVersion == null) root.sourceVersion = Number(row.id)
    if (row.source === String(id)) snapshot.sourceOf.push(Number(row.id))
    if (lesson && row.merge_parent && root.mergedFrom == null) root.mergedFrom = Number(row.id)
    if (row.merged === String(id)) snapshot.mergedInto?.push(Number(row.id))
  }
}

export async function holdDeletedItem(
  req: PayloadRequest,
  kind: Kind,
  id: number,
  cascade?: (req: PayloadRequest) => Promise<void>,
) {
  let batch = started.get(req)
  if (!batch || batch.transaction !== req.transactionID) {
    batch = { transaction: req.transactionID, keys: new Set() }
    started.set(req, batch)
  }
  batch.keys.add(docKey(kind, id))
  if (covered.get(req)?.has(docKey(kind, id))) {
    await cascade?.(req)
    return
  }
  const db = await txDb(req, { requireTransaction: true })
  if (kind === 'lesson-plans') await lockRows(req, 'lesson_plans', [id])
  let root = await one(req, kind, id)
  const snapshot: Snapshot = { [kind]: [root] }
  let title = root.title
  let grade = relId(root.subjectGrade)

  if (kind === 'supporting-files' || kind === 'decks') {
    const planId = relId(root.lessonPlan)!
    await lockRows(req, 'lesson_plans', [planId])
    if (kind === 'decks') await lockRows(req, 'decks', [id])
    root = await one(req, kind, id)
    snapshot[kind] = [root]
    const plan = await one(req, 'lesson-plans', planId)
    grade = relId(plan.subjectGrade)
    if (root.lessonNumber != null) {
      let lessonKey = typeof root.lessonKey === 'string' ? root.lessonKey : null
      if (!lessonKey) {
        const layout = await officialAttachmentLayout(req, planId)
        const index = layout?.lessons?.findIndex(({ number }) => number === root.lessonNumber) ?? -1
        lessonKey = layout ? (lessonKeysAt(layout, index)[0] ?? null) : null
      }
      snapshot.attachment = { officialVersion: relId(plan.officialVersion), lessonKey }
    }
  }

  if (kind === 'lesson-plans') {
    const decks = await related(req, 'decks', 'lessonPlan', id)
    await lockRows(
      req,
      'decks',
      decks.map((deck) => deck.id),
    )
    snapshot.decks = await related(req, 'decks', 'lessonPlan', id)
    if (snapshot.decks.length) {
      snapshot['deck-versions'] = await storedDocs(req, 'deck-versions', {
        deck: { in: snapshot.decks.map((deck) => deck.id) },
      })
    }
    snapshot['lesson-bundle-versions'] = await related(
      req,
      'lesson-bundle-versions',
      'lessonPlan',
      id,
    )
    snapshot['supporting-files'] = await related(req, 'supporting-files', 'lessonPlan', id)
  } else if (kind === 'decks') {
    snapshot['deck-versions'] = await related(req, 'deck-versions', 'deck', id)
  } else if (kind === 'deck-versions') {
    title = (await one(req, 'decks', relId(root.deck)!)).title
  } else if (kind === 'lesson-bundle-versions') {
    const [change] = rowsOf(
      await db.execute(sql`SELECT official_version_id, official_changed_at::text AS changed_at
        FROM lesson_plans WHERE id = ${relId(root.lessonPlan)} AND official_changed_from_id = ${id}`),
    ) as NonNullable<Snapshot['previousOfficial']>[]
    if (change) snapshot.previousOfficial = change
  }

  if (grade === null) throw new Error('A deleted item must have a subject and grade.')
  if (kind === 'lesson-bundle-versions' || kind === 'deck-versions') {
    await captureVersionReferences(db, kind, grade, root, snapshot)
  }
  const official = relId(root.officialVersion)
  const versions = kind === 'decks' ? snapshot['deck-versions'] : snapshot['lesson-bundle-versions']
  const semver = root.semver ?? versions?.find((version) => version.id === official)?.semver ?? null
  const entryId = randomUUID()
  await db.execute(sql`
    INSERT INTO recently_deleted (id, kind, subject_grade, author, title, semver, deleted_by, snapshot, replaced,
      versions, was_official, document_kind, ares_unit_id)
    VALUES (${entryId}, ${kind}, ${grade}, ${relId(root.author)}, ${String(title ?? 'Untitled')},
      ${semver}, ${staffUser(req.user)?.name ?? req.context.deletedItemActorName ?? null},
      ${JSON.stringify(snapshot)}::jsonb, ${root.replacedAt != null},
      ${kind === 'lesson-plans' || kind === 'decks' ? (versions?.length ?? 0) : null},
      EXISTS (SELECT 1 FROM official_history WHERE version = ${docKey(kind, id)}),
      ${kind === 'supporting-files' ? (root.kind ?? null) : null},
      ${kind === 'lesson-plans' ? (root.aresUnitId ?? null) : null})
  `)
  for (const { filename } of snapshot['supporting-files'] ?? []) {
    if (filename == null) continue
    // Validate legacy names as well as names produced by the current uploader.
    supportingFilePath(req.payload, filename)
    await db.execute(sql`
      INSERT INTO recently_deleted_files (filename, item_id) VALUES (${filename}, ${entryId})
    `)
  }
  if (!cascade) return
  const keys = new Set(
    deletedKinds.flatMap((collection) =>
      (snapshot[collection] ?? []).map((doc) => docKey(collection, doc.id)),
    ),
  )
  // Payload skips killTransaction for an ID promise. The outer bulk delete must finish all
  // children before it can roll back, or a sibling's remaining queries can go to the pool.
  // Give the child its own loader. Payload's loader writes the transaction ID from its
  // population cache key back onto the request it was created with. A promise becomes `{}`
  // in that key, so all cascade deletes also use depth 0.
  const childReq = await createLocalReq(
    {
      req: {
        ...req,
        context: { ...req.context },
        headers: req.headers,
        url: req.url,
        query: { ...req.query },
        payloadDataLoader: undefined,
        transactionID: Promise.resolve((await req.transactionID)!),
      },
    },
    req.payload,
  )
  covered.set(childReq, keys)
  await cascade(childReq)
}

export function supportingFilePath(payload: Payload, filename: unknown) {
  const directory = payload.collections['supporting-files'].config.upload?.staticDir
  if (!directory || typeof filename !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(filename))
    throw new Error('The supporting file has an invalid storage name.')
  return join(directory, filename)
}

export async function checkHeldBytes(payload: Payload, docs: Doc[]) {
  for (const { filename, filesize } of docs) {
    const path = supportingFilePath(payload, filename)
    const file = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
    })
    if (!file?.isFile() || (filesize != null && file.size !== Number(filesize))) {
      throw new APIError('The stored copy of a supporting file is missing or incomplete.', 409)
    }
  }
}

export type {
  Doc as DeletedDoc,
  Entry as DeletedEntry,
  Kind as DeletedKind,
  Snapshot as DeletedSnapshot,
}
