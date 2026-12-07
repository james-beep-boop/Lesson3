import { APIError, type CollectionBeforeValidateHook } from 'payload'

import { deckLinkChangeMessage, deckLinkChanges } from '../decks/linkCheck'
import { relId } from '../lib/relId'
import type { DeckVersion } from '../payload-types'

/**
 * The link check (decks/linkCheck.ts) on every move of a presentation's Official pointer by a
 * signed-in caller: Make Official and a direct `PATCH /api/decks/:id`. Structure only comes from
 * ARES, so the new Official version is compared with the ARES import it descends from: the end of
 * its `sourceVersion` chain, when that version is an import (it has a `releaseFingerprint`, which
 * only an import gets). Comparing with the import, not the direct source, also catches a link
 * change made by an older edit further up the chain. When the chain ends anywhere else (a version
 * whose source was deleted, or an import made before fingerprints existed), the version is
 * compared with the current Official instead. An import itself is not compared: its structure is
 * ARES's. System writes (imports, fixtures) are trusted, as everywhere else.
 *
 * Save as new version refuses the same changes when it saves; this catches a version saved before
 * that rule existed (owner decision 2026-12-07), when administrators could still change structure.
 */
export const checkOfficialDeckLinks: CollectionBeforeValidateHook = async ({
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (operation !== 'update' || !req.user || !data || !('officialVersion' in data)) return data
  const next = relId(data.officialVersion)
  const current = relId(originalDoc?.officialVersion)
  if (next == null || next === current) return data

  const read = async (id: number | null) =>
    id == null
      ? null
      : ((await req.payload.findByID({
          collection: 'deck-versions',
          id,
          depth: 0,
          overrideAccess: true,
          disableErrors: true,
          showHiddenFields: true,
          req,
        })) as DeckVersion | null)
  const candidate = await read(next)
  // A missing version is refused by `guardOfficialPointer`.
  if (!candidate) return data

  // Back along the `sourceVersion` chain to where it starts.
  let root = candidate
  const seen = new Set([candidate.id])
  let parent = await read(relId(root.sourceVersion))
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id)
    root = parent
    parent = await read(relId(root.sourceVersion))
  }
  const imported = Boolean(root.releaseFingerprint)
  if (imported && root.id === candidate.id) return data
  const reference = imported ? root : await read(current)
  if (!reference) return data
  const changes = deckLinkChanges(reference.spec, candidate.spec)
  if (changes.length) throw new APIError(deckLinkChangeMessage(changes), 400)
  return data
}
