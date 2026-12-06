'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  CHECKLIST_SAVE_FAILED,
  saveGettingStarted,
} from '@/components/WelcomeDialog/saveGettingStarted'
import { caughtErrorMessage } from '@/lib/wireError'
import styles from '@/components/WelcomeDialog/gettingStarted.module.css'

export function ReviewSetupItemsButton() {
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function showPanel() {
    setSaving(true)
    setError('')
    try {
      await saveGettingStarted('show')
      router.refresh()
    } catch (error) {
      setError(caughtErrorMessage(error, CHECKLIST_SAVE_FAILED))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={styles.textButton}
        disabled={saving}
        onClick={() => void showPanel()}
      >
        Review setup items
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  )
}
