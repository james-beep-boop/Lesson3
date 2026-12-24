// @vitest-environment jsdom
/** The short messages Manage shows after an action (issue 1116). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Notices, toast } from '@/components/Notices'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  act(() => vi.runAllTimers())
  cleanup()
  vi.useRealTimers()
})

it('announces a message in a live region that was already on the page, then removes it', () => {
  const { container } = render(<Notices />)
  const region = container.querySelector('[aria-live="polite"]')
  expect(region?.textContent).toBe('')

  act(() => toast.success('Document deleted.'))
  expect(region?.textContent).toContain('Document deleted.')

  act(() => vi.advanceTimersByTime(5_000))
  expect(screen.queryByText('Document deleted.')).toBeNull()
})

it('marks an error, keeps it longer than a success, and lets it be closed', () => {
  render(<Notices />)
  act(() => {
    toast.error('Could not save.')
    toast.success('Saved.')
  })
  expect(screen.getByText('Could not save.').parentElement?.className).toContain('notice--error')
  act(() => vi.advanceTimersByTime(5_000))
  expect(screen.queryByText('Saved.')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByText('Could not save.')).toBeNull()
})
