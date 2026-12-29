'use client'

/** Lazy Site-Admin user directory and account actions (design PR 2b). */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from '@/components/Notices'

import { API_BASE } from '../../lib/apiBase'
import { atOrigin } from '../../lib/emailLinkBase'
// ⚑ `personLabel`, not a local `${name} (${email})`. Its docblock states the rule this panel had
// quietly broken: who a person is must not be decided in four places — and the destructive
// confirmations below are the same class of decision as the Editing-access widget's, which sits on
// this very page and was identifying the same accounts a different way.
import { plural } from '../../lib/plural'
import { personLabel, personLabelWith, type WidgetUser } from '../../lib/widgetUser'
import {
  USER_SEARCH_MAX_QUERY_LENGTH,
  USER_SEARCH_TYPES,
  USER_SEARCH_TYPE_LABELS,
  type UserSearchDocument,
  type UserSearchResponse,
  type UserSearchStatus,
  type UserSearchType,
} from '../../lib/userSearchContract'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { useJumpTarget, usePanelJump, usePanelOpen } from './Accordion'
import { managePanelAnchor, personAnchor } from './panelState'
import { PersonIdentity } from './PersonIdentity'
import { ResetLinkQr } from './ResetLinkQr'
import { requestNewTeacherCodes, TeacherSignInSheet } from './TeacherSignInSheet'
import { UserAccessForm, type AccessChange, type AccessGrid } from './UserAccessForm'
import type { TeacherCodeSheet } from '../../lib/teacherSignInContract'

/**
 * The People directory uses the confirmation wording selected in Settings.
 */
const LOAD_USERS_FAILED = "Couldn't load the list of users. Please try again."

const unverifiedWords = (emailEnabled: boolean) =>
  emailEnabled
    ? {
        status: 'Unverified',
        filter: 'Unverified accounts',
        action: 'Mark verified',
        busy: 'Marking…',
      }
    : {
        status: 'Awaiting approval',
        filter: 'Awaiting approval',
        action: 'Approve',
        busy: 'Approving…',
      }

