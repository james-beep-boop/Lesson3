'use client'

import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { signInHref } from '@/lib/signInReturn'
import type {
  BackupChoice,
  BackupJobRequest,
  BackupJobResult,
  BackupRecentResponse,
  RestoreJobResult,
} from '../../lib/backupJobProtocol'
import { backupDate, backupWithoutNotes, isRestoreJob } from '../../lib/backupJobProtocol'
import type { RestoreControl } from '../../lib/restoreControl'
import { runBackupJob } from './backupControlClient'
import { usePanelOpen } from './Accordion'
import { BackupSetup } from './BackupSetup'
import {
  backupJobText,
  backupProgressText,
  backupResultClass,
  backupResultText,
} from './backupJobText'
import { formatKenyaDateTime } from '@/lib/formatDate'
import { LocalDay, LocalTime } from './LocalTime'
import { refreshRecentBackups, useRecentBackups } from './useRecentBackups'

const results = backupResultText
const steps = backupProgressText
const names = backupJobText

const places: Record<BackupChoice['place'], string> = {
  disk: 'Server disk',
  usb: 'USB drive',
  remote: 'Online',
  offsite: 'Kenya Lessons (off-site)',
}

const button = 'btn'
const controls = { display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' } as const
const field = {
  display: 'block',
  width: '100%',
  maxWidth: '26rem',
  minWidth: 0,
  boxSizing: 'border-box',
} as const

function size(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`
  return `${bytes} bytes`
}

const restartMessage = 'The program is restarting. This page reloads by itself'
const notesOmissionNotice =
  'Notes for later are kept only at the school, so they are not in this copy.'
const restoreResults: Record<RestoreJobResult, string> = {
  incomplete: 'No job result was recorded. Check the restore state.',
  'restore-finished': 'The recovery step finished.',
  'status-ready': 'Restore status updated.',
  'restore-failed': 'The recovery step stopped. Check the backup password or the restore state.',
  refused: results.refused,
  busy: results.busy,
  'list-failed': results['list-failed'],
  'key-missing': results['key-missing'],
  unavailable: results.unavailable,
}
const journalText: Record<NonNullable<RestoreControl['journal']>['state'], string> = {
  staging: 'The restore stopped while copying the backup.',
  migrating: 'The restore stopped while preparing the backup for this program.',
  checking: 'The restore stopped while checking the backup.',
  checked: 'The restore stopped after checking the backup.',
  approved: 'The restore was approved.',
  'writers-stopped': 'The program stopped so the data could be replaced.',
  swapped: 'The data was replaced.',
  starting: 'The program was starting after the restore.',
  provisional: 'The backup was restored.',
  accepted: 'The backup was restored.',
  'live-check-failed': 'The restored data is live. The check after restarting failed.',
  'undo-approved': 'The undo was approved.',
  'undo-services-stopped': 'The program stopped so the restore could be undone.',
  'undo-backed-up': 'Work saved since the restore was backed up.',
  'undo-swapped': 'The data from before the restore is back. The program needs to start.',
  undone: 'The restore was undone. The data from before the restore is back.',
  reversed: 'The interrupted restore was cleared. The school data stayed in place.',
  closed: 'The old data was removed.',
}

export function BackupJobsPanel({
  usb,
  setup,
  children,
}: {
  usb: boolean
  setup?: { school: string | null; installation: string | null }
  children?: ReactNode
}) {
  const open = usePanelOpen('system.backups')
  const router = useRouter()
  const selectId = useId()
  const passwordId = useId()
  const typedId = useId()
  const [recent, setRecent] = useState<BackupRecentResponse>()
  const [recentUnavailable, setRecentUnavailable] = useState(false)
  const [loading, setLoading] = useState(false)
  const [watched, setWatched] = useState<number>()
  const [restorePending, setRestorePending] = useState<string>()
  const [restarting, setRestarting] = useState(false)
  const [notice, setNotice] = useState('')
  const [choices, setChoices] = useState<BackupChoice[]>()
  const [selected, setSelected] = useState('')
  const [asking, setAsking] = useState<'check' | 'restore' | { undoFor: string }>()
  const active = recent?.active
  const journal = recent?.restore?.journal
  const hasJournal = !!journal
  const receipt = recent?.restore?.receipt
  const restoredWithoutNotes = journal
    ? journal.notesOmitted &&
      ['provisional', 'accepted', 'live-check-failed'].includes(journal.state)
    : receipt?.job === 'restore' &&
      receipt.result === 'restore-finished' &&
      backupWithoutNotes(receipt.target)
  const restoring = !!restorePending || !!active?.restoreId || recent?.restore?.running === true
  const busy = loading || !!active || watched !== undefined || restoring
  const poll = !!active || watched !== undefined || restoring
  const choice = choices?.find((item) => item.id === selected)
  const canResume = !!journal?.id && !['provisional', 'accepted', 'undone'].includes(journal.state)
  const restoreBlocked = journal && (!journal.id || canResume)
  const undoTarget = typeof asking === 'object' ? asking.undoFor : undefined
  const restoreProgress = recent?.restore?.statusUnavailable
    ? 'Could not check the restore. This page will try again.'
    : 'Working on the restore…'
  const progress = active?.progress
    ? steps[active.progress]
    : poll
      ? 'Waiting for the backup job…'
      : ''

  useRecentBackups(open, poll ? 1000 : hasJournal ? 5000 : undefined, (reply) => {
    if (!reply.ok) {
      if (restoring && (reply.status === 401 || reply.status === 403)) {
        // A full page load: signing out keeps no part of the signed-in layout (see the layout's ⚑).
        window.location.replace(signInHref('/manage?open=system.backups'))
        return
      }
      setRecentUnavailable(true)
      if (restoring) setRestarting(true)
      return
    }
    const data = reply.data
    setRecent(data)
    setAsking((current) =>
      typeof current === 'object' && current.undoFor !== data.restore?.journal?.id
        ? undefined
        : current,
    )
    setRecentUnavailable(false)
    if (restarting) {
      setRestarting(false)
      router.refresh()
    }
    if (
      restorePending &&
      restorePending !== 'sending' &&
      restorePending !== data.active?.restoreId &&
      !data.restore?.running
    ) {
      const last = data.restore?.receipt
      const replied = data.restoreReply
      const result =
        replied?.id === restorePending
          ? replied.result
          : last?.id === restorePending
            ? last.result
            : undefined
      if (result || restorePending === 'disconnected' || !data.active) {
        setRestorePending(undefined)
        if (result && result !== 'restore-finished') setNotice(restoreResults[result])
        else if (!result && !data.restore?.journal && !last) setNotice(results.unavailable)
        else setNotice('')
      }
    }
    if (watched !== undefined && watched !== data.active?.id) {
      const job = data.jobs.find((entry) => entry.id === watched)
      setNotice(job ? results[job.result] : results.unavailable)
      setWatched(undefined)
      if (job?.result === 'disk' || job?.result === 'usb') router.refresh()
    }
  })

  async function run(request: BackupJobRequest) {
    const restore = isRestoreJob(request)
    setLoading(true)
    if (restore) setRestorePending('sending')
    setNotice(request.job === 'list' ? 'Looking for backups…' : 'Starting the backup job…')
    try {
      const reply = await runBackupJob(request)
      if (!reply.ok) {
        if (reply.refusal === 'busy') {
          if (restore) setRestorePending(undefined)
          setNotice(results.busy)
        } else if (!restore) {
          setNotice(results.unavailable)
        } else if (reply.status !== undefined && reply.status < 500) {
          setRestorePending(undefined)
          setNotice(results.unavailable)
        } else {
          // No usable answer, or a server error: the restore may still be running.
          setRestorePending('disconnected')
          setRestarting(true)
        }
        return
      }
      if (restore) {
        const { id } = reply.body as { id: string }
        setRestorePending(id)
        setNotice('')
        setChoices(undefined)
        setSelected('')
        return
      }
      if (request.job === 'list') {
        const { result, backups } = reply.body as {
          result: BackupJobResult
          backups: BackupChoice[]
        }
        if (result === 'listed' || result === 'list-partial') {
          setChoices(backups)
          setSelected(backups[0]?.id ?? '')
          setAsking(undefined)
          setNotice(result === 'list-partial' ? results[result] : '')
        } else {
          setNotice(results[result])
        }
      } else {
        const { id } = reply.body as { id: number }
        setWatched(id)
        setNotice('')
        if (request.job === 'backup-now') {
          setChoices(undefined)
          setSelected('')
          setAsking(undefined)
        }
      }
    } finally {
      setLoading(false)
      refreshRecentBackups()
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const password = values.get('password')
    const typed = values.get('typed')
    form.reset()
    if (busy || (asking === 'restore' && restoreBlocked)) return
    if (undoTarget && undoTarget === journal?.id && journal.canUndo) {
      if (typed !== 'undo') {
        setNotice('Type undo to continue. No data was changed.')
        return
      }
      void run({ job: 'undo', journal: undoTarget, typed })
    } else if (asking === 'restore' && choice && typeof password === 'string') {
      if (typeof typed !== 'string' || typed !== backupDate(choice.id)) {
        setNotice('The date did not match. No data was changed.')
        return
      }
      void run({ job: 'restore', id: choice.id, password, typed })
    } else if (asking === 'check' && choice && typeof password === 'string') {
      void run({ job: 'check', id: choice.id, password })
    }
    setAsking(undefined)
  }

  const actions = (
    <>
      <button
        type="button"
        className={button}
        disabled={busy}
        onClick={() => void run({ job: 'backup-now' })}
      >
        {usb ? 'Back up to USB' : 'Back up now'}
      </button>
      <button
        type="button"
        className={button}
        disabled={busy}
        onClick={() => void run({ job: 'list' })}
      >
        Choose a backup
      </button>
    </>
  )

  return (
    <div style={{ marginBlock: '1rem', overflowWrap: 'anywhere' }}>
      {setup ? (
        <BackupSetup
          {...setup}
          open={open}
          actions={actions}
          startDisabled={loading}
          onStart={() => {
            setChoices(undefined)
            setSelected('')
            setAsking((current) => (typeof current === 'object' ? current : undefined))
            setNotice((current) => (current === results['list-partial'] ? '' : current))
          }}
        />
      ) : (
        <div style={controls}>{actions}</div>
      )}
      {choices && (
        <div style={{ marginBlock: '0.75rem' }}>
          {choices.length === 0 ? (
            <p>
              No backups found. Plug in the school&apos;s USB backup drive and choose this again.
            </p>
          ) : (
            <>
              <label htmlFor={selectId}>Backup</label>
              <select
                id={selectId}
                className="lp-manage__select"
                style={{ ...field, maxWidth: undefined }}
                disabled={busy}
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value)
                  setAsking(undefined)
                }}
              >
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {formatKenyaDateTime(choice.at)} · {choice.drive?.label ?? places[choice.place]}{' '}
                    · {choice.stream} · {size(choice.bytes)}
                  </option>
                ))}
              </select>
              {(asking === 'check' || asking === 'restore') && choice ? (
                <form method="post" onSubmit={submit} style={{ marginBlock: '0.75rem' }}>
                  {asking === 'restore' && (
                    <>
                      <p>
                        {choice.drive?.label ?? places[choice.place]} ·{' '}
                        {formatKenyaDateTime(choice.at)} (Kenya time)
                      </p>
                      {(choice.drive?.fromAnotherServer || choice.drive?.originUnknown) && (
                        <p>
                          {choice.drive.fromAnotherServer
                            ? 'This backup comes from another server.'
                            : 'This backup may come from another server.'}{' '}
                          Restoring replaces everything on this server, including its accounts.
                          After the restore, sign in with an account from the backup.
                        </p>
                      )}
                      <p>
                        Work saved after {formatKenyaDateTime(choice.at)} (Kenya time) will be lost.
                      </p>
                      {backupWithoutNotes(choice.id) && <p>{notesOmissionNotice}</p>}
                      {journal?.canUndo && (
                        <p>After this restore, you can only undo the latest restore.</p>
                      )}
                    </>
                  )}
                  <label htmlFor={passwordId}>Backup password</label>
                  <input
                    id={passwordId}
                    name="password"
                    type="password"
                    autoComplete="off"
                    required
                    maxLength={1024}
                    style={field}
                  />
                  {asking === 'restore' && (
                    <>
                      <label htmlFor={typedId}>
                        Type the backup date ({backupDate(choice.id)})
                      </label>
                      <input id={typedId} name="typed" required autoComplete="off" style={field} />
                    </>
                  )}
                  <div style={controls}>
                    <button
                      className={button}
                      type="submit"
                      disabled={busy || (asking === 'restore' && !!restoreBlocked)}
                    >
                      {asking === 'restore' ? 'Start restore' : 'Start check'}
                    </button>
                    <button className={button} type="button" onClick={() => setAsking(undefined)}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div style={controls}>
                  <button
                    className={button}
                    type="button"
                    disabled={busy}
                    onClick={() => setAsking('check')}
                  >
                    Check a backup
                  </button>
                  <button
                    className={button}
                    type="button"
                    disabled={busy || !recent || !!restoreBlocked}
                    onClick={() => setAsking('restore')}
                  >
                    Restore this backup
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
      <p className={restarting || restoring ? undefined : backupResultClass(notice)} role="status">
        {restarting ? restartMessage : restoring ? restoreProgress : notice || progress}
      </p>
      {journal && !restoring && (
        <div>
          <p>{journalText[journal.state]}</p>
          {!journal.id && (
            <p>Ask your technician to close this restore before starting another one.</p>
          )}
          {canResume && <p>Finish this restore before starting another one.</p>}
          {journal.canUndo && journal.undoUntil && (
            <p>
              Undo available until <LocalDay at={journal.undoUntil} />
            </p>
          )}
          {journal.canUndo && undoTarget === journal.id ? (
            <form method="post" onSubmit={submit}>
              <p>Anything saved since the restore will be lost.</p>
              <label htmlFor={typedId}>Type undo</label>
              <input id={typedId} name="typed" required autoComplete="off" style={field} />
              <div style={controls}>
                <button className={button} type="submit" disabled={busy}>
                  Undo restore
                </button>
                <button className={button} type="button" onClick={() => setAsking(undefined)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div style={controls}>
              {journal.canUndo && journal.id && (
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  onClick={() => setAsking({ undoFor: journal.id! })}
                >
                  Undo restore
                </button>
              )}
              {canResume && journal.id && (
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  onClick={() => void run({ job: 'resume', journal: journal.id! })}
                >
                  Finish the restore
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {children}
      <h4 style={{ marginBlockStart: '1rem' }}>Recent backup jobs</h4>
      {receipt && (
        <p>
          <LocalTime at={receipt.at} /> · {receipt.actor} ·{' '}
          {
            { restore: 'Restore a backup', undo: 'Undo restore', resume: 'Finish the restore' }[
              receipt.job
            ]
          }{' '}
          ·{' '}
          {receipt.result === 'incomplete' && restoring
            ? recent?.restore?.statusUnavailable
              ? 'Checking job status'
              : 'In progress'
            : restoreResults[receipt.result]}
          {receipt.job === 'restore' && <> · {receipt.target}</>}
        </p>
      )}
      {restoredWithoutNotes && <p>{notesOmissionNotice}</p>}
      {recent?.jobs.length ? (
        <ul>
          {recent.jobs.map((job) => (
            <li key={job.id}>
              <LocalTime at={job.createdAt} /> · {job.actor} ·{' '}
              {job.result === 'usb' ? 'Back up to USB' : names[job.job]} ·{' '}
              {active?.id === job.id ? 'In progress' : results[job.result]}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {recentUnavailable
            ? 'Could not load recent backup jobs.'
            : recent
              ? 'No backup jobs yet.'
              : 'Looking for recent backup jobs…'}
        </p>
      )}
    </div>
  )
}
