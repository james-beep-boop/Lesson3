'use client'

import { PRODUCT_NAME } from '@/lib/productName'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { teachingMaterialsBusyMessage } from '../../lib/backupJobProtocol'
import type {
  BackupJobRequest,
  BackupKeyChoice,
  BackupJobResult,
  BackupPlace,
  BackupProgress,
  SetupStatus,
  UsbDrive,
} from '../../lib/backupJobProtocol'
import { recoveryCommands } from '../../lib/recoverySheet'
import { holdScreenOn } from '../../lib/screenWakeLock'
import Modal from '../Modal'
import { readRecent, runBackupJob } from './backupControlClient'
import { backupResultClass, backupResultText } from './backupJobText'
import styles from './backupSetup.module.css'
import { useRecentBackups } from './useRecentBackups'

const button = 'btn'
const primary = 'btn btn--primary'

const setupSteps: Partial<Record<BackupProgress, string>> = {
  key: 'Making the school recovery key…',
  backup: 'Making the first backup…',
  check: 'Checking that the first backup restores…',
}

const setupResults: Partial<Record<BackupJobResult, string>> = {
  mismatch: 'The password you typed does not match. No key was made.',
  'wrong-password':
    'That password does not open the school key made earlier. Type the backup password from your paper.',
  'backup-failed':
    'The first backup did not finish. Leave the USB drive plugged in and try again: setup carries on where it stopped.',
  'check-failed':
    'The first backup could not be checked. Try again: setup carries on where it stopped.',
  'drive-read-only':
    'The server cannot write to this USB drive. Ask your technician to see "Set up backups" in OPS.md.',
  'drive-in-use':
    'This USB drive holds the backups of another server. Choose another drive. No key was made.',
  'drive-full': 'This USB drive is nearly full. Choose another drive. No key was made.',
  refused: 'This page is out of date. Start setup again.',
  unavailable: 'The server could not confirm the result. Open setup again to carry on.',
  incomplete: 'The server could not confirm the result. Open setup again to carry on.',
}

type SetupResult = BackupJobResult | 'teaching-materials-busy' | 'sign-in-required'
function message(result: SetupResult) {
  if (result === 'teaching-materials-busy') return teachingMaterialsBusyMessage
  if (result === 'sign-in-required')
    return 'Check your sign-in password. If you have been signed out, sign in again.'
  return setupResults[result] ?? backupResultText[result]
}

const recoveryOptions: SetupResult[] = [
  'usb-earlier-key',
  'usb-key-missing',
  'usb-keys-unverified',
  'usb-ares-key-changed',
  'earlier-key-mismatch',
]
// The sheet step runs right after setup, while the server restarts the app for the new settings.
const sheetRetry: SetupResult[] = ['busy', 'unavailable', 'incomplete', 'teaching-materials-busy']
const sheetDeadlineMs = 5 * 60 * 1000
const leaveQuestion =
  'Leave this page? Backup setup is running or the recovery sheet is open. The sheet cannot be shown again here.'
const sheetLater =
  'Backups are set up. To see the recovery sheet, open setup again and type the backup password from your paper.'

function size(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  return `${Math.round(bytes / 1_000)} KB`
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer)
      resolve()
    })
  })

type Outcome = { result: SetupResult; drives?: UsbDrive[]; setup?: SetupStatus; id?: number }

async function runJob(request: BackupJobRequest, signal?: AbortSignal): Promise<Outcome> {
  const reply = await runBackupJob<Outcome>(request, signal)
  if (reply.ok) return reply.body
  if (reply.teachingMaterialsBusy) return { result: 'teaching-materials-busy' }
  if (request.job === 'setup' && request.recovery === 'move' && reply.status === 401) {
    return { result: 'sign-in-required' }
  }
  return { result: reply.refusal === 'busy' ? 'busy' : 'unavailable' }
}

type Phase =
  | { name: 'idle' }
  | { name: 'loading' }
  | { name: 'drive'; drives: UsbDrive[] }
  | { name: 'password' }
  | { name: 'recovery' }
  | { name: 'running' }
  | { name: 'sheet' }
  | { name: 'done' }

