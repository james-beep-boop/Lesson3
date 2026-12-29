import { useEffect, useState } from 'react'
import type { FormState } from 'payload'

import {
  isWholeMinutes,
  minutesRefusal,
  minutesTotalRefusal,
  minutesTotalText,
} from '../../decks/fieldLabels'
import { slideCount, SLIDES } from './model'
import { storedFormState } from './storedFormState'

/** How long to wait before asking for the lesson's length again. */
const ASK_AGAIN_MS = 10_000

/**
 * The lesson's length a save would check the slides' minutes against: null when it would not check them,
 * undefined while that is not known. Asked again when the total changes, and every few seconds while
 * there is no answer or while the total differs from the plan's Official version, which a save without
 * `planVersion` uses and which can change while the editor is open.
 */
export function useLessonMinutes(
  /** The presentation version, or null not to ask. */
  id: string | number | null | undefined,
  planVersion: number | null,
  total: number,
): number | null | undefined {
  const url =
    id == null
      ? null
      : `/api/deck-versions/${id}/lesson-minutes${planVersion == null ? '' : `?planVersion=${planVersion}`}`
  const [answer, setAnswer] = useState<{ url: string; minutes: number | null } | null>(null)
  useEffect(() => {
    if (!url) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = async () => {
      const out = (await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
      })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null)) as { minutes?: number | null } | null
      if (cancelled) return
      const minutes = out?.minutes
      if (minutes !== undefined) setAnswer({ url, minutes })
      const mayChange = planVersion === null && minutes !== null && minutes !== total
      if (minutes === undefined || mayChange) timer = setTimeout(() => void ask(), ASK_AGAIN_MS)
    }
    void ask()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [url, planVersion, total])
  return answer && answer.url === url ? answer.minutes : undefined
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

/** Why a changed total cannot be saved yet. */
const CHECKING = "The minutes changed. Checking them against the lesson's length. Please wait."

/**
 * The running total to show (null while there is no length to compare it with), and why the server would
 * refuse to save the form's minutes. As there, minutes the saved version already had are not refused: a
 * teacher who may not change them can still save words. So an unchanged total never waits for `lesson`.
 */
export function checkMinutes(
  fields: FormState,
  savedSpec: unknown,
  /** The answer of {@link useLessonMinutes}. */
  lesson: number | null | undefined,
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
  const savedSum = slidesTotal(saved)
  if (lesson === undefined) {
    return { total: null, refusal: refusal ?? (sum === savedSum ? null : CHECKING) }
  }
  const message = sum === lesson ? null : minutesTotalRefusal(sum, lesson)
  return {
    total: { text: minutesTotalText(sum, lesson), message },
    refusal: refusal ?? (savedSum === lesson ? message : null),
  }
}
