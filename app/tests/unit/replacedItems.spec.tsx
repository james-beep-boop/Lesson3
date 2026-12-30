// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ReplacedItems } from '../../src/components/Manage/ReplacedItems'
import type { ReplacedItem } from '../../src/lib/replacedItems'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const plan: ReplacedItem = {
  id: 1,
  kind: 'lesson-bundle-versions',
  title: 'Fractions',
  version: '1.0.0',
  replacedAt: '2026-12-01T12:00:00Z',
  daysLeft: 365,
  subjectGrade: 'Mathematics — Grade 10',
  href: '/lessons/1?version=1',
}
const presentation: ReplacedItem = {
  ...plan,
  kind: 'deck-versions',
  title: 'Fractions slides',
  href: '/admin/collections/deck-versions/1',
}
const other = { ...plan, id: 2, title: 'Decimals', href: '/lessons/2?version=2' }
const search = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
const enterPassword = () =>
  fireEvent.change(screen.getByLabelText('Enter your current password to delete'), {
    target: { value: 'current-password' },
  })

it('deletes the visible selection across both tables with one request', async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ ok: true, deleted: 2 }),
  )
  vi.stubGlobal('fetch', request)
  render(<ReplacedItems items={[plan, presentation, other]} />)
  expect(screen.getByRole('heading', { name: 'Lesson plans (2)' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Presentations (1)' })).toBeTruthy()
  expect(screen.getAllByText('Version 1.0.0')).toHaveLength(3)
  expect(screen.getAllByRole('link', { name: 'Open' })).toHaveLength(3)
  expect(screen.queryByRole('button', { name: /^Delete now|^Empty/ })).toBeNull()

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Decimals version 1.0.0' }))
  search(' FRACTIONS ')
  expect(screen.getByText('2 of 3')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Delete selected/ })).toBeNull()

  const plans = within(screen.getByRole('table', { name: 'Lesson plans' }))
  fireEvent.click(plans.getByRole('checkbox', { name: 'Select all: Lesson plans' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Fractions slides version 1.0.0' }))
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete selected (2)' })
  expect(button.disabled).toBe(true)
  expect(button.classList.contains('btn--danger')).toBe(true)
  enterPassword()
  fireEvent.click(button)

  expect(await screen.findByText('Deleted 2 items.')).toBeTruthy()
  expect(request).toHaveBeenCalledTimes(1)
  const [url, init] = request.mock.calls[0]!
  expect(url).toBe('/api/replaced-items/delete')
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({
    password: 'current-password',
    items: [plan, presentation].map(({ kind, id }) => ({ kind, id })),
  })
  search('')
  expect(screen.getAllByRole('rowheader').map(({ textContent }) => textContent)).toEqual([
    'Decimals',
  ])
})

it('counts and deletes everything even when the search hides all rows', async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ ok: true, deleted: 3 }),
  )
  vi.stubGlobal('fetch', request)
  render(<ReplacedItems items={[plan, presentation, other]} />)
  search('no match')
  expect(screen.getByText('0 of 3')).toBeTruthy()
  enterPassword()
  const button = screen.getByRole('button', { name: 'Delete everything (3)' })
  expect(button.classList.contains('btn--danger')).toBe(true)
  fireEvent.click(button)
  expect(await screen.findByText('Nothing replaced is being kept.')).toBeTruthy()
  expect(request.mock.calls).toEqual([
    [
      '/api/replaced-items/empty',
      {
        credentials: 'same-origin',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'current-password' }),
      },
    ],
  ])
})
