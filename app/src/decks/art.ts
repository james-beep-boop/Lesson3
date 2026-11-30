import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { APIError, type PayloadRequest } from 'payload'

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
 * After a newer picture (`keepId`) is stored for this key, delete the older rows for it. Going
 * through the Local API removes their files too. Only the newest row is ever read, so the rest
 * are dead weight that would otherwise pile up on every changed re-upload.
 */
export async function removeReplacedDeckArt(
  req: PayloadRequest,
  lessonPlan: number,
  lessonNumber: number,
  artId: string,
  keepId: number,
) {
  const result = await req.payload.delete({
    collection: 'supporting-files',
    where: {
      and: [
        { lessonPlan: { equals: lessonPlan } },
        { lessonNumber: { equals: lessonNumber } },
        { kind: { equals: 'deck-art' } },
        { title: { equals: artId } },
        { id: { not_equals: keepId } },
      ],
    },
    overrideAccess: true,
    req,
  })
  if (result.errors.length) throw new APIError('Could not remove the previous deck picture.', 500)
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
