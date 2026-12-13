'use client'

import { useEffect, useId, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type {
  BackupJobRequest,
  BackupJobResult,
  BackupProgress,
  SetupStatus,
  UsbDrive,
} from '../../lib/backupJobProtocol'
import type { BackupJob } from '../../payload-types'
import { holdScreenOn } from '../../lib/screenWakeLock'
import Modal from '../Modal'
import { backupResultText } from './backupJobText'
import styles from './backupSetup.module.css'

const button = 'btn lp-btn'
const primary = 'btn btn--primary lp-btn'

const setupSteps: Partial<Record<BackupProgress, string>> = {
  key: 'Making the school recovery key…',
  backup: 'Making the first backup…',
  check: 'Checking that the first backup restores…',
}

const setupResults: Partial<Record<BackupJobResult, string>> = {
  mismatch: 'The password you typed does not match. No key was made.',
  'wrong-password':
    'That password does not open the school key made earlier. Type the backup password from your paper.',
  'backup-failed': 'The first backup did not finish. Leave the USB drive plugged in and try again.',
  'check-failed':
    'The first backup could not be checked. Try again: setup carries on where it stopped.',
  'drive-read-only':
    'The server cannot write to this USB drive. Ask your technician to see "Set up backups" in OPS.md.',
  refused: 'This page is out of date. Start setup again.',
  unavailable: 'The server could not confirm the result. Open setup again to carry on.',
  incomplete: 'The server could not confirm the result. Open setup again to carry on.',
}

const message = (result: BackupJobResult) => setupResults[result] ?? backupResultText[result]

function size(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  return `${Math.round(bytes / 1_000)} KB`
}

type Outcome = { result: BackupJobResult; drives?: UsbDrive[]; setup?: SetupStatus; id?: number }

async function runJob(request: BackupJobRequest): Promise<Outcome> {
  const response = await fetch('/api/backup-control/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (response.status === 409) return { result: 'busy' }
  if (!response.ok) return { result: 'unavailable' }
  return (await response.json()) as Outcome
}

type Phase =
  | { name: 'idle' }
  | { name: 'loading' }
  | { name: 'drive'; drives: UsbDrive[] }
  | { name: 'password' }
  | { name: 'running'; id: number }
  | { name: 'sheet' }
  | { name: 'done' }

/**
 * Sets up a school's backups through the host's backup-job socket (#829). The server suggests the
 * backup password; this page shows it once and keeps it only in memory until the recovery sheet
 * has been closed. The server never sends it back.
 */
export function BackupSetup({
  school,
  installation,
  startLabel = 'Set up backups',
}: {
  school: string | null
  installation: string | null
  startLabel?: string
}) {
  const router = useRouter()
  const driveName = useId()
  const typedId = useId()
  const timeId = useId()
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const [status, setStatus] = useState<SetupStatus>()
  const [notice, setNotice] = useState('')
  const [drive, setDrive] = useState('none')
  const [written, setWritten] = useState(false)
  const [progress, setProgress] = useState('')
  const [time, setTime] = useState('02:00')
  const [timeNotice, setTimeNotice] = useState('')
  const [savingTime, setSavingTime] = useState(false)
  // The only copy of the password on this side. Cleared when the sheet closes.
  const [password, setPassword] = useState('')
  const [usb, setUsb] = useState<string | null>(null)
  const [printed, setPrinted] = useState(false)

  async function start() {
    setPhase({ name: 'loading' })
    setNotice('')
    setWritten(false)
    setPassword('')
    const outcome = await runJob({ job: 'setup-start' }).catch((): Outcome => ({
      result: 'unavailable',
    }))
    if (outcome.result !== 'setup-ready' || !outcome.setup) {
      setNotice(message(outcome.result))
      setPhase({ name: 'idle' })
      return
    }
    const setup = outcome.setup
    setStatus(setup)
    if (setup.time) setTime(setup.time)
    if (setup.chosen !== undefined) setUsb(setup.chosen?.place ?? null)
    if (setup.state === 'done') {
      setPhase({ name: 'done' })
    } else if (setup.chosen === undefined) {
      await lookForDrives()
    } else {
      setPhase({ name: 'password' })
    }
  }

  async function lookForDrives() {
    setPhase({ name: 'loading' })
    const outcome = await runJob({ job: 'usb-list' }).catch((): Outcome => ({
      result: 'unavailable',
    }))
    if (outcome.result !== 'usb-listed' || !outcome.drives) {
      setNotice(message(outcome.result))
      setPhase({ name: 'idle' })
      return
    }
    const drives = outcome.drives
    setDrive(drives[0]?.id ?? 'none')
    setPhase({ name: 'drive', drives })
  }

  function chooseDrive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (phase.name !== 'drive') return
    setUsb(phase.drives.find(({ id }) => id === drive)?.folder ?? null)
    setNotice('')
    setPhase({ name: 'password' })
  }

  async function setUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!status) return
    const typed = String(new FormData(event.currentTarget).get('typed') ?? '')
    const suggested = status.state === 'new' ? status.password! : typed
    if (typed !== suggested) {
      setNotice(
        'That does not match the password shown before. Check your paper and type it again.',
      )
      return
    }
    const request: BackupJobRequest = {
      job: 'setup',
      drive: status.chosen !== undefined ? 'resume' : drive,
      password: suggested,
      typed,
    }
    setNotice('')
    setProgress('Starting backup setup…')
    const outcome = await runJob(request).catch((): Outcome => ({ result: 'unavailable' }))
    if (outcome.id === undefined) {
      setProgress('')
      setNotice(message(outcome.result))
      return
    }
    setPassword(suggested)
    setPhase({ name: 'running', id: outcome.id })
  }

  // Follow the running job. The app restarts once at the end of setup, so a failed read is retried.
  const running = phase.name === 'running' ? phase.id : undefined
  useEffect(() => {
    if (running === undefined) return
    const releaseScreen = holdScreenOn()
    const controller = new AbortController()
    let timer: number | undefined
    const read = async () => {
      try {
        const response = await fetch('/api/backup-control/recent', {
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok) throw new Error()
        const data: { jobs: BackupJob[]; active?: { id?: number; progress?: BackupProgress } } =
          await response.json()
        if (controller.signal.aborted) return
        if (data.active?.id === running) {
          const step = data.active.progress && setupSteps[data.active.progress]
          setProgress(step || 'Setting up backups…')
        } else {
          const job = data.jobs.find((entry) => entry.id === running)
          const result = job?.result ?? 'unavailable'
          setProgress('')
          if (result === 'set-up') {
            setPrinted(false)
            setPhase({ name: 'sheet' })
          } else {
            setPassword('')
            setNotice(message(result))
            setPhase({ name: 'idle' })
          }
          return
        }
      } catch {
        if (controller.signal.aborted) return
        setProgress('Waiting for the server. Keep this page open…')
      }
      timer = window.setTimeout(() => void read(), 1500)
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      releaseScreen()
    }
  }, [running])

  // Leaving before the sheet is printed loses the only copy of the password on screen.
  const unsaved = phase.name === 'running' || (phase.name === 'sheet' && !printed)
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  function closeSheet() {
    if (
      !printed &&
      !window.confirm(
        'Close the recovery sheet? It cannot be shown again. Print it or copy it onto paper first.',
      )
    ) {
      return
    }
    setPassword('')
    setStatus((current) => current && { ...current, state: 'done', password: undefined })
    setPhase({ name: 'done' })
    router.refresh()
  }

  async function saveTime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSavingTime(true)
    setTimeNotice('')
    const outcome = await runJob({ job: 'set-time', time }).catch((): Outcome => ({
      result: 'unavailable',
    }))
    setTimeNotice(message(outcome.result))
    setSavingTime(false)
  }

  const disk = status?.disk
  const online = status?.chosen?.kind === 'remote'

  return (
    <div className={styles.setup}>
      {phase.name === 'idle' && (
        <button type="button" className={primary} onClick={() => void start()}>
          {startLabel}
        </button>
      )}
      {phase.name === 'loading' && <p role="status">Looking at this server…</p>}

      {phase.name === 'drive' && (
        <form onSubmit={chooseDrive}>
          <fieldset className={styles.choices}>
            <legend>Where should the backups go?</legend>
            {phase.drives.length === 0 && (
              <p>
                Plug in the USB drive. If it still doesn&apos;t appear, sign in on the server&apos;s
                screen once.
              </p>
            )}
            {phase.drives.map((choice) => (
              <label key={choice.id}>
                <input
                  type="radio"
                  name={driveName}
                  value={choice.id}
                  checked={drive === choice.id}
                  onChange={() => setDrive(choice.id)}
                />{' '}
                USB drive {choice.label} · {size(choice.freeBytes)} free
              </label>
            ))}
            <label>
              <input
                type="radio"
                name={driveName}
                value="none"
                checked={drive === 'none'}
                onChange={() => setDrive('none')}
              />{' '}
              No USB drive yet: disk only
            </label>
          </fieldset>
          <div className={styles.actions}>
            <button type="submit" className={primary}>
              Continue
            </button>
            <button type="button" className={button} onClick={() => void lookForDrives()}>
              Look again
            </button>
          </div>
        </form>
      )}

      {phase.name === 'password' && status && (
        <form onSubmit={(event) => void setUp(event)} autoComplete="off">
          {status.state === 'resume' ? (
            <p>
              Setup stopped before it finished. Type the backup password from your paper to carry
              on.
            </p>
          ) : !written ? (
            <>
              <p>Backup password:</p>
              <p className={styles.password} data-testid="suggested-password">
                {status.password}
              </p>
              <p>
                <strong>Write this on paper.</strong> You need it to recover the backups. It is not
                anyone&apos;s sign-in password, and this page shows it only now.
              </p>
              <div className={styles.actions}>
                <button type="button" className={primary} onClick={() => setWritten(true)}>
                  I have written it down
                </button>
              </div>
            </>
          ) : null}
          {(status.state === 'resume' || written) && (
            <>
              <label htmlFor={typedId}>Type the backup password from your paper</label>
              <input
                id={typedId}
                name="typed"
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={1024}
                className={styles.field}
              />
              <div className={styles.actions}>
                <button type="submit" className={primary} disabled={!!progress}>
                  {status.state === 'resume' ? 'Carry on' : 'Set up backups'}
                </button>
                {status.state === 'new' && (
                  <button type="button" className={button} onClick={() => void start()}>
                    Start again with a new password
                  </button>
                )}
              </div>
            </>
          )}
        </form>
      )}

      {phase.name === 'running' && (
        <p>Setup makes the first backup and checks it. This can take several minutes.</p>
      )}

      {phase.name === 'sheet' && (
        <Modal
          title="Recovery sheet"
          className={styles.dialog}
          onClose={closeSheet}
          closeOnBackdrop={false}
        >
          <p className={styles.screenOnly}>
            Print this sheet now, or copy it onto paper. Keep it away from the server. The backup
            password is not saved anywhere and cannot be shown again.
          </p>
          <section className={styles.sheet} aria-label="Recovery sheet">
            <h3>ARES Lesson Plans recovery sheet</h3>
            <dl>
              <dt>School</dt>
              <dd>{school || 'School not named'}</dd>
              <dt>Installation ID</dt>
              <dd>{installation || 'Unknown'}</dd>
              <dt>Disk backups</dt>
              <dd>{disk || 'None set up'}</dd>
              <dt>{online ? 'Online backups' : 'USB backups'}</dt>
              <dd>{usb || 'No USB drive yet'}</dd>
              <dt>Locked school key</dt>
              <dd>school-recovery-key.age, beside the backups</dd>
              <dt>Backup password</dt>
              <dd className={styles.password}>{password}</dd>
            </dl>
            <h4>To recover</h4>
            <ol>
              <li>
                Plug in the backup drive. Find the backup file and the files/ folder from that same
                backup place.
              </li>
              <li>
                From this installation, run (use the real paths):{' '}
                <code>
                  AGE_IDENTITY=/path/to/school-recovery-key.age scripts/restore-db.sh --local-file
                  /path/to/daily/backup.dump.age --into lesson3 --force-prod
                </code>
              </li>
              <li>
                Type the backup password when asked, then follow the restore checks and
                confirmation.
              </li>
            </ol>
            <p>ARES&apos;s recovery key still opens the backups.</p>
          </section>
          <div className={`${styles.actions} ${styles.screenOnly}`}>
            <button
              type="button"
              className={primary}
              onClick={() => {
                window.print()
                setPrinted(true)
              }}
            >
              Print recovery sheet
            </button>
            <button type="button" className={button} onClick={closeSheet}>
              Close sheet
            </button>
          </div>
        </Modal>
      )}

      {phase.name === 'done' && status && (
        <>
          <p>Backups are set up.</p>
          <ul>
            <li>Disk: {status.disk || 'None set up'}</li>
            <li>
              {online ? 'Online' : 'USB drive'}: {usb || 'No USB drive yet'}
            </li>
          </ul>
          {status.schedule === 'timer' && (
            <p>Backups are made automatically while the server is on.</p>
          )}
          {status.schedule === 'system' && (
            <p>The backup time is set on the server. Your technician can change it (see OPS.md).</p>
          )}
          {status.schedule === 'cron' && (
            <form onSubmit={(event) => void saveTime(event)}>
              <label htmlFor={timeId}>Backup time</label>
              <input
                id={timeId}
                type="time"
                step={60}
                required
                value={time}
                onChange={(event) => setTime(event.target.value)}
                className={styles.field}
              />
              <p className={styles.hint}>
                Choose a time when the server is on. Weekly and monthly copies are made 10 and 20
                minutes later.
              </p>
              <button type="submit" className={button} disabled={savingTime}>
                Save backup time
              </button>
              <p role="status">{timeNotice}</p>
            </form>
          )}
        </>
      )}

      <p role="status">{progress || notice}</p>
    </div>
  )
}
