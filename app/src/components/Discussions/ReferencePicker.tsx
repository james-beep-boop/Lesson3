'use client'

/**
 * "Add lesson reference" — one saved version per post (§16.2), chosen as a lesson, then one of its
 * versions (operator decision 2026-10-10).
 *
 * ⚑ EXISTING REST ONLY, AS THE VIEWER. Both lists come from Payload's own `GET /api/lesson-plans` and
 * `GET /api/lesson-bundle-versions`, under the caller's ordinary read access — the same rule
 * `findReadableVersions` applies — so this adds no authorization boundary (4a contract). Version authors
 * come back NAMES ONLY (`populate[users][name]`); the server still decides, at create, whether the chosen
 * version is readable (`refVersion` → 400 otherwise).
 */
import React, { useEffect, useId, useState } from 'react'

import FormField from '@/components/FormField'
import { displayTitle } from '@/lib/displayTitle'
import { MAX_POST_TAGS, POST_TAGS, refLabelFor, type PostTag } from '@/lib/discussionText'
import { formatDay } from '@/lib/formatDate'
import { lessonSearchPath, lessonVersionsPath } from './referencePickerQueries'
import type { ReferenceData } from './submitPost'

export interface ChosenReference {
  /** The lesson plan version's id, or the presentation version's when `presentation` is set. */
  versionId: number
  label: string
  /** A presentation version (issue 654). It arrives only as a prefill; the picker chooses lessons. */
  presentation?: boolean
  /** What "Which lesson?" offers: the lesson plan version's lessons. */
  lessons?: LessonChoice[]
  /** What "Which slide?" offers: the presentation version's slides, slide 1 first. */
  slides?: string[]
  /** The optional choices. They belong to this reference, so they go when it does. */
  lesson?: number
  slide?: number
  tags?: PostTag[]
}

interface LessonChoice {
  number?: number | null
  title?: string | null
}

/** The post's reference fields for a chosen reference: one of the two kinds, never both. */
export const referenceData = (reference: ChosenReference | null): ReferenceData =>
  !reference
    ? {}
    : {
        ...(reference.presentation
          ? { refDeckVersion: reference.versionId, refSlide: reference.slide }
          : { refVersion: reference.versionId, refLesson: reference.lesson }),
        ...(reference.tags?.length ? { tags: reference.tags } : {}),
      }

interface PlanHit {
  id: number
  title: string
}

interface VersionHit {
  id: number
  semver: string
  title?: string | null
  createdAt: string
  meta?: { substrand_name?: string | null } | null
  lessons?: LessonChoice[] | null
  author?: { name?: string | null } | number | null
}

