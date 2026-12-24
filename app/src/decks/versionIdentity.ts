import { sql } from '@payloadcms/db-postgres'
import type { CollectionBeforeChangeHook, PayloadRequest, TextField } from 'payload'

import { systemOnly } from '../access/bundle'
import { ARES_DOCUMENT_KINDS } from '../ingest/contract'
import { MAX_LINEAGE } from '../lib/combine/lineage'
import { ancestorKey } from '../lib/identity/ancestorKey'
import { deckReleaseFingerprint } from '../lib/identity/deckReleaseFingerprint'
import { relId } from '../lib/relId'
import { TECHNICAL_DETAILS } from '../lib/technicalDetails'
import { rowsOf, txDb } from '../lib/txDb'
import type { DeckVersion } from '../payload-types'
import type { DeckImportSpec } from './importFiles'
import {
  DECK_DOCUMENT_KINDS,
  deckDocumentIds,
  duplicateDocumentIds,
  type DeckDocumentId,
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

/**
 * What a file with this saved import's content adds to its document IDs: null for nothing, a
 * `conflict` when a document already has another ID. `stored` is that import, read with hidden
 * fields. Its content is the same as the file's, handouts in the same order included, so a file's
 * handout and the stored row in its place are one handout (issue 1201).
 */
export function newDocumentIds(
  stored: StoredIds,
  file: ImportIds,
): NewDocumentIds | 'conflict' | null {
  const documents: DeckDocuments = {}
  const aids: NewDocumentIds['aids'] = []
  const incoming = (file.raw.documents ?? {}) as DeckDocuments
  for (const kind of DECK_DOCUMENT_KINDS) {
    const id = incoming[kind]
    const saved = stored.spec?.documents?.[kind]
    if (!id || id === saved) continue
    if (saved) return 'conflict'
    documents[kind] = id
  }
  const handouts = (file.aids?.aids ?? []) as { documentId?: string }[]
  for (const [index, { documentId: id }] of handouts.entries()) {
    const row = stored.aids![index]!
    if (!id || id === row.documentId) continue
    if (row.documentId) return 'conflict'
    aids.push({ row: row.id!, id })
  }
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

export type DocumentIdHolder = { id: string; kind: string; deck: number | null; name: string }

/** Every document in Lesson3 that has one of these IDs. A lesson plan's has no `deck`. */
export async function documentIdHolders(
  req: PayloadRequest,
  ids: DeckDocumentId[],
): Promise<DocumentIdHolder[]> {
  if (!ids.length) return []
  const db = await txDb(req)
  const kinds = (prefix: string, names: readonly string[]) =>
    sql.join(
      names.map((kind) => sql`(${kind}, ${documentColumn(prefix, kind)})`),
      sql`, `,
    )
  // `decks` keeps the IDs of a presentation whose version with them was deleted.
  return rowsOf(
    await db.execute(sql`
      SELECT DISTINCT held.id, held.kind, held.deck, held.name FROM (
        SELECT ids.id, ids.kind, NULL::integer AS deck, title AS name
          FROM lesson_bundle_versions,
            LATERAL (VALUES ${kinds('meta_documents', ARES_DOCUMENT_KINDS)}) AS ids(kind, id)
        UNION ALL
        SELECT ids.id, ids.kind, decks.id, title
          FROM decks, LATERAL (VALUES ${kinds('documents', DECK_DOCUMENT_KINDS)}) AS ids(kind, id)
        UNION ALL
        SELECT ids.id, ids.kind, deck_id, decks.title
          FROM deck_versions JOIN decks ON decks.id = deck_id,
            LATERAL (VALUES ${kinds('spec_documents', DECK_DOCUMENT_KINDS)}) AS ids(kind, id)
        UNION ALL
        SELECT document_id, 'Handout', deck_id, decks.title
          FROM deck_versions_aids
          JOIN deck_versions ON deck_versions.id = deck_versions_aids._parent_id
          JOIN decks ON decks.id = deck_id
      ) AS held
      WHERE held.id IN (${sql.join(
        ids.map(({ id }) => sql`${id}`),
        sql`, `,
      )})
    `),
  ) as DocumentIdHolder[]
}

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
    ...ids.flatMap(({ id, kind, place }) => {
      const other = holders.find(
        (held) => held.id === id && (held.deck !== deckId || held.kind !== kind),
      )
      return other ? [`${place}: ${id} already belongs to ${other.kind} of “${other.name}”`] : []
    }),
  ]
}

export const documentIdRefusal = (errors: string[]) =>
  `Another document already uses a document ID in these files. Ask whoever made the files. ${TECHNICAL_DETAILS} ${errors.slice(0, 4).join(' · ')}.`
