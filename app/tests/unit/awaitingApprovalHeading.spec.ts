import { describe, expect, it } from 'vitest'

import { awaitingApprovalHeading } from '../../src/lib/teachingGrid'

describe('Manage banner heading (#728)', () => {
  it.each([
    [0, 0, null],
    [1, 0, '1 new account is waiting for your approval'],
    [2, 0, '2 new accounts are waiting for your approval'],
    [0, 1, '1 editing request is waiting for your approval'],
    [0, 4, '4 editing requests are waiting for your approval'],
    [1, 1, '1 new account and 1 editing request are waiting for your approval'],
    [1, 3, '1 new account and 3 editing requests are waiting for your approval'],
    [2, 1, '2 new accounts and 1 editing request are waiting for your approval'],
  ])('%i accounts and %i requests', (accounts, requests, heading) => {
    expect(awaitingApprovalHeading(accounts, requests)).toBe(heading)
  })
})
