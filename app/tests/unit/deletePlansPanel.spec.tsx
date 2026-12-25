// @vitest-environment jsdom
/**
 * Manage → Delete a plan / a presentation (issue 1144). The tree folds like the Lessons page: every
 * strand starts closed, ticking a closed strand selects its plans without opening it, and the selection
 * bar (the shared `SelectionBar`) says what it holds. Opening a strand shows its plans already ticked.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/components/Notices', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { DeletePlansPanel } = await import('@/components/AdminDashboard/DeletePlansPanel')

const plan = (id: number, substrandId: string, substrandName: string, strandName: string) => ({
  id,
  subjectName: 'Biology',
  grade: 10,
  substrandId,
  substrandName,
  strandName,
})

// Two strands: "Strand 1: Cells" holds two plans, "Strand 2: Plants" holds one.
const rows = [
  plan(1, '1.1', 'Cell structure', 'Strand 1: Cells'),
  plan(2, '1.2', 'Cell division', 'Strand 1: Cells'),
  plan(3, '2.1', 'Photosynthesis', 'Strand 2: Plants'),
]
const CELLS = 'Strand 1: Cells'
const PLANTS = 'Strand 2: Plants'
const SG = 'Biology · Grade 10'

const strandBox = (strand: string) =>
  screen.getByRole<HTMLInputElement>('checkbox', { name: `${strand} in ${SG}` })
const strandToggle = (strand: string) =>
  screen.getByRole('button', { name: new RegExp(`^${strand}`) })
const bar = () => screen.getByRole('status')

afterEach(cleanup)

it('starts every strand closed: its plans are not on the page until it is opened', () => {
  render(<DeletePlansPanel rows={rows} />)

  expect(screen.queryByText('Cell structure')).toBeNull()
  expect(screen.queryByText('Photosynthesis')).toBeNull()
  expect(strandToggle(CELLS).getAttribute('aria-expanded')).toBe('false')
  expect(strandToggle(PLANTS).getAttribute('aria-expanded')).toBe('false')
  // The count says how much is inside without opening it.
  expect(strandToggle(CELLS).textContent).toContain('2 lesson plans')
})

it('ticking a closed strand selects its plans and counts them in the bar, without opening it', () => {
  render(<DeletePlansPanel rows={rows} />)

  fireEvent.click(strandBox(CELLS))

  expect(bar().textContent).toBe('2 lesson plans selected · Cell structure, Cell division')
  const deleteButton = screen.getByRole('button', { name: 'Delete selected (2)' })
  expect(deleteButton.classList.contains('btn--danger')).toBe(true)
  expect(strandToggle(CELLS).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Cell structure')).toBeNull()
})

it('opening a strand shows its plans already ticked', () => {
  render(<DeletePlansPanel rows={rows} />)
  fireEvent.click(strandBox(CELLS))

  fireEvent.click(strandToggle(CELLS))

  expect(strandToggle(CELLS).getAttribute('aria-expanded')).toBe('true')
  const list = within(screen.getByRole('list'))
  expect(
    list.getByRole<HTMLInputElement>('checkbox', { name: 'Select Cell structure' }).checked,
  ).toBe(true)
  expect(
    list.getByRole<HTMLInputElement>('checkbox', { name: 'Select Cell division' }).checked,
  ).toBe(true)
})

it('shows the strand box as mixed when only some of its plans are ticked', () => {
  render(<DeletePlansPanel rows={rows} />)
  fireEvent.click(strandToggle(CELLS))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cell structure' }))

  expect(strandBox(CELLS).indeterminate).toBe(true)
  expect(strandBox(CELLS).checked).toBe(false)
})

it('names the first two selected plans, with an ellipsis when there are more; Clear empties the bar', () => {
  render(<DeletePlansPanel rows={rows} />)

  // The subject-grade box selects all three plans across both strands.
  fireEvent.click(screen.getByRole('checkbox', { name: SG }))
  expect(bar().textContent).toBe('3 lesson plans selected · Cell structure, Cell division…')

  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(screen.queryByRole('status')).toBeNull()
})

it('says presentations, not lesson plans, when the same panel lists presentations', () => {
  render(<DeletePlansPanel rows={rows} collection="decks" />)

  fireEvent.click(strandBox(PLANTS))

  expect(bar().textContent).toBe('1 presentation selected · Photosynthesis')
  expect(screen.getByRole('button', { name: 'Delete selected (1)' })).toBeTruthy()
})

// Issue 1183: the subject grade must outlive what Recently deleted can still restore.
it('says a whole subject grade can be deleted only once Recently deleted no longer holds its items', () => {
  render(<DeletePlansPanel rows={rows} />)

  fireEvent.click(screen.getByRole('checkbox', { name: SG }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete selected (3)' }))

  const text = screen.getByRole('dialog').textContent
  expect(text).toContain(
    'The subject grade itself stays. You can delete it from Subjects and grades once Recently deleted no longer holds its items.',
  )
  expect(text).not.toContain('Once it is empty')
})
