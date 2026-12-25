// @vitest-environment jsdom

import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const { SubjectsAndGradesPanel, untickFirstMessage } =
  await import('@/components/Manage/SubjectsAndGradesPanel')

const gradesWithPlans = [10, 12]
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
  it('uses the shared Grade header and puts both add forms below the grid', () => {
    render(<SubjectsAndGradesPanel subjects={[]} grades={[]} gradesWithPlans={gradesWithPlans} />)

    const table = screen.getByRole('table', { name: 'Subjects and grades' })
    expect(table.classList.contains('teaching-grid')).toBe(true)
    // Both responsive versions of the spanning header are in the DOM in jsdom.
    expect(
      screen
        .getAllByRole('columnheader', { name: 'Grade' })
        .map((header) => header.getAttribute('colspan')),
    ).toEqual(['3', '2'])
    for (const label of ['New subject', 'New grade']) {
      expect(
        table.compareDocumentPosition(screen.getByLabelText(label)) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    }
  })

  it('shows Grade 10, 11 and 12 boxes for a new subject on an empty site, and offers no other 10–12 grade', () => {
    const { rerender } = render(
      <SubjectsAndGradesPanel subjects={[]} grades={[]} gradesWithPlans={gradesWithPlans} />,
    )
    for (const grade of [10, 11, 12]) {
      expect(screen.getByRole('columnheader', { name: String(grade) })).toBeTruthy()
    }
    const offered = [
      ...screen.getByRole('combobox', { name: 'New grade' }).querySelectorAll('option'),
    ].map((option) => option.textContent)
    expect(offered).not.toContain('Grade 10')
    expect(offered).not.toContain('Grade 11')
    expect(offered).not.toContain('Grade 12')

    rerender(
      <SubjectsAndGradesPanel gradesWithPlans={gradesWithPlans} subjects={[physics]} grades={[]} />,
    )
    for (const grade of [10, 11, 12]) {
      const box = screen.getByRole('checkbox', {
        name: `Physics Grade ${grade}`,
      }) as HTMLInputElement
      expect(box.checked).toBe(false)
    }
  })

  it('ticking a grade on a new subject creates that grade with no other step', async () => {
    stubFetch()
    render(
      <SubjectsAndGradesPanel gradesWithPlans={gradesWithPlans} subjects={[physics]} grades={[]} />,
    )

    fireEvent.click(screen.getByRole('checkbox', { name: 'Physics Grade 10' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/subject-grades')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ subject: 1, grade: 10 })
  })

  it('edits one subject at a time and clears unsaved names on cancel or switching rows', () => {
    render(
      <SubjectsAndGradesPanel
        gradesWithPlans={gradesWithPlans}
        subjects={[physics, { ...physics, id: 2, name: 'Chemistry' }]}
        grades={[]}
      />,
    )
    expect(screen.getByText('Physics')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
    expect(screen.getByRole('button', { name: 'Save name' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Subject name' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Subject name' }), {
      target: { value: 'Draft name' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Chemistry' }))
    expect(screen.getAllByRole('textbox', { name: 'Subject name' })).toHaveLength(1)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Subject name' }))
    expect((screen.getByRole('textbox', { name: 'Subject name' }) as HTMLInputElement).value).toBe(
      'Chemistry',
    )
    expect(screen.queryByRole('button', { name: 'Delete Physics' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('button', { name: 'Save name' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Chemistry' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
    expect((screen.getByRole('textbox', { name: 'Subject name' }) as HTMLInputElement).value).toBe(
      'Physics',
    )
  })

  it('saves the new name and closes the row on success', async () => {
    stubFetch()
    render(
      <SubjectsAndGradesPanel gradesWithPlans={gradesWithPlans} subjects={[physics]} grades={[]} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Subject name' }), {
      target: { value: ' Applied Physics ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save name' })).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Physics' }))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/subjects/1')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ name: 'Applied Physics' })
  })

  it('deleting a subject with one grade ticked names it and makes no request', () => {
    stubFetch()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <SubjectsAndGradesPanel
        gradesWithPlans={gradesWithPlans}
        subjects={[physics]}
        grades={[ticked(5, 10)]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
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
        gradesWithPlans={gradesWithPlans}
        subjects={[physics]}
        grades={[ticked(7, 12), ticked(5, 10), ticked(6, 11)]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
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
    render(
      <SubjectsAndGradesPanel
        gradesWithPlans={gradesWithPlans}
        subjects={[physics]}
        grades={[ticked(5, 10)]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete Physics' }))
    expect(screen.getByRole('alert')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Physics Grade 10' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a subject with no grades ticked still asks first, then deletes', async () => {
    stubFetch()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(
      <SubjectsAndGradesPanel gradesWithPlans={gradesWithPlans} subjects={[physics]} grades={[]} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit Physics' }))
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
