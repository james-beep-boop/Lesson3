'use client'

import React from 'react'
import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { formatKenyaDateTime } from '@/lib/formatDate'
import { aresReleaseLabel } from '@/lib/aresReleasePresentation'

/**
 * Sidebar display of the version's Last Modified / Created timestamps (UI field, no DB column).
 * Relocates what Payload natively shows in the document-controls row; that native row is hidden for
 * this collection in `(payload)/custom.scss`. Reads the values straight from the form state.
 */
const fmt = (v: unknown): string => {
  if (typeof v !== 'string' && typeof v !== 'number') return '—'
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '—' : formatKenyaDateTime(d)
}

export default function VersionTimestamps() {
  // The saved version's release, never the form's: release fields are system-only and not edited.
  const release = aresReleaseLabel(useDocumentInfo().savedDocumentData ?? {})
  // Select each scalar separately: `useFormFields` is `useContextSelector`, which re-renders on
  // Object.is inequality — returning a fresh `{...}` object would re-render on every keystroke in the
  // form. Two primitive selectors only re-render when a timestamp's value actually changes.
  const updatedAt = useFormFields(([fields]) => fields?.updatedAt?.value)
  const createdAt = useFormFields(([fields]) => fields?.createdAt?.value)

  return (
    <div className="version-timestamps">
      {release && <p>{release}</p>}
      <div className="version-timestamps__row">
        <span className="version-timestamps__label">Last Modified</span>
        <span className="version-timestamps__value">{fmt(updatedAt)}</span>
      </div>
      <div className="version-timestamps__row">
        <span className="version-timestamps__label">Created</span>
        <span className="version-timestamps__value">{fmt(createdAt)}</span>
      </div>
    </div>
  )
}
