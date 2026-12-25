// @vitest-environment jsdom
/**
 * Issue 964: the Combine review and the editor's jump bar read the form's STRUCTURE, not its prose,
 * so a keystroke no longer rebuilds the whole form (`LessonControls/formStructure.ts`).
 *
 * The rules pinned here:
 *   - Combine: a conflict's path is memoised across prose keystrokes, the value read through it is
 *     the live one, and after rows are added, removed, duplicated or moved each conflict still points
 *     at its own row — the same path `captureFieldPath` finds in the whole document.
 *   - Jump bar: its key changes when a lesson is added, removed or moved, or its number or title
 *     changes, and stays equal while prose elsewhere is typed.
 *
 * Form changes go through Payload's OWN reducer (deep-imported: the package entry pulls in CSS), so
 * these also pin the assumption the helpers rest on — that Payload keeps each array's `rows` metadata
 * in step with its fields.
 */
import { renderHook } from '@testing-library/react'
import type { FormState } from 'payload'
import { reduceFieldsToValues } from 'payload/shared'
import { describe, expect, it } from 'vitest'

import { fieldReducer } from '../../node_modules/@payloadcms/ui/dist/forms/Form/fieldReducer.js'
import {
  combineStructureKey,
  lessonNavKey,
  useConflictPaths,
  type LessonEntry,
} from '../../src/components/LessonControls/formStructure'
import { conflictKey } from '../../src/lib/combine/draft'
import { captureFieldPath } from '../../src/lib/editRecovery/projection'

type Action = Parameters<typeof fieldReducer>[1]
const act = (fields: FormState, action: Action): FormState => fieldReducer(fields, action)
const type = (fields: FormState, path: string, value: string) =>
  act(fields, { type: 'UPDATE', path, value } as Action)

// Object-id shaped, as Payload makes them (DUPLICATE_ROW only renews ids of this shape).
const id = (n: number) => n.toString(16).padStart(24, '0')
const [L1, L2, L3, F1, F2, F3, S1, S2, T1, T2] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id)

/** A form state shaped like Payload's for a plan: leaves plus `rows` on every array field. */
function planForm(): FormState {
  const state: Record<
    string,
    { value: unknown; rows?: { id: string }[]; disableFormData?: boolean }
  > = {}
  const array = (path: string, rows: [string, Record<string, string>][]) => {
    // As Payload builds it: a non-empty array's own value (its row count) stays out of the data.
    state[path] = {
      value: rows.length,
      rows: rows.map(([rowId]) => ({ id: rowId })),
      disableFormData: rows.length > 0,
    }
    rows.forEach(([rowId, leaves], i) => {
      state[`${path}.${i}.id`] = { value: rowId }
      for (const [k, v] of Object.entries(leaves)) state[`${path}.${i}.${k}`] = { value: v }
    })
  }
  array('lessons', [
    [L1, { number: '1', title: 'Cells', overview: 'overview 1', 'slo.knowledge': 'know 1' }],
    [L2, { number: '2', title: 'Osmosis', overview: 'overview 2', 'slo.knowledge': 'know 2' }],
    [L3, { number: '3', title: 'Transport', overview: 'overview 3', 'slo.knowledge': 'know 3' }],
  ])
  array('lessons.0.framework', [[F1, { teacherMoves: 'moves F1' }]])
  array('lessons.1.framework', [
    [F2, { teacherMoves: 'moves F2' }],
    [F3, { teacherMoves: 'moves F3' }],
  ])
  array('lessons.2.framework', [])
  state['finalExplanation.instructions'] = { value: 'instructions' }
  array('finalExplanation.sections', [
    [S1, { prompt: 'prompt S1' }],
    [S2, { prompt: 'prompt S2' }],
  ])
  array('summaryTable.lessons', [
    [T1, { learned: 'learned T1' }],
    [T2, { learned: 'learned T2' }],
  ])
  return state as FormState
}

// One conflict per scope, plus their texts in the starting form, so a test can check that each
// path still lands on its own row's text after the rows move.
const CONFLICTS = [
  { key: `lesson:${L1}`, field: 'overview', text: 'overview 1' },
  { key: `slo:${L2}`, field: 'knowledge', text: 'know 2' },
  { key: `framework:${F2}`, field: 'teacherMoves', text: 'moves F2' },
  { key: `framework:${F3}`, field: 'teacherMoves', text: 'moves F3' },
  { key: 'finalExplanation', field: 'instructions', text: 'instructions' },
  { key: `section:${S1}`, field: 'prompt', text: 'prompt S1' },
  { key: `summaryLesson:${T2}`, field: 'learned', text: 'learned T2' },
]

const renderPaths = (initial: FormState) =>
  renderHook(({ fields }) => useConflictPaths(fields, CONFLICTS), {
    initialProps: { fields: initial },
  })

/** Every conflict's path is the one the whole document gives, and reads its own row's text. */
function expectFollowsRows(fields: FormState, paths: Map<string, string | null> | null) {
  const doc = reduceFieldsToValues(fields, true)
  for (const c of CONFLICTS) {
    const path = paths?.get(conflictKey(c)) ?? null
    expect(path, c.key).toBe(captureFieldPath(doc, c.key, c.field))
    expect(path && fields[path]?.value, c.key).toBe(c.text)
  }
}

