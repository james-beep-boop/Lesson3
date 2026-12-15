/**
 * Usage counts (issue 877): a supporting file download is counted by the collection's upload handler
 * only when Payload will send the whole file: the file opens for reading, and no byte range is asked
 * for. The file system is real (a temporary folder); the database reads and the count are faked.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const countUsage = vi.fn(async (..._args: unknown[]) => {})
vi.mock('../../src/lib/usageCounts', async (original) => ({
  ...(await original<typeof import('../../src/lib/usageCounts')>()),
  countUsage: (...args: unknown[]) => countUsage(...args),
}))

import { SupportingFiles } from '../../src/collections/SupportingFiles'

const handler =
  SupportingFiles.upload && SupportingFiles.upload !== true
    ? SupportingFiles.upload.handlers![0]!
    : null
let dir: string
const teacher = { id: 4, collection: 'users' }

const download = (filename: string, headers: Record<string, string> = {}) =>
  handler!(
    {
      user: teacher,
      headers: new Headers(headers),
      payload: {
        collections: { 'supporting-files': { config: { upload: { staticDir: dir } } } },
        find: async () => ({
          docs: [{ kind: 'quick-check', lessonPlan: 5, lessonNumber: null, lessonKey: null }],
        }),
        logger: { error: vi.fn() },
      },
    } as never,
    { params: { filename, collection: 'supporting-files' }, doc: {} as never },
  )

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'usage-files-'))
  await writeFile(join(dir, 'ok.pdf'), 'pdf')
  await writeFile(join(dir, 'locked.pdf'), 'pdf')
  await chmod(join(dir, 'locked.pdf'), 0o000)
  await mkdir(join(dir, 'folder.pdf'))
})
afterAll(async () => {
  await chmod(join(dir, 'locked.pdf'), 0o600)
  await rm(dir, { recursive: true, force: true })
})
beforeEach(() => countUsage.mockClear())

describe('a supporting file download', () => {
  it('counts a whole file that opens, and lets Payload send it', async () => {
    expect(await download('ok.pdf')).toBeUndefined()
    expect(countUsage).toHaveBeenCalledWith(
      expect.anything(),
      teacher,
      'download-quick-check',
      expect.any(Function),
    )
  })

  it.each([['missing.pdf'], ['folder.pdf']])(
    'counts nothing for %s, which cannot be sent',
    async (name) => {
      await download(name)
      expect(countUsage).not.toHaveBeenCalled()
    },
  )

  // Root reads any file whatever its mode, so only a normal user can see the refusal.
  it.skipIf(process.getuid?.() === 0)(
    'counts nothing for a file the app may not read',
    async () => {
      await download('locked.pdf')
      expect(countUsage).not.toHaveBeenCalled()
    },
  )

  it('counts nothing for a byte-range request', async () => {
    await download('ok.pdf', { range: 'bytes=0-1' })
    expect(countUsage).not.toHaveBeenCalled()
  })
})
