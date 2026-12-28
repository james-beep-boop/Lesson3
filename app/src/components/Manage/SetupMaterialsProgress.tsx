'use client'

import { useId, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'

import type { SetupProgress } from '@/ingest/schoolSetup/status'

import styles from './setupMaterialsProgress.module.css'
import { useSetupStatusPolling } from './useSetupStatusPolling'

const labels = {
  importing: 'Step 1 of 2 — Importing teaching materials',
  preparing: 'Step 2 of 2 — Preparing teaching materials',
  importFailed: 'Teaching materials import stopped',
  preparationFailed: 'Preparing teaching materials could not start',
  partlyReady: 'Some teaching materials could not be prepared',
  nothingToPrepare: 'There were no lesson plans or presentations to prepare',
  completionUnknown: 'Earlier setup did not record which items were prepared',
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
  const state = status?.state
  const warning =
    status?.state === 'partlyReady' || status?.state === 'preparationFailed' ? status : undefined
  const dismissibleRun =
    warning?.preparationId ??
    (manage && status?.state === 'nothingToPrepare' ? status.preparationId : undefined)
  if (
    status?.skipped ||
    state === 'empty' ||
    ((state === 'ready' || state === 'completionUnknown') && !showReady)
  )
    return null
  if (dismissibleRun && (dismissibleRun === dismissed || dismissibleRun === dismissedHere))
    return null

  const Heading = showReady ? 'h3' : 'h2'
  const missing = warning?.notPreparedCount ?? 0
  const items = `${missing} ${missing === 1 ? 'item' : 'items'}`
  const someReady = status?.state === 'partlyReady' && missing > 0 && status.total > missing
  const heading = someReady
    ? `Teaching materials ready, except ${items}`
    : state
      ? labels[state]
      : 'Teaching materials progress'
  return (
    <section className={styles.panel} aria-labelledby={label}>
      <div aria-live="polite">
        <Heading id={label}>{heading}</Heading>
        {unavailable && <p>Couldn’t check the latest progress.</p>}
        {state === 'importFailed' && (
          <p>The import did not finish. Check the ZIPs and try again.</p>
        )}
        {status?.state === 'preparing' && status.done !== undefined && status.failedCount > 0 && (
          <p>Some items could not be prepared. The server is still preparing other items.</p>
        )}
        {warning && (
          <p>
            {missing > 0 && !someReady && `${items} could not be prepared ahead. `}
            {missing > 0
              ? 'Teachers can still open them. The first opening takes longer.'
              : 'Teachers can still open their materials. The first opening may take longer.'}
          </p>
        )}
      </div>
      {warning?.capacitySkipped && (
        <details>
          <summary>Technical details (for the technician)</summary>
          <p>Temporary document storage was full. Raise ARTIFACT_CACHE_MAX_BYTES.</p>
        </details>
      )}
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
      {dismissibleRun && (
        <button
          className="btn btn--quiet"
          type="button"
          onClick={() => {
            setDismissedHere(dismissibleRun)
            try {
              window.localStorage.setItem(dismissalKey, dismissibleRun)
            } catch {
              // The panel still closes on this page when browser storage is off.
            }
          }}
        >
          {warning ? 'Dismiss warning on this browser' : 'Dismiss on this browser'}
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
