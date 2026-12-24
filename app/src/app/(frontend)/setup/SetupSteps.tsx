'use client'

import { PRODUCT_NAME } from '@/lib/productName'
import { useEffect, useState, type ReactNode } from 'react'

import PageHeader from '@/components/PageHeader'
import { manageStepHref } from '@/lib/gettingStarted'
import { GuideHelpLink } from '@/components/Guide/GuideHelpLink'
import { TechnicianGuideLink } from '@/components/Guide/TechnicianGuideLink'
import { BackupSetup } from '@/components/Manage/BackupSetup'
import { ImportCleanupWarnings } from '@/components/Manage/ImportCleanupWarnings'
import { OffsiteBackup } from '@/components/Manage/OffsiteBackup'
import { PhoneVersionCheck } from '@/components/Manage/PhoneVersionCheck'
import { TeacherCsvImport } from '@/components/Manage/TeacherImportPanel'
import PasswordInput from '@/components/PasswordInput'
import { MAX_ARES_DIRECT_BYTES, MAX_ARES_ZIP_BYTES } from '@/ingest/aresUpload/limits'
import {
  TEACHING_MATERIALS_URL,
  type OnlineCheck,
  type OnlineDownload,
} from '@/ingest/schoolSetup/onlineRelease'
import { listPhrase, placementLine } from '@/ingest/aresUpload/reviewGroups'
import { INSTALLED, MATERIAL_TYPES } from '@/ingest/schoolSetup/plan'
import type { TeachingMaterialsReview } from '@/ingest/schoolSetup/review'
import type { SetupStatus } from '@/ingest/schoolSetup/status'
import { formatCalendarDay, formatDay } from '@/lib/formatDate'
import { holdScreenOn } from '@/lib/screenWakeLock'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'
import {
  findAresZip,
  postAresUpload,
  stageAresZip,
  zipAction,
} from '@/lib/client/resumableZip/sendZip'
import styles from './setup.module.css'

type Review = TeachingMaterialsReview & { token: string }
const stepLabels = ['School', 'Teaching materials', 'Teachers', 'Backups', 'Done']
const primary = 'btn btn--primary'
const plain = 'btn btn--quiet'

async function post<T>(action: string, fields?: object): Promise<T> {
  const response = await fetch('/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
  })
  if (!response.ok)
    throw new Error(await responseErrorMessage(response, "Couldn't save this step. Try again."))
  return response.json() as Promise<T>
}

function dateLabel(date: string | null, guessed?: boolean) {
  if (!date) return 'Date unknown'
  return guessed ? `${date} (newest file date, a guess)` : date
}

