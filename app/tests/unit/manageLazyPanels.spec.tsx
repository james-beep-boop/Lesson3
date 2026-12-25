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
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
const { DocumentCleanup } = await import('@/components/Manage/DocumentCleanup')
const { ImportCleanupWarnings } = await import('@/components/Manage/ImportCleanupWarnings')
const { parseOpen } = await import('@/components/Manage/panelState')
const { groupDuplicateDocuments } = await import('@/lib/documentCleanup')
type CleanupDocument = import('@/lib/documentCleanup').CleanupDocument
type CandidateRow = import('@/components/AdminDashboard/CandidateList').CandidateRow

const row = (id: number, label: string) => ({ id, label }) as CandidateRow

const fetchMock = vi.fn()
const answer = (rows: { id: number; label: string }[]) =>
  fetchMock.mockImplementationOnce(async () => Response.json({ rows }))

beforeEach(() => {
  window.history.replaceState(null, '', '/manage')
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

const cleanupIds = [
  'other-files',
  'other-files.unlinked',
  'other-files.duplicates',
  'other-files.find',
] as const

function file(id: number, fields: Partial<CleanupDocument> = {}) {
  return {
    id,
    title: `Worksheet ${String(id).padStart(2, '0')}.pdf`,
    filename: `${id}.pdf`,
    kind: 'student-materials' as const,
    planId: 1,
    substrand: 'Cell Structure',
    gradeId: 1,
    grade: 'Biology Grade 10',
    lesson: 1,
    unlinked: false,
    uploaded: new Date(Date.UTC(2026, 11, id)).toISOString(),
    size: id * 1000,
    contentHash: null,
    ...fields,
  }
}

/** jsdom has no `matchMedia`. Starts wide; the returned function turns the screen. */
function stubScreen(phone = false) {
  const listeners = new Set<() => void>()
  vi.stubGlobal('matchMedia', () => ({
    matches: phone,
    addEventListener: (_: string, changed: () => void) => listeners.add(changed),
    removeEventListener: (_: string, changed: () => void) => listeners.delete(changed),
  }))
  return (next: boolean) =>
    act(() => {
      phone = next
      listeners.forEach((changed) => changed())
    })
}
beforeEach(() => void stubScreen())

function cleanupPage(
  documents: CleanupDocument[],
  duplicates: ReturnType<typeof groupDuplicateDocuments> = [],
) {
  const view = (renderKey: string, documents?: CleanupDocument[]) => (
    <AccordionProvider
      available={cleanupIds}
      initialOpen={parseOpen(window.location.search, cleanupIds)}
    >
      <AccordionPanel id="other-files" title="Clean up documents">
        <DocumentCleanup
          renderKey={renderKey}
          siteAdmin
          documents={documents}
          duplicates={duplicates}
        />
      </AccordionPanel>
    </AccordionProvider>
  )
  const { rerender } = render(view('render-1', documents))
  const panel = screen.getByRole('button', { name: 'Clean up documents' })
  if (panel.getAttribute('aria-expanded') === 'false') fireEvent.click(panel)
  return (renderKey: string) => rerender(view(renderKey))
}

/** Press the row's Download and answer it with an error, so nothing is saved; check the address. */
async function expectDownloadFetch(path: string) {
  fetchMock.mockImplementationOnce(async () =>
    Response.json({ errors: [{ message: 'File not found.' }] }, { status: 404 }),
  )
  toggle('Download')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Preparing…' }).disabled).toBe(true)
  expect((await screen.findByRole('alert')).textContent).toMatch(
    /^Could not download .+\. File not found\.$/,
  )
  expect(fetchMock).toHaveBeenLastCalledWith(path, { credentials: 'same-origin' })
}

it('pages, searches, filters and sorts the cleanup list', async () => {
  cleanupPage([
    ...Array.from({ length: 21 }, (_, i) => file(i + 1)),
    file(22, { gradeId: 2, grade: 'Chemistry Grade 11', substrand: 'Atoms', kind: 'answer-key' }),
  ])
  expect(fetchMock).not.toHaveBeenCalled()
  toggle('Find and delete a document')
  expect(screen.getByText('Page 1 of 2 · 22 files')).toBeTruthy()
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Worksheet 22')
  toggle('Next')
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'name' } })
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Worksheet 01')
  fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'substrand' } })
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Atoms')
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'student-materials' } })
  fireEvent.change(screen.getByLabelText('Subject and grade'), { target: { value: '2' } })
  expect(screen.getByText('No documents match.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: '' } })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'atoms' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  await expectDownloadFetch('/api/supporting-files/file/22.pdf')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'worksheet 22' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
})

