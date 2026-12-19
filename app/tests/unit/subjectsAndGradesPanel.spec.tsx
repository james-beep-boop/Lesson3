// @vitest-environment jsdom

/**
 * Manage → Subjects and grades (#980). The add-subject form is the first thing in the panel, a new
 * subject shows Grade 10, 11 and 12 boxes at once, and deleting a subject with grades ticked says
 * what to untick instead of asking the server.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@payloadcms/ui', () => ({
  Button: ({
    children,
    type,
    disabled,
    className,
    onClick,
    'aria-label': ariaLabel,
  }: React.ComponentProps<'button'>) => (
    <button
      type={type}
      disabled={disabled}
      className={className}
      onClick={onClick}
      aria-label={ariaLabel}
    >
      {children}
    </button>
  ),
  toast: { success: vi.fn(), error: vi.fn() },
  useConfig: () => ({ config: { serverURL: '', routes: { api: '/api' } } }),
}))

const { SubjectsAndGradesPanel, untickFirstMessage } =
  await import('@/components/Manage/SubjectsAndGradesPanel')

const physics = { id: 1, name: 'Physics', subjectGradeCount: 0 }
const ticked = (id: number, grade: number) => ({
  id,
  displayName: `Physics — Grade ${grade}`,
  subjectId: 1,
  grade,
  assignments: { editors: 0, subjectAdmins: 0 },
})

const fetchMock = vi.fn()

afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubFetch() {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockResolvedValue({ ok: true } as Response)
}

describe('Subjects and grades panel', () => {
  it('puts the New subject name form first, with the grid below it', () => {
    const { container } = render(<SubjectsAndGradesPanel subjects={[]} grades={[]} />)

    expect(screen.getByLabelText('New subject name')).toBeTruthy()
    const panel = container.querySelector('.lp-sg')!
    expect(panel.firstElementChild?.tagName).toBe('FORM')
    expect(panel.firstElementChild?.classList.contains('lp-sg__add-subject')).toBe(true)
    const form = container.querySelector('form.lp-sg__add-subject')!
    const table = container.querySelector('table.lp-sg__table')!
    expect(form.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows Grade 10, 11 and 12 boxes for a new subject on an empty site, and offers no other 10–12 grade', () => {
    const { rerender } = render(<SubjectsAndGradesPanel subjects={[]} grades={[]} />)
    for (const grade of [10, 11, 12]) {
      expect(screen.getByRole('columnheader', { name: `Grade ${grade}` })).toBeTruthy()
    }
    const offered = [
      ...screen.getByRole('combobox', { name: 'Grade to add' }).querySelectorAll('option'),
    ].map((option) => option.textContent)
    expect(offered).not.toContain('Grade 10')
    expect(offered).not.toContain('Grade 11')
    expect(offered).not.toContain('Grade 12')

    rerender(<SubjectsAndGradesPanel subjects={[physics]} grades={[]} />)
    for (const grade of [10, 11, 12]) {
      const box = screen.getByRole('checkbox', {
        name: `Physics Grade ${grade}`,
      }) as HTMLInputElement
      expect(box.checked).toBe(false)
    }
  })

  it('ticking a grade on a new subject creates that grade with no other step', async () => {
    stubFetch()
    render(<SubjectsAndGradesPanel subjects={[physics]} grades={[]} />)

    fireEvent.click(screen.getByRole('checkbox', { name: 'Physics Grade 10' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/subject-grades')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ subject: 1, grade: 10 })
  })

  it('names the subject row button "Save name"', () => {
    render(<SubjectsAndGradesPanel subjects={[physics]} grades={[]} />)
    expect(screen.getByRole('button', { name: 'Save name' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('deleting a subject with one grade ticked names it and makes no request', () => {
    stubFetch()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SubjectsAndGradesPanel subjects={[physics]} grades={[ticked(5, 10)]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Delete Physics' }))

    expect(screen.getByRole('alert').textContent).toBe(
      'Physics still has Grade 10 ticked. To delete Physics, first untick Grade 10 in its row. Then choose Delete again.',
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('deleting a subject with several grades ticked lists them and makes no request', () => {
    stubFetch()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <SubjectsAndGradesPanel
        subjects={[physics]}
        grades={[ticked(7, 12), ticked(5, 10), ticked(6, 11)]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Delete Physics' }))

    expect(screen.getByRole('alert').textContent).toBe(
      'Physics still has Grade 10, Grade 11 and Grade 12 ticked. To delete Physics, first untick all of its grade boxes. Then choose Delete again.',
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('unticking the grade that was named clears the message', () => {
    stubFetch()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SubjectsAndGradesPanel subjects={[physics]} grades={[ticked(5, 10)]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Delete Physics' }))
    expect(screen.getByRole('alert')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Physics Grade 10' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a subject with no grades ticked still asks first, then deletes', async () => {
    stubFetch()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<SubjectsAndGradesPanel subjects={[physics]} grades={[]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Delete Physics' }))
    expect(confirm).toHaveBeenCalledWith('Delete Physics? This cannot be undone.')
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Physics' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][0]).toBe('/api/subjects/1')
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE')
  })

  it('the untick message agrees in number for one grade and for several', () => {
    expect(untickFirstMessage('Physics', [10])).toBe(
      'Physics still has Grade 10 ticked. To delete Physics, first untick Grade 10 in its row. Then choose Delete again.',
    )
    expect(untickFirstMessage('Physics', [10, 11])).toBe(
      'Physics still has Grade 10 and Grade 11 ticked. To delete Physics, first untick all of its grade boxes. Then choose Delete again.',
    )
  })
})
