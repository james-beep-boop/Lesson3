import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  type CollectionBeforeChangeHook,
  type PayloadRequest,
  type TextField,
} from 'payload'

import { isSiteAdmin, staffUser } from '../access'
import { systemOnly } from '../access/bundle'
import { ARES_DOCUMENT_KINDS } from '../ingest/contract'
import { canonicalJson } from '../lib/canonicalJson'
import { MAX_LINEAGE } from '../lib/combine/lineage'
import { ancestorKey } from '../lib/identity/ancestorKey'
import { deckReleaseFingerprint } from '../lib/identity/deckReleaseFingerprint'
import { relId } from '../lib/relId'
import { TECHNICAL_DETAILS } from '../lib/technicalDetails'
import { rowsOf, txDb, type TxSource } from '../lib/txDb'
import type { DeckVersion } from '../payload-types'
import type { DeckImportSpec } from './importFiles'
import {
  DECK_DOCUMENT_KINDS,
  deckDocumentIds,
  duplicateDocumentIds,
  type DeckDocuments,
} from './spec'

/** Request context for one import create, supplied by writeImportDeck. */
export const DECK_IMPORT_CONTENT = 'lesson3:deckImportContent'

export const deckReleaseFingerprintField: TextField = {
  name: 'releaseFingerprint',
  type: 'text',
  index: true,
  access: { create: systemOnly, update: systemOnly },
  admin: { hidden: true, readOnly: true },
  hooks: {
    beforeChange: [
      ({ operation, previousValue, req }) => {
        if (operation !== 'create') return previousValue ?? null
        const imported = req.context[DECK_IMPORT_CONTENT] as
          Pick<DeckImportSpec, 'raw' | 'aids'> | undefined
        return imported ? deckReleaseFingerprint(imported.raw, imported.aids) : null
      },
    ],
  },
}

export const stampDeckAncestry: CollectionBeforeChangeHook = async ({ data, operation, req }) => {
  if (operation !== 'create') return data
  const sourceId = relId(data.sourceVersion)
  if (sourceId === null) return { ...data, sourceVersionKey: null, lineageKeys: [] }

  const parent = await req.payload.findByID({
    collection: 'deck-versions',
    id: sourceId,
    depth: 0,
    select: { uid: true, releaseFingerprint: true, lineageKeys: true },
    overrideAccess: true,
    req,
  })
  const sourceVersionKey = ancestorKey(parent)
  return {
    ...data,
    sourceVersionKey,
    lineageKeys: [...(parent.lineageKeys ?? []), sourceVersionKey].slice(-MAX_LINEAGE),
  }
}

type ImportIds = Pick<DeckImportSpec, 'raw' | 'aids'>
type StoredIds = { id: number } & Pick<DeckVersion, 'spec' | 'aids'>

/** The document IDs a saved import does not have yet. A handout's goes to its stored row. */
type NewDocumentIds = { documents: DeckDocuments; aids: { row: string; id: string }[] }

const handoutContent = ({ documentId: _documentId, ...content }: { documentId?: string }) =>
  canonicalJson(content)

/**
 * What a file with this saved import's content adds to its document IDs: null for nothing, a
 * `conflict` when a document already has another ID. `stored` is that import, read with hidden
 * fields. A handout whose ID a row already holds is that row, wherever the file lists it, if the
 * two have the same content. Any other handout ID goes to a row without an ID that has the same
 * content. Otherwise it is a conflict (issue 1201).
 */
