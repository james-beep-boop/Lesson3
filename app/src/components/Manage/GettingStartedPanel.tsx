'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { isManualSiteStep, manageStepHref, SITE_STEPS, type SiteFacts } from '@/lib/gettingStarted'
import { saveGettingStarted } from '@/components/WelcomeDialog/saveGettingStarted'
import styles from '@/components/WelcomeDialog/gettingStarted.module.css'

export function GettingStartedPanel({ facts }: { facts: SiteFacts }) {
  const router = useRouter()
  const [saved, setSaved] = useState<SiteFacts>({})
  const [hidden, setHidden] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const current = { ...facts, ...saved }
  const done = SITE_STEPS.filter(({ id }) => current[id])
  const remaining = SITE_STEPS.filter(({ id }) => !current[id])
  if (hidden || !remaining.length) return null

  async function save(item?: (typeof SITE_STEPS)[number]['id']) {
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
      setError((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="getting-started-heading">
      <div className={styles.panelHeader}>
        <h2 id="getting-started-heading">
          Getting started: {done.length} of {SITE_STEPS.length} done
        </h2>
        <button
          type="button"
          className={styles.textButton}
          disabled={saving}
          onClick={() => void save()}
        >
          Hide this
        </button>
      </div>
      <progress
        className={styles.progress}
        value={done.length}
        max={SITE_STEPS.length}
        aria-labelledby="getting-started-heading"
      />
      <ul className={styles.panelList}>
        {remaining.map(({ id, label, panel }, index) => (
          <li key={id}>
            {/* Same-page deep links need a fresh render to open and focus the named panel. */}
            <a className={styles.panelLink} href={manageStepHref(panel)}>
              {label}
              {index === 0 ? ' (next)' : ''}
            </a>
            {isManualSiteStep(id) && (
              <button
                type="button"
                className={styles.textButton}
                aria-label={`Mark done: ${label}`}
                disabled={saving}
                onClick={() => void save(id)}
              >
                Mark done
              </button>
            )}
          </li>
        ))}
      </ul>
      {done.length > 0 && (
        <p className={styles.doneLine}>Done: {done.map(({ label }) => label).join(' · ')}</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
