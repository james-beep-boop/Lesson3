// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import {
  DeletedItemsRetention,
  useRestoreAfterDelete,
} from '../../src/components/Manage/DeletedItemsRetention'
import { RecentlyDeleted } from '../../src/components/Manage/RecentlyDeleted'

vi.mock('@payloadcms/ui', () => ({ useConfig: () => ({ config: {} }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function DeleteNotice() {
  return <p>{useRestoreAfterDelete()}</p>
}

it.each([
  [1, '1 day'],
  [7, '7 days'],
  [30, '30 days'],
] as const)(
  'uses the configured retention of %d days in the delete notice and empty state',
  (days, period) => {
    render(
      <DeletedItemsRetention days={days}>
        <DeleteNotice />
        <RecentlyDeleted items={[]} />
      </DeletedItemsRetention>,
    )
    expect(
      screen.getByText(`You can restore it from Manage → Recently deleted for ${period}.`),
    ).toBeTruthy()
    expect(screen.getByText(`Nothing deleted in the last ${period}.`)).toBeTruthy()
  },
)

it('filters by partial title and restores only the matching item', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', request)
  const plan = {
    kind: 'lesson-plans' as const,
    version: null,
    deletedBy: 'Jane',
    deletedAt: '2026-12-01T12:00:00Z',
    daysLeft: 20,
  }
  render(
    <RecentlyDeleted
      items={[
        { ...plan, id: '1', title: 'Fractions' },
        { ...plan, id: '2', title: 'Plant growth' },
      ]}
    />,
  )
  const search = screen.getByRole('searchbox')
  const type = (value: string) => fireEvent.change(search, { target: { value } })
  type(' GRO ')
  expect(screen.getByText('1 of 2')).toBeTruthy()
  expect(screen.queryByText('Fractions')).toBeNull()
  type('')
  expect(screen.getByText('2 of 2')).toBeTruthy()
  expect(screen.getByText('Fractions')).toBeTruthy()

  type('growth')
  fireEvent.click(screen.getByRole('button', { name: 'Restore Plant growth' }))
  expect(await screen.findByText('0 of 1')).toBeTruthy()
  expect(request).toHaveBeenCalledWith('/api/recently-deleted/2/restore', {
    credentials: 'same-origin',
    method: 'POST',
  })
  type('')
  expect(screen.getByText('Fractions')).toBeTruthy()
  expect(screen.queryByText('Plant growth')).toBeNull()
})
