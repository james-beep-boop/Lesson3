/**
 * Pins the library's combined client-side filter (perf fix 2026-07-09): subject + grade + query
 * compose with AND semantics, empty criteria pass everything, and grade matches numerically.
 */
import { describe, expect, it } from 'vitest'

import { filterRows, type LessonRow } from '../../src/lib/substrand.js'

const row = (over: Partial<LessonRow>): LessonRow => ({
  id: 1,
  subjectName: 'Biology',
  grade: 10,
  substrandId: '1.1',
  substrandName: 'Cells',
  strandName: 'Life',
  lessonCount: 3,
  ...over,
})

const ROWS: LessonRow[] = [
  row({ id: 1, subjectName: 'Biology', grade: 10, substrandName: 'Cells' }),
  row({ id: 2, subjectName: 'Biology', grade: 11, substrandName: 'Genetics' }),
  row({ id: 3, subjectName: 'Chemistry', grade: 10, substrandName: 'Acids' }),
]

describe('filterRows', () => {
  it('passes everything with empty criteria', () => {
    expect(filterRows(ROWS, {})).toHaveLength(3)
  })

  it('filters by subject and grade together (AND)', () => {
    expect(filterRows(ROWS, { subject: 'Biology', grade: 10 }).map((r) => r.id)).toEqual([1])
  })

  it('composes the search query with the filters', () => {
    expect(filterRows(ROWS, { grade: 10, q: 'acid' }).map((r) => r.id)).toEqual([3])
    expect(filterRows(ROWS, { subject: 'Biology', q: 'acid' })).toHaveLength(0)
  })

  it('matches any selected grade while combining subject and search', () => {
    expect(filterRows(ROWS, { grade: [10, 11] }).map((r) => r.id)).toEqual([1, 2, 3])
    expect(filterRows(ROWS, { grade: [10, 11], subject: 'Biology' }).map((r) => r.id)).toEqual([
      1, 2,
    ])
    expect(filterRows(ROWS, { grade: [10, 11], q: 'genetics' }).map((r) => r.id)).toEqual([2])
    expect(filterRows(ROWS, { grade: [] })).toHaveLength(3)
  })

  it('treats a whitespace query and null grade as absent', () => {
    expect(filterRows(ROWS, { q: '   ', grade: null })).toHaveLength(3)
  })

  it('also matches the lesson titles of the version a row shows (issue 1058)', () => {
    const rows = [
      row({
        id: 4,
        subjectName: 'Biology',
        substrandName: 'Chemicals of Life',
        lessonTitles: ['Properties of Enzymes', 'Factors Affecting Enzyme Activity'],
      }),
      row({ id: 5, subjectName: 'Biology', substrandName: 'Cells', lessonTitles: ['Cell Walls'] }),
      ...ROWS,
    ]
    // A word only in a lesson title, any case, and the first or a later lesson.
    expect(filterRows(rows, { q: 'enzyme' }).map((r) => r.id)).toEqual([4])
    expect(filterRows(rows, { q: 'PROPERTIES' }).map((r) => r.id)).toEqual([4])
    expect(filterRows(rows, { q: 'walls' }).map((r) => r.id)).toEqual([5])
    // Tokens still AND across the plan's fields and its lesson titles.
    expect(filterRows(rows, { q: 'chemicals enzyme' }).map((r) => r.id)).toEqual([4])
    expect(filterRows(rows, { q: 'enzyme walls' })).toHaveLength(0)
    // Filters still apply to a lesson-title match.
    expect(filterRows(rows, { q: 'enzyme', subject: 'Chemistry' })).toHaveLength(0)
    // Plan-title search is unchanged, and rows without lesson titles still match by plan title.
    expect(filterRows(rows, { q: 'cells' }).map((r) => r.id)).toEqual([5, 1])
  })

  it('treats a NaN grade (hand-edited ?grade=abc) as NO grade filter, not an empty catalogue', () => {
    expect(filterRows(ROWS, { grade: Number('abc') })).toHaveLength(3)
  })
})