type BackupSetupProps = {
  school: string | null
  installation: string | null
  startLabel?: string
  open?: boolean
  actions?: ReactNode
  startDisabled?: boolean
  onStart?: () => void
}

/**
 * Sets up a school's backups through the host's backup-job socket (#829). The server suggests the
 * backup password; this page shows it once and keeps it only in memory until the recovery sheet
 * has been closed. The server never sends it back. The sheet appears only after the server has
 * checked the password against the saved key once more. Once it is on screen the page tells the
 * server (`sheet-shown`), which then refuses to offer it again. A page closed before that can show
 * it later with the paper copy.
 */
export function BackupSetup({
  school,
  installation,
  startLabel = 'Set up backups',
  open = true,
  actions,
  startDisabled,
  onStart,
}: BackupSetupProps) {
  const router = useRouter()
  const driveName = useId()
  const typedId = useId()
  const newPasswordId = useId()
  const signInPasswordId = useId()
  const timeId = useId()
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const [materialsBusy, setMaterialsBusy] = useState<boolean>()
  const [status, setStatus] = useState<SetupStatus>()
  const [notice, setNotice] = useState('')
  const [drive, setDrive] = useState('none')
  const [recovery, setRecovery] = useState<BackupKeyChoice>()
  const [canReuse, setCanReuse] = useState(false)
  const [written, setWritten] = useState(false)
  const [progress, setProgress] = useState('')
  const [time, setTime] = useState('02:00')
  const [timeNotice, setTimeNotice] = useState('')
  const [savingTime, setSavingTime] = useState(false)
  // The only copy of the password on this side, set when the sheet opens and cleared when it closes.
  const [password, setPassword] = useState('')
  // Where the backups go besides the disk: the chosen USB drive, the online place, or none.
  const [external, setExternal] = useState<BackupPlace | null>(null)
  const offeringSetup = phase.name !== 'running' && phase.name !== 'sheet' && phase.name !== 'done'
  useRecentBackups(open && offeringSetup, 5000, (reply) => {
    if (reply.ok) setMaterialsBusy(reply.data.teachingMaterialsBusy === true)
    else setMaterialsBusy((current) => current ?? false)
  })
  const stopped = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    stopped.current = controller
    return () => controller.abort()
  }, [])

  async function start() {
    onStart?.()
    setPhase({ name: 'loading' })
    setNotice('')
    setWritten(false)
    setRecovery(undefined)
    setCanReuse(false)
    setPassword('')
    const outcome = await runJob({ job: 'setup-start' })
    if (outcome.result !== 'setup-ready' || !outcome.setup) {
      setNotice(message(outcome.result))
      setPhase({ name: 'idle' })
      return
    }
    const setup = outcome.setup
    setStatus(setup)
    if (setup.time) setTime(setup.time)
    if (setup.chosen !== undefined) setExternal(setup.chosen)
    if (setup.state === 'done') {
      setPhase({ name: 'done' })
    } else if (setup.chosen === undefined && setup.state !== 'sheet') {
      await lookForDrives()
    } else {
      setPhase({ name: 'password' })
    }
  }

  function cancelSetup() {
    setStatus(undefined)
    setPassword('')
    setNotice('')
    setExternal(null)
    setPhase({ name: 'idle' })
  }

  async function lookForDrives() {
    setPhase({ name: 'loading' })
    const outcome = await runJob({ job: 'usb-list' })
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
    const folder = phase.drives.find(({ id }) => id === drive)?.folder
    setExternal(
      folder
        ? { kind: 'usb', place: folder }
        : status?.online
          ? { kind: 'remote', place: status.online }
          : null,
    )
    setNotice('')
    setPhase({ name: 'password' })
  }

  /** Follows a job that runs on after its request, until the server has recorded its result. */
  async function follow(id: number, signal: AbortSignal): Promise<BackupJobResult> {
    for (;;) {
      const reply = await readRecent(signal)
      if (reply.ok) {
        const { data } = reply
        if (data.active?.id !== id) {
          return data.jobs.find((entry) => entry.id === id)?.result ?? 'unavailable'
        }
        const step = data.active.progress && setupSteps[data.active.progress]
        setProgress(step || 'Setting up backups…')
      } else {
        if (signal.aborted) return 'unavailable'
        // The app restarts once at the end of setup, so a failed read is retried.
        setProgress('Waiting for the server. Keep this page open…')
      }
      await wait(1500, signal)
      if (signal.aborted) return 'unavailable'
    }
  }

  async function runSetupJob(request: BackupJobRequest, signal: AbortSignal): Promise<SetupResult> {
    const outcome = await runJob(request, signal)
    return outcome.id === undefined ? outcome.result : follow(outcome.id, signal)
  }

  /** The server checks the paper password against the saved key and records the sheet as shown. */
  async function sheetStep(secret: string, signal: AbortSignal): Promise<SetupResult> {
    const deadline = Date.now() + sheetDeadlineMs
    for (;;) {
      const { result } = await runJob(
        { job: 'setup', drive: 'resume', password: secret, typed: secret, sheet: true },
        signal,
      )
      if (!sheetRetry.includes(result) || signal.aborted || Date.now() > deadline) return result
      setProgress(
        result === 'teaching-materials-busy'
          ? teachingMaterialsBusyMessage
          : 'Preparing the recovery sheet. Keep this page open…',
      )
      await wait(5000, signal)
    }
  }

  async function setUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (materialsBusy !== false || !status || !stopped.current) return
    const signal = stopped.current.signal
    const data = new FormData(event.currentTarget)
    const typed = String(data.get('typed') ?? '')
    const suggested =
      recovery === 'move'
        ? String(data.get('newPassword') ?? '')
        : status.state === 'new' && !recovery
          ? status.password!
          : typed
    if (typed !== suggested) {
      setNotice(
        'That does not match the password shown before. Check your paper and type it again.',
      )
      return
    }
    setNotice('')
    setPhase({ name: 'running' })
    const releaseScreen = holdScreenOn()
    let result: SetupResult
    try {
      if (status.state === 'sheet') {
        setProgress('Checking the password…')
        result = await sheetStep(suggested, signal)
      } else {
        setProgress('Starting backup setup…')
        result = await runSetupJob(
          {
            job: 'setup',
            drive: status.chosen !== undefined ? 'resume' : drive,
            password: suggested,
            typed,
            ...(recovery ? { recovery } : {}),
            ...(recovery === 'move'
              ? { signInPassword: String(data.get('signInPassword') ?? '') }
              : {}),
          },
          signal,
        )
        if (result === 'set-up') {
          setProgress('Preparing the recovery sheet. Keep this page open…')
          result = await sheetStep(suggested, signal)
          if (result !== 'set-up' && result !== 'wrong-password') result = 'incomplete'
        }
      }
    } finally {
      releaseScreen()
    }
    if (signal.aborted) return
    setProgress('')
    if (result === 'teaching-materials-busy') {
      setMaterialsBusy(true)
      setPhase({ name: 'password' })
      return
    }
    if (result === 'set-up') {
      setPassword(suggested)
      setPhase({ name: 'sheet' })
      return
    }
    setNotice(result === 'incomplete' && status.state !== 'sheet' ? sheetLater : message(result))
    if (recoveryOptions.includes(result)) {
      setCanReuse(result === 'usb-earlier-key')
      setRecovery(undefined)
      setPhase({ name: 'recovery' })
    } else if (
      (result === 'wrong-password' && recovery === 'reuse') ||
      result === 'sign-in-required'
    ) {
      setPhase({ name: 'password' })
    } else {
      setPhase({ name: 'idle' })
    }
  }

  // The sheet is painted on screen: from now on the server does not offer it again. The report waits
  // for two animation frames: the first runs before the sheet is painted, the second after it. A page
  // closed before then leaves the sheet waiting for the paper password. If this report is lost, the
  // sheet stays waiting too, which is harmless.
  const sheetOpen = phase.name === 'sheet'
  useEffect(() => {
    if (!sheetOpen) return
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        void runJob({ job: 'sheet-shown' })
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [sheetOpen])

  // Leaving now loses the result, or the only copy of the sheet on screen. A page unload, the
  // browser's Back button and a link inside the app all ask first.
  const unsaved = phase.name === 'running' || phase.name === 'sheet'
  useEffect(() => {
    if (!unsaved) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }
    function stop() {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('popstate', onBack)
      document.removeEventListener('click', onClick, true)
    }
    // Back moves off an extra history entry for this same page, so the page stays until answered.
    function onBack() {
      if (window.confirm(leaveQuestion)) {
        stop()
        window.history.back()
      } else {
        window.history.pushState({ backupSetupGuard: true }, '')
      }
    }
    // Next's links navigate in their own click handler, which this capturing one runs before.
    function onClick(event: MouseEvent) {
      const link = (event.target as Element | null)?.closest?.('a[href]')
      if (!(link instanceof HTMLAnchorElement) || event.defaultPrevented) return
      if (link.target && link.target !== '_self') return
      if (new URL(link.href, window.location.href).origin !== window.location.origin) return
      if (!window.confirm(leaveQuestion)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.history.pushState({ backupSetupGuard: true }, '')
    window.addEventListener('beforeunload', warn)
    window.addEventListener('popstate', onBack)
    document.addEventListener('click', onClick, true)
    // The extra entry stays when setup ends: popping it here would race the page's refresh.
    return stop
  }, [unsaved])

  // A print dialog that was cancelled looks the same as one that printed, so closing always asks.
  function closeSheet() {
    if (
      !window.confirm(
        'Close the recovery sheet? It cannot be shown again. Make sure it is printed or copied onto paper.',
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
    const outcome = await runJob({ job: 'set-time', time })
    setTimeNotice(message(outcome.result))
    setSavingTime(false)
  }

  const disk = status?.disk
  const online = external?.kind === 'remote'
  const commands = recoveryCommands(
    external?.kind === 'usb' ? external.place : disk || '/var/lib/lesson3-backups',
  )
  const waitingForMaterials = offeringSetup && materialsBusy === true
  const cancel = (
    <button type="button" className={button} onClick={cancelSetup}>
      Cancel
    </button>
  )

  return (
    <div className={styles.setup}>
      {phase.name === 'idle' && (
        <div className={styles.actions}>
          <button
            type="button"
            className={primary}
            disabled={materialsBusy !== false || startDisabled}
            onClick={() => void start()}
          >
            {startLabel}
          </button>
          {actions}
        </div>
      )}
      {phase.name === 'done' && actions && <div className={styles.actions}>{actions}</div>}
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
              {status?.online
                ? `No USB drive: disk and online (${status.online})`
                : 'No USB drive yet: disk only'}
            </label>
            {status?.online && (
              <p className={styles.hint}>
                A USB drive takes the place of the online backups at {status.online}.
              </p>
            )}
          </fieldset>
          <div className={`${styles.actions} ${styles.driveActions}`}>
            <button type="submit" className={primary}>
              Continue
            </button>
            <button type="button" className={button} onClick={() => void lookForDrives()}>
              Look again
            </button>
            {cancel}
          </div>
        </form>
      )}

      {phase.name === 'recovery' && (
        <div>
          <p role="status">{notice}</p>
          <p>
            Starting again moves the old backups into a dated folder on the same drive. They still
            need the old recovery sheet or ARES.
          </p>
          <div className={styles.actions}>
            {canReuse && (
              <button
                type="button"
                className={primary}
                onClick={() => {
                  setRecovery('reuse')
                  setNotice('')
                  setPhase({ name: 'password' })
                }}
              >
                Carry on with this school’s earlier key (recommended)
              </button>
            )}
            <button
              type="button"
              className={button}
              onClick={() => {
                setRecovery('move')
                setNotice('')
                setPhase({ name: 'password' })
              }}
            >
              Start again with a new key
            </button>
            <button type="button" className={button} onClick={() => void start()}>
              Back to backup setup
            </button>
            {cancel}
          </div>
        </div>
      )}

      {phase.name === 'password' && status && (
        <form onSubmit={(event) => void setUp(event)} autoComplete="off">
          {recovery === 'reuse' ? (
            <p>Use the backup password from the school’s earlier recovery sheet.</p>
          ) : recovery === 'move' ? (
            <>
              <label htmlFor={newPasswordId}>
                Choose a new backup password (at least 12 characters)
              </label>
              <input
                id={newPasswordId}
                name="newPassword"
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                minLength={12}
                maxLength={1024}
                className={styles.field}
              />
              <p>Write the new password on paper. Then type it back below.</p>
            </>
          ) : status.state === 'sheet' ? (
            <p>
              Backups were set up while this page was closed. Type the backup password from your
              paper to see the recovery sheet.
            </p>
          ) : status.state === 'resume' ? (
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
                {cancel}
              </div>
            </>
          ) : null}
          {(recovery || status.state !== 'new' || written) && (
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
              {recovery === 'move' && (
                <>
                  <label htmlFor={signInPasswordId}>
                    Type your sign-in password to confirm the move
                  </label>
                  <input
                    id={signInPasswordId}
                    name="signInPassword"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={1024}
                    className={styles.field}
                  />
                </>
              )}
              <div className={styles.actions}>
                <button type="submit" className={primary} disabled={materialsBusy !== false}>
                  {recovery === 'move'
                    ? 'Move old backups aside'
                    : recovery === 'reuse' || status.state === 'resume'
                      ? 'Carry on'
                      : status.state === 'sheet'
                        ? 'Show recovery sheet'
                        : 'Set up backups'}
                </button>
                {recovery && (
                  <button type="button" className={button} onClick={() => void start()}>
                    Back to backup setup
                  </button>
                )}
                {!recovery && status.state === 'new' && (
                  <button type="button" className={button} onClick={() => void start()}>
                    Start again with a new password
                  </button>
                )}
                {cancel}
              </div>
            </>
          )}
        </form>
      )}

      {phase.name === 'running' && status?.state !== 'sheet' && (
        <p>Setup makes the first backup and checks it. This can take several minutes.</p>
      )}

      {phase.name === 'sheet' && (
        <Modal
          title="Recovery sheet"
          className={`modal--print ${styles.dialog}`}
          onClose={closeSheet}
          closeOnBackdrop={false}
        >
          <p className="screen-only">
            Print this sheet now, or copy it onto paper. Keep it away from the server. The backup
            password is not saved anywhere and cannot be shown again.
          </p>
          <section className={styles.sheet} aria-label="Recovery sheet">
            <h3>{PRODUCT_NAME} recovery sheet</h3>
            <dl>
              <dt>School</dt>
              <dd>{school || 'School not named'}</dd>
              <dt>Installation ID</dt>
              <dd>{installation || 'Unknown'}</dd>
              <dt>Disk backups</dt>
              <dd>{disk || 'None set up'}</dd>
              <dt>{online ? 'Online backups' : 'USB backups'}</dt>
              <dd>{external?.place || 'No USB drive yet'}</dd>
              <dt>Locked school key</dt>
              <dd>school-recovery-key.age, beside the backups</dd>
              <dt>Backup password</dt>
              <dd className={styles.password}>{password}</dd>
            </dl>
            <h4>To recover</h4>
            <ol>
              <li>
                Plug in the backup drive. Open a terminal in the {PRODUCT_NAME} installation folder.
              </li>
              <li>
                Link the backup folder to a short name, then restore the newest file in its daily
                folder (type its real name):
                <code className={styles.command}>{commands.link}</code>
                <code className={styles.command}>{commands.restore}</code>
              </li>
              <li>
                Type the backup password when asked, then follow the restore checks and
                confirmation.
              </li>
            </ol>
            <p>ARES&apos;s recovery key still opens the backups.</p>
          </section>
          <div className={`${styles.actions} screen-only`}>
            <button type="button" className={primary} onClick={() => window.print()}>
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
          <p className="inline-success">Backups are set up.</p>
          <ul>
            <li>Disk: {status.disk || 'None set up'}</li>
            <li>
              {online ? 'Online' : 'USB drive'}: {external?.place || 'No USB drive yet'}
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
              <p className={backupResultClass(timeNotice)} role="status">
                {timeNotice}
              </p>
            </form>
          )}
        </>
      )}

      <p
        className={progress || waitingForMaterials ? undefined : backupResultClass(notice)}
        role="status"
      >
        {progress ||
          (waitingForMaterials
            ? teachingMaterialsBusyMessage
            : phase.name === 'recovery'
              ? ''
              : notice)}
      </p>
    </div>
  )
}
