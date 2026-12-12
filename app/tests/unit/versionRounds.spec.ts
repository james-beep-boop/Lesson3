/**
 * Issue 770: rounds and replaced versions, the pure parts. The database parts (the replace itself,
 * numbering, hiding, purge) are in tests/int/replaceSeries.int.spec.ts and over HTTP in
 * tests/http/replacedItems.http.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'

import { versionReadAccess } from '../../src/access/versioning'
import { latestRelease, type ReleaseRow } from '../../src/ingest/releaseAncestry'
import { newerReleaseSuggestion } from '../../src/lib/aresReleasePresentation'
import { compareVersionOrder } from '../../src/lib/semver'
import {
  deckSeries,
  planSeries,
  versionRoundNote,
  type VersionSeries,
} from '../../src/lib/versionSeries'
import type { User } from '../../src/payload-types'

describe('versionRoundNote', () => {
  it('labels a version from an older round of its plan or presentation', () => {
    expect(versionRoundNote(planSeries, { round: 1 }, 2)).toBe('Based on an older plan')
    expect(versionRoundNote(deckSeries, { round: 2 }, 3)).toBe('Based on an older presentation')
    // A row made before rounds existed is round 1.
    expect(versionRoundNote(planSeries, {}, 2)).toBe('Based on an older plan')
  })

  it('says nothing for the current round or an unknown parent round', () => {
    expect(versionRoundNote(planSeries, { round: 2 }, 2)).toBeNull()
    expect(versionRoundNote(planSeries, { round: 1 }, 1)).toBeNull()
    expect(versionRoundNote(planSeries, {}, null)).toBeNull()
    expect(versionRoundNote(deckSeries, { round: 1 }, undefined)).toBeNull()
  })

  it('says Replaced for a replaced version, whatever its round', () => {
    const replacedAt = '2026-12-12T00:00:00.000Z'
    expect(versionRoundNote(planSeries, { round: 1, replacedAt }, 2)).toBe('Replaced')
    expect(versionRoundNote(deckSeries, { round: 1, replacedAt }, null)).toBe('Replaced')
  })
})

describe('compareVersionOrder', () => {
  it('orders by round first, then by number', () => {
    const sorted = [
      { round: 2, semver: '1.0.1' },
      { round: 1, semver: '10.0.0' },
      { semver: '2.0.3' },
      { round: 2, semver: '1.0.0' },
      { round: 1, semver: '2.0.10' },
    ].sort(compareVersionOrder)
    expect(sorted.map((v) => `${v.round ?? '-'}:${v.semver}`)).toEqual([
      '-:2.0.3',
      '1:2.0.10',
      '1:10.0.0',
      '2:1.0.0',
      '2:1.0.1',
    ])
    expect(compareVersionOrder({ round: 1, semver: '1.0.0' }, { semver: '1.0.0' })).toBe(0)
  })
})

describe('latestRelease across rounds', () => {
  const release = (id: number, semver: string, round?: number): ReleaseRow => ({
    id,
    semver,
    round,
    source: null,
    author: null,
    substrandId: '10.1',
  })

  it('prefers the newer round over a higher number from an older round', () => {
    const rows = [release(1, '1.0.0'), release(2, '3.0.0', 1), release(3, '1.0.0', 2)]
    expect(latestRelease(rows, '10.1')?.id).toBe(3)
    expect(latestRelease([...rows].reverse(), '10.1')?.id).toBe(3)
    expect(latestRelease([...rows, release(4, '2.0.0', 2)], '10.1')?.id).toBe(4)
  })
})

describe('newerReleaseSuggestion across rounds', () => {
  const version = (id: number, semver: string, round: number, rest: object = {}) => ({
    id,
    semver,
    round,
    createdAt: '2026-12-01T00:00:00.000Z',
    releaseFingerprint: null as string | null,
    aresReleaseDate: null,
    author: null as number | null,
    lineage: [] as number[],
    ...rest,
  })

  it('suggests the new round’s 1.0.0 to a save based on an older round’s 2.0.0', () => {
    const base = version(1, '2.0.0', 1, { releaseFingerprint: 'fp-old' })
    const official = version(2, '1.0.0', 2, { releaseFingerprint: 'fp-new' })
    const own = version(3, '2.0.1', 1, { author: 7, lineage: [1] })
    expect(newerReleaseSuggestion([base, official, own], official, 7)).toEqual({
      ownId: 3,
      ownSemver: '2.0.1',
      officialId: 2,
    })
  })
})

describe('versionReadAccess', () => {
  const notReplaced = { replacedAt: { exists: false } }
  const user = (roles: User['roles'] = []) => ({ id: 5, roles, assignments: [] }) as unknown as User
  const call = (series: VersionSeries, u: User | null, id?: number | string, drafts = 0) => {
    const count = vi.fn(async () => ({ totalDocs: drafts }))
    const req = { user: u, payload: { count } }
    return {
      count,
      result: versionReadAccess(series)({ req, id } as never),
    }
  }

  it('denies anyone signed out', async () => {
    expect(await call(planSeries, null).result).toBe(false)
    expect(await call(deckSeries, null, 3).result).toBe(false)
  })

  it('shows Site administrators everything, replaced or not', async () => {
    const { result, count } = call(planSeries, user(['siteAdmin']), 3)
    expect(await result).toBe(true)
    expect(count).not.toHaveBeenCalled()
  })

  it('hides replaced versions from every list for everyone else', async () => {
    const { result, count } = call(planSeries, user())
    expect(await result).toEqual(notReplaced)
    expect(count).not.toHaveBeenCalled()
  })

  it('opens a replaced version by id only to the owner of a draft on it', async () => {
    const own = call(planSeries, user(), '42', 1)
    expect(await own.result).toBe(true)
    expect(own.count).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'edit-recovery',
        overrideAccess: true,
        where: {
          user: { equals: 5 },
          sourceVersion: { equals: 42 },
          retiredAt: { exists: false },
        },
      }),
    )
    const deck = call(deckSeries, user(), 9, 1)
    expect(await deck.result).toBe(true)
    expect(deck.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user: { equals: 5 }, deckVersion: { equals: 9 }, retiredAt: { exists: false } },
      }),
    )

    expect(await call(planSeries, user(), 42, 0).result).toEqual(notReplaced)
    const junk = call(planSeries, user(), 'not-an-id', 1)
    expect(await junk.result).toEqual(notReplaced)
    expect(junk.count).not.toHaveBeenCalled()
  })
})
