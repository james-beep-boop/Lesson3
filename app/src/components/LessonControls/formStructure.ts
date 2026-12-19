/**
 * Structure-only views of the version editor's form state (issue 964), cheap enough to compute on
 * every keystroke.
 *
 * Payload's form state changes identity on every edit, and the editor holds thousands of field paths
 * for a 10–12 lesson plan. The Combine review and the jump bar each used to walk all of them per key
 * (the Combine review rebuilt the whole document with `getData()`; the jump bar ran a regex over
 * every path). Both only need the STRUCTURE: which rows exist, in what order, and for the jump bar
 * each lesson's number and title.
 *
 * Both read an array's rows from its `rows` metadata (`fields['lessons'].rows`), which Payload's own
 * reducer keeps in step on add, remove, duplicate and move, and whose ids it keeps equal to each
 * row's `<path>.<i>.id` leaf (verified in @payloadcms/ui 3.95 `fieldReducer.js`). That costs one step
 * per row, not one per field.
 *
 * Both keys are STRINGS, so a memo can depend on them (or a `useFormFields` selector can compare
 * them): typing prose leaves the string equal, and the expensive part is not redone.
 */
import { useMemo } from 'react'
import type { FormState } from 'payload'

import { conflictKey } from '../../lib/combine/draft'
import { captureFieldPath } from '../../lib/editRecovery/projection'

/** The ids of the rows of the array field at `path`, in order. */
const rowIds = (fields: FormState, path: string): string[] =>
  (fields[path]?.rows ?? []).map((row) => String(row.id))

/**
 * Every row id {@link captureFieldPath} looks a conflict up by, in form order, as a document-shaped
 * JSON string: lessons and their framework rows, Final Explanation sections and Summary Table lessons.
 * It changes when a row is added, removed or moved, and never when prose is typed.
 */
export function combineStructureKey(fields: FormState): string {
  const rows = (path: string) => rowIds(fields, path).map((id) => ({ id }))
  return JSON.stringify({
    lessons: rowIds(fields, 'lessons').map((id, i) => ({
      id,
      framework: rows(`lessons.${i}.framework`),
    })),
    finalExplanation: { sections: rows('finalExplanation.sections') },
    summaryTable: { lessons: rows('summaryTable.lessons') },
  })
}

type Conflict = { key: string; field: string }

/**
 * Each Combine conflict's current form path (or null when its row is gone), keyed by
 * {@link conflictKey}; null while there are no conflicts to show.
 *
 * ⚑ Memoised on {@link combineStructureKey}, NOT on `fields`: paths depend only on structure, so a
 * keystroke in prose reuses the same map, while adding, removing or moving a row rebuilds it. Callers
 * still read each VALUE from the live `fields` at render, which keeps the shown text current as the
 * person types. (Memoising on `fields` rebuilt the whole document per keystroke.)
 */
export function useConflictPaths(
  fields: FormState,
  conflicts: readonly Conflict[] | null,
): Map<string, string | null> | null {
  const structure = conflicts ? combineStructureKey(fields) : null
  return useMemo(() => {
    if (!conflicts || structure == null) return null
    const skeleton = JSON.parse(structure) as Record<string, unknown>
    return new Map(
      conflicts.map((c) => [conflictKey(c), captureFieldPath(skeleton, c.key, c.field)]),
    )
  }, [conflicts, structure])
}

export interface LessonEntry {
  index: number
  number: number
  title: string
}

/**
 * The jump bar's lessons as a JSON string of {@link LessonEntry}: one per `lessons` row, its number
 * (falling back to its position when the number is not loaded) and its title. It changes when a
 * lesson is added, removed or moved, or its number or title changes; typing anywhere else leaves it
 * equal.
 */
export function lessonNavKey(fields: FormState): string {
  const lessons: LessonEntry[] = (fields.lessons?.rows ?? []).map((_, index) => ({
    index,
    number: Number(fields[`lessons.${index}.number`]?.value) || index + 1,
    title: String(fields[`lessons.${index}.title`]?.value ?? ''),
  }))
  return JSON.stringify(lessons)
}
