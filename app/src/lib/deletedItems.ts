import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { APIError, createLocalReq, type Payload, type PayloadRequest, type Where } from 'payload'

import { isSiteAdmin, isSubjectAdminFor } from '../access'
import { canDeleteVersionDoc, deletableVersionsWhere } from '../access/versioning'
import { positiveIntEnv } from './env'
import { relId } from './relId'
import { lockRows, rowsOf, txDb } from './txDb'

export const deletedItemsRetentionDays = positiveIntEnv('DELETED_ITEMS_RETENTION_DAYS', 30)
const DAY_MS = 86_400_000
export const deletedItemsCutoff = () => new Date(Date.now() - deletedItemsRetentionDays * DAY_MS)

type Kind =
  'lesson-plans' | 'lesson-bundle-versions' | 'decks' | 'deck-versions' | 'supporting-files'
type Doc = Record<string, unknown> & { id: number }
type Snapshot = Partial<Record<Kind, Doc[]>>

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
}

export const canUseRecentlyDeleted = (user: PayloadRequest['user']) =>
  deletableVersionsWhere(user) !== false

export function canRestoreDeleted(
  user: PayloadRequest['user'],
  kind: Kind,
  subjectGrade: number,
  author: number | null,
) {
  if (kind === 'lesson-plans' || kind === 'decks') return isSiteAdmin(user)
  if (kind === 'supporting-files') return isSubjectAdminFor(user, subjectGrade)
  return (
    (kind === 'lesson-bundle-versions' || kind === 'deck-versions') &&
    canDeleteVersionDoc(user, { subjectGrade, author })
  )
}

export async function listDeletedItems(req: PayloadRequest): Promise<DeletedItem[]> {
  if (!canUseRecentlyDeleted(req.user)) return []
  const db = await txDb(req)
  const entries = rowsOf(
    await db.execute(sql`
      SELECT id, kind, subject_grade, author, title, semver, deleted_by, deleted_at
      FROM recently_deleted WHERE deleted_at > ${deletedItemsCutoff().toISOString()}
      ORDER BY deleted_at DESC, id
    `),
  ) as Entry[]
  const now = Date.now()
  return entries
    .filter((row) => canRestoreDeleted(req.user, row.kind, row.subject_grade, row.author))
    .map((row) => {
      const date = new Date(row.deleted_at)
      return {
        id: row.id,
        kind: row.kind,
        title: row.title,
        version: row.semver,
        deletedBy: row.deleted_by,
        deletedAt: date.toISOString(),
        daysLeft: Math.max(
          0,
          Math.ceil((date.getTime() - now) / DAY_MS + deletedItemsRetentionDays),
        ),
      }
    })
}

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
const docKey = (kind: Kind, id: number) => `${kind}:${id}`

export async function holdDeletedItem(
  req: PayloadRequest,
  kind: Kind,
  id: number,
  cascade?: (req: PayloadRequest) => Promise<void>,
) {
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

  if (kind === 'supporting-files') {
    const planId = relId(root.lessonPlan)!
    await lockRows(req, 'lesson_plans', [planId])
    root = await one(req, kind, id)
    snapshot[kind] = [root]
    grade = relId((await one(req, 'lesson-plans', planId)).subjectGrade)
  } else if (kind === 'lesson-plans') {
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
  }

  if (grade === null) throw new Error('A deleted item must have a subject and grade.')
  const official = relId(root.officialVersion)
  const versions = kind === 'decks' ? snapshot['deck-versions'] : snapshot['lesson-bundle-versions']
  const semver = root.semver ?? versions?.find((version) => version.id === official)?.semver ?? null
  const entryId = randomUUID()
  await db.execute(sql`
    INSERT INTO recently_deleted (id, kind, subject_grade, author, title, semver, deleted_by, snapshot)
    VALUES (${entryId}, ${kind}, ${grade}, ${relId(root.author)}, ${String(title ?? 'Untitled')},
      ${semver}, ${req.user?.name ?? req.context.deletedItemActorName ?? null},
      ${JSON.stringify(snapshot)}::jsonb)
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
    (Object.entries(snapshot) as [Kind, Doc[]][]).flatMap(([collection, docs]) =>
      docs.map((doc) => docKey(collection, doc.id)),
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
    const file = await lstat(path, { throwIfNoEntry: false })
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
