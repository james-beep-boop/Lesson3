import { useEffect, useState } from 'react'
import type { FormState } from 'payload'

import { minutesTotalCheck } from '../../decks/buildMessages'
import { isWholeMinutes, minutesRefusal } from '../../decks/fieldLabels'
import { slideCount, SLIDES } from './model'
import { storedFormState } from './storedFormState'

/**
 * How long the lesson is, or null while that is not known. The save checks a presentation with the
 * same lesson plan version. No answer means no running total, never a broken editor: the save still
 * checks.
 */
export function useLessonMinutes(
  /** The presentation version, or null not to ask. */
  id: string | number | null | undefined,
  planVersion: number | null,
): number | null {
  const url =
    id == null
      ? null
      : `/api/deck-versions/${id}/lesson-minutes${planVersion == null ? '' : `?planVersion=${planVersion}`}`
  const [answer, setAnswer] = useState<{ url: string; minutes: number } | null>(null)
  useEffect(() => {
    if (!url) return
    let cancelled = false
    fetch(url, { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((out: { minutes?: unknown } | null) => {
        if (!cancelled && typeof out?.minutes === 'number') setAnswer({ url, minutes: out.minutes })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [url])
  return answer && answer.url === url ? answer.minutes : null
}

/**
 * The minutes the builder adds up. The sum is written inside its build function, in a vendored file
 * that is not ours to change, so `tests/unit/deckMinutes.spec.ts` checks this against the builder.
 */
export function slidesTotal(fields: FormState, prefix = 'spec'): number {
  const minutes = (path: string) => Number(fields[`${prefix}.${path}`]?.value ?? 0)
  const paths = [
    'unit_map_minutes',
    'goals_minutes',
    // Without rules there is no Safety slide.
    ...(fields[`${prefix}.safety.rules`]?.rows?.length ? ['safety.minutes'] : []),
    ...Array.from(
      { length: slideCount(fields, prefix) },
      (_, index) => `${SLIDES}.${index}.minutes`,
    ),
    'summary.minutes',
  ]
  return paths.reduce((sum, path) => sum + minutes(path), 0)
}

/** The running total: "Slides: 81 of 80 minutes", and what is wrong with it. */
export type MinutesTotal = { text: string; message: string | null }

/**
 * The running total to show (null while the lesson's length is not known), and why the server would
 * refuse to save the form's minutes. As there, minutes the saved version already had are not refused:
 * a teacher who may not change them can still save words.
 */
export function checkMinutes(
  fields: FormState,
  savedSpec: unknown,
  lesson: number | null,
  prefix = 'spec',
): { total: MinutesTotal | null; refusal: string | null } {
  const saved = storedFormState((savedSpec ?? {}) as Record<string, unknown>)
  const at = (path: string) => path.slice(prefix.length + 1)
  // In the form's order, which is the schema's, as the server reads them.
  const invalid = Object.keys(fields).find((path) => {
    const value = fields[path]?.value
    return (
      path.startsWith(`${prefix}.`) &&
      /[._]minutes$/.test(path) &&
      (value ?? null) !== (saved[`spec.${at(path)}`]?.value ?? null) &&
      !isWholeMinutes(value)
    )
  })
  const refusal = invalid ? minutesRefusal(at(invalid)) : null
  if (lesson === null) return { total: null, refusal }
  const sum = slidesTotal(fields, prefix)
  const { text, message, refusal: wrongTotal } = minutesTotalCheck(sum, slidesTotal(saved), lesson)
  return { total: { text, message }, refusal: refusal ?? wrongTotal }
}
