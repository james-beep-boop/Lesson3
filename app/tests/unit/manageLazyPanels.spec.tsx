// @vitest-environment jsdom

/**
 * Issue 958: Manage panels with many rows read them only once opened, and keep them mounted after.
 *
 *   - `usePanelRows` (through `CleanupVersions`): no request while closed; one when opened; rows from
 *     the server for a page that arrived open; a fresh read after a server render (`renderKey`), at
 *     once while open and on the next opening while closed; a failure with Try again.
 *   - `LazyDeletePanel`: the delete list reads its rows from `/api/manage/delete-rows` when opened,
 *     and keeps them (and what was ticked) mounted when it closes again.
 *
 * The real accordion, so opening is a click on the panel's heading as on the page.
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Next re-renders `useSearchParams` users when the page calls `history.replaceState`; the accordion
// relies on that to read back the open panels it wrote to the address bar.
const URL_CHANGED = 'test:url-changed'
const nativeReplaceState = window.history.replaceState.bind(window.history)
window.history.replaceState = (...args: Parameters<History['replaceState']>) => {
  nativeReplaceState(...args)
  window.dispatchEvent(new Event(URL_CHANGED))
}
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (changed: () => void) => {
    window.addEventListener(URL_CHANGED, changed)
    return () => window.removeEventListener(URL_CHANGED, changed)
  }
  return {
    usePathname: () => window.location.pathname,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () =>
      new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search)),
  }
})
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('@payloadcms/ui', () => ({
  useConfig: () => ({ config: { serverURL: '', routes: { api: '/api' } } }),
}))
// The list itself is not under test: it shows which rows it was given.
vi.mock('@/components/AdminDashboard/CandidateList', () => ({
  CandidateList: ({ rows }: { rows: { id: number; label: string }[] }) => (
    <ul aria-label="versions">
      {rows.map((row) => (
        <li key={row.id}>{row.label}</li>
      ))}
    </ul>
  ),
}))

// Likewise the delete list: a checkbox per row, so a test can see that its state survives closing.
vi.mock('@/components/AdminDashboard/DeletePlansPanel', () => ({
  DeletePlansPanel: ({ rows }: { rows: { id: number; substrandName: string }[] }) => (
    <ul aria-label="delete">
      {rows.map((row) => (
        <li key={row.id}>
          <label>
            <input type="checkbox" />
            {row.substrandName}
          </label>
        </li>
      ))}
    </ul>
  ),
}))

const { AccordionPanel, AccordionProvider } = await import('@/components/Manage/Accordion')
const { CleanupVersions, LazyDeletePanel } = await import('@/components/Manage/LazyPanels')
type CandidateRow = import('@/components/AdminDashboard/CandidateList').CandidateRow

const row = (id: number, label: string) => ({ id, label }) as CandidateRow

const fetchMock = vi.fn()
const answer = (rows: { id: number; label: string }[]) =>
  fetchMock.mockImplementationOnce(async () => Response.json({ rows }))

beforeEach(() => {
  window.history.replaceState(null, '', '/admin')
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Page({
  renderKey = 'render-1',
  initial,
  open = [],
}: {
  renderKey?: string
  initial?: CandidateRow[]
  open?: ('presentations' | 'presentations.versions')[]
}) {
  return (
    <AccordionProvider available={['presentations', 'presentations.versions']} initialOpen={open}>
      <AccordionPanel id="presentations" title="Presentations">
        <AccordionPanel id="presentations.versions" title="Delete individual versions">
          <CleanupVersions
            series="presentations"
            collection="deck-versions"
            emptyText="None"
            searchLabel="Search"
            renderKey={renderKey}
            initial={initial}
          />
        </AccordionPanel>
      </AccordionPanel>
    </AccordionProvider>
  )
}

const toggle = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const shown = () =>
  screen.queryAllByRole('listitem', { hidden: true }).map((item) => item.textContent)

describe('a panel that reads its rows when opened', () => {
  it('reads nothing while closed, then reads once when opened', async () => {
    render(<Page />)
    expect(fetchMock).not.toHaveBeenCalled()
    toggle('Presentations')
    expect(fetchMock, 'the group is open, the panel itself is not').not.toHaveBeenCalled()

    answer([row(7, 'Lesson 1 · Cells')])
    toggle('Delete individual versions')
    expect(screen.getByRole('status').textContent).toBe('Loading…')
    expect(await screen.findByText('Lesson 1 · Cells')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/manage/version-cleanup?series=presentations')
    expect(screen.queryByRole('status')).toBeNull()

    // Closing and opening again keeps the rows and reads nothing more.
    toggle('Delete individual versions')
    toggle('Delete individual versions')
    expect(shown()).toEqual(['Lesson 1 · Cells'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shows the rows the server read for a page that arrived open, without a request', () => {
    render(<Page open={['presentations', 'presentations.versions']} initial={[row(1, 'Served')]} />)
    expect(shown()).toEqual(['Served'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads again after a server render: at once while open, on the next opening while closed', async () => {
    answer([row(1, 'First')])
    const view = render(<Page open={['presentations', 'presentations.versions']} />)
    expect(await screen.findByText('First')).toBeTruthy()

    answer([row(2, 'After a delete')])
    view.rerender(<Page open={['presentations', 'presentations.versions']} renderKey="render-2" />)
    expect(await screen.findByText('After a delete')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    toggle('Delete individual versions')
    view.rerender(<Page open={['presentations', 'presentations.versions']} renderKey="render-3" />)
    await act(async () => {})
    expect(fetchMock, 'closed: nothing is read yet').toHaveBeenCalledTimes(2)
    expect(shown(), 'the old rows stay until new ones arrive').toEqual(['After a delete'])

    answer([row(3, 'On reopening')])
    toggle('Delete individual versions')
    expect(await screen.findByText('On reopening')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('takes the server’s rows from a later server render instead of reading them', () => {
    const view = render(
      <Page open={['presentations', 'presentations.versions']} initial={[row(1, 'Old')]} />,
    )
    view.rerender(
      <Page
        open={['presentations', 'presentations.versions']}
        initial={[row(2, 'New')]}
        renderKey="render-2"
      />,
    )
    expect(shown()).toEqual(['New'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('says when the rows cannot be read, and tries again', async () => {
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ errors: [{ message: 'Forbidden' }] }, { status: 403 }),
    )
    render(<Page open={['presentations', 'presentations.versions']} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Try again')

    answer([row(4, 'Second try')])
    toggle('Try again')
    expect(await screen.findByText('Second try')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('LazyDeletePanel', () => {
  const Panel = ({ open = [] }: { open?: ('plans' | 'plans.delete')[] }) => (
    <AccordionProvider available={['plans', 'plans.delete']} initialOpen={open}>
      <AccordionPanel id="plans" title="Lesson plans">
        <AccordionPanel id="plans.delete" title="Delete a plan">
          <LazyDeletePanel series="plans" collection="lesson-plans" renderKey="render-1" />
        </AccordionPanel>
      </AccordionPanel>
    </AccordionProvider>
  )

  it('reads the rows when opened, and keeps them and what was ticked after closing', async () => {
    render(<Panel open={['plans']} />)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('checkbox', { hidden: true })).toBeNull()

    fetchMock.mockImplementationOnce(async () =>
      Response.json({ rows: [{ id: 3, substrandName: 'Cells' }] }),
    )
    toggle('Delete a plan')
    const box = await screen.findByRole('checkbox', { name: 'Cells' })
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/manage/delete-rows?series=plans')

    fireEvent.click(box)
    toggle('Delete a plan')
    toggle('Delete a plan')
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Cells' }).checked).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
