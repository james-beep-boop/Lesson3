'use client'

import React, { useId, useReducer, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button, useConfig } from '@payloadcms/ui'

import { ADVANCED_ACTIONS, type AdvancedAction } from '../../lib/advancedTools'
import { MAX_SCHOOL_NAME_LENGTH } from '../../lib/schoolName'
import { ARES_SCHOOL_CODE_HINT, normalizeAresSchoolCode } from '../../lib/aresSchoolCode'
import { normalizeSchoolAddress, SCHOOL_ADDRESS_HINT } from '../../lib/schoolAddress'
import { apiBaseFrom } from '../../lib/apiBase'
import { passwordFailureMessage } from '../../lib/wireError'
import Modal from '../Modal'
import { SAVEABLE_FLAGS, type SaveableFlag } from '../../lib/systemFlagNames'
import {
  featuresReducer,
  pendingChanges,
  type FeatureValues,
  type SettingsChanges,
} from './systemFeaturesState'

interface FeaturesSnapshot {
  schoolName: string
  schoolAddress: string
  aresSchoolCode: string
  features: FeatureValues
  updatedAt: string
}

/** What each saveable switch is called, in sentences ("switch Discussions off") and on its checkbox. */
const SWITCHES: Record<SaveableFlag, { name: string; label: string; description?: string }> = {
  forumEnabled: { name: 'Discussions', label: 'Discussions enabled' },
  advancedTools: {
    name: 'Advanced tools',
    label: 'Advanced tools',
    description:
      'Shows additional editing and sharing tools. It does not change anyone’s permissions.',
  },
  emailConfirmation: { name: 'New account confirmation', label: 'New accounts are confirmed by' },
  onlineSchool: {
    name: 'Internet',
    label: 'This school is',
    description:
      'Online shows the internet features, such as checking online for teaching materials and updates. Offline hides them and marks links to outside websites “needs internet”.',
  },
}
const confirmationMethod = (emailed: boolean) => (emailed ? 'Emailed link' : 'Site Administrator')
const schoolKind = (online: boolean) => (online ? 'an Online school' : 'an Offline school')
/** The switches drawn as a choice of two, not as a checkbox. */
const CHOICES: readonly SaveableFlag[] = ['emailConfirmation', 'onlineSchool']
const ADVANCED_TOOL_DESCRIPTIONS: Record<AdvancedAction, string> = {
  combineVersions: 'Combine versions (in the editor’s More menu)',
  showDetails: 'Show details (in the editor’s More menu)',
  emailDocuments: 'Email (in the Share and Presentation menus, when email is set up)',
}
const change = (flag: SaveableFlag, enabled: boolean) =>
  flag === 'emailConfirmation'
    ? `set new account confirmation to ${confirmationMethod(enabled)}`
    : flag === 'onlineSchool'
      ? `make this school ${schoolKind(enabled)}`
      : `switch ${SWITCHES[flag].name} ${enabled ? 'on' : 'off'}`
