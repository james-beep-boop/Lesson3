// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import {
  DeletedItemsRetention,
  useRestoreAfterDelete,
} from '../../src/components/Manage/DeletedItemsRetention'
import { RecentlyDeleted } from '../../src/components/Manage/RecentlyDeleted'

vi.mock('@payloadcms/ui', () => ({ useConfig: () => ({ config: {} }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }))

afterEach(cleanup)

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