it('on a phone shows the lists, the note, and no controls (issue 1142)', () => {
  stubScreen(true)
  window.history.replaceState(null, '', '/manage?open=other-files.duplicates,other-files.find')
  const copies = Array.from({ length: 41 }, (_, i) => file(i + 1))
  cleanupPage(
    copies,
    groupDuplicateDocuments(copies.map((copy) => ({ ...copy, contentHash: 'same' }))),
  )

  const note = screen.getByText('To change this, open Manage on a computer.')
  expect(note.classList.contains('phone-only')).toBe(true)
  // Every document is in the list, with no page buttons needed to reach it.
  const find = document.getElementById('panel-other-files-find')!.closest('section')!
  expect(within(find).getAllByRole('listitem')).toHaveLength(copies.length)
  const controls = [...document.querySelectorAll('button, input, select')].filter(
    (control) => !control.hasAttribute('aria-expanded'),
  )
  for (const control of controls) {
    expect(control.closest('.computer-only'), control.textContent ?? '').not.toBeNull()
  }
  for (const item of screen.getAllByRole('listitem')) {
    expect(item.closest('.computer-only')).toBeNull()
  }
})

it.each([
  ['the search', () => screen.getByRole('searchbox'), 'nothing has this name'],
  ['the kind', () => screen.getByLabelText('Kind'), 'answer-key'],
  ['the subject and grade', () => screen.getByLabelText('Subject and grade'), '2'],
])('a phone ignores %s chosen on a wider screen, which is kept for later', (_, field, value) => {
  const turnToPhone = stubScreen()
  cleanupPage([
    ...Array.from({ length: 21 }, (_, i) => file(i + 1)),
    file(22, { gradeId: 2, grade: 'Chemistry Grade 11', kind: 'answer-key' }),
  ])
  toggle('Find and delete a document')
  fireEvent.change(field(), { target: { value } })
  const filtered = screen.queryAllByRole('listitem').length
  expect(filtered).toBeLessThan(2)
  turnToPhone(true)
  expect(screen.getAllByRole('listitem')).toHaveLength(22)
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Worksheet 22')
  turnToPhone(false)
  expect(screen.queryAllByRole('listitem')).toHaveLength(filtered)
})

it('opens only the exact file from a cleanup warning, even when copies share a name', async () => {
  const title = 'Student materials.pdf'
  const first = file(1, { title })
  const second = file(2, { title })
  const receipt = render(
    <ImportCleanupWarnings
      warnings={[{ message: 'Delete them in Manage.', documents: [first, second] }]}
    />,
  )
  const links = screen
    .getAllByRole('link', { name: title })
    .map((link) => link.getAttribute('href')!)
  receipt.unmount()

  for (const [index, href] of links.entries()) {
    const url = new URL(href, window.location.origin)
    expect(url.pathname).toBe('/manage')
    // The accordion consumes the focus target on arrival.
    url.searchParams.delete('at')
    act(() => window.history.replaceState(null, '', url))
    cleanupPage([first, second])
    expect(
      screen
        .getByRole('button', { name: 'Find and delete a document' })
        .getAttribute('aria-expanded'),
    ).toBe('true')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    await expectDownloadFetch(`/api/supporting-files/file/${index + 1}.pdf`)
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    cleanup()
  }
})

