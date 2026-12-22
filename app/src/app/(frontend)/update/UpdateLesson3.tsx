'use client'

import { PRODUCT_NAME } from '@/lib/productName'
import { type FormEvent, useEffect, useEffectEvent, useState } from 'react'
import { appVersionLabel } from '@/lib/appVersion'
import { formatDay } from '@/lib/formatDate'
import { responseErrorMessage } from '@/lib/wireError'
import {
  MAX_PHONE_UPDATE_BYTES,
  updatePhoneFile,
  type OnlineUpdate,
  type PreviousUpdate,
  type UpdateActivity,
  type UpdateCandidate,
  type UpdateSource,
  type UpdateStatus,
} from '@/lib/updateProtocol'
import { findAresZip, stageAresZip } from '@/lib/client/resumableZip/sendZip'
import styles from './update.module.css'

const api = '/api/update-control'

/**
 * Where the page goes once the server answers again after a restart (issue 885). Not `/update`: Go
 * back can restore a build from before that address, which serves this page only at
 * `/update-lesson3`. Every build answers there; newer ones redirect it to `/update`.
 */
const RECONNECT_ADDRESS = '/update-lesson3'
const sources: Record<UpdateSource, string> = {
  usb: 'USB key',
  image: 'Server image',
  phone: 'This phone',
  internet: 'Internet',
}

const resultText: Record<string, (job: UpdateActivity) => string> = {
  updated: ({ to }) => `Updated to ${to}.`,
  'went-back': ({ from, to }) =>
    `Version ${to} did not start. ${PRODUCT_NAME} went back to ${from}. Nothing was lost.`,
  reverted: ({ to }) => `${PRODUCT_NAME} went back to ${to}.`,
  failed: () => 'The update or go back did not finish. Ask your technician to check it.',
  unsigned: () => 'This update is damaged or could not be checked as signed by ARES.',
  missing: () => 'The file is no longer available. Put it back and look for updates again.',
  space: () => 'There is not enough free space for this update.',
  network: () => 'The internet connection dropped before the download finished. Try again later.',
  unavailable: () => 'The server could not finish this step. Ask your technician to check it.',
  verified: () => 'Signed by ARES.',
  downloaded: () => 'The update is ready. You can now update without downloading it again.',
}

/** The results that say the step worked. `went-back` did not: the new version failed to start. */
const DONE = ['updated', 'reverted', 'verified', 'downloaded']

const updateSteps = [
  'Check the update.',
  'Get the new program ready.',
  'Back up the school’s work.',
  `Stop ${PRODUCT_NAME} and keep a copy to go back to.`,
  'Start the new version and check it opens.',
]

const phaseStep: Record<string, number> = {
  checking: 0,
  loading: 1,
  staging: 1,
  downloading: 1,
  backup: 2,
  copying: 3,
  activating: 4,
  'checking-health': 4,
  opening: 4,
}

