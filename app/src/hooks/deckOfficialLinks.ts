import { APIError, type CollectionBeforeValidateHook } from 'payload'

import { deckLinkChangeMessage, deckLinkChanges } from '../decks/linkCheck'
import { relId } from '../lib/relId'
import type { DeckVersion } from '../payload-types'

/**
 * The link check (decks/linkCheck.ts) on every move of a presentation's Official pointer by a
 * signed-in caller: Make Official and a direct `PATCH /api/decks/:id`. The new Official version is
 * compared with the version it was edited from, or, when that version has been deleted since, with
 * the current Official. A version edited from nothing (an ARES import) is not compared: its
 * structure is ARES's. System writes (imports, fixtures) are trusted, as everywhere else.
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
          req,
        })) as DeckVersion | null)
  const candidate = await read(next)
  // A missing version is refused by `guardOfficialPointer`; an import has no source to compare.
  if (!candidate?.sourceVersionKey) return data
  const source = (await read(relId(candidate.sourceVersion))) ?? (await read(current))
  if (!source) return data
  const changes = deckLinkChanges(source.spec, candidate.spec)
  if (changes.length) throw new APIError(deckLinkChangeMessage(changes), 400)
  return data
}
