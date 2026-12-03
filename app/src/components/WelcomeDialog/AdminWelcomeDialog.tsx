'use client'

import { useState } from 'react'
import Modal from '@/components/Modal'
import { LocalTime } from '@/components/Manage/LocalTime'
import { manageStepHref, nextSiteStep, SITE_STEPS, type AdminWelcome } from '@/lib/gettingStarted'
import { saveGettingStarted } from './saveGettingStarted'
import styles from './gettingStarted.module.css'

const SUBJECT_STEPS = [
  {
    id: 'access',
    label: 'Give editing access to teachers who will adapt lessons',
    note: 'Use Manage → Users → Roles & Access. Everyone else can still read and download lessons.',
  },
  {
    id: 'official',
    label: 'Choose which version of each lesson is Official',
    note: 'Teachers download the Official version. If a teacher’s version is Official, a new ARES release waits for you to decide.',
  },
  {
    id: 'messages',
    label: 'Watch your messages',
    note: 'Teachers ask you there for editing access. The site tells you when new lessons arrive.',
  },
] as const

export default function AdminWelcomeDialog({
  name,
  welcome,
}: {
  name: string
  welcome: AdminWelcome
}) {
  const [checked, setChecked] = useState<string[]>([])
  const [dismissed, setDismissed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (dismissed) return null

  const site = welcome.kind === 'site'
  const steps = site
    ? SITE_STEPS.map((step) => ({ ...step, fact: welcome.facts[step.id] }))
    : SUBJECT_STEPS.map((step) => ({ ...step, fact: undefined }))
  const count = steps.filter(({ id, fact }) => fact || checked.includes(id)).length

  async function submit(remind: boolean) {
    setSaving(true)
    setError('')
    try {
      if (remind) {
        await saveGettingStarted('remind')
        setDismissed(true)
      } else if (site) {
        await saveGettingStarted('read-site')
        window.location.replace(manageStepHref(nextSiteStep(welcome.facts)?.panel))
      } else {
        await saveGettingStarted('read-grant', welcome.grant)
        window.location.replace(manageStepHref('users.access'))
      }
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={site ? `Welcome, ${name}!` : `You now look after ${welcome.title}`}
      onClose={() => {}}
      className={styles.dialog}
    >
      {site && (
        <>
          <p>Read each step to get your site ready.</p>
          <p aria-live="polite">
            {count} of {steps.length} read or done
          </p>
        </>
      )}
      <ul className={styles.dialogList}>
        {steps.map((step) => {
          const { id, label, fact } = step
          return (
            <li key={id}>
              {fact ? (
                <div className={styles.doneRow}>
                  <span aria-hidden="true">✓</span>
                  <span>
                    <s>{label}</s>
                    <small>
                      Done:{' '}
                      {typeof fact === 'string' ? (
                        fact
                      ) : (
                        <>
                          last backup <LocalTime at={fact.backupAt} />
                        </>
                      )}
                    </small>
                  </span>
                </div>
              ) : (
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={checked.includes(id)}
                    onChange={(event) =>
                      setChecked(
                        event.target.checked
                          ? [...checked, id]
                          : checked.filter((value) => value !== id),
                      )
                    }
                  />
                  <span>
                    {label}
                    {'note' in step && <small>{step.note}</small>}
                  </span>
                </label>
              )}
            </li>
          )
        })}
      </ul>
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <button
          type="button"
          className="btn btn--primary btn--style-primary"
          disabled={saving || count !== steps.length}
          onClick={() => void submit(false)}
        >
          {site ? 'Go to Manage' : 'Go to Roles & Access'}
        </button>
        <button
          type="button"
          className={styles.textButton}
          disabled={saving}
          onClick={() => void submit(true)}
        >
          Remind me next time
        </button>
      </div>
    </Modal>
  )
}
