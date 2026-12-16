'use client'

import { useEffect, useId, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type {
  BackupChoice,
  BackupJobRequest,
  BackupJobResult,
  BackupProgress,
  RestoreJobResult,
} from '../../lib/backupJobProtocol'
import { backupDate, isRestoreJob } from '../../lib/backupJobProtocol'
import type { RestoreControl } from '../../lib/restoreControl'
import type { BackupJob } from '../../payload-types'
import { usePanelOpen } from './Accordion'
import { backupJobText, backupProgressText, backupResultText } from './backupJobText'
import { formatInstant, LocalDay, LocalTime } from './LocalTime'

const results = backupResultText
const steps = backupProgressText
const names = backupJobText

const places: Record<BackupChoice['place'], string> = {
  disk: 'Server disk',
  usb: 'USB drive',
  remote: 'Online',
  offsite: 'Kenya Lessons (off-site)',
}

const button = 'btn lp-btn'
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

type Recent = {
  jobs: BackupJob[]
  active?: { id?: number; restoreId?: string; progress?: BackupProgress }
  restore?: RestoreControl & { running?: boolean; statusUnavailable?: boolean }
  restoreReply?: { id: string; result: RestoreJobResult }
}

const restartMessage = 'The program is restarting. This page reloads by itself'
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

export function BackupJobsPanel({ usb }: { usb: boolean }) {
  const open = usePanelOpen('system.backups')
  const router = useRouter()
  const selectId = useId()
  const passwordId = useId()
  const typedId = useId()
  const [recent, setRecent] = useState<Recent>()
  const [recentUnavailable, setRecentUnavailable] = useState(false)
  const [loading, setLoading] = useState(false)
  const [watched, setWatched] = useState<number>()
  const [restorePending, setRestorePending] = useState<string>()
  const [restarting, setRestarting] = useState(false)
  const [notice, setNotice] = useState('')
  const [choices, setChoices] = useState<BackupChoice[]>()
  const [selected, setSelected] = useState('')
  const [asking, setAsking] = useState<'check' | 'restore' | { undoFor: string }>()
  const [refresh, setRefresh] = useState(0)
  const active = recent?.active
  const journal = recent?.restore?.journal
  const hasJournal = !!journal
  const receipt = recent?.restore?.receipt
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

  useEffect(() => {
    if (!open) return
    let disposed = false
    let request: AbortController | undefined
    let timer: number | undefined
    const read = async () => {
      request = new AbortController()
      const deadline = window.setTimeout(() => request?.abort(), 5000)
      try {
        const response = await fetch('/api/backup-control/recent', {
          signal: request.signal,
        })
        if (disposed) return
        if (restoring && (response.status === 401 || response.status === 403)) {
          router.replace('/login?next=' + encodeURIComponent('/admin?open=system,system.backups'))
          return
        }
        if (!response.ok) throw new Error()
        const data: Recent = await response.json()
        if (disposed) return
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
          const reply = data.restoreReply
          const result =
            reply?.id === restorePending
              ? reply.result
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
      } catch {
        if (!disposed) {
          setRecentUnavailable(true)
          if (restoring) setRestarting(true)
        }
      } finally {
        window.clearTimeout(deadline)
        if ((poll || hasJournal) && !disposed) {
          timer = window.setTimeout(() => void read(), poll ? 1000 : 5000)
        }
      }
    }
    void read()
    return () => {
      disposed = true
      request?.abort()
      window.clearTimeout(timer)
    }
  }, [open, poll, refresh, router, watched, restorePending, restoring, restarting, hasJournal])

  async function run(request: BackupJobRequest) {
    const restore = isRestoreJob(request)
    setLoading(true)
    if (restore) setRestorePending('sending')
    setNotice(request.job === 'list' ? 'Looking for backups…' : 'Starting the backup job…')
    try {
      const response = await fetch('/api/backup-control/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      if (response.status === 409) {
        if (restore) setRestorePending(undefined)
        setNotice(results.busy)
        return
      }
      if (restore && response.ok) {
        const { id }: { id: string } = await response.json()
        setRestorePending(id)
        setNotice('')
        setChoices(undefined)
        setSelected('')
        return
      }
      if (!response.ok) {
        if (restore && response.status < 500) {
          setRestorePending(undefined)
          setNotice(results.unavailable)
          return
        }
        throw new Error()
      }
      if (request.job === 'list') {
        const { result, backups }: { result: BackupJobResult; backups: BackupChoice[] } =
          await response.json()
        if (result === 'listed' || result === 'list-partial') {
          setChoices(backups)
          setSelected(backups[0]?.id ?? '')
          setAsking(undefined)
          setNotice(result === 'list-partial' ? results[result] : '')
        } else {
          setNotice(results[result])
        }
      } else {
        const { id }: { id: number } = await response.json()
        setWatched(id)
        setNotice('')
        if (request.job === 'backup-now') {
          setChoices(undefined)
          setSelected('')
          setAsking(undefined)
        }
      }
    } catch {
      if (restore) {
        setRestorePending('disconnected')
        setRestarting(true)
      } else {
        setNotice(results.unavailable)
      }
    } finally {
      setLoading(false)
      setRefresh((value) => value + 1)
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

  return (
    <div style={{ marginBlock: '1rem', overflowWrap: 'anywhere' }}>
      <div style={controls}>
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
      </div>
      {choices && (
        <div style={{ marginBlock: '0.75rem' }}>
          {choices.length === 0 ? (
            <p>No backups found.</p>
          ) : (
            <>
              <label htmlFor={selectId}>Backup</label>
              <select
                id={selectId}
                style={field}
                disabled={busy}
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value)
                  setAsking(undefined)
                }}
              >
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {new Date(choice.at).toLocaleString()} · {places[choice.place]} ·{' '}
                    {choice.stream} · {size(choice.bytes)}
                  </option>
                ))}
              </select>
              {(asking === 'check' || asking === 'restore') && choice ? (
                <form method="post" onSubmit={submit} style={{ marginBlock: '0.75rem' }}>
                  {asking === 'restore' && (
                    <>
                      <p>
                        {places[choice.place]} · {formatInstant(choice.at, false)}
                      </p>
                      <p>Work saved after {formatInstant(choice.at, false)} will be lost.</p>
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
      <p role="status">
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
      <h4>Recent backup jobs</h4>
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