async function getDocs<T>(path: string): Promise<T[]> {
  const res = await fetch(path, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(String(res.status))
  return ((await res.json()) as { docs?: T[] }).docs ?? []
}

const findPlans = (query: string) => getDocs<PlanHit>(lessonSearchPath(query))
const findVersions = (planId: number) => getDocs<VersionHit>(lessonVersionsPath(planId))

const authorOf = (v: VersionHit): string | null =>
  v.author && typeof v.author === 'object' ? (v.author.name ?? null) : null

/** The optional choices for an attached reference: which lesson or slide, and up to three tags. */
function ReferenceDetails({
  value,
  onChange,
  disabled,
}: {
  value: ChosenReference
  onChange: (next: ChosenReference) => void
  disabled: boolean
}) {
  const tags = value.tags ?? []
  const choices = value.presentation
    ? (value.slides ?? []).map((name, i) => ({ number: i + 1, name }))
    : (value.lessons ?? []).flatMap(({ number, title }) =>
        number == null
          ? []
          : [{ number, name: `Lesson ${number}${title?.trim() ? ` · ${title.trim()}` : ''}` }],
      )
  const field = value.presentation ? 'slide' : 'lesson'
  return (
    <>
      {choices.length > 0 && (
        <FormField label={value.presentation ? 'Which slide?' : 'Which lesson?'} hint="Optional.">
          {(ids) => (
            <select
              {...ids}
              value={value[field] ?? ''}
              onChange={(e) =>
                onChange({ ...value, [field]: e.target.value ? Number(e.target.value) : undefined })
              }
              disabled={disabled}
            >
              <option value="">
                {value.presentation ? 'The whole presentation' : 'The whole lesson plan'}
              </option>
              {choices.map(({ number, name }) => (
                <option key={number} value={number}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </FormField>
      )}
      <div className="disc-tags" role="group" aria-label="Tags">
        <span className="disc-picker__label">Tags (optional, up to {MAX_POST_TAGS}):</span>
        {POST_TAGS.map((tag) => {
          const chosen = tags.includes(tag.value)
          return (
            <button
              key={tag.value}
              type="button"
              className={`btn btn--quiet btn--compact${chosen ? ' is-active' : ''}`}
              aria-pressed={chosen}
              disabled={disabled || (!chosen && tags.length >= MAX_POST_TAGS)}
              onClick={() =>
                onChange({
                  ...value,
                  tags: chosen ? tags.filter((t) => t !== tag.value) : [...tags, tag.value],
                })
              }
            >
              {tag.label}
            </button>
          )
        })}
      </div>
    </>
  )
}

export default function ReferencePicker({
  value,
  onChange,
  onPendingChange,
  disabled,
}: {
  value: ChosenReference | null
  onChange: (next: ChosenReference | null) => void
  onPendingChange: (pending: boolean) => void
  disabled: boolean
}) {
  // Opening the picker expresses intent to attach a reference. Only choosing a version or explicitly
  // cancelling clears the composer's pending flag; a lookup finishing (or failing) does not.
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Results are kept with the query they answer, so a stale answer is never shown for a newer query.
  const [found, setFound] = useState<{ query: string; plans: PlanHit[] } | null>(null)
  const [plan, setPlan] = useState<PlanHit | null>(null)
  const [versions, setVersions] = useState<VersionHit[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()

  // Search as the teacher types, after a short pause; the newest query wins.
  useEffect(() => {
    if (!open || plan) return
    const q = query.trim()
    if (q.length < 2) return
    let live = true
    const timer = setTimeout(() => {
      findPlans(q)
        .then((hits) => live && (setFound({ query: q, plans: hits }), setError(null)))
        .catch(() => live && setError('Lessons could not be searched. Try again.'))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [open, plan, query])

  useEffect(() => {
    if (!plan) return
    let live = true
    findVersions(plan.id)
      .then((hits) => live && (setVersions(hits), setError(null)))
      .catch(() => live && setError('The versions could not be loaded. Try again.'))
    return () => {
      live = false
    }
  }, [plan])

  // What the list shows: only the answer to the query as it reads NOW (two or more characters).
  const plans = found && found.query === query.trim() ? found.plans : null

  // Choosing (or un-choosing) a lesson clears its versions here, in the event — not in the effect.
  const choosePlan = (next: PlanHit | null) => {
    setVersions(null)
    setPlan(next)
    setError(null)
  }

  const reset = () => {
    onPendingChange(false)
    setOpen(false)
    setQuery('')
    setFound(null)
    choosePlan(null)
    setError(null)
  }

  if (value) {
    return (
      <div className="disc-picker">
        <span className="disc-picker__label">
          {value.presentation ? 'Presentation reference:' : 'Lesson reference:'}
        </span>{' '}
        <strong>{value.label}</strong>{' '}
        <button
          type="button"
          className="btn btn--quiet btn--compact"
          onClick={() => onChange(null)}
          disabled={disabled}
        >
          Remove
        </button>
        <ReferenceDetails value={value} onChange={onChange} disabled={disabled} />
      </div>
    )
  }

  if (!open) {
    return (
      <div className="disc-picker">
        <button
          type="button"
          className="btn"
          onClick={() => {
            onPendingChange(true)
            setOpen(true)
          }}
          disabled={disabled}
        >
          Add lesson reference
        </button>
      </div>
    )
  }

  return (
    <fieldset className="disc-picker disc-picker--open" disabled={disabled}>
      <legend>Add lesson reference</legend>
      <p className="muted" role="status">
        Choose a lesson version before posting, or cancel to post without a lesson reference.
      </p>
      {!plan ? (
        <>
          <label htmlFor={inputId} className="disc-picker__label">
            Find a lesson by its title
          </label>
          <input
            id={inputId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
            maxLength={200}
            autoFocus
          />
          {plans && plans.length === 0 && <p className="muted">No lessons match.</p>}
          {plans && plans.length > 0 && (
            <ul className="disc-picker__list">
              {plans.map((p) => (
                <li key={p.id}>
                  <button type="button" className="btn btn--quiet" onClick={() => choosePlan(p)}>
                    {displayTitle(p.title ?? 'Lesson plan')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <p className="disc-picker__label">
            Choose a version to attach: <strong>{displayTitle(plan.title ?? 'Lesson plan')}</strong>{' '}
            <button
              type="button"
              className="btn btn--quiet btn--compact"
              onClick={() => choosePlan(null)}
            >
              Choose another lesson
            </button>
          </p>
          {versions === null && !error && <p className="muted">Loading versions…</p>}
          {versions && versions.length === 0 && (
            <p className="muted">There are no versions of this lesson you can open.</p>
          )}
          {versions && versions.length > 0 && (
            <ul className="disc-picker__list">
              {versions.map((v) => {
                const author = authorOf(v)
                return (
                  <li key={v.id}>
                    <button
                      type="button"
                      className="btn"
                      aria-describedby={`${inputId}-version-${v.id}`}
                      onClick={() => {
                        onChange({
                          versionId: v.id,
                          label: refLabelFor(v),
                          lessons: v.lessons ?? [],
                        })
                        reset()
                      }}
                    >
                      Add reference: v{v.semver}
                    </button>
                    <small id={`${inputId}-version-${v.id}`} className="muted">
                      {formatDay(v.createdAt)}
                      {author ? ` · ${author}` : ''}
                    </small>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
      {error && (
        <p className="inline-error" role="status">
          {error}
        </p>
      )}
      <button type="button" className="btn btn--quiet btn--compact" onClick={reset}>
        Cancel
      </button>
    </fieldset>
  )
}
