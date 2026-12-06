'use client'

import { useState } from 'react'
import Modal from '@/components/Modal'
import { manageStepHref, SITE_STEPS, type AdminWelcome } from '@/lib/gettingStarted'
import { caughtErrorMessage } from '@/lib/wireError'
import { CHECKLIST_SAVE_FAILED, saveGettingStarted } from './saveGettingStarted'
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
  const count = SUBJECT_STEPS.filter(({ id }) => checked.includes(id)).length

  async function submit(remind: boolean) {
    setSaving(true)
    setError('')
    try {
      if (remind) {
        await saveGettingStarted('remind')
        setDismissed(true)
      } else if (site) {
        await saveGettingStarted('read-site')
        window.location.replace(manageStepHref())
      } else {
        await saveGettingStarted('read-grant', welcome.grant)
        window.location.replace(manageStepHref('users.access'))
      }
    } catch (error) {
      setError(caughtErrorMessage(error, CHECKLIST_SAVE_FAILED))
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
      {site ? (
        <>
          <p>These seven steps get your site ready. Manage shows your progress.</p>
          <ul className={styles.dialogList}>
            {SITE_STEPS.map(({ id, label }) => (
              <li key={id} className={styles.stepRow}>
                {label}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <ul className={styles.dialogList}>
          {SUBJECT_STEPS.map(({ id, label, note }) => (
            <li key={id}>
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
                  <small>{note}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <button
          type="button"
          className="btn btn--primary btn--style-primary"
          disabled={saving || (!site && count !== SUBJECT_STEPS.length)}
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
