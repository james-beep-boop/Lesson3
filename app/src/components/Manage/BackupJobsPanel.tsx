'use client'

import { useEffect, useId, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type {
  BackupChoice,
  BackupJobName,
  BackupJobRequest,
  BackupJobResult,
  BackupProgress,
} from '../../lib/backupJobProtocol'
import type { BackupJob } from '../../payload-types'
import { usePanelOpen } from './Accordion'
import { LocalTime } from './LocalTime'

const results: Record<BackupJobResult, string> = {
  incomplete: 'No result recorded.',
  disk: 'Backup done.',
  usb: 'Backup done. You can remove the drive now.',
  listed: 'Backups listed.',
  'list-partial': 'The online backups could not be listed.',
  checked: 'This backup restores correctly',
  refused: 'That backup is no longer available. Choose a backup again.',
  busy: 'A backup job is already running',
  'backup-failed': 'The backup did not finish. If you used a USB drive, leave it plugged in.',
  'list-failed': 'The server could not list the backups.',
  'check-failed': 'The check did not finish. Check the backup password and try again.',
  'key-missing': 'The school recovery key is missing or unreadable.',
  unavailable: 'The server could not confirm the result. Ask your technician to check.',
}

const steps: Record<BackupProgress, string> = {
  backup: 'Making the backup…',
  verify: 'Checking the copy on the USB drive…',
  remove: 'Getting the USB drive ready to remove…',
  check: 'Restoring into a test copy…',
}

const names: Record<BackupJobName, string> = {
  'backup-now': 'Back up now',
  list: 'List backups',
  check: 'Check a backup',
}

const places: Record<BackupChoice['place'], string> = {
  disk: 'Server disk',
  usb: 'USB drive',
  remote: 'Online',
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
  active?: { id?: number; progress?: BackupProgress }
}

export function BackupJobsPanel({ usb }: { usb: boolean }) {
  const open = usePanelOpen('system.backups')
  const router = useRouter()
  const selectId = useId()
  const passwordId = useId()
  const [recent, setRecent] = useState<Recent>()
  const [recentUnavailable, setRecentUnavailable] = useState(false)
  const [loading, setLoading] = useState(false)
  const [watched, setWatched] = useState<number>()
  const [notice, setNotice] = useState('')
  const [choices, setChoices] = useState<BackupChoice[]>()
  const [selected, setSelected] = useState('')
  const [asking, setAsking] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const active = recent?.active
  const busy = loading || !!active || watched !== undefined
  const poll = !!active || watched !== undefined
  const progress = active?.progress
    ? steps[active.progress]
    : poll
      ? 'Waiting for the backup job…'
      : ''

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    let timer: number | undefined
    const read = async () => {
      try {
        const response = await fetch('/api/backup-control/recent', { signal: controller.signal })
        if (!response.ok) throw new Error()
        const data: Recent = await response.json()
        if (controller.signal.aborted) return
        setRecent(data)
        setRecentUnavailable(false)
        if (watched !== undefined && watched !== data.active?.id) {
          const job = data.jobs.find((entry) => entry.id === watched)
          setNotice(job ? results[job.result] : results.unavailable)
          setWatched(undefined)
          if (job?.result === 'disk' || job?.result === 'usb') router.refresh()
        }
      } catch {
        if (!controller.signal.aborted) setRecentUnavailable(true)
      } finally {
        if (poll && !controller.signal.aborted) timer = window.setTimeout(() => void read(), 1000)
      }
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [open, poll, refresh, router, watched])

  async function run(request: BackupJobRequest) {
    setLoading(true)
    setNotice(request.job === 'list' ? 'Looking for backups…' : 'Starting the backup job…')
    try {
      const response = await fetch('/api/backup-control/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      if (response.status === 409) {
        setNotice(results.busy)
        return
      }
      if (!response.ok) throw new Error()
      if (request.job === 'list') {
        const { result, backups }: { result: BackupJobResult; backups: BackupChoice[] } =
          await response.json()
        if (result === 'listed' || result === 'list-partial') {
          setChoices(backups)
          setSelected(backups[0]?.id ?? '')
          setAsking(false)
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
          setAsking(false)
        }
      }
    } catch {
      setNotice(results.unavailable)
    } finally {
      setLoading(false)
      setRefresh((value) => value + 1)
    }
  }

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const password = new FormData(form).get('password')
    form.reset()
    setAsking(false)
    if (typeof password === 'string' && selected && !busy) {
      void run({ job: 'check', id: selected, password })
    }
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
              <label htmlFor={selectId}>Backup to check</label>
              <select
                id={selectId}
                style={field}
                disabled={busy}
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value)
                  setAsking(false)
                }}
              >
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {new Date(choice.at).toLocaleString()} · {places[choice.place]} ·{' '}
                    {choice.stream} · {size(choice.bytes)}
                  </option>
                ))}
              </select>
              {asking ? (
                <form method="post" onSubmit={check} style={{ marginBlock: '0.75rem' }}>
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
                  <div style={controls}>
                    <button className={button} type="submit" disabled={busy}>
                      Start check
                    </button>
                    <button className={button} type="button" onClick={() => setAsking(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  onClick={() => setAsking(true)}
                >
                  Check a backup
                </button>
              )}
            </>
          )}
        </div>
      )}
      <p role="status">{notice || progress}</p>
      <h4>Recent backup jobs</h4>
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
