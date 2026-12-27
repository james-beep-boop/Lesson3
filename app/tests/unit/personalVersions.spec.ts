/**
 * `listPersonalVersions`'s fail-closed branch. Against a real database every plan behind a readable
 * version is readable too (`lessonPlanRead` is any signed-in user), so an unresolved plan cannot be
 * staged there; the integration spec covers everything else. Here the plan read comes back without
 * the plan, and the row must be listed as `unknown` — never treated as "not Official".
 */
import { describe, expect, it, vi } from 'vitest'
import type { PayloadRequest } from 'payload'

import { findSeriesVersions, listPersonalVersions } from '../../src/lib/personalVersions'
import { deckSeries, planSeries } from '../../src/lib/versionSeries'
import type { User } from '../../src/payload-types'

const user = {
  id: 7,
  roles: [],
  assignments: [{ subjectGrade: 3, role: 'editor' }],
} as unknown as User

const version = {
  id: 40,
  title: 'Fractions',
  semver: '1.0.2',
  subjectGrade: 3,
  lessonPlan: 9,
  author: 7,
  meta: { substrand_name: 'Fractions' },
  createdAt: '2026-10-22T10:00:00.000Z',
}

function reqWith(plans: unknown[], versions: unknown[] = [version]) {
  const find = vi.fn(async ({ collection }: { collection: string; select?: unknown }) => ({
    docs: collection === 'lesson-bundle-versions' ? versions : plans,
  }))
  const findByID = vi.fn(async () => ({ name: 'Amina' }))
  return { req: { payload: { find, findByID } } as unknown as PayloadRequest, find, findByID }
}

describe('listPersonalVersions', () => {
  it('reads the caller’s own versions and projects author, so Delete can be decided', async () => {
    const { req, find } = reqWith([{ id: 9, officialVersion: 1 }])
    const [row] = await listPersonalVersions(req, user)
    const versionsQuery = find.mock.calls[0]![0] as unknown as {
      where: unknown
      select: Record<string, unknown>
      overrideAccess: boolean
    }
    // A replaced version (issue 770) is listed in Manage → Replaced plans and presentations instead.
    expect(versionsQuery.where).toEqual({
      and: [{ author: { equals: 7 } }, { replacedAt: { exists: false } }],
    })
    expect(versionsQuery.select.author).toBe(true)
    expect(versionsQuery.overrideAccess).toBe(false)
    expect(row).toMatchObject({ official: 'no', officialVersionId: 1, canDelete: true })
  })

  it('an unreadable plan fails closed: unknown, no Delete, no Official baseline', async () => {
    const { req } = reqWith([])
    const [row] = await listPersonalVersions(req, user)
    expect(row).toMatchObject({
      official: 'unknown',
      officialVersionId: null,
      canDelete: false,
      canEdit: true,
    })
  })

  it('an Official version shows approval and has no Delete or Compare', async () => {
    const curationApprovedAt = '2026-12-27T10:00:00.000Z'
    const { req, find, findByID } = reqWith(
      [{ id: 9, officialVersion: 40 }],
      [{ ...version, curationApprovedAt, curationApprovedBy: 13 }],
    )
    const [row] = await listPersonalVersions(req, user)
    expect(find).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ select: expect.objectContaining({ curationApprovedAt: true }) }),
    )
    expect(find.mock.calls[0]![0].select).not.toHaveProperty('curationApprovedBy')
    expect(row).toMatchObject({
      official: 'yes',
      officialVersionId: null,
      canDelete: false,
      curationApprovedAt,
    })
    expect(row).not.toHaveProperty('curationApprover')
    expect(findByID).not.toHaveBeenCalled()
  })

  it('looks up the approver’s name for a Site administrator', async () => {
    const { req, find, findByID } = reqWith(
      [{ id: 9, officialVersion: 40 }],
      [{ ...version, curationApprovedAt: '2026-12-27T10:00:00.000Z', curationApprovedBy: 13 }],
    )
    const siteAdmin: User = { ...user, roles: ['siteAdmin'] }
    const [row] = await listPersonalVersions(req, siteAdmin)
    expect(find.mock.calls[0]![0].select).toHaveProperty('curationApprovedBy', true)
    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'users', id: 13, select: { name: true } }),
    )
    expect(row.curationApprover).toBe('Amina')
  })

  // ⚑ Distinct from `unknown` (Codex, /simplify review): the plan WAS read and simply has no Official
  // pointer, so the version is known non-Official — deletable — but there is nothing to compare with.
  it('a readable plan with no Official: deletable, no Compare baseline', async () => {
    const { req } = reqWith([{ id: 9, officialVersion: null }])
    const [row] = await listPersonalVersions(req, user)
    expect(row).toMatchObject({ official: 'no', officialVersionId: null, canDelete: true })
  })

  it('uses a presentation’s own Official pointer and version title', async () => {
    const presentation = { id: 9, officialVersion: 40, lessonNumber: 2, title: 'Fractions' }
    const find = vi.fn(async ({ collection }: { collection: string }) => ({
      docs:
        collection === 'deck-versions'
          ? [
              {
                id: 40,
                deck: presentation.id,
                subjectGrade: 3,
                author: 7,
                semver: '1.0.0',
                curationApprovedAt: '2026-12-27T10:00:00.000Z',
                spec: { lesson_title_short: 'Equal parts' },
              },
            ]
          : collection === 'decks'
            ? [presentation]
            : [],
    }))
    const req = { payload: { find } } as unknown as PayloadRequest
    const [row] = await listPersonalVersions(req, user, deckSeries)
    expect(find.mock.calls.map(([query]) => query.collection)).toEqual([
      'deck-versions',
      'decks',
      'favorites',
    ])
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { user: { equals: user.id }, deck: { in: [presentation.id] } },
        overrideAccess: false,
      }),
    )
    expect(row).toMatchObject({
      label: 'Lesson 2 · Equal parts',
      presentationFavorite: { id: null },
      lessonPlanId: null,
      official: 'yes',
      officialVersionId: null,
      canDelete: false,
      curationApprovedAt: '2026-12-27T10:00:00.000Z',
    })
  })
})

describe('Manage version queries', () => {
  it.each([planSeries, deckSeries])(
    'excludes Official $label ids only for cleanup',
    async (series) => {
      const find = vi.fn(async () => ({ docs: [] }))
      const req = { payload: { find } } as unknown as PayloadRequest
      const where = { subjectGrade: { in: [12] } }
      await findSeriesVersions(req, user, series, where, [
        { officialVersion: 21 },
        { officialVersion: null },
        { officialVersion: { id: 22 } },
      ])
      expect(find).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          collection: series.versions,
          where: { and: [where, { replacedAt: { exists: false } }, { id: { not_in: [21, 22] } }] },
        }),
      )

      await listPersonalVersions(req, user, series)
      expect(find).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          collection: series.versions,
          where: { and: [{ author: { equals: user.id } }, { replacedAt: { exists: false } }] },
        }),
      )
    },
  )
})
