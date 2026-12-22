import { describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'
import type { User } from '../../src/payload-types'
import { lessonDetails, readLessonUserNames } from '../../src/lib/lessonDetails'

const user = { id: 7 } as User
const versions = [
  { id: 10, semver: '1.0.0' },
  { id: 11, semver: '1.0.1' },
]
const record = {
  id: 11,
  author: 8,
  sourceVersion: 10,
  createdAt: '2026-10-22T10:00:00.000Z',
  updatedAt: '2026-10-22T11:00:00.000Z',
}

describe('lesson reading details', () => {
  it('returns only display values, with the author’s own name', () => {
    expect(
      lessonDetails({ version: record, names: new Map([[8, 'A teacher']]), versions }),
    ).toEqual({
      versionLabel: '1.0.1',
      savedBy: 'A teacher',
      basedOn: '1.0.0',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    })
  })

  it('never shows another account’s name as the author (the uploader’s, say)', () => {
    // Names were read for the uploader (9) only; the author (8) could not be read.
    const names = new Map<number, string | null>([
      [9, 'The uploader'],
      [8, null],
    ])
    expect(lessonDetails({ version: record, names, versions }).savedBy).toBe('Unavailable')
    expect(lessonDetails({ version: record, names: new Map(), versions }).savedBy).toBe(
      'Unavailable',
    )
  })

  it('does not substitute a source outside the readable plan', () => {
    expect(
      lessonDetails({ version: { ...record, sourceVersion: 99 }, names: new Map(), versions }),
    ).toMatchObject({ basedOn: 'Unavailable' })
  })

  it('names an upload and a first version when there is no author or source', () => {
    expect(
      lessonDetails({
        version: { ...record, author: null, sourceVersion: null },
        names: new Map([[8, 'A teacher']]),
        versions,
      }),
    ).toMatchObject({ savedBy: 'ARES upload', basedOn: 'First version' })
  })
})

describe('lesson page names', () => {
  const account = (id: number, name: string) => ({
    id,
    name,
    email: 'private@example.com',
    roles: ['siteAdmin'],
  })

  it('reads each distinct account once, with the viewer’s access, name only', async () => {
    const findByID = vi.fn(async ({ id }: { id: number }) => account(id, ` Person ${id} `))
    const names = await readLessonUserNames({ findByID } as unknown as Payload, user, [
      8,
      null,
      9,
      8,
      undefined,
    ])
    expect(names).toEqual(
      new Map([
        [8, 'Person 8'],
        [9, 'Person 9'],
      ]),
    )
    expect(findByID.mock.calls.map(([args]) => args)).toEqual([
      expect.objectContaining({
        collection: 'users',
        id: 8,
        overrideAccess: false,
        user,
        depth: 0,
        select: { name: true },
      }),
      expect.objectContaining({
        collection: 'users',
        id: 9,
        overrideAccess: false,
        user,
        depth: 0,
        select: { name: true },
      }),
    ])
  })

  it('keeps an unreadable account as no name and propagates operational failures', async () => {
    const hidden = vi.fn().mockRejectedValue({ status: 403 })
    expect(
      await readLessonUserNames({ findByID: hidden } as unknown as Payload, user, [8]),
    ).toEqual(new Map([[8, null]]))
    const broken = vi.fn().mockRejectedValue(new Error('database unavailable'))
    await expect(
      readLessonUserNames({ findByID: broken } as unknown as Payload, user, [8]),
    ).rejects.toThrow('database unavailable')
  })

  it('reads nothing when there is no account to name', async () => {
    const findByID = vi.fn()
    expect(
      await readLessonUserNames({ findByID } as unknown as Payload, user, [null, undefined]),
    ).toEqual(new Map())
    expect(findByID).not.toHaveBeenCalled()
  })
})