function UserRow({
  user,
  apiBase,
  accessGrid,
  emailEnabled,
  onChanged,
  onSheet,
}: {
  user: UserSearchDocument
  apiBase: string
  accessGrid: AccessGrid
  emailEnabled: boolean
  onChanged: () => Promise<void>
  onSheet: (sheet: TeacherCodeSheet) => void
}) {
  const words = unverifiedWords(emailEnabled)
  const router = useRouter()
  // Mount the grid on first open and keep any choices when the person’s row is closed briefly.
  const [open, setOpen] = useState<boolean | null>(null)
  const [name, setName] = useState(user.name)
  const [email, setEmail] = useState(user.email)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // One piece of state: the link and its lifetime are minted together and cleared together, and were
  // never independently settable.
  const [reset, setReset] = useState<{
    link: string
    /** True when the link is at the saved school address for teachers, not this browser's. */
    savedAddress: boolean
    expiresInMinutes: number | null
    code: string | null
    codeExpiresInMinutes: number | null
  } | null>(null)
  const [observedUpdatedAt, setObservedUpdatedAt] = useState(user.updatedAt)
  const detailId = `manage-user-${user.id}`
  const anchor = personAnchor(user.id)
  const summaryRef = useRef<HTMLButtonElement>(null)
  const { target: jumpTarget, consume: consumeJumpTarget } = useJumpTarget()
  const disabled = busy !== null

  // Adopt a refreshed server row before rendering it. An effect would paint the old values once and
  // then correct them; keying the component by `updatedAt` would instead destroy the disclosure
  // state after every successful action.
  if (observedUpdatedAt !== user.updatedAt) {
    setObservedUpdatedAt(user.updatedAt)
    setName(user.name)
    setEmail(user.email)
    if (user.signInDisabled) setReset(null)
  }

  // A name in Roles & Access links here: open this person's row, then scroll to it.
  if (jumpTarget === anchor && !open) setOpen(true)
  useEffect(() => {
    const summary = summaryRef.current
    if (jumpTarget !== anchor || !summary) return
    summary.scrollIntoView({ block: 'center' })
    summary.focus({ preventScroll: true })
    if (document.activeElement === summary) consumeJumpTarget(anchor)
  }, [anchor, consumeJumpTarget, jumpTarget])

  const run = async (label: string, work: () => Promise<void>) => {
    if (busy) return
    setBusy(label)
    setError(null)
    try {
      await work()
    } catch (caught) {
      const message = caughtErrorMessage(caught, "Couldn't make that change. Please try again.")
      setError(message)
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const patch = async (data: Record<string, unknown>, success: string) => {
    const response = await fetch(`${apiBase}/users/${user.id}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok)
      throw new Error(
        await responseErrorMessage(response, "Couldn't save that change. Please try again."),
      )
    toast.success(success)
    if (!user.verified) router.refresh()
    await onChanged()
  }

  const postAction = async (
    action: string,
    data: Record<string, unknown>,
    expectedUpdatedAt = user.updatedAt,
  ): Promise<Record<string, unknown>> => {
    const response = await fetch(`${apiBase}/users/${user.id}/${action}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt, ...data }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok)
      throw new Error(
        await responseErrorMessage(response, "Couldn't change that account. Please try again."),
      )
    return (await response.json()) as Record<string, unknown>
  }

  const saveProfile = (event: React.FormEvent) => {
    event.preventDefault()
    const nextName = name.trim()
    const nextEmail = email.trim()
    if (!nextName || !nextEmail) {
      setError('Display name and email are required.')
      return
    }
    const data: Record<string, string> = {}
    if (nextName !== user.name) data.name = nextName
    if (nextEmail !== user.email) data.email = nextEmail
    if (Object.keys(data).length === 0) return
    void run('Save profile', () => patch(data, `Updated ${nextName}.`))
  }

  const revealReset = () =>
    run('Make a password reset', async () => {
      const body = await postAction('reveal-reset-link', {})
      const link = typeof body.link === 'string' ? body.link : null
      if (!link) throw new Error('The server returned no reset link.')
      // Handed over in person, so it uses the saved school address for teachers as the server read
      // it just now (issue 979), else the address this browser reached the server at; never the
      // configured email base (see `atOrigin`).
      const schoolAddress = typeof body.schoolAddress === 'string' ? body.schoolAddress : ''
      setReset({
        link: atOrigin(link, schoolAddress || window.location.origin),
        savedAddress: Boolean(schoolAddress),
        expiresInMinutes: typeof body.expiresInMinutes === 'number' ? body.expiresInMinutes : null,
        code: typeof body.code === 'string' ? body.code : null,
        codeExpiresInMinutes:
          typeof body.codeExpiresInMinutes === 'number' ? body.codeExpiresInMinutes : null,
      })
      toast.success(`Made a password reset for ${user.name}.`)
      await onChanged()
    })

  // Offered in the access notice for someone who has not signed in yet (issue 981).
  const canNewSignInCode =
    !user.signInDisabled &&
    user.firstSignInPending === true &&
    user.verified &&
    !user.siteAdmin &&
    user.grants.length === 0
  const newSignInCode = () =>
    run('New sign-in code', async () => {
      const sheet = await requestNewTeacherCodes(apiBase, [user.id])
      if (!sheet.codes.length) {
        await onChanged()
        throw new Error('This account can no longer use a new sign-in code.')
      }
      onSheet(sheet)
    })

  const saveAccess = (changes: AccessChange[]) =>
    run('Save access', async () => {
      try {
        let expectedUpdatedAt = user.updatedAt
        for (const { action, data } of changes) {
          const body = await postAction(action, data, expectedUpdatedAt)
          if (typeof body.updatedAt !== 'string')
            throw new Error('Could not confirm access was saved.')
          expectedUpdatedAt = body.updatedAt
        }
        toast.success(`Saved access for ${user.name}.`)
      } finally {
        // Earlier requests may have succeeded even when a later change was refused.
        await onChanged()
        router.refresh()
      }
    })

  const toggleDisabled = () => {
    const enabled = !user.signInDisabled
    const warning = enabled
      ? `Disable sign-in for ${personLabel(user)}? Every live session will end immediately.`
      : `Re-enable sign-in for ${personLabel(user)}? They will need to sign in again.`
    if (!window.confirm(warning)) return
    void run('Change sign-in status', async () => {
      await postAction('set-sign-in-disabled', { enabled })
      setReset(null)
      toast.success(
        enabled ? `Disabled sign-in for ${user.name}.` : `Re-enabled sign-in for ${user.name}.`,
      )
      await onChanged()
    })
  }

  const deleteUser = () => {
    const consequences =
      `${personLabel(user)} authored ${plural(user.authoredVersions, 'version')}; ` +
      `${user.officialVersions} ${user.officialVersions === 1 ? 'is' : 'are'} currently Official. ` +
      'Those versions and all Official content remain, but their author attribution becomes unknown. ' +
      'Messages, favourites and edit-recovery rows are deleted. This cannot be undone.'
    if (!window.confirm(`Delete ${personLabel(user)}?\n\n${consequences}`)) return
    void run('Delete account', async () => {
      const response = await fetch(`${apiBase}/users/${user.id}`, {
        method: 'DELETE',
        credentials: 'include',
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok)
        throw new Error(
          await responseErrorMessage(response, "Couldn't delete that account. Please try again."),
        )
      toast.success(`Deleted ${personLabel(user)}.`)
      if (!user.verified) router.refresh()
      await onChanged()
    })
  }

  const copyResetLink = () => {
    if (!reset) return
    const manual = () => setError('Could not copy automatically — select and copy the link below.')
    // `navigator.clipboard` does not exist on a plain-HTTP school origin (not a secure context), so
    // reading `.writeText` off it threw before any `.catch` was attached (audit F-C63-006).
    if (!navigator.clipboard) return manual()
    void navigator.clipboard
      .writeText(reset.link)
      .then(() => toast.success('Reset link copied.'))
      .catch(manual)
  }

  return (
    <li className="lp-users__row">
      <button
        type="button"
        id={anchor}
        ref={summaryRef}
        className="lp-users__summary lp-users__summary--person"
        aria-expanded={open === true}
        aria-controls={detailId}
        onClick={() => setOpen((current) => !current)}
      >
        <PersonIdentity name={user.name} email={user.email} />
        <span className="lp-users__summary-meta">
          {user.type}
          {user.signInDisabled ? ' · Sign-in disabled' : ''}
          {!user.verified ? ` · ${words.status}` : ''}
          {user.firstSignInPending === true ? ' · Has not signed in' : ''}
          {/* Accounts older than the first-sign-in code have no `firstSignInPending` value. */}
          {user.firstSignInPending !== true && user.verified && !user.signInDisabled
            ? ' · Ready to use'
            : ''}
        </span>
      </button>

      <div id={detailId} className="lp-users__details" hidden={!open}>
        <form className="lp-users__profile" onSubmit={saveProfile}>
          <label className="lp-users__field">
            <span>Display name</span>
            <input
              className="lp-users__input"
              value={name}
              disabled={disabled}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="lp-users__field">
            <span>Email</span>
            <input
              className="lp-users__input"
              type="email"
              value={email}
              disabled={disabled}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn btn--primary"
            disabled={disabled || (name.trim() === user.name && email.trim() === user.email)}
          >
            {busy === 'Save profile' ? 'Saving…' : 'Save profile'}
          </button>
        </form>

        {open !== null && (
          <UserAccessForm
            key={user.updatedAt}
            grid={accessGrid}
            user={user}
            busy={disabled}
            onSave={saveAccess}
            onNewSignInCode={canNewSignInCode ? newSignInCode : undefined}
            newSignInCodeBusy={busy === 'New sign-in code'}
          />
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}

        <section
          className="lp-users__account"
          aria-label={`Account actions for ${personLabelWith(user, ' · ')}`}
        >
          <h3>Account</h3>
          <div className="lp-users__actions">
            {!user.verified && (
              <button
                type="button"
                className="btn"
                disabled={disabled}
                onClick={() =>
                  void run(words.action, () =>
                    patch(
                      { _verified: true },
                      emailEnabled
                        ? `Marked ${user.name} verified.`
                        : `Approved ${user.name}. They can sign in now.`,
                    ),
                  )
                }
              >
                {busy === words.action ? words.busy : words.action}
              </button>
            )}
            {!user.signInDisabled && user.firstSignInPending !== true && (
              <button type="button" className="btn" disabled={disabled} onClick={revealReset}>
                {busy === 'Make a password reset' ? 'Making…' : 'Make a password reset'}
              </button>
            )}
            <button type="button" className="btn" disabled={disabled} onClick={toggleDisabled}>
              {user.signInDisabled ? 'Enable sign-in' : 'Disable sign-in'}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={disabled}
              onClick={deleteUser}
            >
              {busy === 'Delete account' ? 'Deleting…' : 'Delete account'}
            </button>
          </div>
        </section>

        {reset && (
          <div className="lp-users__reset">
            <h3>Password reset for {user.name}</h3>
            <p>
              {user.name}&apos;s old password keeps working until they choose a new one. Use any one
              of these three. Once {user.name} chooses a new password, all three stop working.
            </p>
            <section>
              <h4>1. On a phone: scan this QR code</h4>
              <ResetLinkQr
                link={reset.link}
                name={user.name}
                savedAddress={reset.savedAddress}
                expiresInMinutes={reset.expiresInMinutes}
              />
            </section>
            {reset.code && (
              <section>
                <h4>2. On a laptop: use this reset code</h4>
                <p className="lp-users__reset-code">
                  <strong className="lp-users__reset-code-value" aria-label="Reset code">
                    {reset.code}
                  </strong>
                  <span>
                    {user.name} opens <em>Forgot password?</em> on the sign-in page and types their
                    email and this code.{' '}
                    {reset.codeExpiresInMinutes != null
                      ? `Works for ${reset.codeExpiresInMinutes} minutes.`
                      : ''}
                  </span>
                </p>
              </section>
            )}
            <section>
              <h4>3. Or send the reset link</h4>
              <label className="lp-users__field">
                <input
                  className="lp-users__input"
                  aria-label="Password reset link"
                  readOnly
                  value={reset.link}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
              <button type="button" className="btn" onClick={copyResetLink}>
                Copy link
              </button>
              <p>
                {reset.expiresInMinutes != null
                  ? `Works for ${reset.expiresInMinutes} minutes.`
                  : ''}
              </p>
            </section>
          </div>
        )}
      </div>
    </li>
  )
}

/** The page to move to when `response` is a page past the end of a non-empty list, else null. */
export const pageWithinRange = (response: UserSearchResponse): number | null =>
  response.docs.length === 0 && response.totalPages > 0 && response.page > response.totalPages
    ? response.totalPages
    : null

export function UsersPanel({
  accessGrid,
  people = [],
  emailEnabled = false,
  awaitingApprovalCount = 0,
  initialStatus = '',
  schoolName = null,
}: {
  accessGrid: AccessGrid
  /** Whoever a `?at=user-…` link may name: the list is searched for that person. */
  people?: readonly WidgetUser[]
  /** True when new accounts are confirmed by emailed link. */
  emailEnabled?: boolean
  awaitingApprovalCount?: number
  /** Preserve existing links to the filtered People directory. */
  initialStatus?: UserSearchStatus | ''
  schoolName?: string | null
}) {
  const words = unverifiedWords(emailEnabled)
  // ⚑ The panel's OWN id, which stopped being `users` in the 2026-08-18 regrouping — `users` is now
  // the group this panel sits inside. Keying the lazy gate on the parent would defeat the whole
  // optimisation in the quietest possible way: opening the group would fetch, even though the panel
  // is still collapsed and nothing it renders is on screen.
  const open = usePanelOpen('users.accounts')
  const jumpTo = usePanelJump()
  const apiBase = API_BASE
  const [query, setQuery] = useState('')
  const [sheet, setSheet] = useState<TeacherCodeSheet>()
  // The typed value and the value a request may be built from. Splitting them is what confines the
  // debounce to TYPING: with one piece of state the delay rode on `load`'s identity, so changing the
  // page or the type filter — neither of which can arrive keystroke-by-keystroke — also waited 250ms
  // for no reason, and only while a search box happened to be non-empty.
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [type, setType] = useState<UserSearchType | ''>('')
  // Approving removes a row from the filtered list; "All accounts" shows everyone.
  const [status, setStatus] = useState<UserSearchStatus | ''>(initialStatus)
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<UserSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)

  // Search for the person a link names, so their row is on the page; the row then opens itself.
  // Adjusted while rendering, like RolesAccessPanel's own jump.
  const { target: jumpTarget } = useJumpTarget()
  const [seenJumpTarget, setSeenJumpTarget] = useState<string | null>(null)
  if (jumpTarget !== seenJumpTarget) {
    setSeenJumpTarget(jumpTarget)
    const person = people.find(({ id }) => personAnchor(id) === jumpTarget)
    if (person) {
      // The search matches any part of an address, so the start of a very long one still finds it.
      const search = (person.email ?? person.name).slice(0, USER_SEARCH_MAX_QUERY_LENGTH)
      setQuery(search)
      setDebouncedQuery(search)
      setType('')
      setStatus('')
      setPage(1)
    }
  }

  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' })
      if (debouncedQuery.trim()) params.set('q', debouncedQuery.trim())
      if (type) params.set('type', type)
      if (status) params.set('status', status)
      const response = await fetch(`${apiBase}/users/search?${params}`, {
        credentials: 'include',
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(await responseErrorMessage(response, LOAD_USERS_FAILED))
      const body = (await response.json()) as UserSearchResponse
      const lastPage = pageWithinRange(body)
      if (lastPage !== null) {
        // The list shrank under us — the last row of the last page was approved or deleted. Move to
        // the new last page (its effect reloads) instead of showing an empty page that reads as
        // "nothing here" while earlier pages still hold results (#415 review).
        setPage(lastPage)
        return
      }
      setResult(body)
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return
      setError(caughtErrorMessage(caught, LOAD_USERS_FAILED))
    } finally {
      if (request.current === controller) {
        request.current = null
        setLoading(false)
      }
    }
  }, [apiBase, debouncedQuery, page, status, type])

  useEffect(() => {
    if (query === debouncedQuery) return
    const timer = window.setTimeout(() => setDebouncedQuery(query), 250)
    return () => window.clearTimeout(timer)
  }, [debouncedQuery, query])

  // A Manage refresh after a change in Roles & Access also refreshes the open People list.
  useEffect(() => {
    // `query !== debouncedQuery` means a keystroke is still settling. Skipping here is what keeps a
    // page reset from firing a request the very next debounce tick would abort: typing while on page
    // 3 changes BOTH `page` and `query`, and only the second is debounced.
    if (!open || query !== debouncedQuery) return
    // Deferred by a task, not debounced: `load` sets state synchronously, which an effect body may
    // not do (react-hooks/set-state-in-effect), and the hop also coalesces a burst of dependency
    // changes into one request. The 250ms belongs to typing alone — see `debouncedQuery` above.
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [accessGrid, awaitingApprovalCount, debouncedQuery, load, open, query])

  useEffect(() => () => request.current?.abort(), [])

  return (
    <div className="lp-users">
      <div className="lp-users__filters">
        <input
          className="lp-admin-list__search"
          type="search"
          aria-label="Search users by name or email"
          placeholder="Search name or email…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setPage(1)
          }}
        />
        <select
          className="lp-manage__select"
          aria-label="Filter users by type"
          value={type}
          onChange={(event) => {
            setType(event.target.value as UserSearchType | '')
            setPage(1)
          }}
        >
          <option value="">All user types</option>
          {USER_SEARCH_TYPES.map((value) => (
            <option key={value} value={value}>
              {USER_SEARCH_TYPE_LABELS[value]}
            </option>
          ))}
        </select>
        <select
          className="lp-manage__select"
          aria-label="Filter users by status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as UserSearchStatus | '')
            setPage(1)
          }}
        >
          <option value="">All accounts</option>
          <option value="awaiting">{words.filter}</option>
        </select>
        <button
          type="button"
          className="btn btn--primary lp-users__add"
          onClick={() =>
            jumpTo('users.import-teachers', managePanelAnchor('users.import-teachers'))
          }
        >
          Add people
        </button>
      </div>

      {!result && loading && <p className="lp-manage__empty">Loading users…</p>}
      {error && (
        <p className="inline-error" role="alert">
          {error}{' '}
          <button
            type="button"
            className="link-button link-button--touch"
            onClick={() => void load()}
          >
            Try again
          </button>
        </p>
      )}
      {result && result.docs.length === 0 && !loading && (
        <p className="lp-manage__empty">
          {status === 'awaiting' && !debouncedQuery.trim() && !type
            ? emailEnabled
              ? 'Every account is verified.'
              : 'No accounts are waiting for approval.'
            : 'No users match this search.'}
        </p>
      )}
      {result && result.docs.length > 0 && (
        <ul className="lp-users__list" aria-busy={loading || undefined}>
          {result.docs.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              apiBase={apiBase}
              accessGrid={accessGrid}
              emailEnabled={emailEnabled}
              onChanged={load}
              onSheet={setSheet}
            />
          ))}
        </ul>
      )}

      {sheet && (
        <TeacherSignInSheet
          sheet={sheet}
          schoolName={schoolName}
          onClose={() => setSheet(undefined)}
        />
      )}
      {result && result.totalPages > 1 && (
        <nav className="lp-users__pagination" aria-label="Users pages">
          <button
            type="button"
            className="btn btn--compact"
            disabled={!result.hasPrevPage || loading}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Previous
          </button>
          <span>
            Page {result.page} of {result.totalPages} · {plural(result.totalDocs, 'user')}
          </span>
          <button
            type="button"
            className="btn btn--compact"
            disabled={!result.hasNextPage || loading}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </div>
  )
}