export function newDocumentIds(
  stored: StoredIds,
  file: ImportIds,
): NewDocumentIds | 'conflict' | null {
  const documents: DeckDocuments = {}
  const incoming = (file.raw.documents ?? {}) as DeckDocuments
  for (const kind of DECK_DOCUMENT_KINDS) {
    const id = incoming[kind]
    const saved = stored.spec?.documents?.[kind]
    if (!id || id === saved) continue
    if (saved) return 'conflict'
    documents[kind] = id
  }
  const rows = stored.aids ?? []
  const handouts = (file.aids?.aids ?? []) as { documentId?: string }[]
  if (rows.length !== handouts.length) return 'conflict'
  // The caller found the whole content equal, order included, so each stored row has the content of
  // the file's handout in its place. Handouts with the same content are interchangeable.
  const sameContent = (a: number, b: number) =>
    handoutContent(handouts[a]!) === handoutContent(handouts[b]!)
  const aids: NewDocumentIds['aids'] = []
  const assigned = new Set<number>()
  for (const [index, { documentId: id }] of handouts.entries()) {
    if (!id) continue
    const holder = rows.findIndex((row) => row.documentId === id)
    if (holder !== -1) {
      if (!sameContent(holder, index)) return 'conflict'
      continue
    }
    const free = rows.findIndex(
      (row, place) => !row.documentId && !assigned.has(place) && sameContent(place, index),
    )
    if (free === -1) return 'conflict'
    assigned.add(free)
    aids.push({ row: rows[free]!.id!, id })
  }
  // The IDs as they would be saved. One that a stored document keeps cannot go to another as well.
  const added = new Map(aids.map(({ row, id }) => [row, id]))
  const result = deckDocumentIds(
    { documents: { ...stored.spec?.documents, ...documents } },
    {
      aids: (stored.aids ?? []).map((row) => ({
        documentId: added.get(row.id!) ?? row.documentId,
      })),
    },
  )
  if (duplicateDocumentIds(result).length) return 'conflict'
  return aids.length || Object.keys(documents).length ? { documents, aids } : null
}

/** A trusted read of only a saved version's document IDs, on the caller's transaction. */
export const storedDeckDocumentIds = (req: PayloadRequest, id: number) =>
  req.payload.findByID({
    collection: 'deck-versions',
    id,
    depth: 0,
    select: { spec: { documents: true }, aids: { documentId: true } },
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })

/** Whether two reads of one version, both with hidden fields, have the same document IDs. */
export const sameStoredDocumentIds = (a: object, b: object) => {
  const ids = ({ spec, aids }: Partial<Pick<DeckVersion, 'spec' | 'aids'>>) =>
    JSON.stringify([
      DECK_DOCUMENT_KINDS.map((kind) => spec?.documents?.[kind] ?? null),
      (aids ?? []).map(({ documentId }) => documentId ?? null),
    ])
  return ids(a) === ids(b)
}

const documentColumn = (prefix: string, kind: string) =>
  sql.identifier(`${prefix}${kind.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`)

/**
 * Write only the ID columns, as `addVersionDocumentIds` does for a lesson plan: the caller holds the
 * presentation's lock, and the number, content, timestamps and Official stay as they are.
 */
export async function addDeckDocumentIds(
  req: PayloadRequest,
  deckId: number,
  versionId: number,
  { documents, aids }: NewDocumentIds,
) {
  const db = await txDb(req, { requireTransaction: true })
  const columns = (prefix: string) =>
    sql.join(
      Object.entries(documents).map(([kind, id]) => sql`${documentColumn(prefix, kind)} = ${id}`),
      sql`, `,
    )
  if (Object.keys(documents).length) {
    await db.execute(
      sql`UPDATE deck_versions SET ${columns('spec_documents')} WHERE id = ${versionId}`,
    )
    await db.execute(sql`UPDATE decks SET ${columns('documents')} WHERE id = ${deckId}`)
  }
  for (const { row, id } of aids) {
    await db.execute(sql`
      UPDATE deck_versions_aids SET document_id = ${id}
      WHERE id = ${row} AND _parent_id = ${versionId}
    `)
  }
}

/** `name` is its title, only for a Site administrator: others may not be allowed to read that version. */
export type DocumentIdHolder = {
  id: string
  kind: string
  plan: number | null
  deck: number | null
  /** A stored Quick Check, answer key or materials file (issue 1215). */
  file?: number | null
  name: string | null
}

/**
 * Every document in Lesson3 that has one of these IDs, including IDs in older lesson plan versions.
 * A supporting document has one row for each stored format. An item in
 * Recently deleted holds none, so its files can be uploaded again; its restore checks instead.
 * ⚑ Whoever writes IDs reads this under the `aresPlanIdentity` lock, which every such writer takes.
 */
