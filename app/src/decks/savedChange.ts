import type { PayloadRequest } from 'payload'

import { changedParts, findReleaseBase, type VersionLink } from '../lib/savedChange'
import { isImportedDeckVersion } from '../lib/versionSeries'
import type { DeckVersion } from '../payload-types'

type LinkedDeckVersion = VersionLink &
  Partial<Pick<DeckVersion, 'releaseFingerprint' | 'author' | 'semver'>>

const slidesOf = (version: Record<string, unknown>) =>
  (version.spec as DeckVersion['spec'] | undefined)?.slides

/** The change fields of a presentation version (`fields/savedChange.ts`), except the reason. */
export async function deckChange(
  source: LinkedDeckVersion & Record<string, unknown>,
  saved: Record<string, unknown>,
  read: (id: number) => Promise<LinkedDeckVersion | null>,
): Promise<Pick<DeckVersion, 'changedSlides' | 'changeCountUnknown' | 'releaseBase'>> {
  const changed = changedParts(slidesOf(source), slidesOf(saved))
  return {
    changedSlides: changed ?? [],
    changeCountUnknown: changed === null,
    releaseBase: await findReleaseBase<LinkedDeckVersion>(source, isImportedDeckVersion, read),
  }
}

/** {@link deckChange} for a save, reading older versions in the save's own transaction. */
export const recordDeckChange = (
  req: PayloadRequest,
  source: LinkedDeckVersion & Record<string, unknown>,
  merged: Record<string, unknown>,
) =>
  deckChange(source, merged, (id) =>
    req.payload.findByID({
      collection: 'deck-versions',
      id,
      depth: 0,
      select: {
        releaseFingerprint: true,
        author: true,
        semver: true,
        sourceVersion: true,
        releaseBase: true,
      },
      overrideAccess: true,
      disableErrors: true,
      req,
    }),
  )
