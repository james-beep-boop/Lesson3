import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Payload, PayloadRequest, Where } from 'payload'

export const artWhere = ({ lessonPlan, lessonNumber, artId, lessonKeys }: DeckArtKey): Where => ({
  and: [
    { lessonPlan: { equals: lessonPlan } },
    {
      or: [
        { and: [{ lessonNumber: { equals: lessonNumber } }, { lessonKey: { exists: false } }] },
        ...(lessonKeys?.length
          ? [{ and: [{ lessonKey: { in: lessonKeys } }, { lessonNumber: { exists: true } }] }]
          : []),
      ],
    },
    { kind: { equals: 'deck-art' } },
    { title: { equals: artId } },
  ],
})

/** Resolve an art id in the supporting-file store for the deck's lesson. */
export async function findDeckArt(
  req: PayloadRequest,
  lessonPlan: number,
  lessonNumber: number,
  artId: string,
  lessonKeys?: string[],
) {
  const { docs } = await req.payload.find({
    collection: 'supporting-files',
    where: artWhere({ lessonPlan, lessonNumber, artId, lessonKeys }),
    sort: '-id',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
  })
  return docs[0] ?? null
}

/**
 * After a deck upload has committed, delete every picture row older than the newest committed one
 * for each key. Going through the Local API removes their files too. Only the newest row is ever
 * read, so the rest would otherwise pile up on every changed re-upload.
 *
 * ⚑ Call this only after the commit, and without the upload's `req`. Payload unlinks a file as soon
 * as it deletes the row, and a rollback cannot bring the file back. The newest row is read again
 * here, outside the upload's transaction, so only a picture that really committed replaces another
 * (a commit failure the adapter swallowed leaves the old one in place). Every upload cleans every
 * key it names, changed or not, so re-uploading the deck finishes a cleanup that was interrupted.
 */
export async function removeReplacedDeckArt(
  payload: Payload,
  keys: (DeckArtKey & { replaceIds?: number[] })[],
) {
  for (const key of keys) {
    try {
      const { docs } = await payload.find({
        collection: 'supporting-files',
        where: artWhere(key),
        sort: '-id',
        depth: 0,
        limit: 1,
        select: {},
        overrideAccess: true,
      })
      const newest = docs[0]
      if (!newest) continue
      const { errors } = await payload.delete({
        collection: 'supporting-files',
        where: {
          and: [
            artWhere(key),
            { id: { less_than: newest.id } },
            ...(key.replaceIds ? [{ id: { in: key.replaceIds } }] : []),
          ],
        },
        overrideAccess: true,
      })
      if (errors.length) throw new Error(errors.map(({ message }) => message).join('; '))
    } catch (error) {
      // The upload has already committed and the newest picture is in use. The old rows stay until
      // the next upload of this deck, whose cleanup removes them.
      payload.logger.error({ err: error }, `Could not remove replaced deck picture ${key.artId}.`)
    }
  }
}

export type DeckArtKey = {
  lessonPlan: number
  lessonNumber: number
  artId: string
  lessonKeys?: string[]
}

export async function readDeckArt(req: PayloadRequest, filename: string): Promise<Buffer | null> {
  const upload = req.payload.collections['supporting-files'].config.upload
  if (!upload || !upload.staticDir || basename(filename) !== filename) return null
  try {
    return await readFile(join(upload.staticDir, filename))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
