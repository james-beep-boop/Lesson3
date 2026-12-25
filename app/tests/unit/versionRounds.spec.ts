/**
 * Issue 770: rounds and replaced versions, the pure parts. The database parts (the replace itself,
 * numbering, hiding, purge) are in tests/int/replaceSeries.int.spec.ts and over HTTP in
 * tests/http/replacedItems.http.spec.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { canDeleteVersionDoc, deletableVersionsWhere } from '../../src/access/versioning'
import { latestRelease, type ReleaseRow } from '../../src/ingest/releaseAncestry'
import { newerReleaseSuggestion } from '../../src/lib/aresReleasePresentation'
import { hasUnsavedWork } from '../../src/lib/editRecovery/kernel'
import { compareVersionOrder } from '../../src/lib/semver'
import {
  allowDraftBaseRead,
  draftBaseReadContext,
  versionReadAccess,
} from '../../src/lib/versionReadAccess'
import {
  deckSeries,
  planSeries,
  versionRoundNote,
  type VersionSeries,
} from '../../src/lib/versionSeries'
import type { User } from '../../src/payload-types'

// The draft exception asks the recovery table; the rule around it is what is tested here.
vi.mock('../../src/lib/editRecovery/kernel', () => ({ hasUnsavedWork: vi.fn() }))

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

  it('finds the replaced release in the history when the teacher cannot read it', () => {
    const base = version(1, '2.0.0', 1, { releaseFingerprint: 'fp-old' })
    const official = version(2, '1.0.0', 2, { releaseFingerprint: 'fp-new' })
    const own = version(3, '2.0.1', 1, { author: 7, lineage: [1] })
    // The teacher's readable list has no 2.0.0: an upload replaced it.
    expect(newerReleaseSuggestion([official, own], official, 7)).toBeNull()
    expect(newerReleaseSuggestion([official, own], official, 7, [base, official])).toEqual({
      ownId: 3,
      ownSemver: '2.0.1',
      officialId: 2,
    })
  })
})

describe('versionReadAccess', () => {
  const notReplaced = { replacedAt: { exists: false } }
  const scope = (id: number) => ({ subjectGrade: { in: [id] } })
  const normal = (series: VersionSeries, id: number, scopeId?: number) => ({
    and: [
      notReplaced,
      {
        or: [
          { [`${series.parentKey}.officialVersion`]: { equals: id } },
          ...(scopeId == null ? [] : [scope(scopeId)]),
        ],
      },
    ],
  })
  const withDraft = (series: VersionSeries, id: number, scopeId: number) => ({
    or: [normal(series, id, scopeId), scope(scopeId)],
  })
  const user = (
    roles: User['roles'] = [],
    assignments: { subjectGrade: number; role: 'editor' | 'subjectAdmin' }[] = [],
  ) => ({ id: 5, collection: 'users', roles, assignments }) as unknown as User
  const editor = () => user([], [{ subjectGrade: 11, role: 'editor' }])
  const drafts = vi.mocked(hasUnsavedWork)
  beforeEach(() => {
    drafts.mockReset()
    drafts.mockResolvedValue(true)
  })
  type Req = { payloadAPI: string; context: Record<string, unknown>; pathname?: string }
  const payload = {
    config: { routes: { admin: '/admin' } },
    find: vi.fn().mockResolvedValue({ docs: [{ officialVersion: 70 }, { officialVersion: 71 }] }),
  }
  /** A Local API read made by the page at `pathname` (Payload's `initReq` gives it the page path). */
  const page = (pathname?: string, context: Record<string, unknown> = {}): Req => ({
    payloadAPI: 'local',
    context,
    ...(pathname === undefined ? {} : { pathname }),
  })
  /** A read as the admin editor view of this very version makes it, unless another is given. */
  const call = (
    series: VersionSeries,
    u: User | null,
    id?: number | string,
    req: Req = page(`/admin/collections/${series.versions}/${id}`),
  ) => versionReadAccess(series)({ req: { ...req, payload, user: u }, id } as never)
  const rest = (named?: unknown) => {
    const req: Req = { payloadAPI: 'REST', context: {} }
    if (named !== undefined) allowDraftBaseRead(req as never, named)
    return req
  }

  it('denies anyone signed out', async () => {
    expect(await call(planSeries, null)).toBe(false)
    expect(await call(deckSeries, null, 3)).toBe(false)
    await expect(call(deckSeries, null, 3, rest())).rejects.toMatchObject({ status: 401 })
  })

  it('shows Site administrators everything, replaced or not', async () => {
    expect(await call(planSeries, user(['siteAdmin']), 3)).toBe(true)
    expect(drafts).not.toHaveBeenCalled()
  })

  it.each([planSeries, deckSeries])(
    'lists only Official versions and grants editing access within its scope ($versions)',
    async (series) => {
      const official = {
        and: [
          { id: { in: [70, 71] } },
          { [`${series.parentKey}.officialVersion`]: { in: [70, 71] } },
        ],
      }
      expect(await call(series, user())).toEqual({ and: [notReplaced, { or: [official] }] })
      expect(await call(series, editor())).toEqual({
        and: [notReplaced, { or: [official, scope(11)] }],
      })
      expect(payload.find).toHaveBeenLastCalledWith(
        expect.objectContaining({
          collection: series.parent,
          overrideAccess: false,
          select: { officialVersion: true },
        }),
      )
      expect(drafts).not.toHaveBeenCalled()
    },
  )

  it('opens a replaced version by id only for a draft holding work, within current editing access', async () => {
    expect(await call(planSeries, editor(), '42')).toEqual(withDraft(planSeries, 42, 11))
    expect(drafts).toHaveBeenLastCalledWith(expect.anything(), {
      userId: 5,
      sourceVersionId: 42,
      collection: planSeries.versions,
    })
    const admin = user([], [{ subjectGrade: 12, role: 'subjectAdmin' }])
    expect(await call(deckSeries, admin, 9)).toEqual(withDraft(deckSeries, 9, 12))
    expect(drafts).toHaveBeenLastCalledWith(expect.anything(), {
      userId: 5,
      sourceVersionId: 9,
      collection: deckSeries.versions,
    })
  })

  it('gives no exception for an empty or retired draft, or without editing access', async () => {
    drafts.mockResolvedValue(false)
    expect(await call(planSeries, editor(), 42)).toEqual(normal(planSeries, 42, 11))
    drafts.mockResolvedValue(true)
    // A Teacher with no editing access anywhere: the recovery table is not even asked.
    expect(await call(planSeries, user(), 42)).toEqual(normal(planSeries, 42))
    expect(await call(planSeries, editor(), 'not-an-id')).toEqual({ id: { equals: 0 } })
    expect(drafts).toHaveBeenCalledTimes(1)
  })

  // Review of #795, R1: the exception is the editor's, not every by-id read's.
  it('gives no exception to a REST or GraphQL read the editor did not name', async () => {
    // The native GET /api/<versions>/:id, an export, a download, the stored-version preview.
    expect(await call(planSeries, editor(), 42, rest())).toEqual(normal(planSeries, 42, 11))
    expect(await call(deckSeries, editor(), 9, rest())).toEqual(normal(deckSeries, 9, 11))
    expect(await call(planSeries, editor(), 42, { payloadAPI: 'GraphQL', context: {} })).toEqual(
      normal(planSeries, 42, 11),
    )
    // Named for another version: the combined-with side, say, never the draft base.
    expect(await call(planSeries, editor(), 42, rest(43))).toEqual(normal(planSeries, 42, 11))
    expect(drafts).not.toHaveBeenCalled()
  })

  // Review of #795, R1, the Local API half: every server-rendered page reads with it, so the API
  // alone is not the editor view.
  it('gives no exception to a Local API read from any page but the editor view of that version', async () => {
    for (const req of [
      page(),
      page('/'),
      page('/lessons/3'),
      page('/manage'),
      page('/messages'),
      // A different Local API page whose pathname merely ends in the editor URL is not that view.
      page(`/lessons/3/admin/collections/${planSeries.versions}/42`),
      // The editor view of another version, of the other series at the same id, a sub-view.
      page(`/admin/collections/${planSeries.versions}/43`),
      page(`/admin/collections/${deckSeries.versions}/42`),
      page(`/admin/collections/${planSeries.versions}/42/api`),
      page(`/admin/collections/${planSeries.versions}/142`),
      // The editor's URL asked for over REST is the native read, not the page.
      { payloadAPI: 'REST', context: {}, pathname: `/admin/collections/${planSeries.versions}/42` },
    ]) {
      expect(await call(planSeries, editor(), 42, req), JSON.stringify(req)).toEqual(
        normal(planSeries, 42, 11),
      )
    }
    expect(
      await call(
        deckSeries,
        editor(),
        42,
        page(`/lessons/3/admin/collections/${deckSeries.versions}/42`),
      ),
    ).toEqual(normal(deckSeries, 42, 11))
    expect(drafts).not.toHaveBeenCalled()
  })

  it('gives the exception to the editor view, with or without a trailing slash, and its controls', async () => {
    const grant = withDraft(planSeries, 42, 11)
    const view = `/admin/collections/${planSeries.versions}/42`
    expect(await call(planSeries, editor(), 42, page(view))).toEqual(grant)
    expect(await call(planSeries, editor(), 42, page(`${view}/`))).toEqual(grant)
    // The editor view's controls read with `payload` and no request: they name the version instead.
    expect(await call(planSeries, editor(), 42, page(undefined, draftBaseReadContext(42)))).toEqual(
      grant,
    )
    expect(await call(planSeries, editor(), 42, page('/', draftBaseReadContext(43)))).toEqual(
      normal(planSeries, 42, 11),
    )
  })

  it('gives the exception to the one version an editor operation names, still only for a draft', async () => {
    const grant = withDraft(planSeries, 42, 11)
    expect(await call(planSeries, editor(), 42, rest(42))).toEqual(grant)
    expect(await call(planSeries, editor(), '42', rest('42'))).toEqual(grant)
    drafts.mockResolvedValue(false)
    expect(await call(planSeries, editor(), 42, rest(42))).toEqual(normal(planSeries, 42, 11))
    // Naming a version never helps someone without editing access.
    drafts.mockResolvedValue(true)
    expect(await call(planSeries, user(), 42, rest(42))).toEqual(normal(planSeries, 42))
  })
})

