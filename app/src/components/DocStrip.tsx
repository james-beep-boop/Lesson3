/**
 * The catalogue row's "Supporting documents" disclosure. It starts with the secondary generated
 * documents because the catalogue row renders the primary Lesson plan buttons inline. Stored files
 * follow, grouped by kind. Shown only when there is something to list.
 */
import React from 'react'

import DocButtons from './DocButtons'
import SupportingFileDownload from './SupportingFileDownload'
import type { DeliverableTag } from '@/generator/exportArtifacts'
import { DELIVERABLE_LABELS, secondaryDeliverables } from '@/generator/deliverables'
import { SUPPORTING_FILE_KINDS, type SupportingFileLink } from '@/lib/supportingFiles'

function StripItem({ versionId, tag }: { versionId: number; tag: DeliverableTag }) {
  return (
    <li className="doc-strip-item">
      <span className="doc-strip-label">{DELIVERABLE_LABELS[tag]}</span>
      <DocButtons versionId={versionId} tag={tag} />
    </li>
  )
}

export default function DocStrip({
  versionId,
  tags,
  supportingFiles = [],
}: {
  versionId: number
  tags: DeliverableTag[]
  supportingFiles?: SupportingFileLink[]
}) {
  const secondary = secondaryDeliverables(tags)
  const visibleFiles = supportingFiles.filter((file) => file.kind !== 'deck-art')
  const count = secondary.length + visibleFiles.length
  if (count === 0) return null
  return (
    <details className="doc-strip-more">
      <summary>{`Supporting documents (${count})`}</summary>
      {secondary.length > 0 && (
        <ul className="doc-strip">
          {secondary.map((tag) => (
            <StripItem key={tag} versionId={versionId} tag={tag} />
          ))}
        </ul>
      )}
      {SUPPORTING_FILE_KINDS.map(({ value, label }) => {
        const files = visibleFiles.filter((file) => file.kind === value)
        if (!files.length) return null
        return (
          <div className="doc-strip-kind" key={value}>
            <strong className="doc-strip-label">{label}</strong>
            <ul className="doc-strip">
              {files.map((file) => (
                <li className="doc-strip-item" key={file.id}>
                  <span className="doc-strip-label">
                    <SupportingFileDownload file={file} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </details>
  )
}
