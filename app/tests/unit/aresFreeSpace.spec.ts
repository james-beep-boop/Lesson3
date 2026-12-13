/** Upload ARES files refuses a ZIP when the server's disks cannot hold it and its files. */
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { assertFreeSpace, disks } from '../../src/ingest/aresUpload/freeSpace'
import { cancelAresUpload, startStagedZip } from '../../src/ingest/aresUpload/stagedZip'

const GB = 1024 ** 3

afterEach(() => {
  vi.restoreAllMocks()
})

function stubDisks(free: number, oneDisk = true) {
  vi.spyOn(disks, 'free').mockResolvedValue(free)
  vi.spyOn(disks, 'device').mockImplementation(async (directory) =>
    oneDisk || directory.startsWith(tmpdir()) ? 1 : 2,
  )
}

describe('free space for a ZIP sent in parts', () => {
  it('refuses start-zip when one disk cannot hold the ZIP, its files and 5 GB more', async () => {
    stubDisks(6 * GB)
    const refused = startStagedZip(901, 'grade.zip', 2 * GB)
    await expect(refused).rejects.toMatchObject({
      status: 507,
      message:
        "The server doesn't have enough free space for this upload. It needs about 3 GB more.",
    })
  })

  it('accepts start-zip with enough room', async () => {
    stubDisks(9 * GB)
    const id = await startStagedZip(902, 'grade.zip', 2 * GB)
    expect(typeof id).toBe('string')
    await cancelAresUpload(902, id)
  })

  it('checks each disk for its own part when the files are on another disk', async () => {
    stubDisks(7.5 * GB, false)
    await expect(assertFreeSpace(2 * GB, 2 * GB)).resolves.toBeUndefined()
    await expect(assertFreeSpace(2 * GB, 3 * GB)).rejects.toMatchObject({
      message: expect.stringContaining('It needs about 1 GB more.'),
    })
  })
})