const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}.`
const describe = (changes: SettingsChanges) =>
  Object.entries(changes).map(([key, value]) => {
    if (key === 'schoolName')
      return value ? `set school name to “${value}”` : 'clear the school name'
    if (key === 'schoolAddress')
      return value
        ? `set school address for teachers to “${value}”`
        : 'clear the school address for teachers'
    if (key === 'aresSchoolCode') return `set ARES school code to “${value}”`
    return change(key as SaveableFlag, value as boolean)
  })

/** School name and the saveable switches share the password-confirmed Save. */
/**
 * A failure's reason without its retry instruction ("Please try again.", "— please try again
 * shortly."): after a 409 or a server fault Save stays disabled, so reloading is the only next step.
 */
const withoutRetry = (message: string): string =>
  message
    .replace(/(?:^|[.!?]\s+|\s*[—–-]\s*)(?:please\s+)?try again\b[^.!?]*[.!?]?\s*$/i, '')
    .replace(/[\s.!?,;:—–-]+$/, '') || 'The settings were not saved'

export function SystemFeaturesPanel({
  initial,
  smtpConfigured = false,
}: {
  initial: FeaturesSnapshot
  smtpConfigured?: boolean
}) {
  const { config } = useConfig()
  const router = useRouter()
  const passwordId = useId()
  const schoolNameId = useId()
  const schoolAddressId = useId()
  const schoolCodeId = useId()
  const confirmationId = useId()
  const onlineId = useId()
  const inFlight = useRef(false)
  const [state, dispatch] = useReducer(featuresReducer, {
    saved: initial.features,
    pending: initial.features,
    savedName: initial.schoolName,
    pendingName: initial.schoolName,
    savedAddress: initial.schoolAddress,
    pendingAddress: initial.schoolAddress,
    savedCode: initial.aresSchoolCode,
    pendingCode: initial.aresSchoolCode,
    updatedAt: initial.updatedAt,
  })
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [needsReload, setNeedsReload] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const changes = pendingChanges(state)
  const invalidCode =
    changes?.aresSchoolCode !== undefined && !normalizeAresSchoolCode(changes.aresSchoolCode)
  const invalidAddress =
    changes?.schoolAddress !== undefined && normalizeSchoolAddress(changes.schoolAddress) === null

  const close = () => {
    if (inFlight.current) return
    setPassword('')
    setOpen(false)
  }

  const save = async () => {
    if (!changes || !password || inFlight.current || needsReload) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`${apiBaseFrom(config)}/globals/system-settings/save`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes, password, expectedUpdatedAt: state.updatedAt }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        // A wrong password is the server's own 401 message; every other 401 means signed out.
        const fallback =
          response.status === 409
            ? 'Settings changed since you loaded them. Reload before saving.'
            : response.status === 429
              ? 'Too many attempts. Wait before trying again.'
              : "Couldn't save the settings. Please try again."
        const body: unknown = await response.json().catch(() => undefined)
        // A rate limiter's page is not a server fault: keep the wait guidance when it can't be read.
        const message = passwordFailureMessage(
          response.status,
          response.status === 429 ? (body ?? {}) : body,
          fallback,
        )
        if (response.status === 409 || response.status >= 500) {
          setNeedsReload(true)
          // Save is now disabled until a reload, so the message must say to reload, whatever the
          // body held (an empty or HTML 409 reads as a server fault, and "try again" would mislead).
          setError(
            /reload/i.test(message)
              ? message
              : response.status === 409
                ? fallback
                : `${withoutRetry(message)}. Reload the settings before saving again.`,
          )
        } else setError(message)
        return
      }
      const result = await response.json()
      if (
        typeof result.updatedAt !== 'string' ||
        typeof result.schoolName !== 'string' ||
        typeof result.schoolAddress !== 'string' ||
        typeof result.aresSchoolCode !== 'string' ||
        SAVEABLE_FLAGS.some((flag) => typeof result.features?.[flag] !== 'boolean')
      )
        throw new Error('Unconfirmed Save response')
      const saved = Object.fromEntries(
        SAVEABLE_FLAGS.map((flag) => [flag, result.features[flag] as boolean]),
      ) as FeatureValues
      dispatch({
        type: 'saved',
        features: saved,
        schoolName: result.schoolName,
        schoolAddress: result.schoolAddress,
        aresSchoolCode: result.aresSchoolCode,
        updatedAt: result.updatedAt,
      })
      setMessage(
        Object.keys(changes)
          .map((flag) => {
            if (flag === 'schoolName') return 'School name saved.'
            if (flag === 'schoolAddress') return 'School address for teachers saved.'
            if (flag === 'aresSchoolCode') return 'ARES school code saved.'
            if (flag === 'emailConfirmation')
              return `New accounts are confirmed by ${confirmationMethod(saved.emailConfirmation)}.`
            if (flag === 'onlineSchool')
              return `This school is now ${schoolKind(saved.onlineSchool)}.`
            return `${SWITCHES[flag as SaveableFlag].name} switched ${saved[flag as SaveableFlag] ? 'on' : 'off'}.`
          })
          .join(' '),
      )
      setOpen(false)
      router.refresh()
    } catch {
      setNeedsReload(true)
      setError(
        'We could not confirm the Save. Reload to see the current settings before trying again.',
      )
    } finally {
      // The password is never retained for a retry, logged or placed in browser storage.
      setPassword('')
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="lp-system-features">
      <p className="lp-manage__desc">
        Changes take effect only when you save. Switching Discussions off hides the forum and its
        entry points; existing discussions are kept.
      </p>
      <div className="lp-manage__row lp-manage__row--tight">
        <label htmlFor={schoolNameId}>School name</label>
        <input
          id={schoolNameId}
          className="lp-users__input"
          type="text"
          value={state.pendingName}
          maxLength={MAX_SCHOOL_NAME_LENGTH}
          disabled={busy || needsReload}
          onChange={(event) => {
            dispatch({ type: 'rename', schoolName: event.target.value })
            setMessage(null)
          }}
        />
        <span className="lp-manage__fact-description">
          Shown on sign-in, browser tabs, the account menu and main page headings. Leave empty to
          hide it.
        </span>
      </div>
      <div className="lp-manage__row lp-manage__row--tight">
        <label htmlFor={schoolAddressId}>School address for teachers</label>
        <input
          id={schoolAddressId}
          className="lp-users__input"
          type="text"
          inputMode="url"
          value={state.pendingAddress}
          placeholder="http://ares.local:3001"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={invalidAddress || undefined}
          aria-describedby={`${schoolAddressId}-help`}
          disabled={busy || needsReload}
          onChange={(event) => {
            dispatch({ type: 'editAddress', schoolAddress: event.target.value })
            setMessage(null)
          }}
        />
        <span id={`${schoolAddressId}-help`} className="lp-manage__fact-description">
          {invalidAddress
            ? SCHOOL_ADDRESS_HINT
            : 'Printed on sign-in sheets and reset links. Teachers open it on the school Wi-Fi. Leave empty to use the address you are using now.'}
        </span>
      </div>
      <div className="lp-manage__row lp-manage__row--tight">
        <label htmlFor={schoolCodeId}>ARES school code</label>
        <input
          id={schoolCodeId}
          className="lp-users__input"
          type="text"
          value={state.pendingCode}
          placeholder="ARES-S0035"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={invalidCode || undefined}
          aria-describedby={`${schoolCodeId}-help`}
          disabled={busy || needsReload}
          onChange={(event) => {
            dispatch({ type: 'editCode', aresSchoolCode: event.target.value })
            setMessage(null)
          }}
        />
        <span id={`${schoolCodeId}-help`} className="lp-manage__fact-description">
          {ARES_SCHOOL_CODE_HINT}
        </span>
      </div>
      <div className="lp-manage__row lp-manage__row--tight">
        <label htmlFor={onlineId}>{SWITCHES.onlineSchool.label}</label>
        <select
          id={onlineId}
          className="lp-manage__select"
          value={state.pending.onlineSchool ? 'online' : 'offline'}
          disabled={busy || needsReload}
          aria-describedby={`${onlineId}-help`}
          onChange={(event) => {
            dispatch({
              type: 'toggle',
              flag: 'onlineSchool',
              enabled: event.target.value === 'online',
            })
            setMessage(null)
          }}
        >
          <option value="offline">An Offline school</option>
          <option value="online">An Online school</option>
        </select>
        <span id={`${onlineId}-help`} className="lp-manage__fact-description">
          {SWITCHES.onlineSchool.description}
        </span>
      </div>
      {SAVEABLE_FLAGS.filter((flag) => !CHOICES.includes(flag)).map((flag) => (
        <div key={flag} className="lp-manage__row lp-manage__row--tight">
          <label>
            <input
              type="checkbox"
              checked={state.pending[flag]}
              disabled={busy || needsReload}
              onChange={(event) => {
                dispatch({ type: 'toggle', flag, enabled: event.target.checked })
                setMessage(null)
              }}
            />{' '}
            {SWITCHES[flag].label}
          </label>
          {flag === 'forumEnabled' && (
            <Link href="/discuss" className="lp-manage__link">
              Moderate discussions
            </Link>
          )}
          {SWITCHES[flag].description && (
            <span className="lp-manage__fact-description">{SWITCHES[flag].description}</span>
          )}
          {flag === 'advancedTools' && (
            <ul className="lp-manage__fact-description" aria-label="Tools shown in Advanced mode">
              {ADVANCED_ACTIONS.map((action) => (
                <li key={action}>{ADVANCED_TOOL_DESCRIPTIONS[action]}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <div className="lp-manage__row lp-manage__row--tight">
        <label htmlFor={confirmationId}>{SWITCHES.emailConfirmation.label}</label>
        <select
          id={confirmationId}
          className="lp-manage__select"
          value={state.pending.emailConfirmation ? 'email' : 'admin'}
          disabled={busy || needsReload}
          aria-describedby={smtpConfigured ? undefined : `${confirmationId}-help`}
          onChange={(event) => {
            dispatch({
              type: 'toggle',
              flag: 'emailConfirmation',
              enabled: event.target.value === 'email',
            })
            setMessage(null)
          }}
        >
          <option value="admin">Site Administrator</option>
          <option value="email" disabled={!smtpConfigured}>
            Emailed link
          </option>
        </select>
        {!smtpConfigured && (
          <span id={`${confirmationId}-help`} className="lp-manage__fact-description">
            Email is not set up on this site. A Site Administrator approves new accounts.
          </span>
        )}
      </div>
      <Button
        className="lp-btn lp-btn--compact"
        buttonStyle="primary"
        size="small"
        disabled={!changes || invalidCode || invalidAddress || busy || needsReload}
        onClick={() => {
          setError(null)
          setPassword('')
          setOpen(true)
        }}
      >
        Save
      </Button>
      {changes && (
        <p className="lp-manage__desc" role="status">
          {Object.keys(changes).length === 1 ? 'Unsaved change: ' : 'Unsaved changes: '}
          {describe(changes).join('; ')}.
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {needsReload && !open && (
        <>
          <p className="inline-error" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload settings
          </button>
        </>
      )}
      {open && (
        <Modal title="Save settings" onClose={close}>
          <form
            className="modal__form"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            {changes && describe(changes).map((text) => <p key={text}>{sentence(text)}</p>)}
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
                  Reload settings
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={busy || !password}
                  aria-busy={busy}
                >
                  {busy ? 'Saving…' : 'Save settings'}
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