function downloadSize(bytes: number) {
  return bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${Math.ceil(bytes / 1_000_000)} MB`
}

export function SetupSteps({
  status: initialStatus,
  school,
  code,
  installation,
  version,
  creator,
  setupAt,
  backups,
  backupSummary,
  backupSetup,
  onlineSchool = true,
  appVersion,
}: {
  status: SetupStatus
  school: string | null
  code: string | null
  installation: string | null
  version: string
  creator: string | null
  setupAt: string | null
  backups: ReactNode
  backupSummary: string
  /** The server runs browser backup jobs, so the USB backup can be set up here. */
  backupSetup?: boolean
  /** An Online school (issue 897) may check online for teaching materials; an Offline one is not offered it. */
  onlineSchool?: boolean
  /** This server's release version (`1.20`), for an Offline school's phone check (issue 900). */
  appVersion?: string
}) {
  const [status, setStatus] = useState(initialStatus)
  const [step, setStep] = useState(
    initialStatus.finished
      ? 5
      : initialStatus.skipped || !['empty', 'importFailed'].includes(initialStatus.state)
        ? 3
        : 2,
  )
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<Review>()
  const [chosen, setChosen] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const [phone, setPhone] = useState<string>()
  const [percent, setPercent] = useState<number>()
  const [sending, setSending] = useState(false)
  const [online, setOnline] = useState<OnlineCheck>()
  const [checkingOnline, setCheckingOnline] = useState(false)
  const [downloadPercent, setDownloadPercent] = useState<number>()
  const [downloadNote, setDownloadNote] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (step !== 2 || review) return
    let active = true
    void post<Review>('preview', { phone })
      .then((result) => {
        if (!active) return
        setReview(result)
        setChosen(result.sources.filter(({ error }) => !error).map(({ id }) => id))
      })
      .catch((error: unknown) => {
        if (active) setError(caughtErrorMessage(error, "Couldn't check the ZIPs."))
      })
    return () => {
      active = false
    }
  }, [phone, review, step])

  useEffect(() => {
    if (status.state !== 'importing' && status.state !== 'preparing') return
    let active = true
    const timer = window.setInterval(() => {
      void fetch('/api/setup', { cache: 'no-store' })
        .then(async (response) => {
          if (active && response.ok) setStatus((await response.json()) as SetupStatus)
        })
        .catch(() => {})
    }, 3000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [status.state])

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (error) {
      setError(caughtErrorMessage(error, 'Try this step again.'))
    } finally {
      setBusy(false)
    }
  }

  function chooseZip(file?: File) {
    if (!file) return
    if (!/\.zip$/i.test(file.name)) {
      setError('Choose a ZIP file.')
      return
    }
    void run(async () => {
      setSending(true)
      if (phone) {
        setPhone(undefined)
        setChosen((ids) => ids.filter((id) => id !== phone))
        setReview(
          (current) =>
            current && { ...current, sources: current.sources.filter(({ id }) => id !== phone) },
        )
      }
      setPercent(0)
      const release = holdScreenOn()
      let staged: string | undefined
      try {
        if (file.size > MAX_ARES_DIRECT_BYTES) {
          const transfer = await stageAresZip(file, setPercent, await findAresZip(file))
          if (transfer.paused) {
            setError('The upload paused. Choose the same ZIP to continue.')
            return
          }
          staged = transfer.id
        } else {
          const form = zipAction('check')
          form.append('files', file)
          const response = await postAresUpload(form)
          if (!response.ok)
            throw new Error(await responseErrorMessage(response, "Couldn't check this ZIP."))
          staged = ((await response.json()) as { uploadId: string }).uploadId
        }
        const uploadId = staged
        const result = await post<Review>('preview', { phone: uploadId })
        setPhone(uploadId)
        setReview(result)
        setChosen(result.sources.filter(({ error }) => !error).map(({ id }) => id))
      } catch (error) {
        if (staged) void postAresUpload(zipAction('cancel-zip', staged)).catch(() => {})
        throw error
      } finally {
        release()
        setSending(false)
        setPercent(undefined)
      }
    })
  }

  function move(next: number) {
    setError('')
    setStep(next)
  }

  function checkOnline() {
    void run(async () => {
      setCheckingOnline(true)
      try {
        setOnline(await post<OnlineCheck>('online-check'))
      } finally {
        setCheckingOnline(false)
      }
    })
  }

  function download(sha256: string) {
    void run(async () => {
      setDownloadPercent(0)
      const releaseScreen = holdScreenOn()
      setDownloadNote('')
      try {
        const started = await post<OnlineDownload | OnlineCheck>('online-download', { sha256 })
        // The internet went away after the check (issue 897): show it as Check online would.
        if (started.state === 'offline' || started.state === 'unavailable') {
          setOnline(started)
          return
        }
        let transfer: OnlineDownload | OnlineCheck = started
        while (transfer.state === 'downloading') {
          setDownloadPercent(transfer.percent)
          await new Promise((resolve) => window.setTimeout(resolve, 2000))
          transfer = await post<OnlineDownload>('online-download-status', { sha256 })
        }
        // A dropped connection pauses the download; that is normal, not an error (issue 897).
        if (transfer.state === 'paused') {
          setDownloadNote(transfer.message)
          return
        }
        const result = await post<Review>('preview', { phone })
        const previous = new Set(review?.sources.map(({ id }) => id))
        setReview(result)
        setChosen((ids) =>
          result.sources
            .filter(({ id, error }) => !error && (ids.includes(id) || !previous.has(id)))
            .map(({ id }) => id),
        )
      } finally {
        releaseScreen()
        setDownloadPercent(undefined)
      }
    })
  }

  const names = new Map(review?.sources.map(({ id, label }) => [id, label]))
  return (
    <article className={styles.setup}>
      <PageHeader title="Set up this school" />
      <p>
        Steps for the technician, such as backups and updates, are in the <TechnicianGuideLink />.
      </p>
      <p>
        <GuideHelpLink section="manage.setup" topic="Set up this school" />
      </p>
      <ol className={styles.progress} aria-label="Setup progress">
        {stepLabels.map((label, index) => (
          <li
            key={label}
            data-reached={index + 1 <= step || undefined}
            aria-current={index + 1 === step ? 'step' : undefined}
          >
            {label}
          </li>
        ))}
      </ol>
      {error && <p role="alert">{error}</p>}
      <ImportCleanupWarnings
        warnings={'cleanupWarnings' in status ? status.cleanupWarnings : undefined}
      />
      {step === 2 && !confirm && (
        <>
          <h2>Teaching materials</h2>
          <p>
            Choose where to get the teaching materials for this school. You can use more than one
            source.
          </p>
          {!review && !error && <p role="status">Looking for ZIPs and teaching materials…</p>}
          {review?.sources.map((source) => (
            <section key={source.id} className={styles.card}>
              <label className={styles.source}>
                <input
                  type="checkbox"
                  checked={chosen.includes(source.id)}
                  disabled={busy || Boolean(source.error)}
                  onChange={(event) =>
                    setChosen(
                      event.target.checked
                        ? [...chosen, source.id]
                        : chosen.filter((id) => id !== source.id),
                    )
                  }
                />
                {source.label}
              </label>
              {source.error ? (
                <p>{source.error}</p>
              ) : (
                <>
                  <p>
                    {source.id === INSTALLED
                      ? 'Dates are recorded for each item when available.'
                      : dateLabel(source.date, source.guessed)}
                  </p>
                  <ul>
                    {Object.entries(MATERIAL_TYPES).map(([kind, label]) => (
                      <li key={kind}>
                        {source.counts[kind as keyof typeof MATERIAL_TYPES]} {label.toLowerCase()}
                      </li>
                    ))}
                  </ul>
                  {source.subjects.length > 0 && <p>{source.subjects.join(', ')}</p>}
                </>
              )}
            </section>
          ))}
          {review?.systemJunkSkipped ? (
            <p>
              Skipped {review.systemJunkSkipped} hidden Mac system files. This is normal when a
              folder is zipped on a Mac.
            </p>
          ) : null}
          <div className={styles.card}>
            <h3>Add more</h3>
            {onlineSchool && (
              <button className={plain} type="button" disabled={busy} onClick={checkOnline}>
                Check online
              </button>
            )}
            {/* An Offline school still gets the ZIP on a phone with mobile data (issue 897, David). */}
            {!onlineSchool && (
              <>
                <p>
                  Open the link on a phone with mobile data. Save the ZIP, then choose it below.
                </p>
                <p>
                  <a href={TEACHING_MATERIALS_URL} target="_blank" rel="noreferrer">
                    See the ZIP size and download on Kenya Lessons
                  </a>{' '}
                  <span>(uses your data)</span>
                </p>
              </>
            )}
            {checkingOnline && <p role="status">Checking online…</p>}
            {online?.state === 'available' && (
              <>
                <p role="status">
                  {formatCalendarDay(online.release.date)} · {downloadSize(online.release.size)}
                </p>
                {online.release.size <= MAX_ARES_ZIP_BYTES ? (
                  <>
                    <p>
                      About {Math.max(1, Math.ceil(online.release.size / 37_500_000))} min at 5
                      Mbps. A slower connection will take longer.
                    </p>
                    <button
                      className={primary}
                      type="button"
                      disabled={busy}
                      onClick={() => download(online.release.sha256)}
                    >
                      Download and add as a source
                    </button>
                    {downloadPercent !== undefined && (
                      <p role="status">Downloading to this server… {downloadPercent}%</p>
                    )}
                    {downloadNote && <p role="status">{downloadNote}</p>}
                  </>
                ) : (
                  <p>This ZIP is larger than 4 GB. Ask for smaller ZIP files.</p>
                )}
              </>
            )}
            {online && online.state !== 'available' && (
              <>
                <p role="status">{online.message}</p>
                <p>
                  Open the link on a phone with mobile data. Save the ZIP, then choose it below.
                </p>
                {online.release ? (
                  <p>
                    <a href={online.release.url} target="_blank" rel="noreferrer">
                      Download from Kenya Lessons
                    </a>{' '}
                    <span>
                      ({downloadSize(online.release.size)} when last checked, uses your data)
                    </span>
                  </p>
                ) : (
                  <p>
                    <a href={TEACHING_MATERIALS_URL} target="_blank" rel="noreferrer">
                      See the ZIP size and download on Kenya Lessons
                    </a>{' '}
                    <span>(uses your data)</span>
                  </p>
                )}
              </>
            )}
            <label>
              Choose a ZIP on this phone or computer
              <input
                type="file"
                accept=".zip,application/zip"
                disabled={busy}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  chooseZip(file)
                }}
              />
            </label>
            {sending && (
              <div role="status">
                {percent === 100 ? 'Checking ZIP…' : `Sending ZIP… ${percent ?? 0}%`}
                <p>Keep this page open and the screen on until it finishes.</p>
              </div>
            )}
          </div>
          <div className={styles.actions}>
            <button
              className={primary}
              type="button"
              disabled={busy || !chosen.length}
              onClick={() =>
                void run(async () => {
                  setReview(await post<Review>('preview', { selected: chosen, phone }))
                  setConfirm(true)
                })
              }
            >
              See what this school will get
            </button>
            <button
              className={plain}
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await post('skip-materials')
                  setStatus({ ...status, skipped: true })
                  move(3)
                })
              }
            >
              Skip teaching materials
            </button>
            <button
              className={plain}
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await post('skip')
                  // A full page load, so the layout reads the welcome checklist again now setup has ended.
                  window.location.assign(manageStepHref())
                })
              }
            >
              Skip setup
            </button>
          </div>
        </>
      )}
      {step === 2 && confirm && review && (
        <>
          <h2>What this school will get</h2>
          <p>
            The newest copy of each item wins. If dates match, the copy already on this server
            stays.
          </p>
          {Object.entries(MATERIAL_TYPES).map(([kind, label]) => {
            const groups = review.groups.filter((group) => group.kind === kind)
            return (
              <section key={kind} className={styles.card}>
                <h3>{label}</h3>
                {groups.length ? (
                  <ul>
                    {groups.map(({ source, date, guessed, count }) => (
                      <li key={JSON.stringify([source, date, guessed])}>
                        {count} from {names.get(source)} · {dateLabel(date, guessed)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>None found.</p>
                )}
              </section>
            )
          })}
          {placementLine(review.placed) && <p>{placementLine(review.placed)}</p>}
          {review.replaced.length > 0 && (
            <div className={styles.card}>
              <h3>Older copies that move to Recently deleted</h3>
              <ul>
                {review.replaced.map(({ sentence, titles }, index) => (
                  <li key={index}>
                    {sentence} Replaces {listPhrase(titles.map((title) => `“${title}”`))}.
                  </li>
                ))}
              </ul>
            </div>
          )}
          {review.missing.length > 0 && (
            <div className={styles.card}>
              <h3>Lesson plans without presentations</h3>
              <ul>
                {review.missing.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            </div>
          )}
          {review.sources
            .filter(({ id, issues }) => chosen.includes(id) && issues.length)
            .map(({ id, label, issues }) => (
              <details key={id} className={styles.card}>
                <summary>
                  {issues.length} files to check in {label}
                </summary>
                <ul>
                  {issues.map((issue, index) => (
                    <li key={index}>{issue}</li>
                  ))}
                </ul>
              </details>
            ))}
          {review.sources
            .filter(({ id, notKept }) => chosen.includes(id) && notKept.length)
            .map(({ id, label, notKept }) => (
              <details key={id} className={styles.card}>
                <summary>Files in {label} that are not added</summary>
                <ul>
                  {notKept.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </details>
            ))}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const password = new FormData(event.currentTarget).get('password') ?? undefined
              void run(async () => {
                await post('use', { selected: chosen, phone, token: review.token, password })
                setStatus({ ...status, state: 'importing', skipped: false })
                move(3)
              })
            }}
          >
            {review.requiresPassword && (
              <div className={styles.card}>
                <label htmlFor="setup-current-password" className={styles.fieldLabel}>
                  Enter your current password to replace files.
                </label>
                <PasswordInput
                  id="setup-current-password"
                  name="password"
                  required
                  disabled={busy}
                />
              </div>
            )}
            <div className={styles.actions}>
              <button className={primary} type="submit" disabled={busy}>
                Use these
              </button>
              <button
                className={plain}
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirm(false)
                  setError('')
                }}
              >
                Back to sources
              </button>
            </div>
          </form>
        </>
      )}
      {step === 3 && (
        <>
          <h2>Teachers</h2>
          <p>
            Add the school&apos;s teachers now, or later from Manage → Add people. It is the same
            box.
          </p>
          <div className={styles.card}>
            <TeacherCsvImport setup apiBase="/api" schoolName={school} />
          </div>
          <div className={styles.actions}>
            <button className={primary} type="button" onClick={() => move(4)}>
              Continue to backups
            </button>
            <button className={plain} type="button" onClick={() => move(4)}>
              Skip teachers
            </button>
          </div>
        </>
      )}
      {step === 4 && (
        <>
          <h2>Backups</h2>
          <p>Check where this server keeps its backups.</p>
          <div className={styles.card}>{backups}</div>
          {backupSetup && (
            <div className={styles.card}>
              <BackupSetup
                school={school}
                installation={installation}
                startLabel="Set up a USB backup"
              />
              {onlineSchool && <OffsiteBackup />}
            </div>
          )}
          <div className={styles.actions}>
            <button
              className={primary}
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await post('finish')
                  const response = await fetch('/api/setup', { cache: 'no-store' })
                  if (response.ok) setStatus((await response.json()) as SetupStatus)
                  move(5)
                })
              }
            >
              Finish setup
            </button>
            <button className={plain} type="button" onClick={() => move(3)}>
              Back to teachers
            </button>
          </div>
        </>
      )}
      {step === 5 && (
        <>
          <h2>School setup is done</h2>
          {!status.skipped && (
            <section className={styles.card} aria-live="polite">
              <h3>
                {status.state === 'ready'
                  ? 'Teaching materials ready'
                  : 'Preparing teaching materials'}
              </h3>
              {status.state === 'importing' && (
                <p>Importing the chosen files. You can use {PRODUCT_NAME} while this runs.</p>
              )}
              {status.state === 'preparing' && (
                <>
                  <progress
                    aria-label="Teaching materials prepared"
                    value={status.done}
                    max={status.total}
                  />
                  <p>{status.progress}</p>
                </>
              )}
              {status.state === 'importFailed' && (
                <>
                  <p>The import did not finish. Check the ZIPs and try again.</p>
                  <button
                    className={plain}
                    type="button"
                    onClick={() => {
                      setConfirm(false)
                      setReview(undefined)
                      setPhone(undefined)
                      move(2)
                    }}
                  >
                    Check sources again
                  </button>
                </>
              )}
              {status.state === 'renderFailed' && (
                <p>Some files could not be prepared. Try downloading them from Lessons.</p>
              )}
            </section>
          )}
          <dl className={styles.card}>
            <dt>School</dt>
            <dd>{school ?? 'Not recorded'}</dd>
            <dt>ARES school code</dt>
            <dd>{code ?? 'Not recorded'}</dd>
            <dt>Installation ID</dt>
            <dd>{installation ?? 'Not recorded'}</dd>
            <dt>Teaching materials</dt>
            <dd>
              {status.planCount} lesson plans and {status.deckCount} presentations
            </dd>
            <dt>Teachers added</dt>
            <dd>{status.teachers}</dd>
            <dt>Backups</dt>
            <dd>{backupSummary}</dd>
            <dt>App version</dt>
            <dd>{version}</dd>
            <dt>Set up by</dt>
            <dd>
              {creator ?? 'Not recorded'}
              {setupAt ? ` · ${formatDay(setupAt)}` : ''}
            </dd>
          </dl>
          <div className={styles.actions}>
            {/* A full page load, as above. */}
            <a className={primary} href={manageStepHref()}>
              Go to Manage
            </a>
          </div>
        </>
      )}
      {/* Every step, so the technician can check whenever they have a signal (issue 900). */}
      {!onlineSchool && (
        <section className={styles.card}>
          <h2>Newer versions</h2>
          <PhoneVersionCheck
            materialsDate={'materialsDate' in status ? status.materialsDate : null}
            appVersion={appVersion}
          />
        </section>
      )}
    </article>
  )
}
