// @vitest-environment jsdom
/**
 * Manage → Getting started. The seven setup steps are one list in a fixed order. Each row keeps its
 * link, finished rows stay where they are, and the state is spoken as well as drawn. The panel stays
 * at "7 of 7 done" until someone chooses Hide this.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

const { GettingStartedPanel } = await import('@/components/Manage/GettingStartedPanel')
const { manageStepHref } = await import('@/lib/gettingStarted')

const BACKUP = { backupAt: '2026-12-04T10:00:00.000Z' }
const TWO_DONE = { secondAdmin: '2 Site administrators', backups: BACKUP }
const ALL_DONE = {
  ...TWO_DONE,
  schoolName: 'Kifaru School',
  upload: '1 lesson plan on this site',
  download: 'Marked done',
  teachers: '1 other account',
  subjectAdmins: 'Marked done',
}
const LABELS = [
  'Add a second Site administrator: add them with Add people and let them sign in once. Then, on a computer, open their row in People, tick Site administrator and choose Save access.',
  'Check that backups are running',
  'Set the school name',
  'Upload lesson plans, presentations and documents',
  'Test Word and PDF downloads',
  'Add your teachers',
  'Assign subject-grade admins',
]

const fetchMock = vi.fn(async () => Response.json({ ok: true }))

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  fetchMock.mockClear()
  refresh.mockClear()
})

const panel = () => screen.getByRole('region', { name: /Getting started:/ })
const rows = () => within(panel()).getAllByRole('listitem')
const labelOf = (row: HTMLElement) => row.querySelector('a')?.textContent?.replace(/^[○✓]/, '')
const progressValue = () => Number(panel().querySelector('progress')?.getAttribute('value'))

describe('Getting started rows', () => {
  it('lists the seven steps in order, each linked to its section, finished or not', () => {
    render(<GettingStartedPanel facts={TWO_DONE} />)
    expect(rows().map(labelOf)).toEqual(LABELS)
    expect(screen.queryByRole('link', { name: 'Set up school' })).toBeNull()
    const links = rows().map((row) => row.querySelector('a')?.getAttribute('href'))
    expect(links[2]).toBe(manageStepHref('system.features'))
    expect(links[4]).toBe(manageStepHref('plans'))
    expect(links[6]).toBe(manageStepHref('users.access'))
  })

  it('shows three remaining steps after setup, with the reduced progress count', () => {
    render(<GettingStartedPanel facts={{ secondAdmin: '2 Site administrators' }} setupFinished />)
    expect(screen.getByRole('heading', { name: 'Getting started: 1 of 3 done' })).toBeTruthy()
    expect(rows().map(labelOf)).toEqual([
      'Add a second Site administrator: add them with Add people and let them sign in once. Then, on a computer, open their row in People, tick Site administrator and choose Save access.',
      'Test Word and PDF downloads',
      'Assign subject-grade admins',
    ])
    expect(progressValue()).toBe(1)
    expect(panel().querySelector('p')).toBeNull()
  })

  it('draws an open circle for unfinished steps and a check mark for finished ones, and speaks the state', () => {
    render(<GettingStartedPanel facts={TWO_DONE} />)
    const first = rows()[0]
    expect(first.querySelector('[aria-hidden="true"]')?.textContent).toBe('✓')
    expect(
      within(first).getByRole('link', {
        name: 'Done: Add a second Site administrator: add them with Add people and let them sign in once. Then, on a computer, open their row in People, tick Site administrator and choose Save access.',
      }),
    ).toBeTruthy()

    const third = rows()[2]
    expect(third.querySelector('[aria-hidden="true"]')?.textContent).toBe('○')
    expect(within(third).getByRole('link', { name: 'Not done: Set the school name' })).toBeTruthy()
  })

  it('offers Mark done only on unfinished download and subject-grade administrator rows', () => {
    render(<GettingStartedPanel facts={TWO_DONE} />)
    const download = screen.getByRole('button', { name: 'Mark done: Test Word and PDF downloads' })
    expect(download.className).toContain('btn--quiet')
    expect(download.className).toContain('btn--compact')
    expect(
      within(rows()[4]).getByRole('button', { name: 'Mark done: Test Word and PDF downloads' }),
    ).toBeTruthy()
    expect(
      within(rows()[6]).getByRole('button', { name: 'Mark done: Assign subject-grade admins' }),
    ).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Mark done/ })).toHaveLength(2)
    expect(within(rows()[0]).queryByRole('button')).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide this' })).toBeTruthy()
    expect(panel().querySelector('p')).toBeNull()
  })

  it('marks a step done in place, removes its button and updates the count', async () => {
    render(<GettingStartedPanel facts={TWO_DONE} />)
    expect(screen.getByRole('heading', { name: 'Getting started: 2 of 7 done' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Mark done: Test Word and PDF downloads' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Getting started: 3 of 7 done' })).toBeTruthy(),
    )
    expect(progressValue()).toBe(3)
    expect(rows().map(labelOf)).toEqual(LABELS)
    expect(
      within(rows()[4]).getByRole('link', { name: 'Done: Test Word and PDF downloads' }),
    ).toBeTruthy()
    expect(within(rows()[4]).queryByRole('button')).toBeNull()
    expect(refresh).toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getting-started/mark-done',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ item: 'download' }) }),
    )
  })
})

describe('Getting started completion', () => {
  it('keeps the full checklist at 7 of 7 done, with no Mark done buttons', () => {
    render(<GettingStartedPanel facts={ALL_DONE} />)
    expect(screen.getByRole('heading', { name: 'Getting started: 7 of 7 done' })).toBeTruthy()
    expect(progressValue()).toBe(7)
    expect(rows().map(labelOf)).toEqual(LABELS)
    expect(rows().every((row) => row.textContent?.includes('✓'))).toBe(true)
    expect(screen.queryAllByRole('button', { name: /^Mark done/ })).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Hide this' })).toBeTruthy()
  })

  it('leaves the page only when someone chooses Hide this', async () => {
    render(<GettingStartedPanel facts={ALL_DONE} />)
    fireEvent.click(screen.getByRole('button', { name: 'Hide this' }))
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: /Getting started:/ })).toBeNull(),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getting-started/hide',
      expect.objectContaining({ method: 'POST' }),
    )
  })
})
