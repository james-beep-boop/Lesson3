'use client'

import React, { useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button, useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import { PRODUCT_NAME } from '../../lib/productName'
import {
  TERM_DATES_NOT_SET,
  termAt,
  termsInUse,
  type Term,
  type TermCorrection,
} from '../../lib/termDates'
import { passwordFailureMessage } from '../../lib/wireError'
import Modal from '../Modal'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LONG_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** "Mon 5 Jan", from `YYYY-MM-DD`, the same on the server and in every browser. */
const shortDay = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`)
  return `${DAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}
const longDate = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`)
  return `${date.getUTCDate()} ${LONG_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}
const span = (term: { start: string; end: string }) =>
  `${shortDay(term.start)} to ${shortDay(term.end)}`

const correctionsOf = (terms: Term[]): TermCorrection[] =>
  terms
    .filter((term) => term.corrected)
    .map(({ year, term, start, end }) => ({ year, term, start, end }))

/**
 * Manage → System → Term dates (issue 878): the term dates in use, where they came from, and a way
 * for a Site Administrator to change one term for this school. A change goes through the settings'
 * password-confirmed Save, the only writer of `system-settings`. `today` is the server's day in
 * Nairobi, so a term that has ended shows as ended (its dates can no longer change).
 */
export function TermDatesPanel({
  corrections,
  updatedAt,
  today,
}: {
  corrections: TermCorrection[]
  updatedAt: string
  today: string
}) {
  const { config } = useConfig()
  const router = useRouter()
  const passwordId = useId()
  const inFlight = useRef(false)
  const terms = termsInUse(corrections)
  const now = termAt(terms, today)
  const [editing, setEditing] = useState<{ key: string; start: string; end: string } | null>(null)
  const [confirm, setConfirm] = useState<{ next: TermCorrection[]; text: string } | null>(null)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [needsReload, setNeedsReload] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  /** Ask for the password to save `term` with these dates (the circular's, to undo a change). */
  const ask = (term: Term, start: string, end: string) => {
    const others = correctionsOf(terms).filter(
      (row) => row.year !== term.year || row.term !== term.term,
    )
    const ministry = start === term.ministry.start && end === term.ministry.end
    setError(null)
    setPassword('')
    setConfirm({
      next: ministry ? others : [...others, { year: term.year, term: term.term, start, end }],
      text: ministry
        ? `${term.label} goes back to the Ministry dates: ${span(term.ministry)}.`
        : `${term.label} becomes ${span({ start, end })}.`,
    })
  }

  const close = () => {
    if (inFlight.current) return
    setPassword('')
    setConfirm(null)
  }

  const save = async () => {
    if (!confirm || !password || inFlight.current || needsReload) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`${apiBaseFrom(config)}/globals/system-settings/save`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          changes: { termCorrections: confirm.next },
          password,
          expectedUpdatedAt: updatedAt,
        }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => undefined)
        const stale = response.status === 409 || response.status >= 500
        if (stale) setNeedsReload(true)
        setError(
          response.status === 409
            ? 'Settings changed since you opened this page. Reload the page, then try again.'
            : passwordFailureMessage(
                response.status,
                body,
                stale
                  ? 'The term dates were not saved. Reload the page, then try again.'
                  : "Couldn't save the term dates. Please try again.",
              ),
        )
        return
      }
      setMessage(`Saved. ${confirm.text}`)
      setConfirm(null)
      setEditing(null)
      router.refresh()
    } catch {
      setNeedsReload(true)
      setError('We could not confirm the save. Reload the page to see the dates in use.')
    } finally {
      // The password is never kept for a retry.
      setPassword('')
      inFlight.current = false
      setBusy(false)
    }
  }

  const years = [...new Set(terms.map((term) => term.year))].sort()

  return (
    <div className="lp-term-dates">
      <p className="lp-manage__desc">
        {PRODUCT_NAME} uses the school terms to show how the materials are used, term by term. The
        dates come from the Ministry of Education circular for each year. If your school opens or
        closes on a different day, for example it closes early, change that term here.
      </p>
      <p className="lp-manage__desc" role="status">
        {now.status === 'running'
          ? `Today is in ${now.term.label}.`
          : now.status === 'holiday'
            ? `Today is in the holiday after ${now.term.label}.`
            : `${TERM_DATES_NOT_SET} for today.`}
      </p>
      {years.map((year) => {
        const yearTerms = terms.filter((term) => term.year === year)
        const { circular, circularDate } = yearTerms[0]!.ministry
        return (
          <section key={year} className="lp-term-dates__year" aria-label={`Terms in ${year}`}>
            <h4 className="lp-term-dates__heading">{year}</h4>
            <p className="lp-manage__fact-description">
              From Ministry of Education circular {circular} of {longDate(circularDate)}.
            </p>
            <ul className="lp-term-dates__list">
              {yearTerms.map((term) => {
                const ended = term.end < today
                // A day that has come keeps its term (`checkTermCorrections`).
                const started = term.start <= today
                const draft = editing?.key === term.key ? editing : null
                return (
                  <li key={term.key} className="lp-term-dates__term">
                    <span>
                      <strong>Term {term.term}:</strong> {span(term)}
                    </span>
                    <span className="lp-manage__fact-description">
                      {term.corrected
                        ? `Changed by this school. Ministry dates: ${span(term.ministry)}.`
                        : 'Ministry dates.'}
                      {ended && ' This term has ended.'}
                    </span>
                    {!ended && !draft && (
                      <Button
                        className="lp-btn lp-btn--compact"
                        buttonStyle="secondary"
                        size="small"
                        type="button"
                        disabled={busy || needsReload}
                        aria-label={`Change ${term.label}`}
                        onClick={() => {
                          setMessage(null)
                          setEditing({ key: term.key, start: term.start, end: term.end })
                        }}
                      >
                        Change
                      </Button>
                    )}
                    {draft && (
                      <form
                        className="lp-term-dates__form"
                        aria-label={`Change ${term.label}`}
                        onSubmit={(event) => {
                          event.preventDefault()
                          ask(term, draft.start, draft.end)
                        }}
                      >
                        <label>
                          First day
                          <input
                            type="date"
                            className="lp-users__input"
                            required
                            disabled={started}
                            min={`${year}-01-01`}
                            max={`${year}-12-31`}
                            value={draft.start}
                            onChange={(event) =>
                              setEditing({ ...draft, start: event.target.value })
                            }
                          />
                        </label>
                        {started && (
                          <p className="lp-manage__fact-description">
                            This term has started, so only its last day can change.
                          </p>
                        )}
                        <label>
                          Last day
                          <input
                            type="date"
                            className="lp-users__input"
                            required
                            min={draft.start || `${year}-01-01`}
                            max={`${year}-12-31`}
                            value={draft.end}
                            onChange={(event) => setEditing({ ...draft, end: event.target.value })}
                          />
                        </label>
                        <div className="lp-term-dates__actions">
                          <Button
                            className="lp-btn lp-btn--compact"
                            buttonStyle="primary"
                            size="small"
                            type="submit"
                            disabled={
                              busy ||
                              needsReload ||
                              (draft.start === term.start && draft.end === term.end)
                            }
                          >
                            Save
                          </Button>
                          <Button
                            className="lp-btn lp-btn--compact"
                            buttonStyle="secondary"
                            size="small"
                            type="button"
                            onClick={() => setEditing(null)}
                          >
                            Cancel
                          </Button>
                          {term.corrected && (
                            <Button
                              className="lp-btn lp-btn--compact"
                              buttonStyle="secondary"
                              size="small"
                              type="button"
                              disabled={busy || needsReload}
                              onClick={() => ask(term, term.ministry.start, term.ministry.end)}
                            >
                              Use the Ministry dates
                            </Button>
                          )}
                        </div>
                      </form>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      {message && <p role="status">{message}</p>}
      {needsReload && !confirm && (
        <>
          <p className="inline-error" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </>
      )}
      {confirm && (
        <Modal title="Save term dates" onClose={close}>
          <form
            className="modal__form"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <p>{confirm.text}</p>
            <label className="modal__field" htmlFor={passwordId}>
              Your password
              <input
                id={passwordId}
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy || needsReload}
                onChange={(event) => setPassword(event.target.value)}
                required
                maxLength={1024}
              />
            </label>
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal__actions modal__actions--pair">
              <button type="button" className="btn" disabled={busy} onClick={close}>
                Cancel
              </button>
              {needsReload ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={busy || !password}
                  aria-busy={busy}
                >
                  {busy ? 'Saving…' : 'Save term dates'}
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