export async function documentIdHolders(
  req: TxSource & Partial<Pick<PayloadRequest, 'user'>>,
  ids: { id: string }[],
): Promise<DocumentIdHolder[]> {
  if (!ids.length) return []
  const db = await txDb(req)
  const kinds = (prefix: string, names: readonly string[]) =>
    sql.join(
      names.map((kind) => sql`(${kind}, ${documentColumn(prefix, kind)})`),
      sql`, `,
    )
  // `decks` keeps the IDs of a presentation whose version with them was deleted.
  const holders = rowsOf(
    await db.execute(sql`
      SELECT DISTINCT held.id, held.kind, held.plan, held.deck, held.file, held.name FROM (
        SELECT ids.id, ids.kind, p.id AS plan, NULL::integer AS deck, NULL::integer AS file, p.title AS name
          FROM lesson_bundle_versions v JOIN lesson_plans p ON p.id = v.lesson_plan_id,
            LATERAL (VALUES ${kinds('meta_documents', ARES_DOCUMENT_KINDS)}) AS ids(kind, id)
        UNION ALL
        SELECT ids.id, ids.kind, NULL, decks.id, NULL, title
          FROM decks, LATERAL (VALUES ${kinds('documents', DECK_DOCUMENT_KINDS)}) AS ids(kind, id)
        UNION ALL
        SELECT ids.id, ids.kind, NULL, deck_id, NULL, decks.title
          FROM deck_versions JOIN decks ON decks.id = deck_id,
            LATERAL (VALUES ${kinds('spec_documents', DECK_DOCUMENT_KINDS)}) AS ids(kind, id)
        UNION ALL
        SELECT document_id, 'Handout', NULL, deck_id, NULL, decks.title
          FROM deck_versions_aids
          JOIN deck_versions ON deck_versions.id = deck_versions_aids._parent_id
          JOIN decks ON decks.id = deck_id
        UNION ALL
        SELECT document_id, kind::text, NULL, NULL, id, title FROM supporting_files
      ) AS held
      WHERE held.id IN (${sql.join(
        ids.map(({ id }) => sql`${id}`),
        sql`, `,
      )})
    `),
  ) as DocumentIdHolder[]
  return isSiteAdmin(staffUser(req.user))
    ? holders
    : holders.map((holder) => ({ ...holder, name: null }))
}

/**
 * A different document that has this ID. The same kind in another version of the same plan or
 * presentation can keep its ID. A supporting document is always another one.
 */
export const otherHolder = (
  holders: DocumentIdHolder[],
  { id, kind }: { id: string; kind: string },
  { plan, deck }: Partial<Pick<DocumentIdHolder, 'plan' | 'deck'>>,
) =>
  holders.find((held) => {
    const sameOwner = (plan != null && held.plan === plan) || (deck != null && held.deck === deck)
    return held.id === id && (!sameOwner || held.kind !== kind || held.file != null)
  })

/**
 * Why these files' document IDs cannot be used: one repeats across the presentation and its handouts,
 * or belongs to another document (issue 1201; the lesson plan rule is issue 1176). The same document
 * of the same presentation may keep its ID in every version. `deckId` is that presentation, if any.
 */
export function documentIdErrors(
  file: ImportIds,
  holders: DocumentIdHolder[],
  deckId: number | undefined,
): string[] {
  const ids = deckDocumentIds(file.raw, file.aids)
  return [
    ...duplicateDocumentIds(ids),
    ...ids.flatMap((entry) => {
      const other = otherHolder(holders, entry, { deck: deckId })
      if (!other) return []
      const owner = other.name
        ? `“${other.name}”`
        : other.file != null
          ? 'a supporting document'
          : other.deck === null
            ? 'a lesson plan'
            : other.deck === deckId
              ? 'this presentation'
              : 'another presentation'
      return [`${entry.place}: ${entry.id} already belongs to ${other.kind} of ${owner}`]
    }),
  ]
}

export const documentIdRefusal = (errors: string[]) =>
  `Another document already uses a document ID in these files. Ask whoever made the files. ${TECHNICAL_DETAILS} ${errors.slice(0, 4).join(' · ')}.`

/**
 * Stop a write whose IDs now belong to another document. The upload was checked before, but a lesson
 * plan written earlier in the same upload may have just taken one.
 */
export async function refuseTakenDocumentIds(
  req: PayloadRequest,
  file: ImportIds & Pick<DeckImportSpec, 'title'>,
  deckId: number | undefined,
) {
  const holders = await documentIdHolders(req, deckDocumentIds(file.raw, file.aids))
  const errors = documentIdErrors(file, holders, deckId)
  if (errors.length) throw new APIError(`${file.title}: ${documentIdRefusal(errors)}`, 409)
}
