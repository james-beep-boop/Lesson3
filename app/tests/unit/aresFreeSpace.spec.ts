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
    const refused = startStagedZip(901, 'grade.zip', 2 * GB, undefined, 2 * GB)
    await expect(refused).rejects.toMatchObject({
      status: 507,
      message:
        "The server doesn't have enough free space for this upload. It needs about 3 GB more.",
    })
  })

  it('accepts start-zip with enough room', async () => {
    stubDisks(9 * GB)
    const id = await startStagedZip(902, 'grade.zip', 2 * GB, undefined, 2 * GB)
    expect(typeof id).toBe('string')
    await cancelAresUpload(902, id)
  })

  // A 2 GB ZIP of compressible files that expands to 6 GB, as the browser reads its directory.
  it('refuses start-zip by the expanded size, not the ZIP size, before any part is sent', async () => {
    stubDisks(8 * GB)
    await expect(startStagedZip(903, 'grade.zip', 2 * GB, undefined, 6 * GB)).rejects.toMatchObject(
      {
        status: 507,
        message: expect.stringContaining('It needs about 5 GB more.'),
      },
    )
    stubDisks(8 * GB, false)
    await expect(startStagedZip(904, 'grade.zip', 2 * GB, undefined, 6 * GB)).rejects.toMatchObject(
      { status: 507, message: expect.stringContaining('It needs about 3 GB more.') },
    )
    // Pictures barely compress. Room for the ZIP, its files and the margin is enough.
    stubDisks(9.5 * GB)
    const id = await startStagedZip(905, 'grade.zip', 2 * GB, undefined, 2.5 * GB)
    await cancelAresUpload(905, id)
  })

  // A sender that omits the expanded size, or a browser that can't read the ZIP's directory.
  it('assumes the most a ZIP can expand to when start-zip does not say', async () => {
    // A 2 GB ZIP could expand to the 8 GB limit. The file volume, on its own disk, has 8 GB free.
    stubDisks(8 * GB, false)
    await expect(startStagedZip(907, 'grade.zip', 2 * GB)).rejects.toMatchObject({
      status: 507,
      message: expect.stringContaining('It needs about 5 GB more.'),
    })
    // Deflate expands at most 1032 times, so a 1 MB ZIP needs about 1 GB on the file volume.
    stubDisks(6.5 * GB, false)
    const id = await startStagedZip(908, 'grade.zip', 1024 ** 2)
    await cancelAresUpload(908, id)
    stubDisks(5.9 * GB, false)
    await expect(startStagedZip(909, 'grade.zip', 1024 ** 2)).rejects.toMatchObject({
      status: 507,
    })
  })

  it('refuses start-zip when the files expand past 8 GB, or the expanded size is not a size', async () => {
    stubDisks(100 * GB)
    await expect(startStagedZip(906, 'grade.zip', GB, undefined, 8 * GB + 1)).rejects.toMatchObject(
      { status: 413, message: 'The files expand to more than 8 GB.' },
    )
    for (const expanded of [-1, 1.5, Number.NaN])
      await expect(startStagedZip(906, 'grade.zip', GB, undefined, expanded)).rejects.toMatchObject(
        { status: 400 },
      )
  })

  it('checks each disk for its own part when the files are on another disk', async () => {
    stubDisks(7.5 * GB, false)
    await expect(assertFreeSpace(2 * GB, 2 * GB)).resolves.toBeUndefined()
    await expect(assertFreeSpace(2 * GB, 3 * GB)).rejects.toMatchObject({
      message: expect.stringContaining('It needs about 1 GB more.'),
    })
  })
})
