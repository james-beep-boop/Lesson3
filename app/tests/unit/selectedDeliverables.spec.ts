/**
 * The lesson page's one read of the selected version (issues 963, 1015, `lib/selectedDeliverables`).
 *
 * The page picks the version from the caller's version list, then reads that one version once: the
 * strip's two groups, whole, and the other fields the page uses. If the version stopped being readable in between (another version was made
 * Official, so a Teacher can no longer read the old one; or it was deleted), the page must load again
 * and choose from a fresh list, not answer 404 for a plan the reader can still open.
 *
 * Fully faked `payload` (no DB, no Payload boot), so it runs in `test:unit`.
 */
import { describe, expect, it, vi } from 'vitest'

import { versionDeliverables } from '../../src/generator/adapter.js'
import {
  lessonPageHref,
  readSelectedVersion,
  selectedVersionSelect,
} from '../../src/lib/selectedDeliverables.js'

const user = { id: 1, collection: 'users' } as never

const groups = {
  finalExplanation: { instructions: 'Explain.', sections: [{ id: 'r1', prompt: 'Why?' }] },
  summaryTable: {},
}

/** Next's `redirect` throws an error whose digest carries the address; `undefined` when none. */
async function redirectedTo(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run()
    return undefined
  } catch (e) {
    const digest = String((e as { digest?: unknown }).digest ?? '')
    if (!digest.startsWith('NEXT_REDIRECT')) throw e
    return digest.split(';')[2]
  }
}

describe('the selected version’s documents', () => {
  it('are read with the caller’s access, groups whole, and decided as before', async () => {
    const record = { id: 5, ...groups, author: 3, updatedAt: '2026-12-19T08:00:00.000Z' }
    const findByID = vi.fn().mockResolvedValue(record)
    const { version, deliverables: tags } = await readSelectedVersion({ findByID } as never, {
      versionId: 5,
      user,
      pageHref: '/lessons/9',
    })
    expect(version).toBe(record)
    expect(tags).toEqual(versionDeliverables(groups as never))
    expect(tags).toContain('finalExplanation')
    expect(tags).not.toContain('summaryTable')
    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'lesson-bundle-versions',
        id: 5,
        overrideAccess: false,
        user,
        select: selectedVersionSelect,
      }),
    )
    // The groups stay whole (the ⚑ in lib/selectedDeliverables), and the page's other fields ride along.
    expect(selectedVersionSelect).toMatchObject({
      finalExplanation: true,
      summaryTable: true,
      lessons: { id: true, lessonId: true, number: true, title: true },
      lessonKeys: true,
      meta: { substrand_id: true },
      author: true,
      sourceVersion: true,
      createdAt: true,
      updatedAt: true,
    })
    expect(findByID).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no longer readable (another version was made Official)', 404],
    ['refused', 403],
  ])('load the page again when the version is %s', async (_label, status) => {
    const findByID = vi.fn().mockRejectedValue({ status })
    const pageHref = lessonPageHref(9, { presentation: '12', planVersion: '4' })
    expect(
      await redirectedTo(() =>
        readSelectedVersion({ findByID } as never, { versionId: 5, user, pageHref }),
      ),
    ).toBe('/lessons/9?presentation=12&planVersion=4')
  })

  it('still fail on a real error', async () => {
    const findByID = vi.fn().mockRejectedValue(new Error('connection lost'))
    await expect(
      readSelectedVersion({ findByID } as never, {
        versionId: 5,
        user,
        pageHref: '/lessons/9',
      }),
    ).rejects.toThrow('connection lost')
  })
})

describe('the page address it loads again', () => {
  it.each([
    [{}, '/lessons/9'],
    [{ version: undefined }, '/lessons/9'],
    [{ version: '5' }, '/lessons/9?version=5'],
    [{ version: ['5', '6'] }, '/lessons/9?version=5&version=6'],
    [{ presentation: '12', planVersion: '4' }, '/lessons/9?presentation=12&planVersion=4'],
    [{ version: 'a b&c' }, '/lessons/9?version=a+b%26c'],
  ])('keeps the query %j', (searchParams, href) => {
    expect(lessonPageHref(9, searchParams)).toBe(href)
  })
})
