'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { Button } from '@payloadcms/ui'
import Modal from '../Modal'
import { RENDER_NOTE, renderOf } from '../EditRecovery/restoreDiff'
import { withDeadline } from '../EditRecovery/deadline'
import { COMPARISON_FAILED, ComparisonError } from './comparisonError'
import { conflictKey, type CombineContext } from '../../lib/combine/draft'
import type { CombineConflict, CombinePlan } from '../../lib/combine/engine'
import { projectCapture } from '../../lib/editRecovery/projection'
import { editVersionHref } from '../../lib/editVersionHref'
import { editingAvailableAtWidth } from '../../lib/editingViewport'
import { formatDay } from '../../lib/formatDate'

/**
 * `note`: "Based on an older plan" for a version from before a replace (issue 770), else absent.
 * `createdAt`: when it was saved, which tells two versions with the same number and note apart.
 */
export type VersionChoice = {
  id: number
  semver?: string | null
  note?: string | null
  createdAt?: string | null
}
export type Comparison = {
  a: VersionChoice
  b: VersionChoice
  base: VersionChoice | null
  plan: CombinePlan
  alreadyIncluded?: 'a' | 'b' | null
}

const lowerFirst = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`

/**
 * A version's name in the review: its number, and its round note when it has one (issue 770). After a
 * replace the same number can name two versions, so "Use 1.0.1’s text" alone would not say which.
 */
export function versionName(v: VersionChoice, extra?: string): string {
  const semver = v.semver ?? ''
  const parts = [v.note ? lowerFirst(v.note) : null, extra].filter(Boolean)
  return parts.length ? `${semver} (${parts.join(', ')})` : semver
}

/**
 * One side's name, never the same as the other side's (review of #795, R6). Two versions from older
 * plans can share both number and note (a teacher's 1.0.1 from each of two replaced plans), so then
 * each side also says which it is. Side `a` is always the version open in the editor: Combine starts
 * from it (`loadComparison(id, …)`), and "Continue in version …" reopens the editor on the other.
 */
export function sideName(comparison: Pick<Comparison, 'a' | 'b'>, side: 'a' | 'b'): string {
  const { a, b } = comparison
  if (versionName(a) !== versionName(b)) return versionName(comparison[side])
  return versionName(comparison[side], side === 'a' ? 'this version' : 'the other version')
}

/**
 * The picker's label for each version, distinct within the list (review of #795, R6): number and
 * note, then the save date where two would read the same, then their order where even that is
 * shared. `prefix` is put before the number ("Version " in the presentation switcher).
 */
export function choiceLabels(versions: VersionChoice[], prefix = ''): Map<number, string> {
  const base = (v: VersionChoice) =>
    [`${prefix}${v.semver ?? ''}`, v.note].filter(Boolean).join(' · ')
  const withDay = (v: VersionChoice) => {
    const label = base(v)
    const shared = versions.some((other) => other.id !== v.id && base(other) === label)
    return shared && v.createdAt ? `${label} · saved ${formatDay(v.createdAt)}` : label
  }
  const labels = new Map<number, string>()
  for (const v of versions) {
    const label = withDay(v)
    const same = versions
      .filter((other) => withDay(other) === label)
      .sort((x, y) => Date.parse(x.createdAt ?? '') - Date.parse(y.createdAt ?? '') || x.id - y.id)
    labels.set(
      v.id,
      same.length > 1
        ? `${label} (${same.findIndex((o) => o.id === v.id) + 1} of ${same.length})`
        : label,
    )
  }
  return labels
}

export async function loadComparison(id: number, other: number): Promise<Comparison> {
  return withDeadline(15_000, async (signal) => {
    const response = await fetch(
      `/api/lesson-bundle-versions/${id}/combine-preview?with=${other}`,
      { credentials: 'same-origin', signal },
    )
    if (!response.ok) throw new ComparisonError(response.status)
    return response.json() as Promise<Comparison>
  })
}

export function nothingToCombine(comparison: Comparison): string | null {
  const { plan, a, b, alreadyIncluded } = comparison
  if (!plan.ok || plan.conflicts.length) return null
  if (alreadyIncluded) {
    const older = alreadyIncluded === 'a' ? 'b' : 'a'
    return `Version ${sideName({ a, b }, alreadyIncluded)} already includes everything in ${sideName({ a, b }, older)}. Nothing to combine.`
  }
  return Object.keys(plan.overlay).length === 0 ? 'Nothing to combine.' : null
}

export default function CombineVersions({
  id,
  versions,
  document,
  editing,
  available,
  busy,
  comparison,
  context,
  remaining,
  onBegin,
  onResolve,
  valueFor,
  onMessage,
  onNarrow,
  startSignal = 0,
}: {
  id: number
  versions: VersionChoice[]
  document: Record<string, unknown>
  editing: boolean
  available: boolean
  busy: boolean
  comparison: Comparison | null
  context: CombineContext | null
  remaining: number
  onBegin: (comparison: Comparison) => void
  onResolve: (conflict: CombineConflict, value: string) => void
  valueFor: (conflict: CombineConflict) => string
  onMessage: (message: string) => void
  onNarrow: () => void
  /**
   * Incremented by the editor's More ▾ → Combine versions (2026-10-20) to open the picker. The start
   * control lives in that menu, shown only with Advanced tools; everything that CONTINUES a Combine —
   * the `combineWith` hand-off below and the conflict panel — works in any mode.
   */
  startSignal?: number
}) {
  const [open, setOpen] = useState(false)
  const [other, setOther] = useState('')
  const [review, setReview] = useState<Comparison | null>(null)
  // Only the open review shows the saved text, so only then project it.
  const savedProjection = useMemo(
    () => (review ? projectCapture(document) : null),
    [document, review],
  )
  const nothing = review ? nothingToCombine(review) : null
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [custom, setCustom] = useState<string[]>([])
  const read = async (otherId: number) => {
    setLoading(true)
    setError(null)
    try {
      setReview(await loadComparison(id, otherId))
    } catch {
      setError(COMPARISON_FAILED)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    const second = Number(new URLSearchParams(window.location.search).get('combineWith'))
    if (!available || !second || editing) return
    // A full version switch carries ids only. No teacher text is persisted in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(true)
    void loadComparison(id, second)
      .then(setReview)
      .catch(() => onMessage(COMPARISON_FAILED))
    // The document controls remount on the full version switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, available])
  const close = () => {
    if (!loading) {
      setOpen(false)
      setReview(null)
      // Consume the version-switch handoff so reloading a kept draft offers normal restoration.
      const url = new URL(window.location.href)
      if (url.searchParams.has('combineWith')) {
        url.searchParams.delete('combineWith')
        window.history.replaceState(
          window.history.state,
          '',
          `${url.pathname}${url.search}${url.hash}`,
        )
      }
    }
  }
  useEffect(() => {
    if (!startSignal || !available || editing || versions.length < 2) return
    if (!editingAvailableAtWidth(window.innerWidth)) {
      onNarrow()
      return
    }
    // Opening on an explicit request from the More menu, not derived from props.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(true)
    // Only a new request opens it; the other values are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startSignal])
  // Distinct among the versions offered, which leave out the one open here.
  const labels = useMemo(() => choiceLabels(versions.filter((v) => v.id !== id)), [versions, id])
  const plan = comparison?.plan
  return (
    <>
      {open && (
        <Modal title="Combine versions" onClose={close} className="modal--combine">
          {error && <p role="alert">{error}</p>}
          {!review ? (
            <>
              <label>
                Choose another version
                <select
                  aria-label="Choose another version"
                  value={other}
                  onChange={(event) => setOther(event.target.value)}
                  disabled={loading}
                >
                  <option value="" />
                  {versions
                    .filter((v) => v.id !== id)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {labels.get(v.id)}
                      </option>
                    ))}
                </select>
              </label>
              <Button disabled={!other || loading} onClick={() => void read(Number(other))}>
                Review combination
              </Button>
            </>
          ) : (
            <>
              <h3>
                Combine version {sideName(review, 'a')} with version {sideName(review, 'b')}
              </h3>
              {!review.plan.ok ? (
                <p>{review.plan.message}</p>
              ) : nothing ? (
                <p>{nothing}</p>
              ) : (
                <>
                  <p>
                    {review.plan.ancestry !== 'three-way'
                      ? 'No usable common version was found. Choose which text to keep wherever these versions differ.'
                      : review.base
                        ? `Based on shared version ${versionName(review.base)}.`
                        : // Issue 770: the shared version is one an upload replaced, kept out of sight.
                          'Based on a shared version of an older plan.'}
                  </p>
                  <h4>Changes combined automatically</h4>
                  {review.plan.changes.map((change) => (
                    <div key={conflictKey(change)} className="lp-combine__change">
                      <strong>
                        {change.heading} — {change.label}
                      </strong>
                      {(() => {
                        if (!review.plan.ok) return null
                        const now = review.plan.overlay[change.key]?.[change.field] ?? ''
                        if (review.plan.start === 'b') return <pre>{now}</pre>
                        const rendered = renderOf(
                          savedProjection?.[change.key]?.[change.field] ?? '',
                          now,
                          false,
                        )
                        return rendered.kind === 'diff' ? (
                          <div dangerouslySetInnerHTML={{ __html: rendered.html }} />
                        ) : (
                          <p>
                            {rendered.kind === 'plain' ? rendered.text : RENDER_NOTE[rendered.kind]}
                          </p>
                        )
                      })()}
                    </div>
                  ))}
                  <p>Fields needing your choice: {review.plan.conflicts.length}</p>
                  {review.plan.conflicts.map((c) => (
                    <div key={conflictKey(c)}>
                      <strong>
                        {c.heading} — {c.label}
                      </strong>
                      <strong>{sideName(review, 'a')}</strong>
                      <pre>{c.a}</pre>
                      <strong>{sideName(review, 'b')}</strong>
                      <pre>{c.b}</pre>
                    </div>
                  ))}
                  {review.plan.start === 'b' && (
                    <p>
                      Continue in version {sideName(review, 'b')} to preserve its plan details and
                      answer keys.
                    </p>
                  )}
                  <p>Review the result, then save it as a new version.</p>
                  <Button
                    onClick={() => {
                      if (!review.plan.ok) return
                      const start = review.plan.start === 'a' ? review.a : review.b
                      const second = review.plan.start === 'a' ? review.b : review.a
                      if (start.id !== id) {
                        // Full navigation deliberately drops the old Payload form and its row ids.
                        window.location.assign(
                          editVersionHref({
                            versionId: start.id,
                            edit: false,
                            combineWith: second.id,
                          }),
                        )
                        return
                      }
                      onBegin(review)
                      close()
                    }}
                  >
                    Continue in editor
                  </Button>
                </>
              )}
            </>
          )}
          <Button buttonStyle="secondary" onClick={close} disabled={loading}>
            Cancel
          </Button>
        </Modal>
      )}
      {editing && context && comparison && (
        <section className="lp-combine" aria-label="Review combination">
          {!plan?.ok ? (
            <p>{plan && !plan.ok ? plan.message : COMPARISON_FAILED}</p>
          ) : (
            <>
              <h3>
                Combine version {sideName(comparison, 'a')} with version {sideName(comparison, 'b')}
              </h3>
              <p aria-live="polite">Fields needing your choice: {remaining}</p>
              {remaining > 0 && <p>Choose text for every remaining field before saving.</p>}
              {plan.conflicts.map((conflict) => {
                const key = conflictKey(conflict)
                const isCustom = custom.includes(key)
                return (
                  <fieldset key={key} disabled={busy}>
                    <legend>
                      {conflict.heading} — {conflict.label}
                    </legend>
                    <strong>{sideName(comparison, 'a')}</strong>
                    <pre>{conflict.a}</pre>
                    <strong>{sideName(comparison, 'b')}</strong>
                    <pre>{conflict.b}</pre>
                    <Button
                      buttonStyle="secondary"
                      aria-pressed={
                        !isCustom &&
                        context.resolvedKeys.includes(key) &&
                        valueFor(conflict) === conflict.a
                      }
                      onClick={() => {
                        setCustom((keys) => keys.filter((k) => k !== key))
                        onResolve(conflict, conflict.a)
                      }}
                    >
                      Use {sideName(comparison, 'a')}’s text
                    </Button>
                    <Button
                      buttonStyle="secondary"
                      aria-pressed={
                        !isCustom &&
                        context.resolvedKeys.includes(key) &&
                        valueFor(conflict) === conflict.b
                      }
                      onClick={() => {
                        setCustom((keys) => keys.filter((k) => k !== key))
                        onResolve(conflict, conflict.b)
                      }}
                    >
                      Use {sideName(comparison, 'b')}’s text
                    </Button>
                    <Button
                      buttonStyle="secondary"
                      onClick={() => {
                        setCustom((keys) => [...keys.filter((k) => k !== key), key])
                        onResolve(conflict, plan.start === 'a' ? conflict.a : conflict.b)
                      }}
                    >
                      Write my own
                    </Button>
                    {isCustom && (
                      <label>
                        Start with version{' '}
                        {plan.start === 'a' ? sideName(comparison, 'a') : sideName(comparison, 'b')}
                        ’s text, then make your changes.
                        <textarea
                          aria-label={`${conflict.heading} — ${conflict.label}`}
                          value={valueFor(conflict)}
                          onChange={(event) => onResolve(conflict, event.target.value)}
                        />
                      </label>
                    )}
                  </fieldset>
                )
              })}
            </>
          )}
        </section>
      )}
    </>
  )
}
