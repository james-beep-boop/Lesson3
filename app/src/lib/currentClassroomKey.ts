/**
 * Which school key is the current one (issue 1090, SPEC §8).
 *
 * ⚑ KEPT OUTSIDE THE DATABASE ON PURPOSE. A restore, an undo or a go-back puts an older database in
 * place, and with it the key that was current THEN, perhaps one revoked since because it leaked. So the
 * key's row is not enough: the app's data volume, which none of them put back, holds one small file
 * naming the current key, and a key works only while its row is the one the file names. A lost file
 * means no key works, and Classroom Navigator asks to be connected again.
 *
 * The file holds the key's `apiKeyIndex` (Payload's HMAC of the secret), or nothing after a revoke. It
 * is in its own folder: a restore, and the export cache's own cleaning, delete files above it.
 */
import { mkdir, open, readFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { Payload, PayloadRequest } from 'payload'

import { CLASSROOM_KEYS_SLUG } from './classroomManager'
import { syncDirectory } from './supportingFileStorage'

const recordFile = () =>
  join(process.env.ARTIFACT_CACHE_DIR || '/var/cache/lesson3', 'classroom-key', 'current')

/** Name the current key by its `apiKeyIndex`, or none. On disk for good before this returns. */
export async function recordCurrentClassroomKey(apiKeyIndex: string | null): Promise<void> {
  const file = recordFile()
  await mkdir(dirname(file), { recursive: true })
  const handle = await open(`${file}.tmp`, 'w', 0o600)
  try {
    await handle.writeFile(apiKeyIndex ?? '')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(`${file}.tmp`, file)
  await syncDirectory(dirname(file))
}

/** The one key that works now, or null. Throws when that cannot be read. */
export async function currentClassroomKey(
  payload: Payload,
  req?: PayloadRequest,
): Promise<{ id: number; createdAt: string } | null> {
  const apiKeyIndex = await readFile(recordFile(), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  if (!apiKeyIndex) return null
  const { docs } = await payload.find({
    collection: CLASSROOM_KEYS_SLUG,
    where: { apiKeyIndex: { equals: apiKeyIndex } },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
    select: { createdAt: true },
    req,
  })
  return docs[0] ?? null
}
