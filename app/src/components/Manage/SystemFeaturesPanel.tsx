'use client'

import React, { useId, useReducer, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ADVANCED_ACTIONS } from '../../lib/advancedTools'
import { CLASSROOM_APP_NAME } from '../../lib/productName'
import { MAX_SCHOOL_NAME_LENGTH } from '../../lib/schoolName'
import { ARES_SCHOOL_CODE_HINT, normalizeAresSchoolCode } from '../../lib/aresSchoolCode'
import { normalizeSchoolAddress, SCHOOL_ADDRESS_HINT } from '../../lib/schoolAddress'
import { SAVEABLE_FLAGS, type SaveableFlag } from '../../lib/systemFlagNames'
import {
  featuresReducer,
  pendingChanges,
  type FeatureValues,
  type SettingsChanges,
} from './systemFeaturesState'
import { PasswordConfirmModal } from './PasswordConfirmModal'
import { useSystemSettingsSave } from './useSystemSettingsSave'

interface FeaturesSnapshot {
  schoolName: string
  schoolAddress: string
  aresSchoolCode: string
  features: FeatureValues
  updatedAt: string
}

type AdvancedAction = (typeof ADVANCED_ACTIONS)[number]
const ADVANCED_TOOL_DESCRIPTIONS: Record<AdvancedAction, string> = {
  combineVersions: 'Combine versions of a lesson plan, in its More menu',
  showDetails: 'Show details in the editor’s More menu',
  emailDocuments: 'Email in the Share and Presentation menus when email is set up',
}
/** What each saveable switch is called, in sentences ("switch Discussions off") and on its checkbox. */
const SWITCHES: Record<SaveableFlag, { name: string; label: string; description?: string }> = {
  forumEnabled: { name: 'Discussions', label: 'Discussions enabled' },
  advancedTools: {
    name: 'Advanced tools',
    label: 'Advanced tools',
    description: `Shows ${ADVANCED_ACTIONS.map((action) => ADVANCED_TOOL_DESCRIPTIONS[action]).join('; ')}. It does not change anyone’s permissions.`,
  },
  emailConfirmation: { name: 'New account confirmation', label: 'New accounts are confirmed by' },
  onlineSchool: {
    name: 'Internet',
    label: 'This school is',
    description:
      'Online shows the internet features, such as checking online for teaching materials and updates. Offline hides them and marks links to outside websites “needs internet”.',
  },
  classroomManager: {
    name: CLASSROOM_APP_NAME,
    label: `${CLASSROOM_APP_NAME} is installed on this server`,
    description: `Shows “Go to ${CLASSROOM_APP_NAME}” on the sign-in page and in the account menu. Turn it off on a server without ${CLASSROOM_APP_NAME}.`,
  },
}
const confirmationMethod = (emailed: boolean) => (emailed ? 'Emailed link' : 'Site Administrator')
const schoolKind = (online: boolean) => (online ? 'an Online school' : 'an Offline school')
/** The switches drawn as a choice of two, not as a checkbox. */
const CHOICES: readonly SaveableFlag[] = ['emailConfirmation', 'onlineSchool']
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

/** The fields of a Save reply this panel reads back; each is checked before it is used. */
type SaveReply = {
  updatedAt?: unknown
  schoolName?: unknown
  schoolAddress?: unknown
  aresSchoolCode?: unknown
  features?: Partial<Record<SaveableFlag, unknown>>
}

export function SystemFeaturesPanel({
  initial,
  smtpConfigured = false,
}: {
  initial: FeaturesSnapshot
  smtpConfigured?: boolean
}) {
  const router = useRouter()
  const schoolNameId = useId()
  const schoolAddressId = useId()
  const schoolCodeId = useId()
  const confirmationId = useId()
  const onlineId = useId()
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
  const [message, setMessage] = useState<string | null>(null)
  const changes = pendingChanges(state)
  const invalidCode =
    changes?.aresSchoolCode !== undefined && !normalizeAresSchoolCode(changes.aresSchoolCode)
  const invalidAddress =
    changes?.schoolAddress !== undefined && normalizeSchoolAddress(changes.schoolAddress) === null

  const { save, busy, needsReload, error, clearError } = useSystemSettingsSave({
    onSaved: async (response) => {
      const result = (await response.json()) as SaveReply
      if (
        typeof result.updatedAt !== 'string' ||
        typeof result.schoolName !== 'string' ||
        typeof result.schoolAddress !== 'string' ||
        typeof result.aresSchoolCode !== 'string' ||
        SAVEABLE_FLAGS.some((flag) => typeof result.features?.[flag] !== 'boolean')
      )
        throw new Error('Unconfirmed Save response')
      const saved = Object.fromEntries(
        SAVEABLE_FLAGS.map((flag) => [flag, result.features?.[flag] as boolean]),
      ) as FeatureValues
      dispatch({
        type: 'saved',
        features: saved,
        schoolName: result.schoolName,
        schoolAddress: result.schoolAddress,
        aresSchoolCode: result.aresSchoolCode,
        updatedAt: result.updatedAt,
      })
      if (changes)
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
    },
  })

  return (
    <div className="lp-system-features">
      <p className="lp-manage__desc">
        Changes take effect only when you save. Switching Discussions off hides the forum; Discuss
        then opens Most edited. Existing discussions are kept.
      </p>
      <section className="lp-system-features__group" aria-labelledby={`${schoolNameId}-heading`}>
        <h3 id={`${schoolNameId}-heading`}>About this school</h3>
        <div className="lp-system-features__field">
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
            Shown on sign-in, in some browser tabs, in the account menu and under main page
            headings. Leave empty to hide it.
          </span>
        </div>
        <div className="lp-system-features__field">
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
        <div className="lp-system-features__field">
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
        <div className="lp-system-features__field">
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
      </section>
      <section
        className="lp-system-features__group"
        aria-labelledby={`${onlineId}-features-heading`}
      >
        <h3 id={`${onlineId}-features-heading`}>Features</h3>
        {SAVEABLE_FLAGS.filter((flag) => !CHOICES.includes(flag)).map((flag) => (
          <div key={flag} className="lp-system-features__check">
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
          </div>
        ))}
      </section>
      <section className="lp-system-features__group" aria-labelledby={`${confirmationId}-heading`}>
        <h3 id={`${confirmationId}-heading`}>New accounts</h3>
        <div className="lp-system-features__field">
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
      </section>
      <button
        type="button"
        className="btn btn--primary"
        disabled={!changes || invalidCode || invalidAddress || busy || needsReload}
        onClick={() => {
          clearError()
          setOpen(true)
        }}
      >
        Save changes
      </button>
      {changes && (
        <p className="lp-manage__desc" role="status">
          {Object.keys(changes).length === 1 ? 'Unsaved change: ' : 'Unsaved changes: '}
          {describe(changes).join('; ')}.
        </p>
      )}
      {message && (
        <p className="inline-success" role="status">
          {message}
        </p>
      )}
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
        <PasswordConfirmModal
          title="Save settings"
          busy={busy}
          needsReload={needsReload}
          error={error}
          submitLabel="Save settings"
          reloadLabel="Reload settings"
          onClose={() => setOpen(false)}
          onConfirm={async (password) => {
            if (changes) await save({ changes, expectedUpdatedAt: state.updatedAt }, password)
          }}
        >
          {changes && describe(changes).map((text) => <p key={text}>{sentence(text)}</p>)}
        </PasswordConfirmModal>
      )}
    </div>
  )
}
