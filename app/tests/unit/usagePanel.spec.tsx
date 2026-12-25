// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UsagePanel } from '@/components/Manage/UsagePanel'
import type { UsageReport } from '@/lib/usageReport'

vi.mock('@/components/Manage/Accordion', () => ({ usePanelOpen: () => true }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([
  [1, '1 unique user'],
  [0, '0 unique users'],
  [2, '2 unique users'],
  [null, '– unique users'],
])('opens on Week and labels a unique-user count of %s', async (count, label) => {
  const report: UsageReport = {
    description: 'Week of 14 December 2026',
    columns: [
      {
        label: 'This week',
        coverage: '1 week',
        firstWeek: '2026-12-14',
        lastWeek: '2026-12-14',
        uniqueStart: '2026-12-14',
      },
    ],
    siteAdmin: true,
    weeks: [['2026-12-14']],
    school: {
      id: null,
      title: 'Whole school',
      yours: false,
      counts: [count == null ? null : { 'unique-users': count }],
      weekly: [],
      notUsed: { total: 1, unused: 1, opened: 1 },
    },
    subjects: [],
    unusedPlans: [],
    usedLessons: [],
  }
  const fetchReport = vi.fn(async () => Response.json(report))
  vi.stubGlobal('fetch', fetchReport)

  render(<UsagePanel />)

  expect((await screen.findByText(/unique users?$/)).textContent).toBe(` · ${label}`)
  expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')
  expect(fetchReport).toHaveBeenCalledWith('/api/usage-report?period=week', expect.anything())
  expect(
    screen.getByText(
      'For 1 of 1 lesson, no lesson plan or lesson file was downloaded or emailed this week. 1 of those lessons was opened on the lesson page.',
    ),
  ).toBeTruthy()
  expect(screen.queryByText(/each night/)).toBeNull()
})

it.each([
  [
    { total: 953, unused: 925, opened: 2 },
    'For 925 of 953 lessons, no lesson plan or lesson file was downloaded or emailed this week. 2 of those lessons were opened on the lesson page.',
  ],
  [
    { total: 9, unused: 3, opened: 0 },
    'For 3 of 9 lessons, no lesson plan or lesson file was downloaded or emailed this week. None of those lessons were opened on the lesson page.',
  ],
  [
    { total: 9, unused: 0, opened: 0 },
    'For every lesson, a lesson plan or lesson file was downloaded or emailed this week.',
  ],
  [{ total: 0, unused: 0, opened: 0 }, 'There are no lessons to count.'],
])('says in plain words which lessons were not used: %o', async (notUsed, sentence) => {
  const report: UsageReport = {
    description: 'Week of 14 December 2026',
    columns: [
      {
        label: 'This week',
        coverage: '1 week',
        firstWeek: '2026-12-14',
        lastWeek: '2026-12-14',
        uniqueStart: '2026-12-14',
      },
    ],
    siteAdmin: true,
    weeks: [['2026-12-14']],
    school: {
      id: null,
      title: 'Whole school',
      yours: false,
      counts: [{}],
      weekly: [],
      notUsed,
    },
    subjects: [],
    unusedPlans: [],
    usedLessons: [],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(report)),
  )
  render(<UsagePanel />)
  expect(await screen.findByText(sentence)).toBeTruthy()
})

it.each([
  [401, 'Your sign-in has ended. Sign in again, then try once more.'],
  [503, 'The numbers could not be downloaded. Try again.'],
  [200, 'The numbers could not be downloaded. Try again.'],
])(
  'explains a counts download answered with JSON and %i, and saves nothing',
  async (status, text) => {
    const createObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL }))
    const report: UsageReport = {
      description: 'Week of 14 December 2026',
      columns: [],
      siteAdmin: true,
      weeks: [],
      school: {
        id: null,
        title: 'Whole school',
        yours: false,
        counts: [],
        weekly: [],
        notUsed: null,
      },
      subjects: [],
      unusedPlans: [],
      usedLessons: [],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('usage-counts.csv')
          ? Response.json({ errors: [{ message: 'Unauthorized' }] }, { status })
          : Response.json(report),
      ),
    )

    render(<UsagePanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Download week counts (.csv)' }))

    expect((await screen.findByRole('alert')).textContent).toBe(text)
    expect(createObjectURL).not.toHaveBeenCalled()
  },
)
