'use client'

import { useState } from 'react'

import { checkPublishedVersions, type ServerVersions } from '@/lib/publishedVersions'

/**
 * Offline schools only (issue 900): the technician's browser reads Kenya Lessons' small version
 * list over the phone's own data, and only after the tap. Online schools keep the server checks.
 */
export function PhoneVersionCheck(server: ServerVersions) {
  const [checking, setChecking] = useState(false)
  const [message, setMessage] = useState('')

  async function check() {
    setChecking(true)
    setMessage('')
    try {
      setMessage(await checkPublishedVersions(server))
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="phone-check">
      <button
        className="btn btn--quiet btn--wrap"
        type="button"
        disabled={checking}
        onClick={() => void check()}
      >
        Check for newer versions from this phone
      </button>
      <p>Uses about 5 KB of your phone&apos;s data.</p>
      {checking && <p role="status">Checking…</p>}
      {message && <p role="status">{message}</p>}
    </div>
  )
}
