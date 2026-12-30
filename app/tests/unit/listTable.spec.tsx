// @vitest-environment jsdom
/** The shared list table (issue 1143). */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ListTable } from '../../src/components/ListTable'

type Row = { id: string; name: string; size: number }
const all: Row[] = [
  { id: 'a', name: 'Item 10', size: 5 },
  { id: 'b', name: 'Item 9', size: 40 },
  { id: 'c', name: 'Item 1', size: 300 },
]
const onAction = vi.fn()

function Table({ rows = all, busy, muted }: { rows?: Row[]; busy?: string; muted?: boolean }) {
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
      muted={muted}
      initialSort={{ label: 'Size', descending: true }}
      selection={
        muted ? undefined : { actionLabel: (count) => `Move selected (${count})`, onAction, busy }
      }
    />
  )
}

const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const names = () => screen.getAllByRole('rowheader').map((cell) => cell.firstChild?.textContent)

beforeEach(() => onAction.mockReset())
afterEach(cleanup)

it('selects and clears every row from the header', () => {
  render(<Table />)
  expect(screen.queryByText(/ selected$/)).toBeNull()

  fireEvent.click(box('Select all: Things'))
  expect([box('Select Item 10').checked, box('Select Item 1').checked]).toEqual([true, true])
  expect(box('Select Item 9').checked).toBe(true)
  expect(screen.getByText('3 selected')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Move selected (3)' }))
  expect(onAction.mock.lastCall![0].map((row: Row) => row.id)).toEqual(['c', 'b', 'a'])

  fireEvent.click(box('Select all: Things'))
  expect(box('Select Item 10').checked).toBe(false)
  expect(screen.queryByText(/ selected$/)).toBeNull()
})

it('shows a muted table with sortable rows and no tick boxes', () => {
  render(<Table muted />)
  expect(screen.getByRole('rowheader', { name: 'Item 9' }).closest('tbody')?.className).toBe(
    'list-table__muted',
  )
  expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Name' }))
  expect(names()).toEqual(['Item 1', 'Item 9', 'Item 10'])
})

it('counts only ticked rows that are still in the table', () => {
  const { rerender } = render(<Table />)
  fireEvent.click(box('Select Item 10'))
  expect(screen.getByText('1 selected')).toBeTruthy()
  expect(box('Select all: Things').indeterminate).toBe(true)
  fireEvent.click(box('Select Item 1'))
  expect(screen.getByText('2 selected')).toBeTruthy()

  rerender(<Table rows={all.slice(0, 2)} />)
  expect(screen.getByText('1 selected')).toBeTruthy()
  rerender(<Table rows={[all[1]!]} />)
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
