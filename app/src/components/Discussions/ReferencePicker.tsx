'use client'

/**
 * "Add lesson reference" — one saved version per post (§16.2), chosen as a lesson, then one of its
 * versions (operator decision 2026-10-10) or one of its presentations' versions (issue 1192).
 *
 * ⚑ EXISTING REST ONLY, AS THE VIEWER. The lists come from Payload's own `GET /api/lesson-plans`,
 * `GET /api/lesson-bundle-versions` and `GET /api/deck-versions`, under the caller's ordinary read
 * access — the same rule `findReadableVersions` applies — so this adds no authorization boundary (4a
 * contract). Version authors come back NAMES ONLY (`populate[users][name]`); the server still decides,
 * at create, whether the chosen version is readable (`refVersion`, `refDeckVersion` → 400 otherwise).
 */
import React, { useEffect, useId, useState } from 'react'

import { storedSlideNames } from '@/components/DeckEditor/slideNames'
import FormField from '@/components/FormField'
import { deckOnPlanVersion, type DocumentSnapshot } from '@/lib/derivedLessonEffects'
import { displayTitle } from '@/lib/displayTitle'
import { MAX_POST_TAGS, POST_TAGS, refLabelFor, type PostTag } from '@/lib/discussionText'
import { formatDay } from '@/lib/formatDate'
import { presentationReferenceLabel } from '@/lib/lessonReference'
import { lessonDisplayName } from '@/lib/substrand'
import {
  lessonSearchPath,
  lessonVersionsPath,
  presentationVersionsPath,
} from './referencePickerQueries'
import type { ReferenceData } from './submitPost'

export interface ChosenReference {
  /** The lesson plan version's id, or the presentation version's when `presentation` is set. */
  versionId: number
  label: string
  /** A presentation version (issue 654). */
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
  officialVersion?: number | null
}

interface SavedVersion {
  id: number
  semver: string
  createdAt: string
  author?: { name?: string | null } | number | null
}

type VersionHit = SavedVersion &
  DocumentSnapshot & {
    title?: string | null
    meta?: { substrand_name?: string | null } | null
  }

type PresentationHit = SavedVersion & {
  deck?: { lessonNumber?: number | null; lessonKey?: string | null; substrandId: string } | null
  spec?: Parameters<typeof storedSlideNames>[0]
}

/** One version the picker offers, and the reference it attaches. */
interface VersionChoice {
  version: SavedVersion
  /** What its button says after "Add reference: ". */
  name: string
  reference: ChosenReference
}

async function getDocs<T>(path: string): Promise<T[]> {
  const res = await fetch(path, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(String(res.status))
  return ((await res.json()) as { docs?: T[] }).docs ?? []
}

const findPlans = (query: string) => getDocs<PlanHit>(lessonSearchPath(query))

/** The lesson plan's versions, and its presentations' versions in lesson order, newest first. */
async function findVersions(plan: PlanHit) {
  const [versions, presentations] = await Promise.all([
    getDocs<VersionHit>(lessonVersionsPath(plan.id)),
    getDocs<PresentationHit>(presentationVersionsPath(plan.id)),
  ])
  // A presentation is shown, numbered and named by the Official version, as on the lesson page.
  const official = versions.find(({ id }) => id === plan.officialVersion)
  return {
    versions: versions.map((version): VersionChoice => ({
      version,
      name: `v${version.semver}`,
      reference: {
        versionId: version.id,
        label: refLabelFor(version),
        lessons: version.lessons ?? [],
      },
    })),
    presentations: presentations
      .flatMap((version) => {
        const deck = official && version.deck && deckOnPlanVersion(version.deck, official)
        return deck ? [{ version, lessonNumber: deck.lessonNumber }] : []
      })
      .sort((a, b) => a.lessonNumber - b.lessonNumber)
      .map(({ version, lessonNumber }): VersionChoice => ({
        version,
        name: `Lesson ${lessonNumber} presentation v${version.semver}`,
        reference: {
          versionId: version.id,
          label: presentationReferenceLabel({
            planName: lessonDisplayName(official?.meta?.substrand_name, plan.title),
            lessonNumber,
            semver: version.semver,
          }),
          presentation: true,
          slides: storedSlideNames(version.spec),
        },
      })),
  }
}

const authorOf = (v: SavedVersion): string | null =>
  v.author && typeof v.author === 'object' ? (v.author.name ?? null) : null

function VersionList({
  choices,
  onChoose,
}: {
  choices: VersionChoice[]
  onChoose: (reference: ChosenReference) => void
}) {
  const listId = useId()
  return (
    <ul className="disc-picker__list">
      {choices.map(({ version, name, reference }) => {
        const author = authorOf(version)
        const noteId = `${listId}-${version.id}`
        return (
          <li key={version.id}>
            <button
              type="button"
              className="btn"
              aria-describedby={noteId}
              onClick={() => onChoose(reference)}
            >
              Add reference: {name}
            </button>
            <small id={noteId} className="muted">
              {formatDay(version.createdAt)}
              {author ? ` · ${author}` : ''}
            </small>
          </li>
        )
      })}
    </ul>
  )
}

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
  const [versions, setVersions] = useState<Awaited<ReturnType<typeof findVersions>> | null>(null)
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
    findVersions(plan)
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

  const choose = (reference: ChosenReference) => {
    onChange(reference)
    reset()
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
        </button>{' '}
        <small className="muted">A lesson plan, or one of its presentations.</small>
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
          {versions && versions.versions.length === 0 && (
            <p className="muted">There are no versions of this lesson you can open.</p>
          )}
          {versions && versions.versions.length > 0 && (
            <VersionList choices={versions.versions} onChoose={choose} />
          )}
          {versions && versions.presentations.length > 0 && (
            <>
              <p className="disc-picker__label">Or choose one of its presentations:</p>
              <VersionList choices={versions.presentations} onChoose={choose} />
            </>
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
