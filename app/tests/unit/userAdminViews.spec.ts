import { expect, it } from 'vitest'

import UserPage from '@/app/(payload)/admin/collections/users/[id]/page'
import { Users } from '@/collections/Users'

it('redirects user page URLs to Accounts and keeps the shared document view available to drawers', () => {
  expect(UserPage).toThrow(
    expect.objectContaining({ digest: 'NEXT_REDIRECT;replace;/manage?open=users.accounts;307;' }),
  )
  expect(Users.admin?.components?.views?.edit).toBeUndefined()
})
