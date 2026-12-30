// @vitest-environment happy-dom
/**
 * Set up this school, step 5 (the summary), as a finished setup shows it (issue 1424): an empty
 * school name reads "Not recorded", the teacher count says where it came from, and there is one
 * Manage button.
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { SetupStatus } from '@/ingest/schoolSetup/status'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
// The teachers step pulls in a stylesheet the test runner can't load. It isn't shown here.
vi.mock('@/components/Manage/TeacherImportPanel', () => ({ TeacherCsvImport: () => null }))

const { SetupSteps } = await import('@/app/(frontend)/setup/SetupSteps')

afterEach(() => cleanup())

const finished = {
  finished: true,
  skipped: false,
  state: 'ready',
  planCount: 1,
  deckCount: 1,
  teachers: 3,
  progress: 'Teaching materials ready',
  done: 2,
  total: 2,
  failedCount: 0,
  notPreparedCount: 0,
} as unknown as SetupStatus

function renderSummary(school: string | null) {
  render(
    <SetupSteps
      status={finished}
      school={school}
      code={null}
      installation={null}
      version="1.0.0"
      creator={null}
      setupAt={null}
      backups={null}
      backupSummary=""
    />,
  )
}

it('reads "Not recorded" for an empty school name, not a blank', () => {
  renderSummary('')
  const school = document.querySelector('dl dt')?.nextElementSibling
  expect(school?.textContent).toBe('Not recorded')
})

it('names the teacher count as the list upload’s, and gives one Manage button', () => {
  renderSummary('Test School')
  expect(screen.getByText('Teachers added from a list')).toBeTruthy()
  expect(screen.queryByText('Teachers added')).toBeNull()
  const summary = screen.getByRole('article')
  expect(within(summary).getAllByRole('link', { name: /Manage/ })).toHaveLength(1)
  expect(within(summary).getByRole('link', { name: 'Go to Manage' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Back to Manage' })).toBeNull()
})
