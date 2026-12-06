/**
 * The per-document strip (teacher-first T2): one quiet line per deliverable — its name and two
 * small buttons, PDF (opens in a browser tab) and Word (downloads). Rendered on catalogue rows
 * and on the lesson page.
 *
 * ⚑ `tags` IS WHAT THE CALLER CHOSE TO SHOW, NOT NECESSARILY THE WHOLE EXPORT. It used to be
 * `versionDeliverables` verbatim on both surfaces; since 2026-08-30 the lesson page's Share menu
 * passes `secondaryDeliverables(...)`, because the primary Lesson plan now has its own PDF/Word on
 * that page's action bar and listing it here too would render the identical pair twice. Render what
 * you are given — the primary/secondary split is the CALLER's to apply (`deliverables.ts`), and both
 * surfaces now apply it.
 *
 * `condensed` (design track D4 → row redesign 2026-07-14): the catalogue row renders the PRIMARY
 * Lesson plan's PDF/Word inline itself, so the disclosure starts with the secondary generated
 * documents and follows them with stored files grouped by kind. The non-condensed strip (one line per tag it
 * is given) is the lesson page's Share-menu "Download one document" section (2026-07-17, when that
 * page's own Documents line was removed; narrowed to the supporting documents 2026-08-30 by the
 * filter above). <details>/<summary> needs no script, so this stays a server component.
 */
import React from 'react'

import DocButtons from './DocButtons'
import type { DeliverableTag } from '@/generator/exportArtifacts'
import { DELIVERABLE_LABELS, secondaryDeliverables } from '@/generator/deliverables'
import { SUPPORTING_FILE_KINDS, type SupportingFileLink } from '@/lib/supportingFiles'
import type { Deck } from '@/payload-types'
import { relId } from '@/lib/relId'
import { deckSeries } from '@/lib/versionSeries'
import { editVersionHref } from '@/lib/editVersionHref'

/**
 * A deck offered as Slides on a lesson page. `madeForTitle` is set only when the lesson plan has since
 * changed that lesson's title: then it is the title the slides were made for (issue 535).
 */
export type SlideDeck = Pick<Deck, 'id' | 'lessonNumber' | 'officialVersion'> & {
  madeForTitle?: string | null
  hasAids?: boolean
}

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
  slideDecks = [],
  canEditDecks = false,
  supportingFiles = [],
  condensed = false,
}: {
  versionId: number
  tags: DeliverableTag[]
  slideDecks?: SlideDeck[]
  canEditDecks?: boolean
  supportingFiles?: SupportingFileLink[]
  condensed?: boolean
}) {
  const secondary = secondaryDeliverables(tags)

  // The catalogue row renders the primary Lesson plan buttons on its title line.
  if (condensed) {
    const count = secondary.length + supportingFiles.length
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
          const files = supportingFiles.filter((file) => file.kind === value)
          if (!files.length) return null
          return (
            <div className="doc-strip-kind" key={value}>
              <strong className="doc-strip-label">{label}</strong>
              <ul className="doc-strip">
                {files.map(({ id, filename, title, lessonNumber }) => {
                  const extension = filename.match(/\.[^.]+$/)?.[0] ?? ''
                  return (
                    <li className="doc-strip-item" key={id}>
                      <span className="doc-strip-label">
                        {lessonNumber != null && `Lesson ${lessonNumber} · `}
                        <a
                          href={`/api/supporting-files/file/${encodeURIComponent(filename)}`}
                          download={
                            title.toLowerCase().endsWith(extension) ? title : title + extension
                          }
                        >
                          {title}
                        </a>
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })}
      </details>
    )
  }

  // Full strip (lesson page): one line per deliverable.
  return (
    <ul className="doc-strip">
      {tags.map((tag) => (
        <StripItem key={tag} versionId={versionId} tag={tag} />
      ))}
      {slideDecks.map(({ id, lessonNumber, officialVersion, madeForTitle, hasAids }) => {
        const officialId = relId(officialVersion)
        const deckQuery = officialId == null ? '' : `&deckVersion=${officialId}`
        const url = `/api/decks/${id}/download?planVersion=${versionId}${deckQuery}`
        return (
          <li
            className={madeForTitle ? 'doc-strip-item doc-strip-item--noted' : 'doc-strip-item'}
            key={id}
          >
            <span className="doc-strip-label">Presentation · Lesson {lessonNumber}</span>
            <span className="doc-buttons">
              <a
                className="btn btn--quiet btn--compact"
                href={`${url}&as=pdf`}
                aria-label={`Download Lesson ${lessonNumber} presentation as PDF`}
                download
              >
                PDF
              </a>
              <a
                className="btn btn--quiet btn--compact"
                href={`${url}&as=pptx`}
                aria-label={`Download Lesson ${lessonNumber} presentation as PowerPoint`}
                download
              >
                PowerPoint
              </a>
              {hasAids && (
                <a
                  className="btn btn--quiet btn--compact"
                  href={`${url}&as=aids`}
                  aria-label={`Download Lesson ${lessonNumber} teacher aids as a ZIP`}
                  download
                >
                  Teacher aids (.zip)
                </a>
              )}
              {canEditDecks && officialId != null && (
                <a
                  className="btn btn--quiet btn--compact"
                  href={editVersionHref({
                    collection: deckSeries.versions,
                    versionId: officialId,
                    planVersion: versionId,
                  })}
                  aria-label={`Edit Lesson ${lessonNumber} presentation`}
                >
                  Edit presentation
                </a>
              )}
            </span>
            {madeForTitle && (
              <span className="doc-strip-note">
                This presentation was made for “{madeForTitle}”. The lesson plan has changed since.
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}
