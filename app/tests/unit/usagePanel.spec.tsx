// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UsagePanel } from '@/components/Manage/UsagePanel'
import type { UsageReport } from '@/lib/usageReport'

vi.mock('@payloadcms/ui', () => ({ useConfig: () => ({ config: { routes: { api: '/api' } } }) }))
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
  expect(screen.getByText(/1 of 1 lesson\.( |$)/).textContent).toContain(
    '1 was expanded on the page.',
  )
  expect(screen.queryByText(/each night/)).toBeNull()
})
