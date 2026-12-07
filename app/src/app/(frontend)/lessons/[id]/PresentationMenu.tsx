'use client'

/**
 * Presentation ▾ — one lesson's presentation, on that lesson's row of the lesson page (issue 652).
 * Before this, a presentation could only be reached from Manage or from a row inside the Share menu,
 * and the owner did not find it.
 *
 * It is the Share menu again, not a second menu: the same `.share-wrap` / `.share-menu` markup and
 * classes, and the same open/close/placement behaviour (`useAnchoredMenu`). Items: Edit presentation
 * (only for people who can edit this subject-grade), the PDF and PowerPoint downloads, and the
 * teacher aids when this version has them. The footer names the presentation and its version.
 *
 * ⚑ IT IS NOT INSIDE THE LESSON'S `<summary>` (issue 652 review). A summary is a button to assistive
 * technology, and browsers may hide the roles of what it contains, so a button and links inside it
 * could be missed. The menu is the `<details>`'s sibling, laid over the right end of the summary row
 * by CSS (`.doc-disclosure-row`), and the summary holds a hidden copy of the button
 * (`PresentationButtonSpace`) so the title wraps before it. Being outside the summary, a click on it
 * cannot open or close the section.
 *
 * ⚑ IT COMES BEFORE THE `<details>`, so the keyboard reaches it right before the lesson's summary.
 * After the `<details>` it was reached only after everything inside an open lesson (its resource
 * links). It cannot sit between the summary and the lesson: that is inside the `<details>`, which
 * hides it while the lesson is closed.
 */
import React from 'react'

import { useAnchoredMenu } from '@/components/useAnchoredMenu'
import type { Deck } from '@/payload-types'
import { relId } from '@/lib/relId'
import { deckSeries } from '@/lib/versionSeries'
import { editVersionHref } from '@/lib/editVersionHref'

/**
 * A lesson's Official presentation as the lesson page shows it. `madeForTitle` is set only when the
 * lesson plan has since changed that lesson's title: then it is the title the slides were made for
 * (issue 535). `semver` is the Official presentation version's number.
 */
export type SlideDeck = Pick<Deck, 'id' | 'lessonNumber' | 'officialVersion'> & {
  madeForTitle?: string | null
  hasAids?: boolean
  semver?: string | null
}

/** A small slide on a stand: the button's face at phone width, where the word does not fit. */
function SlidesIcon() {
  return (
    <svg
      className="btn__icon presentation-menu__icon"
      aria-hidden="true"
      focusable="false"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="12" rx="1" />
      <path d="M12 16v4" />
      <path d="M8 20h8" />
    </svg>
  )
}

/** The button's face: the slides icon at phone width, the word elsewhere (CSS picks one). */
function ButtonFace() {
  return (
    <>
      <SlidesIcon />
      <span className="presentation-menu__word">Presentation ▾</span>
    </>
  )
}

/**
 * An invisible copy of the Presentation ▾ button, inside the lesson's summary, where the real one
 * is laid over it. It takes the same width at every screen and text size, so the title wraps before
 * the button rather than running under it. Hidden from assistive technology.
 */
export function PresentationButtonSpace() {
  return (
    <span className="btn btn--quiet btn--compact presentation-menu__space" aria-hidden="true">
      <ButtonFace />
    </span>
  )
}

export default function PresentationMenu({
  planVersionId,
  deck,
  canEdit = false,
}: {
  /** The lesson plan version on screen; the downloads and the editor are told which one it is. */
  planVersionId: number
  deck: SlideDeck
  /** The caller may edit this subject-grade (the page's `canEdit`). */
  canEdit?: boolean
}) {
  const { open, setOpen, wrapRef, triggerRef, panelRef } = useAnchoredMenu()
  const { id, lessonNumber, madeForTitle, hasAids, semver } = deck
  const officialId = relId(deck.officialVersion)
  const deckQuery = officialId == null ? '' : `&deckVersion=${officialId}`
  const url = `/api/decks/${id}/download?planVersion=${planVersionId}${deckQuery}`
  const name = `Lesson ${lessonNumber} presentation`

  return (
    <span className="share-wrap presentation-menu" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn--quiet btn--compact"
        aria-expanded={open}
        aria-label={name}
        onClick={() => setOpen((v) => !v)}
      >
        <ButtonFace />
      </button>
      {open && (
        <div className="share-menu" ref={panelRef}>
          {canEdit && officialId != null && (
            <a
              href={editVersionHref({
                collection: deckSeries.versions,
                versionId: officialId,
                planVersion: planVersionId,
              })}
            >
              Edit presentation
            </a>
          )}
          <div className="share-menu__docs">
            <a href={`${url}&as=pdf`} download>
              Download — PDF
            </a>
            <a href={`${url}&as=pptx`} download>
              Download — PowerPoint
            </a>
            {hasAids && (
              <a href={`${url}&as=aids`} download>
                Download teacher aids (.zip)
              </a>
            )}
            {madeForTitle && (
              <p className="share-menu__note">
                This presentation was made for “{madeForTitle}”. The lesson plan has changed since.
              </p>
            )}
          </div>
          <p className="share-menu__note">
            Everything here acts on the {name}
            {semver ? ` (${semver})` : ''}.
          </p>
        </div>
      )}
    </span>
  )
}

/**
 * Every presentation in a list of its own, one row per lesson. The lesson page shows it when the
 * lesson preview could not be made: there are then no lesson rows to carry the buttons, but the
 * downloads and the editor do not need the preview.
 */
export function PresentationList({
  planVersionId,
  decks,
  canEdit = false,
}: {
  planVersionId: number
  decks: SlideDeck[]
  canEdit?: boolean
}) {
  if (!decks.length) return null
  return (
    <ul className="presentation-list">
      {decks.map((deck) => (
        <li key={deck.id}>
          <span className="presentation-list__title">Lesson {deck.lessonNumber}</span>
          <PresentationMenu planVersionId={planVersionId} deck={deck} canEdit={canEdit} />
        </li>
      ))}
    </ul>
  )
}
