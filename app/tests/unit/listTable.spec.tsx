// @vitest-environment jsdom
/** The shared list table (issue 1143). */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ListTable } from '../../src/components/ListTable'

type Row = { id: string; name: string; size: number; reason?: string }
const all: Row[] = [
  { id: 'a', name: 'Item 10', size: 5 },
  { id: 'b', name: 'Item 9', size: 40, reason: 'Can’t move: in use.' },
  { id: 'c', name: 'Item 1', size: 300 },
]
const onAction = vi.fn()

function Table({ rows = all, busy }: { rows?: Row[]; busy?: string }) {
  return (
    <ListTable
      label="Things"
      rows={rows}
      columns={[
        { label: 'Name', render: (row) => row.name, sortBy: (row) => row.name },
        { label: 'Size', render: (row) => row.size, sortBy: (row) => row.size },
      ]}
      rowId={(row) => row.id}
      rowName={(row) => row.name}
      disabledReason={(row) => row.reason}
      initialSort={{ label: 'Size', descending: true }}
      selection={{ actionLabel: (count) => `Move selected (${count})`, onAction, busy }}
    />
  )
}

const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const names = () => screen.getAllByRole('rowheader').map((cell) => cell.firstChild?.textContent)

beforeEach(() => onAction.mockReset())
afterEach(cleanup)

it('selects and clears every row that can be ticked from the header', () => {
  render(<Table />)
  expect(screen.queryByText(/ selected$/)).toBeNull()

  fireEvent.click(box('Select all: Things'))
  expect([box('Select Item 10').checked, box('Select Item 1').checked]).toEqual([true, true])
  expect(box('Select Item 9').checked).toBe(false)
  expect(screen.getByText('2 selected')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Move selected (2)' }))
  expect(onAction.mock.lastCall![0].map((row: Row) => row.id)).toEqual(['c', 'a'])

  fireEvent.click(box('Select all: Things'))
  expect(box('Select Item 10').checked).toBe(false)
  expect(screen.queryByText(/ selected$/)).toBeNull()
})

it('keeps a disabled row unticked and shows its reason under its title', () => {
  render(<Table />)
  const disabled = box('Select Item 9')
  expect(disabled.disabled).toBe(true)
  disabled.click()
  expect(disabled.checked).toBe(false)
  expect(screen.queryByText(/ selected$/)).toBeNull()
  const title = screen.getByRole('rowheader', { name: /^Item 9/ })
  expect(within(title).getByText('Can’t move: in use.')).toBeTruthy()
})

it('counts only ticked rows that are still in the table and can be ticked', () => {
  const { rerender } = render(<Table />)
  fireEvent.click(box('Select Item 10'))
  expect(screen.getByText('1 selected')).toBeTruthy()
  expect(box('Select all: Things').indeterminate).toBe(true)
  fireEvent.click(box('Select Item 1'))
  expect(screen.getByText('2 selected')).toBeTruthy()

  rerender(<Table rows={all.slice(0, 2)} />)
  expect(screen.getByText('1 selected')).toBeTruthy()
  rerender(<Table rows={[{ ...all[0]!, reason: 'Gone' }]} />)
  expect(screen.queryByText(/ selected$/)).toBeNull()

  rerender(<Table />)
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(box('Select Item 10').checked).toBe(false)
  expect(screen.queryByText(/ selected$/)).toBeNull()
})

it('sorts numbers by size and text by the numbers in it', () => {
  render(<Table />)
  expect(names()).toEqual(['Item 1', 'Item 9', 'Item 10'])
  expect(screen.getByRole('columnheader', { name: /^Size/ }).getAttribute('aria-sort')).toBe(
    'descending',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Size' }))
  expect(names()).toEqual(['Item 10', 'Item 9', 'Item 1'])
  fireEvent.click(screen.getByRole('button', { name: 'Name' }))
  expect(names()).toEqual(['Item 1', 'Item 9', 'Item 10'])
  fireEvent.click(screen.getByRole('button', { name: 'Name' }))
  expect(names()).toEqual(['Item 10', 'Item 9', 'Item 1'])
})

it('shows progress on the action button and lets nothing change meanwhile', () => {
  const { rerender } = render(<Table />)
  fireEvent.click(box('Select Item 10'))
  rerender(<Table busy="Moving 1 of 1…" />)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Moving 1 of 1…' }).disabled).toBe(
    true,
  )
  expect(screen.getAllByRole<HTMLInputElement>('checkbox').every((input) => input.disabled)).toBe(
    true,
  )
})
