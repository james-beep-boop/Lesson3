import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Payload, PayloadRequest } from 'payload'

/** Resolve an art id in the supporting-file store for the deck's lesson. */
export async function findDeckArt(
  req: PayloadRequest,
  lessonPlan: number,
  lessonNumber: number,
  artId: string,
) {
  const { docs } = await req.payload.find({
    collection: 'supporting-files',
    where: {
      and: [
        { lessonPlan: { equals: lessonPlan } },
        { lessonNumber: { equals: lessonNumber } },
        { kind: { equals: 'deck-art' } },
        { title: { equals: artId } },
      ],
    },
    sort: '-id',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
  })
  return docs[0] ?? null
}

/**
 * After an upload that stored a newer picture (`keepId`) has committed, delete the older rows for
 * the same key. Going through the Local API removes their files too. Only the newest row is ever
 * read, so the rest would otherwise pile up on every changed re-upload.
 *
 * ⚑ Call this only after the commit, and without the upload's `req`. Payload unlinks a file as soon
 * as it deletes the row, and a rollback cannot bring the file back. This runs in its own
 * transaction, and `less_than` never touches a row newer than the one this upload stored.
 */
export async function removeReplacedDeckArt(payload: Payload, replaced: ReplacedDeckArt[]) {
  for (const { lessonPlan, lessonNumber, artId, keepId } of replaced) {
    try {
      const { errors } = await payload.delete({
        collection: 'supporting-files',
        where: {
          and: [
            { lessonPlan: { equals: lessonPlan } },
            { lessonNumber: { equals: lessonNumber } },
            { kind: { equals: 'deck-art' } },
            { title: { equals: artId } },
            { id: { less_than: keepId } },
          ],
        },
        overrideAccess: true,
      })
      if (errors.length) throw new Error(errors.map(({ message }) => message).join('; '))
    } catch (error) {
      // The upload has already committed and the newest picture is in use. The old rows stay until
      // the next changed upload of this picture, whose cleanup also removes them.
      payload.logger.error({ err: error }, `Could not remove the replaced deck picture ${artId}.`)
    }
  }
}

export type ReplacedDeckArt = {
  lessonPlan: number
  lessonNumber: number
  artId: string
  keepId: number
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
