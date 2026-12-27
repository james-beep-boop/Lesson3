// @vitest-environment jsdom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import { CandidateList, type CandidateRow } from '@/components/AdminDashboard/CandidateList'

const candidate: CandidateRow = {
  id: 12,
  lessonPlanId: 4,
  officialVersionId: 11,
  label: 'Chemical Bonding',
  semver: '1.0.1',
  sgLabel: 'Chemistry — Grade 10',
  authorName: 'Teacher',
  savedAt: '28 Aug 2026',
  isOfficial: false,
  canDelete: true,
  canEdit: true,
}

afterEach(cleanup)

describe('candidate-version actions by role', () => {
  it('keeps the named return path for a teacher', () => {
    render(
      <CandidateList
        rows={[candidate]}
        emptyText="No versions"
        showAuthor={false}
        showContinueEditing
        searchLabel="Search your saved versions"
      />,
    )

    expect(screen.getByRole('link', { name: 'Continue editing' })).toBeTruthy()
  })

  it('omits the redundant action for an administrator but keeps the title link', () => {
    render(
      <CandidateList
        rows={[candidate]}
        emptyText="No versions"
        showAuthor
        showContinueEditing={false}
        searchLabel="Search versions to delete"
      />,
    )

    expect(screen.queryByRole('link', { name: 'Continue editing' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Chemical Bonding' }).getAttribute('href')).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1',
    )
  })

  // ⚑ `officialVersionId: null` IS REACHABLE, and this pins it as a case rather than a defensive
  // check that reads as dead. `officialByPlan` is `Map<number, number | null>`: the producer drops
  // plans absent from the map (`undefined`) but deliberately KEEPS a pointerless plan, whose saved
  // versions are candidates precisely because no Official pointer excludes them — Repair lists those
  // plans. With no baseline there is nothing to compare against, so the button must be absent rather
  // than linking a comparison with a missing `from`.
  it('offers no comparison for a candidate whose plan has no Official version', () => {
    render(
      <CandidateList
        rows={[{ ...candidate, officialVersionId: null }]}
        emptyText="No versions"
        showAuthor
        showContinueEditing={false}
        searchLabel="Search versions to delete"
      />,
    )

    expect(screen.queryByRole('link', { name: /Compare to Official/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'Chemical Bonding' })).toBeTruthy()
  })

  it('offers the comparison when an Official baseline exists', () => {
    render(
      <CandidateList
        rows={[candidate]}
        emptyText="No versions"
        showAuthor
        showContinueEditing={false}
        searchLabel="Search versions to delete"
      />,
    )

    expect(screen.getByRole('link', { name: /Compare to Official/ }).getAttribute('href')).toBe(
      '/lessons/4/compare?from=11&to=12',
    )
  })
})

// Proposal B (2026-10-22): "Your saved versions" mixes rows the caller may act on differently, so every
// action follows the row's own server-made decision (`lib/personalVersions.ts`).
describe('per-row actions in Your saved versions', () => {
  const renderMine = (row: CandidateRow) =>
    render(
      <CandidateList
        rows={[row]}
        emptyText="No versions"
        showAuthor={false}
        showContinueEditing
        searchLabel="Search your saved versions"
      />,
    )

  it('an own Official version: says Official, keeps editing, offers no Delete and no Compare', () => {
    renderMine({ ...candidate, isOfficial: true, officialVersionId: null, canDelete: false })
    expect(screen.getByText(/Version 1\.0\.1 · Official/)).toBeTruthy()
    expect(screen.queryByText(/Approved by the curation committee/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Continue editing' }).getAttribute('href')).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1',
    )
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('link', { name: /Compare to Official/ })).toBeNull()
  })

  it.each([
    ['lesson-bundle-versions', null, 'Official · Approved by the curation committee'],
    ['deck-versions', 'Amina', 'Official · Approved by the curation committee · Amina'],
  ] as const)('shows approval beside Official for %s', (collection, curationApprover, label) => {
    render(
      <CandidateList
        collection={collection}
        rows={[
          {
            ...candidate,
            isOfficial: true,
            officialVersionId: null,
            canDelete: false,
            curationApprovedAt: '2026-12-27T10:00:00.000Z',
            curationApprover,
          },
        ]}
        emptyText="No versions"
        showAuthor={false}
        showContinueEditing
        searchLabel="Search your saved versions"
      />,
    )
    expect(screen.getByText(`Version 1.0.1 · ${label}`, { exact: false })).toBeTruthy()
  })

  it('a version in a subject-grade the caller can no longer edit opens to read, without edit intent', () => {
    renderMine({ ...candidate, canEdit: false, canDelete: false })
    expect(screen.getByRole('link', { name: 'Chemical Bonding' }).getAttribute('href')).toBe(
      '/admin/collections/lesson-bundle-versions/12',
    )
    expect(screen.queryByRole('link', { name: 'Continue editing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    // Comparing is reading, so it stays.
    expect(screen.getByRole('link', { name: /Compare to Official/ })).toBeTruthy()
  })

  // The fail-closed decision itself is the server's (`versionActions`, tests/unit/personalVersions.spec.ts);
  // here, a row it gave no baseline and no Delete must offer neither and claim nothing.
  it('a row the server gave no baseline and no Delete offers neither, and is not called Official', () => {
    renderMine({ ...candidate, isOfficial: false, officialVersionId: null, canDelete: false })
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('link', { name: /Compare to Official/ })).toBeNull()
    expect(screen.queryByText(/Official$/)).toBeNull()
  })

  it('an ordinary own version offers every action', () => {
    renderMine(candidate)
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Continue editing' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Compare to Official/ })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Search your saved versions' })).toBeTruthy()
  })
})

describe('Your saved presentation versions', () => {
  it.each([
    { semver: '1.0.5', round: 1, notice: true },
    { semver: '1.0.0', round: 2, notice: true },
    { semver: '1.0.0', round: 1, notice: false },
    { semver: '1.0.1', round: 1, notice: false },
  ])(
    'shows a star and notice=$notice for Official $semver in round $round',
    ({ semver, round, notice }) => {
      render(
        <CandidateList
          collection="deck-versions"
          rows={[
            {
              ...candidate,
              lessonPlanId: null,
              presentationFavorite: { id: 7, round: 1, official: { id: 11, semver, round } },
            },
          ]}
          emptyText="No versions"
          showAuthor={false}
          showContinueEditing
          searchLabel="Search your saved presentations"
        />,
      )
      expect(
        screen.getByRole('button', { name: 'Remove from favourites' }).getAttribute('aria-pressed'),
      ).toBe('true')
      const link = screen.queryByRole('link', { name: 'Open the Official version' })
      if (notice) {
        expect(
          screen.getByText(
            `A newer Official version (${semver}) has come out since your favourite (1.0.1).`,
          ),
        ).toBeTruthy()
        expect(link?.getAttribute('href')).toBe('/admin/collections/deck-versions/11')
      } else {
        expect(link).toBeNull()
      }
    },
  )
})
