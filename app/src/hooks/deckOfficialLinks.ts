import { APIError, type CollectionBeforeValidateHook } from 'payload'

import { deckLinkChangeMessage, deckLinkChanges } from '../decks/linkCheck'
import { relId } from '../lib/relId'
import type { DeckVersion } from '../payload-types'

/**
 * The link check (decks/linkCheck.ts) on every move of a presentation's Official pointer by a
 * signed-in caller: Make Official and a direct `PATCH /api/decks/:id`. The new Official is compared
 * with the current Official, not with the version it was edited from (owner decision 2026-12-07):
 * a text-only edit of an older version that changed a link would otherwise make that link live.
 * Matching the current Official moves nothing teachers have now. A deck with no Official yet has
 * nothing to compare. An ARES import (it has a `releaseFingerprint`) is not compared: its structure
 * is ARES's. System writes (imports, fixtures) are trusted, as everywhere else.
 *
 * Save as new version refuses the same changes when it saves; this catches a version saved before
 * that rule existed, when administrators could still change structure.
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
  if (next == null || next === current || current == null) return data

  const read = async (id: number) =>
    (await req.payload.findByID({
      collection: 'deck-versions',
      id,
      depth: 0,
      overrideAccess: true,
      disableErrors: true,
      showHiddenFields: true,
      req,
    })) as DeckVersion | null
  const candidate = await read(next)
  // A missing version is refused by `guardOfficialPointer`.
  if (!candidate || candidate.releaseFingerprint) return data
  const live = await read(current)
  if (!live) return data

  const changes = deckLinkChanges(live.spec, candidate.spec)
  if (changes.length) throw new APIError(deckLinkChangeMessage(changes), 400)
  return data
}
