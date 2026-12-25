'use client'

import { useState } from 'react'
import Modal from '@/components/Modal'
import { PRODUCT_NAME } from '@/lib/productName'
import { manageStepHref, siteSteps, type AdminWelcome } from '@/lib/gettingStarted'
import { caughtErrorMessage } from '@/lib/wireError'
import { CHECKLIST_SAVE_FAILED, saveGettingStarted } from './saveGettingStarted'
import styles from './gettingStarted.module.css'

// Each note is a list of lines; every line is its own block (a <small> element) under the label.
const SUBJECT_STEPS = [
  {
    id: 'access',
    label: 'Give editing access to teachers who will adapt lessons',
    notes: ['Use Manage → Roles & Access.', 'Everyone else can still read and download lessons.'],
  },
  {
    id: 'official',
    label: 'Choose which version of each lesson is Official',
    notes: [
      'Teachers download the Official version. After teachers edit lessons, only you can designate a newly edited version as the official one.',
    ],
  },
  {
    id: 'messages',
    label: 'Watch your messages',
    notes: [
      'Teachers will ask you for editing access by messaging you. A blue number at the top right of the page next to your profile icon notifies you of a new message. Be sure to check them.',
    ],
  },
  {
    id: 'usage',
    label: 'See how your lessons are used',
    notes: [
      'Open Manage → Usage to see what teachers open and download, and which lessons had no lesson plan or lesson file downloaded or emailed in the period you choose.',
    ],
  },
] as const

export default function AdminWelcomeDialog({
  name,
  welcome,
  onRemindLater,
}: {
  name: string
  welcome: AdminWelcome
  /** "Remind me next time" was saved, so the caller does not show the dialog again on this page. */
  onRemindLater?: () => void
}) {
  const [checked, setChecked] = useState<string[]>([])
  const [dismissed, setDismissed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (dismissed) return null

  const site = welcome.kind === 'site'
  const steps = site ? siteSteps(welcome.setupFinished ?? false) : []
  const count = SUBJECT_STEPS.filter(({ id }) => checked.includes(id)).length

  async function submit(remind: boolean) {
    setSaving(true)
    setError('')
    try {
      if (remind) {
        await saveGettingStarted('remind')
        setDismissed(true)
        onRemindLater?.()
      } else if (site) {
        await saveGettingStarted('read-site')
        window.location.replace(manageStepHref())
      } else {
        await saveGettingStarted('read-grant', {
          grants: welcome.grants.map(({ subjectGradeId, grantedAt }) => ({
            subjectGradeId,
            grantedAt,
          })),
        })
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
      title={
        site
          ? `Welcome to ${PRODUCT_NAME}, ${name}!`
          : welcome.grants.length === 1
            ? `You now look after ${welcome.grants[0].title}`
            : 'You now look after these subjects and grades'
      }
      onClose={() => {}}
      className={styles.dialog}
    >
      {site ? (
        <>
          <p>
            These {steps.length} steps {welcome.setupFinished ? 'finish getting' : 'get'} your site
            ready. Manage shows your progress.
          </p>
          <ul className={styles.dialogList}>
            {steps.map(({ id, label }) => (
              <li key={id} className={styles.stepRow}>
                {label}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          {welcome.grants.length > 1 && (
            <ul>
              {welcome.grants.map(({ subjectGradeId, title }) => (
                <li key={subjectGradeId}>{title}</li>
              ))}
            </ul>
          )}
          <ul className={styles.dialogList}>
            {SUBJECT_STEPS.map(({ id, label, notes }) => (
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
                    {notes.map((note) => (
                      <small key={note}>{note}</small>
                    ))}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <button
          type="button"
          className="btn btn--primary"
          disabled={saving || (!site && count !== SUBJECT_STEPS.length)}
          onClick={() => void submit(false)}
        >
          {site ? 'Go to Manage' : 'Go to Roles & Access'}
        </button>
        <button
          type="button"
          className={`link-button link-button--tall ${styles.textButton}`}
          disabled={saving}
          onClick={() => void submit(true)}
        >
          Remind me next time
        </button>
      </div>
    </Modal>
  )
}
