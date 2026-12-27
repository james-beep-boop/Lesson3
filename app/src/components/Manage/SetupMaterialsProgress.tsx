'use client'

import { useId, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'

import type { SetupProgress } from '@/ingest/schoolSetup/status'

import styles from './setupMaterialsProgress.module.css'
import { useSetupStatusPolling } from './useSetupStatusPolling'

const labels = {
  importing: 'Step 1 of 2 — Importing teaching materials',
  preparing: 'Step 2 of 2 — Preparing files',
  importFailed: 'Teaching materials import stopped',
  renderFailed: 'Some files could not be prepared',
  ready: 'Teaching materials ready',
}

const dismissalKey = 'lesson3.setup-preparation-warning'

function watchDismissal(onChange: () => void) {
  window.addEventListener('storage', onChange)
  return () => window.removeEventListener('storage', onChange)
}

function savedDismissal() {
  try {
    return window.localStorage.getItem(dismissalKey)
  } catch {
    return null
  }
}

export function SetupMaterialsProgress({
  status,
  unavailable,
  manage = false,
  showReady = false,
  onRetryImport,
}: {
  status: SetupProgress | undefined
  unavailable: boolean
  manage?: boolean
  showReady?: boolean
  onRetryImport?: () => void
}) {
  const label = useId()
  const [dismissedHere, setDismissedHere] = useState<string>()
  const dismissed = useSyncExternalStore(watchDismissal, savedDismissal, () => null)
  const failedRun = status?.state === 'renderFailed' ? status.preparationId : undefined
  if (status?.skipped || status?.state === 'empty' || (status?.state === 'ready' && !showReady))
    return null
  if (failedRun && (failedRun === dismissed || failedRun === dismissedHere)) return null

  const Heading = showReady ? 'h3' : 'h2'
  const state = status?.state
  return (
    <section className={styles.panel} aria-labelledby={label}>
      <div aria-live="polite">
        <Heading id={label}>{state ? labels[state] : 'Teaching materials progress'}</Heading>
        {unavailable && <p>Couldn’t check the latest progress.</p>}
        {state === 'importFailed' && (
          <p>The import did not finish. Check the ZIPs and try again.</p>
        )}
        {status?.state === 'preparing' && status.failedCount > 0 && (
          <p>Some files could not be prepared. The server is still preparing other files.</p>
        )}
        {state === 'renderFailed' && <p>Try downloading those files from Lessons.</p>}
      </div>
      {state === 'importing' && <progress aria-labelledby={label} />}
      {status?.state === 'preparing' && (
        <>
          <progress
            aria-labelledby={label}
            aria-valuetext={status.progress}
            value={status.done}
            max={status.total}
          />
          <p>{status.progress}</p>
        </>
      )}
      {state === 'importFailed' && onRetryImport && (
        <button className="btn btn--quiet" type="button" onClick={onRetryImport}>
          Check sources again
        </button>
      )}
      {manage && (
        <Link href="/setup" prefetch={false}>
          Open school setup
        </Link>
      )}
      {failedRun && (
        <button
          className="btn btn--quiet"
          type="button"
          onClick={() => {
            setDismissedHere(failedRun)
            try {
              window.localStorage.setItem(dismissalKey, failedRun)
            } catch {
              // The warning still closes on this page when browser storage is off.
            }
          }}
        >
          Dismiss warning on this browser
        </button>
      )}
    </section>
  )
}

export function ManageSetupMaterialsProgress({ initialStatus }: { initialStatus?: SetupProgress }) {
  const [status, setStatus] = useState(initialStatus)
  const unavailable = useSetupStatusPolling(status, setStatus)
  return <SetupMaterialsProgress status={status} unavailable={unavailable} manage />
}
