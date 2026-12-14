'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { isManualSiteStep, manageStepHref, siteSteps, type SiteFacts } from '@/lib/gettingStarted'
import {
  CHECKLIST_SAVE_FAILED,
  saveGettingStarted,
} from '@/components/WelcomeDialog/saveGettingStarted'
import { caughtErrorMessage } from '@/lib/wireError'
import styles from '@/components/WelcomeDialog/gettingStarted.module.css'

// The Back link's neutral, compact treatment. Manage is an admin view, so it uses the `lp-btn`
// spellings of `btn--quiet` and `btn--compact`; compact stays 26px at every width (issue 621).
const CONTROL = 'btn lp-btn lp-btn--quiet lp-btn--compact'

export function GettingStartedPanel({
  facts,
  schoolSetup,
  setupFinished,
}: {
  facts: SiteFacts
  schoolSetup?: boolean
  setupFinished?: boolean
}) {
  const router = useRouter()
  const [saved, setSaved] = useState<SiteFacts>({})
  const [hidden, setHidden] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const current = { ...facts, ...saved }
  const steps = siteSteps(setupFinished ?? false)
  const doneCount = steps.filter(({ id }) => current[id]).length
  if (hidden) return null

  async function save(item?: (typeof steps)[number]['id']) {
    setSaving(true)
    setError('')
    try {
      if (item) {
        await saveGettingStarted('mark-done', { item })
        setSaved({ ...saved, [item]: 'Marked done' })
      } else {
        await saveGettingStarted('hide')
        setHidden(true)
      }
      router.refresh()
    } catch (error) {
      setError(caughtErrorMessage(error, CHECKLIST_SAVE_FAILED))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="getting-started-heading">
      <div className={styles.panelHeader}>
        <h2 id="getting-started-heading">
          Getting started: {doneCount} of {steps.length} done
        </h2>
        <button type="button" className={CONTROL} disabled={saving} onClick={() => void save()}>
          Hide this
        </button>
      </div>
      <progress
        className={styles.progress}
        value={doneCount}
        max={steps.length}
        aria-labelledby="getting-started-heading"
      />
      {schoolSetup && (
        <p>
          <Link href="/setup">Set up this school</Link>
        </p>
      )}
      <ul className={styles.panelList}>
        {steps.map(({ id, label, panel }) => {
          const done = Boolean(current[id])
          return (
            <li key={id}>
              {/* Same-page deep links need a fresh render to open and focus the named panel. The name
                  is set whole: the link is a flex row, where a visually hidden status span would run
                  into the label with no space between them. */}
              <a
                className={styles.panelLink}
                href={manageStepHref(panel)}
                aria-label={`${done ? 'Done' : 'Not done'}: ${label}`}
              >
                <span aria-hidden="true" className={styles.stepMark}>
                  {done ? '✓' : '○'}
                </span>
                {label}
              </a>
              {isManualSiteStep(id) && !done && (
                <button
                  type="button"
                  className={`${CONTROL} ${styles.rowAction}`}
                  aria-label={`Mark done: ${label}`}
                  disabled={saving}
                  onClick={() => void save(id)}
                >
                  Mark done
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
