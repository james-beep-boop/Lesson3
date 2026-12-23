// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import {
  DeletedItemsRetention,
  useRestoreAfterDelete,
} from '../../src/components/Manage/DeletedItemsRetention'
import { RecentlyDeleted } from '../../src/components/Manage/RecentlyDeleted'
import type { DeletedItem } from '../../src/lib/deletedItems'
import { deletedItemWhat } from '../../src/lib/deletedItemsCopy'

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

const item = (id: string, title: string, over: Partial<DeletedItem> = {}): DeletedItem => ({
  id,
  title,
  kind: 'lesson-plans',
  section: 'plans',
  version: null,
  subjectGrade: 'Biology — Grade 10',
  versions: 2,
  wasOfficial: false,
  documentKind: null,
  conflict: null,
  deletedBy: 'Jane',
  deletedAt: '2026-12-01T12:00:00Z',
  daysLeft: 20,
  ...over,
})
const version = (id: string, title: string, over: Partial<DeletedItem> = {}) =>
  item(id, title, { kind: 'lesson-bundle-versions', version: '1.2.0', versions: null, ...over })
const tick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const row = (title: string) => screen.getByRole('row', { name: new RegExp(title) })

/** Answers each restore; `refusals` maps an item id to the server's message. */
function stubRestore(refusals: Record<string, string> = {}) {
  const request = vi.fn(async (url: string, _init?: RequestInit) => {
    const message = refusals[url.split('/').at(-2)!]
    return message ? Response.json({ errors: [{ message }] }, { status: 409 }) : Response.json({})
  })
  vi.stubGlobal('fetch', request)
  return { request, ids: () => request.mock.calls.map(([url]) => url.split('/').at(-2)) }
}

it.each([
  [item('1', 'P', { versions: 3 }), 'Whole plan (3 versions)'],
  [item('1', 'P', { versions: 1 }), 'Whole plan (1 version)'],
  [item('1', 'P', { versions: null }), 'Whole plan'],
  [item('1', 'P', { kind: 'decks', versions: 2 }), 'Whole presentation (2 versions)'],
  [version('1', 'P'), 'Version 1.2.0'],
  [version('1', 'P', { kind: 'deck-versions', version: '2.0.0' }), 'Version 2.0.0'],
  [
    item('1', 'P', { kind: 'supporting-files', documentKind: 'student-materials' }),
    'Student Materials',
  ],
  [item('1', 'P', { kind: 'supporting-files', documentKind: null }), 'Document'],
])('says what was deleted: %#', (deleted, what) => {
  expect(deletedItemWhat(deleted)).toBe(what)
})

it('lists each kind in its own section, with its count, and hides an empty section', () => {
  const plans = [item('1', 'Fractions'), version('2', 'Plant growth', { wasOfficial: true })]
  const file = item('5', 'Worksheet', { kind: 'supporting-files', section: 'documents' })
  const decks = [
    item('3', 'Slides', { kind: 'decks', section: 'presentations' }),
    version('4', 'Old slides', { kind: 'deck-versions', section: 'presentations', daysLeft: 3 }),
  ]
  const headings = () => screen.getAllByRole('heading').map(({ textContent }) => textContent)
  const { rerender } = render(<RecentlyDeleted items={[...plans, ...decks, file]} />)
  expect(headings()).toEqual(['Lesson plans (2)', 'Presentations (2)', 'Other documents (1)'])
  const table = (name: string) => within(screen.getByRole('table', { name }))
  expect(table('Lesson plans').getAllByRole('rowheader')).toHaveLength(2)
  expect(table('Presentations').getByText('Old slides')).toBeTruthy()
  expect(table('Other documents').getByText('Worksheet')).toBeTruthy()
  expect(within(row('Plant growth')).getByText('Official')).toBeTruthy()
  expect(within(row('Fractions')).queryByText('Official')).toBeNull()
  // Amber from three days down.
  expect(row('Old slides').querySelector('.list-table__soon')).toBeTruthy()
  expect(row('^Select deleted Slides').querySelector('.list-table__soon')).toBeNull()

  rerender(<RecentlyDeleted items={plans} />)
  expect(headings()).toEqual(['Lesson plans (2)'])
})