it('offers the full list if the document from a warning is unavailable', () => {
  act(() => window.history.replaceState(null, '', '/manage?open=other-files.find&document=3'))
  cleanupPage([file(1), file(2)])
  expect(screen.getByText('This document is no longer available.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Show all documents' }).getAttribute('href')).toBe(
    '/manage?open=other-files.find&at=panel-other-files-find',
  )
})

it('keeps the newest after one confirmation and deletes only the older file ids', async () => {
  const files = [file(1), file(2), file(3)]
  const duplicates = groupDuplicateDocuments([
    ...files,
    file(4, { lesson: 2 }),
    file(5, { lesson: null }),
    file(6, { lesson: null, unlinked: true }),
  ])
  expect(duplicates.map(({ files }) => files.map(({ id }) => id))).toEqual([[3, 2, 1]])
  cleanupPage(files, duplicates)
  toggle('Possible duplicates')
  const rows = screen.getAllByRole('listitem')
  expect(rows[0].textContent).toContain('Worksheet 03')
  expect(rows[0].textContent).toContain('Newest')
  expect(rows[0].textContent).toContain('03 Dec 2026')
  expect(rows[0].textContent).toContain('3 KB')
  expect(within(rows[0]).getByRole('button', { name: 'Delete' })).toBeTruthy()
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  toggle('Keep newest, delete the others')
  expect(fetchMock).not.toHaveBeenCalled()

  fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
  toggle('Keep newest, delete the others')
  expect(await screen.findByText('No possible duplicates found.')).toBeTruthy()
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(confirm.mock.calls[1][0]).toContain('delete 2 files')
  expect(confirm.mock.calls[1][0]).toContain('Recently deleted for 30 days')
  expect(confirm.mock.calls[1][0]).not.toContain('lose their copy')
  expect(fetchMock.mock.calls).toEqual([
    ['/api/supporting-files/2', { method: 'DELETE', credentials: 'include' }],
    ['/api/supporting-files/1', { method: 'DELETE', credentials: 'include' }],
  ])
  toggle('Find and delete a document')
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(screen.getByRole('listitem').textContent).toContain('Worksheet 03')
})

it('hides deleted files when a previously loaded panel reopens before its refresh completes', async () => {
  const files = [file(1), file(2), file(3)]
  const refresh = cleanupPage(files, groupDuplicateDocuments(files))
  toggle('Find and delete a document')
  expect(screen.getAllByRole('listitem')).toHaveLength(3)
  toggle('Find and delete a document')
  toggle('Possible duplicates')

  vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
  fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
  toggle('Keep newest, delete the others')
  expect(await screen.findByText('No possible duplicates found.')).toBeTruthy()
  toggle('Possible duplicates')

  refresh('render-2')
  // Keep the GET pending while checking which cached rows the reopened panel shows.
  let answer!: (response: Response) => void
  fetchMock.mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)))
  toggle('Find and delete a document')
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(screen.getByRole('listitem').textContent).toContain('Worksheet 03')
  // The fresh server rows win, including a file restored since the deletion.
  await act(async () => answer(Response.json({ rows: [files[0], files[2]] })))
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
})

it.each([
  ['another lesson', { lesson: 2 }],
  ['another sub-strand', { planId: 2, lesson: null }],
])('warns before keeping the newest identical file when a copy serves %s', (_, placement) => {
  const files = [file(1, placement), file(2)].map((row) => ({ ...row, contentHash: 'same' }))
  cleanupPage(files, groupDuplicateDocuments(files))
  toggle('Possible duplicates')

  const confirm = vi.fn().mockReturnValue(false)
  vi.stubGlobal('confirm', confirm)
  toggle('Keep newest, delete the others')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('will lose their copy'))
  expect(fetchMock).not.toHaveBeenCalled()
})