describe('Combine review: conflict paths follow structure, values stay live', () => {
  it('finds the same path as the whole document for every scope', () => {
    const fields = planForm()
    const { result } = renderPaths(fields)
    expectFollowsRows(fields, result.current)
    expect(result.current?.get(conflictKey(CONFLICTS[2]))).toBe(
      'lessons.1.framework.0.teacherMoves',
    )
  })

  it('keeps the same paths while prose is typed, and reads the typed value', () => {
    let fields = planForm()
    const { result, rerender } = renderPaths(fields)
    const before = result.current
    for (const c of ['o', 'ov', 'ove']) {
      fields = type(fields, 'lessons.0.overview', c)
      fields = type(fields, 'lessons.1.title', `Osmosis ${c}`)
      rerender({ fields })
    }
    // ⚑ The same Map: nothing was rebuilt for a prose keystroke (issue 964).
    expect(result.current).toBe(before)
    const path = result.current?.get(conflictKey(CONFLICTS[0]))
    expect(path).toBe('lessons.0.overview')
    expect(fields[path!]?.value).toBe('ove')
  })

  it('builds nothing while no conflicts are shown', () => {
    const { result } = renderHook(() => useConflictPaths(planForm(), null))
    expect(result.current).toBeNull()
  })

  const changes: [string, (fields: FormState) => FormState][] = [
    [
      'a lesson moved',
      (f) =>
        act(f, { type: 'MOVE_ROW', path: 'lessons', moveFromIndex: 0, moveToIndex: 2 } as Action),
    ],
    [
      'a lesson moved back',
      (f) =>
        act(f, { type: 'MOVE_ROW', path: 'lessons', moveFromIndex: 2, moveToIndex: 0 } as Action),
    ],
    [
      'a framework row moved',
      (f) =>
        act(f, {
          type: 'MOVE_ROW',
          path: 'lessons.1.framework',
          moveFromIndex: 1,
          moveToIndex: 0,
        } as Action),
    ],
    [
      'a lesson added in front',
      (f) => act(f, { type: 'ADD_ROW', path: 'lessons', rowIndex: 0 } as Action),
    ],
    [
      'a framework row added',
      (f) => act(f, { type: 'ADD_ROW', path: 'lessons.1.framework', rowIndex: 0 } as Action),
    ],
    [
      'a lesson removed',
      (f) => act(f, { type: 'REMOVE_ROW', path: 'lessons', rowIndex: 2 } as Action),
    ],
    [
      'a lesson duplicated',
      (f) => act(f, { type: 'DUPLICATE_ROW', path: 'lessons', rowIndex: 0 } as Action),
    ],
    [
      'sections moved',
      (f) =>
        act(f, {
          type: 'MOVE_ROW',
          path: 'finalExplanation.sections',
          moveFromIndex: 0,
          moveToIndex: 1,
        } as Action),
    ],
    [
      'a summary lesson removed',
      (f) => act(f, { type: 'REMOVE_ROW', path: 'summaryTable.lessons', rowIndex: 0 } as Action),
    ],
  ]
  for (const [name, change] of changes) {
    it(`still points at each conflict's own row after ${name}`, () => {
      const fields = planForm()
      const { result, rerender } = renderPaths(fields)
      const before = result.current
      const next = change(fields)
      expect(combineStructureKey(next)).not.toBe(combineStructureKey(fields))
      rerender({ fields: next })
      expect(result.current).not.toBe(before)
      expectFollowsRows(next, result.current)
    })
  }

  it('gives no path to a conflict whose row was removed', () => {
    const fields = act(planForm(), {
      type: 'REMOVE_ROW',
      path: 'lessons.1.framework',
      rowIndex: 1,
    } as Action)
    const { result } = renderPaths(fields)
    expect(result.current?.get(conflictKey(CONFLICTS[3]))).toBeNull()
    expect(result.current?.get(conflictKey(CONFLICTS[2]))).toBe(
      'lessons.1.framework.0.teacherMoves',
    )
  })
})

describe('Jump bar: lessons from structure, numbers and titles only', () => {
  const entries = (fields: FormState) => JSON.parse(lessonNavKey(fields)) as LessonEntry[]
  const labels = (fields: FormState) => entries(fields).map((l) => `${l.number} ${l.title}`)

  it('lists the lessons in order, and not the Summary Table rows', () => {
    expect(entries(planForm())).toEqual([
      { index: 0, number: 1, title: 'Cells' },
      { index: 1, number: 2, title: 'Osmosis' },
      { index: 2, number: 3, title: 'Transport' },
    ])
  })

  it('stays equal while prose is typed anywhere', () => {
    const fields = planForm()
    for (const path of [
      'lessons.0.overview',
      'lessons.1.slo.knowledge',
      'lessons.1.framework.0.teacherMoves',
      'finalExplanation.sections.0.prompt',
      'summaryTable.lessons.1.learned',
    ])
      expect(lessonNavKey(type(fields, path, 'typed')), path).toBe(lessonNavKey(fields))
  })

  it('changes with a title or a number', () => {
    const fields = planForm()
    expect(labels(type(fields, 'lessons.1.title', 'Diffusion'))[1]).toBe('2 Diffusion')
    expect(labels(type(fields, 'lessons.2.number', '7'))[2]).toBe('7 Transport')
  })

  it('changes when a lesson is added, removed or moved', () => {
    const fields = planForm()
    const added = act(fields, { type: 'ADD_ROW', path: 'lessons', rowIndex: 1 } as Action)
    // The new row's number is not loaded yet, so it shows its position.
    expect(labels(added)).toEqual(['1 Cells', '2 ', '2 Osmosis', '3 Transport'])
    const removed = act(fields, { type: 'REMOVE_ROW', path: 'lessons', rowIndex: 0 } as Action)
    expect(labels(removed)).toEqual(['2 Osmosis', '3 Transport'])
    const moved = act(fields, {
      type: 'MOVE_ROW',
      path: 'lessons',
      moveFromIndex: 2,
      moveToIndex: 0,
    } as Action)
    expect(labels(moved)).toEqual(['3 Transport', '1 Cells', '2 Osmosis'])
  })

  it('lists nothing for a form without lessons', () => {
    expect(entries({} as FormState)).toEqual([])
  })
})