it('filters every section by partial title, and restores only what is shown', async () => {
  const { request } = stubRestore()
  const deck = { kind: 'decks', section: 'presentations' } as const
  render(
    <RecentlyDeleted
      items={[
        item('1', 'Fractions'),
        item('2', 'Plant growth'),
        item('3', 'Growth slides', deck),
        item('4', 'Cells', deck),
      ]}
    />,
  )
  expect(screen.getByText('Deleted items are kept here for 30 days.')).toBeTruthy()
  const type = (value: string) =>
    fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
  type(' GRO ')
  expect(screen.getByText('2 of 4')).toBeTruthy()
  expect(screen.queryByText('Fractions')).toBeNull()
  expect(screen.queryByText('Cells')).toBeNull()

  press('Restore everything (2)')
  expect(await screen.findByText('Restored 2 items.')).toBeTruthy()
  expect(request.mock.calls).toEqual(
    ['2', '3'].map((id) => [
      `/api/recently-deleted/${id}/restore`,
      { credentials: 'same-origin', method: 'POST' },
    ]),
  )
  type('')
  expect(screen.getByText('Fractions')).toBeTruthy()
  expect(screen.queryByText('Plant growth')).toBeNull()
})

it('restores the ticked items one after another and leaves the others', async () => {
  const finish: (() => void)[] = []
  const request = vi.fn(
    (_url: string) =>
      new Promise<Response>((resolve) => finish.push(() => resolve(Response.json({})))),
  )
  vi.stubGlobal('fetch', request)
  render(
    <RecentlyDeleted items={[item('1', 'Fractions'), item('2', 'Cells'), version('3', 'Water')]} />,
  )
  tick('Select deleted Fractions')
  tick('Select deleted Water version 1.2.0')
  press('Restore selected (2)')
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: 'Restoring 1 of 2…' })).toHaveLength(2),
  )
  expect(request).toHaveBeenCalledTimes(1)
  finish[0]!()
  await screen.findAllByRole('button', { name: 'Restoring 2 of 2…' })
  expect(request).toHaveBeenCalledTimes(2)
  finish[1]!()
  expect(await screen.findByText('Restored 2 items.')).toBeTruthy()
  expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Cells'])
})

it('shows a refusal on its own row, carries on, and keeps it through later restores', async () => {
  const { ids } = stubRestore({ '2': 'Restore the lesson plan first.' })
  render(
    <RecentlyDeleted
      items={[item('1', 'Fractions'), version('2', 'Cells'), item('3', 'Water'), item('4', 'Soil')]}
    />,
  )
  tick('Select deleted Cells version 1.2.0')
  tick('Select deleted Water')
  press('Restore selected (2)')
  expect(await screen.findByText(/^Restored 1 of 2 items\./)).toBeTruthy()
  expect(ids()).toEqual(['2', '3'])
  expect(
    within(row('Cells')).getByText("Can't restore: Restore the lesson plan first."),
  ).toBeTruthy()
  expect(screen.getAllByText(/Restore the lesson plan first/)).toHaveLength(1)
  expect(screen.queryByRole('alert')).toBeNull()
  const refused = screen.getByRole<HTMLInputElement>('checkbox', { name: /^Select deleted Cells/ })
  expect(refused.disabled).toBe(true)
  expect(screen.queryByText('Water')).toBeNull()

  // Neither kind of later restore clears the reason, or ticks or retries the refused row.
  const stillRefused = () => {
    expect(within(row('Cells')).getByText(/^Can't restore: Restore the lesson/)).toBeTruthy()
    expect([refused.disabled, refused.checked]).toEqual([true, false])
  }
  tick('Select deleted Soil')
  press('Restore selected (1)')
  expect(await screen.findByText('Restored 1 item.')).toBeTruthy()
  stillRefused()
  press('Restore everything (1)')
  await waitFor(() => expect(screen.queryByText('Fractions')).toBeNull())
  expect(await screen.findByText('Restored 1 item.')).toBeTruthy()
  stillRefused()
  expect(ids()).toEqual(['2', '3', '4', '1'])
})

it('starts a known conflict disabled and leaves it out of Restore everything', async () => {
  const { ids } = stubRestore()
  render(
    <RecentlyDeleted
      items={[item('1', 'Fractions', { conflict: 'Already in use.' }), item('2', 'Cells')]}
    />,
  )
  expect(within(row('Fractions')).getByText("Can't restore: Already in use.")).toBeTruthy()
  expect(
    screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select deleted Fractions' }).disabled,
  ).toBe(true)
  press('Restore everything (1)')
  expect(await screen.findByText('Restored 1 item.')).toBeTruthy()
  expect(ids()).toEqual(['2'])
})