async function post<T>(job: string, fields?: Record<string, string>): Promise<T> {
  const response = await fetch(`${api}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job, ...fields }),
  })
  if (!response.ok)
    throw new Error(await responseErrorMessage(response, 'Could not start this step. Try again.'))
  return response.json() as Promise<T>
}

function size(bytes: number) {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  if (bytes >= 1_000_000) return `${Math.ceil(bytes / 1_000_000)} MB`
  return `${Math.ceil(bytes / 1000)} KB`
}

function day(at: string) {
  return formatDay(at)
}

function newer(candidate: string, installed: string) {
  const a = candidate.slice(1).split('.').map(Number)
  const b = installed.slice(1).split('.').map(Number)
  for (const i of [0, 1, 2]) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff) return diff > 0
  }
  return false
}

type Confirming =
  | { job: 'update'; candidate: UpdateCandidate; from: string }
  | { job: 'go-back'; previous: PreviousUpdate; from: string }

/**
 * `online` is false on an Offline school (issue 897): the internet source is not offered, and the
 * phone, USB key and server image sources stay.
 */
export function UpdateLesson3({ online = true }: { online?: boolean }) {
  const [status, setStatus] = useState<UpdateStatus>()
  const [candidates, setCandidates] = useState<UpdateCandidate[]>([])
  const [searched, setSearched] = useState(false)
  const [onlineUpdate, setOnlineUpdate] = useState<OnlineUpdate>()
  const [confirming, setConfirming] = useState<Confirming>()
  const [sending, setSending] = useState(false)
  // True from the press that starts a job until the server answers it, so the page reads fast
  // before `launch` is known.
  const [starting, setStarting] = useState(false)
  const [launch, setLaunch] = useState<{
    id: string
    job: string
    started: number
    candidate?: UpdateCandidate
    goBackVersion?: string
  }>()
  const [olderReleaseResult, setOlderReleaseResult] = useState<{ text: string; done: boolean }>()
  const [notice, setNotice] = useState('')
  const [restarting, setRestarting] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [uploadProgress, setUploadProgress] = useState('')
  const [paused, setPaused] = useState(false)

  const activity = status?.activity
  const phase = activity?.phase ?? 'checking'
  // Keep the initial controls disabled until the browser knows whether a host job is running.
  const busy = !status || sending || !!launch || status.busy
  const inProgress = [launch?.job, status?.busy && activity?.job].some(
    (job) => job === 'update' || job === 'go-back',
  )

  const showStatus = useEffectEvent((next: UpdateStatus) => {
    if (restarting) {
      window.location.replace(RECONNECT_ADDRESS)
      return
    }
    setStatus(next)
    if (!launch || next.busy) return
    const latest =
      next.activity?.id === launch.id
        ? next.activity
        : next.past.find((entry) => entry.id === launch.id)
    if (!latest) {
      // Another administrator can start a job before this phone next checks the status.
      if (Date.now() - launch.started > 4000) {
        setLaunch(undefined)
        setNotice('Look for updates again to see what is ready.')
      }
      return
    }
    setLaunch(undefined)
    if (latest.result === 'verified' && launch.candidate) {
      setConfirming({ job: 'update', candidate: launch.candidate, from: latest.from })
    }
    if (latest.result === 'downloaded') {
      setOnlineUpdate(undefined)
      void findUpdates().catch(() => setNotice('Look for updates to see the download.'))
    }
  })

  const connectionLost = useEffectEvent(async (code?: number) => {
    if (code === 401 || code === 403) {
      window.location.replace(RECONNECT_ADDRESS)
      return false
    }
    if (code === 404 && launch?.goBackVersion) {
      // Earlier releases answer on Sign in without this API. Check the running version on
      // that page and keep the current screen open so the result is visible.
      const login = await fetch('/login', {
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      }).catch(() => undefined)
      if (!login?.ok) {
        setRestarting(true)
        return true
      }
      const document = new DOMParser().parseFromString(await login.text(), 'text/html')
      const actual = document.querySelector('.app-version')?.textContent?.trim()
      const done = actual === appVersionLabel(launch.goBackVersion)
      setOlderReleaseResult({
        done,
        text: done
          ? `${PRODUCT_NAME} went back to ${launch.goBackVersion}.`
          : `${PRODUCT_NAME} is back online. Open Manage to check the installed version.`,
      })
      return false
    }
    if (inProgress) setRestarting(true)
    else if (!status)
      setNotice('The update service is not available. Ask your technician to check it.')
    return true
  })

  // Status is read every 20 s while nothing runs, and every 1.6 s while a job runs or is starting.
  // Fresh status is needed at three moments, and each one gets it: a job starts (the press sets
  // `starting`, and the answer sets `launch`), a job ends (`status.busy` or `launch` clears), and
  // the page is shown again (`visibilitychange`). Changes to `fast` restart this effect, which
  // reads at once; the page-return case reads at once in place.
  // After a failed read the next one comes in 1.6 s, so a lost connection recovers quickly.
  const fast = starting || !!launch || !!status?.busy
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => void poll(), ms)
    }
    async function poll() {
      let answered = false
      try {
        const response = await fetch(`${api}/status`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        })
        if (stopped) return
        if (response.ok) {
          const next = (await response.json()) as UpdateStatus
          if (!stopped) {
            showStatus(next)
            answered = true
          }
        } else if (!(await connectionLost(response.status))) {
          return
        }
      } catch {
        if (!stopped) await connectionLost()
      }
      if (!stopped) schedule(fast || !answered ? 1600 : 20_000)
    }
    function shown() {
      if (document.visibilityState !== 'visible') return
      clearTimeout(timer)
      void poll()
    }
    document.addEventListener('visibilitychange', shown)
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [fast])

  async function findUpdates() {
    const found = await post<{ candidates: UpdateCandidate[] }>('find')
    setCandidates(found.candidates)
    setSearched(true)
  }

  async function run(operation: () => Promise<void>) {
    setSending(true)
    setNotice('')
    try {
      await operation()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'This step did not finish. Try again.')
    } finally {
      setSending(false)
    }
  }

  async function start(job: string, fields?: Record<string, string>, candidate?: UpdateCandidate) {
    setStarting(true)
    try {
      const { id } = await post<{ id: string }>(job, fields)
      setLaunch({
        id,
        job,
        candidate,
        started: Date.now(),
        goBackVersion:
          job === 'go-back' && confirming?.job === 'go-back'
            ? confirming.previous.version
            : undefined,
      })
    } finally {
      setStarting(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!confirming) return
    const data = new FormData(event.currentTarget)
    const password = String(data.get('password') ?? '')
    const typed = String(data.get('typed') ?? '')
    event.currentTarget.reset()
    void run(async () => {
      const { from } = confirming
      if (confirming.job === 'update') {
        const { id, version } = confirming.candidate
        await start('update', { id, from, version, password })
      } else {
        await start('go-back', {
          from,
          confirmation: confirming.previous.confirmation,
          password,
          typed,
        })
      }
      setConfirming(undefined)
    })
  }

  async function sendFiles() {
    for (const file of files) {
      const resume = await findAresZip(file, 'update')
      const result = await stageAresZip(
        file,
        (percent) => {
          setUploadProgress(`Sending ${file.name} · ${percent}%`)
        },
        resume,
        'update',
      )
      if (result.paused) {
        setPaused(true)
        setUploadProgress('The upload paused. Tap Resume upload to carry on.')
        return
      }
    }
    setPaused(false)
    setFiles([])
    setUploadProgress('Update files sent.')
    await findUpdates()
  }

  const visibleResult =
    activity &&
    !busy &&
    (activity.result === 'running'
      ? 'This job stopped before it finished. Ask your technician to check it.'
      : resultText[activity.result]?.(activity))

  if (olderReleaseResult)
    return (
      <p className={olderReleaseResult.done ? 'inline-success' : undefined} role="status">
        {olderReleaseResult.text}
      </p>
    )
  return (
    <>
      <section aria-label="Server status">
        <p>Installed version {status?.installed ?? 'is unavailable'}</p>
        <p>{status?.backupsOK ? 'Recent backup recorded' : 'Check that backups are up to date'}.</p>
        {status?.freeBytes !== undefined && (
          <p>{size(status.freeBytes)} free on the update disk.</p>
        )}
      </section>

      <div role="status" aria-live="polite">
        {notice && <p>{notice}</p>}
        {restarting && <p>{PRODUCT_NAME} is restarting. This page reloads by itself.</p>}
        {visibleResult && (
          <p className={DONE.includes(activity.result) ? 'inline-success' : undefined}>
            {visibleResult}
          </p>
        )}
        {busy && activity?.job === 'update' && activity.result === 'running' && (
          <ol aria-label="Update progress">
            {updateSteps.map((step, index) => (
              <li key={step} aria-current={phaseStep[phase] === index ? 'step' : undefined}>
                {phaseStep[phase] > index && <span aria-label="Done">✓ </span>}
                {step}
              </li>
            ))}
          </ol>
        )}
        {busy && activity?.result === 'running' && activity.job !== 'update' && (
          <p>
            {activity.job === 'go-back'
              ? 'Going back…'
              : activity.job === 'download'
                ? 'Downloading the update…'
                : 'Checking that the update is signed by ARES…'}
          </p>
        )}
      </div>

      {confirming ? (
        <section className={styles.section}>
          <h2>
            {confirming.job === 'update'
              ? `Update to ${confirming.candidate.version}?`
              : `Go back to version ${confirming.previous.version}?`}
          </h2>
          {confirming.job === 'update' ? (
            <>
              <p>Signed by ARES.</p>
              <p>Ask teachers to save their work first.</p>
              <ol>
                {updateSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <p>{PRODUCT_NAME} will be unavailable for a few minutes.</p>
            </>
          ) : (
            <p>
              <strong>
                Work saved since the update on {day(confirming.previous.at)} will be lost.
              </strong>
            </p>
          )}
          <form className={styles.controls} onSubmit={submit}>
            <label>
              Sign-in password
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            {confirming.job === 'go-back' && (
              <label>
                Type GO BACK
                <input name="typed" autoComplete="off" required />
              </label>
            )}
            <button className="btn btn--primary" type="submit" disabled={busy}>
              {confirming.job === 'update' ? 'Start update' : 'Go back'}
            </button>
            <button
              className="btn btn--quiet"
              type="button"
              onClick={() => setConfirming(undefined)}
            >
              Cancel
            </button>
          </form>
        </section>
      ) : (
        <section className={styles.section}>
          <h2>Find an update</h2>
          <div className={styles.controls}>
            <button
              className="btn btn--quiet"
              disabled={busy}
              onClick={() => void run(findUpdates)}
            >
              Look for updates
            </button>
            {online && (
              <button
                className="btn btn--quiet"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const checked = await post<{ online?: OnlineUpdate; message?: string }>(
                      'check-online',
                    )
                    setOnlineUpdate(checked.online)
                    // No internet today is a normal answer, said plainly (issue 897).
                    if (checked.message) setNotice(checked.message)
                  })
                }
              >
                Check the internet
              </button>
            )}
          </div>
          {online && onlineUpdate && (
            <div className={styles.controls}>
              <p>
                Version {onlineUpdate.version} · {day(onlineUpdate.at)}. The update file is{' '}
                {size(onlineUpdate.bundleBytes)}. Allow about {size(onlineUpdate.estimateBytes)} for
                the program on a fresh server. This server only downloads parts it needs.
              </p>
              <button
                className="btn btn--quiet"
                disabled={
                  busy || (!!status?.installed && !newer(onlineUpdate.version, status.installed))
                }
                onClick={() => void run(() => start('download', { version: onlineUpdate.version }))}
              >
                Download version {onlineUpdate.version}
              </button>
            </div>
          )}
          {searched &&
            (Object.keys(sources) as UpdateSource[])
              .filter((source) => online || source !== 'internet')
              .map((source) => {
                const matches = candidates.filter((candidate) => candidate.source === source)
                return (
                  <section className={styles.section} key={source}>
                    <h3>{sources[source]}</h3>
                    {matches.length === 0 && <p>No update found.</p>}
                    {matches.map((candidate) => (
                      <div className={styles.controls} key={candidate.id}>
                        <p>
                          {candidate.version} · {day(candidate.at)} · {size(candidate.bytes)}.{' '}
                          {source === 'internet' ||
                          (activity?.target === candidate.id && activity.result === 'verified')
                            ? 'Signed by ARES.'
                            : `${PRODUCT_NAME} checks the ARES signature when you choose the update.`}
                        </p>
                        <button
                          className="btn btn--primary"
                          disabled={
                            busy ||
                            !status?.installed ||
                            !newer(candidate.version, status.installed)
                          }
                          onClick={() =>
                            void run(() => start('verify', { id: candidate.id }, candidate))
                          }
                        >
                          Update to {candidate.version}…
                        </button>
                      </div>
                    ))}
                  </section>
                )
              })}
          <section className={styles.section}>
            <h3>Send update files from this phone</h3>
            <p>
              Choose the update file and its two matching files ending in .sha256 and .sig. The
              update file can be up to 2 GB.
            </p>
            <div className={styles.controls}>
              <label>
                Update files
                <input
                  type="file"
                  multiple
                  disabled={busy}
                  onChange={(event) => {
                    const chosen = Array.from(event.target.files ?? [])
                    setPaused(false)
                    setUploadProgress('')
                    setFiles(chosen)
                  }}
                />
              </label>
              <button
                className="btn btn--quiet"
                disabled={busy || !files.length}
                onClick={() =>
                  void run(async () => {
                    if (
                      files.some(
                        (file) =>
                          !updatePhoneFile.test(file.name) || file.size > MAX_PHONE_UPDATE_BYTES,
                      )
                    )
                      throw new Error(
                        'Choose the ARES update file and matching files. The update file can be up to 2 GB.',
                      )
                    await sendFiles()
                  })
                }
              >
                {paused ? 'Resume upload' : 'Send files'}
              </button>
              {uploadProgress && <p role="status">{uploadProgress}</p>}
            </div>
          </section>
          {status?.installed && status.previous && (
            <p>
              <button
                className="btn btn--quiet"
                type="button"
                disabled={busy}
                onClick={() => {
                  if (status.installed && status.previous)
                    setConfirming({
                      job: 'go-back',
                      previous: status.previous,
                      from: status.installed,
                    })
                }}
              >
                Go back to version {status.previous.version}
              </button>
            </p>
          )}
        </section>
      )}

      <section className={styles.section}>
        <h2>Past updates</h2>
        {status?.past.length ? (
          <ul>
            {status.past.map((job) => (
              <li key={job.id}>
                {day(job.at)} · {job.actor ?? `Account ${job.actorId}`} ·{' '}
                {job.source === 'go-back' ? 'Go back' : sources[job.source]} · {job.from} to{' '}
                {job.to}.{' '}
                {job.result === 'running'
                  ? busy && job.id === activity?.id
                    ? 'In progress.'
                    : 'Stopped before finishing.'
                  : resultText[job.result]?.(job)}
              </li>
            ))}
          </ul>
        ) : (
          <p>No past updates recorded.</p>
        )}
      </section>
    </>
  )
}
