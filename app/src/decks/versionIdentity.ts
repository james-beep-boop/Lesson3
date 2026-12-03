import type { CollectionBeforeChangeHook, TextField } from 'payload'

import { systemOnly } from '../access/bundle'
import { MAX_LINEAGE } from '../lib/combine/lineage'
import { ancestorKey } from '../lib/identity/ancestorKey'
import { deckReleaseFingerprint } from '../lib/identity/deckReleaseFingerprint'
import { relId } from '../lib/relId'
import type { DeckImportSpec } from './importFiles'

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
