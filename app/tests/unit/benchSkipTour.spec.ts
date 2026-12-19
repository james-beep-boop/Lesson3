/**
 * scripts/lib/typing.mjs `skipTour` (issue 964): the bench scripts press "Skip tour" when the welcome
 * tour shows, and carry on when it does not.
 */
import { expect, it, vi } from 'vitest'

import { skipTour } from '../../scripts/lib/typing.mjs'

function fakePage(tourShows: boolean) {
  const click = vi.fn()
  const waitFor = vi.fn(async ({ state }: { state: string }) => {
    if (state === 'visible' && !tourShows) throw new Error('Timeout')
  })
  const getByRole = vi.fn(() => ({ click, waitFor }))
  return { page: { getByRole }, click, getByRole }
}

it('presses Skip tour when the tour shows', async () => {
  const { page, click, getByRole } = fakePage(true)
  expect(await skipTour(page)).toBe(true)
  expect(getByRole).toHaveBeenCalledWith('button', { name: 'Skip tour' })
  expect(click).toHaveBeenCalledOnce()
})

it('carries on when no tour shows', async () => {
  const { page, click } = fakePage(false)
  expect(await skipTour(page, { timeoutMs: 1 })).toBe(false)
  expect(click).not.toHaveBeenCalled()
})
