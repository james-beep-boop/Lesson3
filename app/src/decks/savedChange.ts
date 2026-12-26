import type { PayloadRequest } from 'payload'

import { changedParts, findReleaseBase, readLinks, type VersionLink } from '../lib/savedChange'
import { deckSeries, isImportedDeckVersion } from '../lib/versionSeries'
import type { DeckVersion } from '../payload-types'

type LinkedDeckVersion = VersionLink & Partial<Pick<DeckVersion, 'author' | 'semver'>>

const slidesOf = (version: Record<string, unknown>) =>
  (version.spec as DeckVersion['spec'] | undefined)?.slides

/** The change fields of a presentation version (`fields/savedChange.ts`), except the reason. */
export async function deckChange(
  source: LinkedDeckVersion & Record<string, unknown>,
  saved: Record<string, unknown>,
  read: (id: number) => Promise<LinkedDeckVersion | null>,
  readSeries: () => Promise<LinkedDeckVersion[]>,
): Promise<Pick<DeckVersion, 'changedSlides' | 'changeCountUnknown' | 'releaseBase'>> {
  const changed = changedParts(slidesOf(source), slidesOf(saved))
  return {
    changedSlides: changed ?? [],
    changeCountUnknown: changed === null,
    releaseBase: await findReleaseBase<LinkedDeckVersion>(
      source,
      isImportedDeckVersion,
      read,
      readSeries,
    ),
  }
}

/** {@link deckChange} for a save, reading older versions in the save's own transaction. */
export const recordDeckChange = (
  req: PayloadRequest,
  source: LinkedDeckVersion & Record<string, unknown>,
  merged: Record<string, unknown>,
) => deckChange(source, merged, ...readLinks<LinkedDeckVersion>(req, deckSeries, source))
