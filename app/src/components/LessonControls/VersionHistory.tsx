'use client'

import React from 'react'
import Link from 'next/link'

import { formatDay } from '../../lib/formatDate'
import type { VersionChoice } from '../CombineVersions'
import CurationApprovalLabel from '../CurationApprovalLabel'
import Modal from '../Modal'
import NewTabLink from '../NewTabLink'

/** A version in the history: who saved it, and the optional reason they gave (issue 1295). */
export interface HistoryVersion extends VersionChoice {
  /** Null for an upload, or when the account was deleted. */
  savedBy?: string | null
  /** The names of its tags: "Mistake". */
  reasons?: string[]
  reasonNote?: string | null
  curationApprovedAt?: string | null
  curationApprover?: string | null
}

/**
 * A presentation's saved versions, newest first, each with why it was changed. The server gives only
 * the versions this person may open, so a reason is seen by the readers of its version and no one else.
 */
export default function VersionHistory({
  versions,
  labels,
  currentId,
  officialId,
  href,
  newTab = false,
  onClose,
}: {
  versions: HistoryVersion[]
  labels: ReadonlyMap<number, string>
  currentId: number
  officialId?: number | null
  href: (id: number) => string
  /** While someone is editing, the links open in a new tab, so their unsaved changes stay put. */
  newTab?: boolean
  onClose: () => void
}) {
  return (
    <Modal
      title="Version history"
      onClose={onClose}
      className="lesson-edit-help lesson-edit-help--history"
    >
      <dl className="help-rows">
        {versions.map((version) => (
          <div key={version.id} className="help-rows__row">
            <dt>
              {version.id === currentId ? (
                `${labels.get(version.id)} (viewing)`
              ) : newTab ? (
                <NewTabLink href={href(version.id)} name={labels.get(version.id) ?? ''} />
              ) : (
                <Link href={href(version.id)}>{labels.get(version.id)}</Link>
              )}
              {version.id === officialId && <span> · Official</span>}
              {version.curationApprovedAt && (
                <CurationApprovalLabel approver={version.curationApprover} />
              )}
            </dt>
            <dd>
              {[version.savedBy, version.createdAt && formatDay(version.createdAt)]
                .filter(Boolean)
                .join(' · ')}
            </dd>
            {!!version.reasons?.length && <dd>Why: {version.reasons.join(', ')}</dd>}
            {version.reasonNote && <dd>Note: {version.reasonNote}</dd>}
          </div>
        ))}
      </dl>
      <div className="modal__actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  )
}
