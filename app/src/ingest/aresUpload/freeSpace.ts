import { stat, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { APIError } from 'payload'

import { ARES_FREE_SPACE_MARGIN_BYTES } from './limits'

/** Where supporting files and presentation pictures are stored (`SupportingFiles` storage root). */
export const fileVolume = () => process.env.ARTIFACT_CACHE_DIR || '/var/cache/lesson3'

async function nearestExisting(directory: string): Promise<string> {
  const info = await stat(directory).catch(() => undefined)
  if (info) return directory
  const parent = dirname(directory)
  return parent === directory ? directory : nearestExisting(parent)
}

// Tests replace these to simulate a full disk.
export const disks = {
  async free(directory: string) {
    const info = await statfs(directory)
    return info.bavail * info.bsize
  },
  async device(directory: string) {
    return (await stat(directory)).dev
  },
}

export function notEnoughSpace(shortBytes: number) {
  const gigabytes = Math.max(1, Math.ceil(shortBytes / 1024 ** 3))
  return new APIError(
    `The server doesn't have enough free space for this upload. It needs about ${gigabytes} GB more.`,
    507,
  )
}

/**
 * Refuses an upload unless the temporary disk can hold `tempBytes` and the file volume
 * `fileBytes`, each with the margin. When both are on one disk, that disk must hold both.
 */
export async function assertFreeSpace(tempBytes: number, fileBytes: number) {
  const disksNeeded = new Map<number, { free: number; need: number }>()
  for (const [directory, bytes] of [
    [tmpdir(), tempBytes],
    [fileVolume(), fileBytes],
  ] as const) {
    const existing = await nearestExisting(directory)
    const device = await disks.device(existing)
    const disk = disksNeeded.get(device) ?? {
      free: await disks.free(existing),
      need: ARES_FREE_SPACE_MARGIN_BYTES,
    }
    disk.need += bytes
    disksNeeded.set(device, disk)
  }
  const short = Math.max(0, ...[...disksNeeded.values()].map(({ free, need }) => need - free))
  if (short > 0) throw notEnoughSpace(short)
}