describe('replaced versions are not deletable by any person', () => {
  const siteAdmin = {
    id: 1,
    collection: 'users',
    roles: ['siteAdmin'],
    assignments: [],
  } as unknown as User
  const subjectAdmin = {
    id: 2,
    collection: 'users',
    roles: [],
    assignments: [{ subjectGrade: 11, role: 'subjectAdmin' }],
  } as unknown as User
  const editor = {
    id: 3,
    collection: 'users',
    roles: [],
    assignments: [{ subjectGrade: 11, role: 'editor' }],
  } as unknown as User
  const notReplaced = { replacedAt: { exists: false } }

  it('keeps every delete grant to versions that are not replaced', () => {
    expect(deletableVersionsWhere(siteAdmin)).toEqual(notReplaced)
    expect(deletableVersionsWhere(subjectAdmin)).toEqual({
      and: [notReplaced, { or: [{ subjectGrade: { in: [11] } }] }],
    })
    expect(deletableVersionsWhere(editor)).toEqual({
      and: [
        notReplaced,
        { or: [{ and: [{ subjectGrade: { in: [11] } }, { author: { equals: 3 } }] }] },
      ],
    })
    expect(deletableVersionsWhere({ id: 4, roles: [], assignments: [] } as never)).toBe(false)
  })

  it('refuses the per-document check for a replaced version, for every role', () => {
    const replaced = { subjectGrade: 11, author: 3, replacedAt: '2026-12-12T00:00:00.000Z' }
    for (const who of [siteAdmin, subjectAdmin, editor]) {
      expect(canDeleteVersionDoc(who, replaced)).toBe(false)
      expect(canDeleteVersionDoc(who, { ...replaced, replacedAt: null })).toBe(true)
    }
  })
})
