'use client'

/**
 * Presentation ▾ — one lesson's presentation, on that lesson's row of the lesson page (issue 652).
 * Before this, a presentation could only be reached from Manage or from a row inside the Share menu,
 * and the owner did not find it.
 *
 * It is the Share menu again, not a second menu: the same `.share-wrap` / `.share-menu` markup and
 * classes, and the same open/close/placement behaviour (`useAnchoredMenu`). Items: Edit presentation
 * (only for people who can edit this subject-grade), the PDF and PowerPoint downloads, and the
 * teacher aids when this version has them. Its heading names the sub-strand, the lesson and the
 * version (`MenuHeading`, mockup D3), and its items sit in three groups: Edit presentation alone,
 * DOWNLOAD, and SHARE. The menu says nothing about what its items act on: they do not all act on the
 * file (messages and the forum do not).
 *
 * Then, in the Share menu's wording (issue 654): Email PDF… and Email PowerPoint… (under the
 * Share menu's conditions: email set up and Advanced tools), Message a colleague, and Start a forum
 * discussion… while the forum is on. They use the Share menu's own flows: the same compose form
 * (`EmailModal`), and the same messages and discussion pages, given the presentation version
 * (`?deckVersion=`).
 *
 * A presentation reference (a message, a discussion, an email link) lands on the lesson plan page
 * with this menu open, on the referenced version (`initiallyOpen`, `lessons/[id]/page.tsx`).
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
import React, { useState } from 'react'
import Link from 'next/link'

import { downloadDirect } from '@/components/exportClient'
import { useAnchoredMenu } from '@/components/useAnchoredMenu'
import type { Deck } from '@/payload-types'
import { relId } from '@/lib/relId'
import { deckSeries } from '@/lib/versionSeries'
import { editVersionHref } from '@/lib/editVersionHref'
import { showsAction, type InterfaceMode } from '@/lib/advancedTools'
import { EMAIL_ATTACHMENT_LIMIT_TEXT } from '@/lib/emailAddress'
import EmailModal, { FORMAT_LABEL } from './EmailModal'
import MenuHeading from './MenuHeading'
import { presentationMenuKey } from './presentationMenuKey'

/**
 * A lesson's Official presentation as the lesson page shows it. `madeForTitle` is set only when the
 * lesson plan has since changed that lesson's title: then it is the title the slides were made for
 * (issue 535). `semver` is the Official presentation version's number.
 */
export type SlideDeck = Pick<Deck, 'id' | 'officialVersion'> & {
  lessonNumber: number
  madeForTitle?: string | null
  hasAids?: boolean
  semver?: string | null
  /** The lesson plan version this presentation's files are made with, when not the one on screen: an
   *  emailed link names the version its file was made with (issue 654). */
  planVersionId?: number | null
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

/** What the Share menu also decides: the same switches, passed through from the lesson page. */
export type PresentationSharing = {
  /** Email is set up (`SMTP_HOST`), as for the Share menu's Email items. */
  smtpEnabled?: boolean
  /** Standard / Advanced tools: email is an advanced action, as in the Share menu. */
  mode?: InterfaceMode
  /** The forum is on: offer Start a forum discussion…. */
  canDiscuss?: boolean
}

// `label` is what the item shows (mockup D3); `ariaLabel` keeps its full meaning for assistive technology.
const DOWNLOADS = [
  { format: 'pdf', label: 'PDF', ariaLabel: 'Download PDF', extension: 'pdf', name: 'PDF' },
  {
    format: 'pptx',
    label: 'PowerPoint',
    ariaLabel: 'Download PowerPoint',
    extension: 'pptx',
    name: 'PowerPoint',
  },
  {
    format: 'aids',
    label: 'Teacher aids (.zip)',
    ariaLabel: 'Download teacher aids (.zip)',
    extension: 'zip',
    name: 'teacher aids',
  },
] as const

type DownloadItem = (typeof DOWNLOADS)[number]

function PresentationDownload({
  item,
  preparing,
  download,
}: {
  item: DownloadItem
  preparing?: boolean
  download: (item: DownloadItem) => Promise<string | undefined>
}) {
  // Each row clears its error when the panel closes or the teacher retries this format.
  const [error, setError] = useState<string>()
  const onClick = async () => {
    if (preparing) return
    setError(undefined)
    setError(await download(item))
  }

  return (
    <>
      <button
        type="button"
        // While it reads "Preparing…", that is the button's name too, so the state is announced.
        aria-label={preparing ? undefined : item.ariaLabel}
        aria-disabled={preparing || undefined}
        onClick={() => void onClick()}
      >
        {preparing ? 'Preparing…' : item.label}
      </button>
      {error && (
        <div role="alert" className="inline-error">
          Could not download {item.name}. {error}
        </div>
      )}
    </>
  )
}

export default function PresentationMenu({
  planVersionId,
  deck,
  subStrandName,
  canEdit = false,
  sharing = {},
  initiallyOpen = false,
}: {
  /** The lesson plan version on screen; the downloads and the editor are told which one it is. */
  planVersionId: number
  deck: SlideDeck
  /** The lesson plan's sub-strand name, the menu's heading. */
  subStrandName: string
  /** The caller may edit this subject-grade (the page's `canEdit`). */
  canEdit?: boolean
  sharing?: PresentationSharing
  /** Open on arrival: a presentation reference asked for this lesson's menu (issue 654). */
  initiallyOpen?: boolean
}) {
  const { open, setOpen, wrapRef, triggerRef, panelRef } = useAnchoredMenu(initiallyOpen)
  const filesPlanVersionId = deck.planVersionId ?? planVersionId
  // Which format the open compose form will send; `null` means the form is closed.
  const [emailFormat, setEmailFormat] = useState<'pdf' | 'pptx' | null>(null)
  // Keep pending downloads busy even if the teacher closes and reopens the panel.
  const [preparing, setPreparing] = useState<Partial<Record<DownloadItem['format'], boolean>>>({})
  const { id, lessonNumber, madeForTitle, hasAids, semver } = deck
  const { smtpEnabled = false, mode = 'standard', canDiscuss = false } = sharing
  const officialId = relId(deck.officialVersion)
  const deckQuery = officialId == null ? '' : `&deckVersion=${officialId}`
  const url = `/api/decks/${id}/download?planVersion=${filesPlanVersionId}${deckQuery}`
  const name = `Lesson ${lessonNumber} presentation`
  const showEdit = canEdit && officialId != null
  const showEmail = smtpEnabled && showsAction(mode, 'emailDocuments')
  const showMessage = officialId != null
  const showForum = showMessage && canDiscuss
  const download = async ({ format, extension }: DownloadItem) => {
    setPreparing((current) => ({ ...current, [format]: true }))
    let errorMessage = 'Try again.'
    try {
      const filename = `lesson-${lessonNumber}-${format === 'aids' ? 'teacher-aids' : 'presentation'}.${extension}`
      await downloadDirect(`${url}&as=${format}`, filename, {
        onState: (state, message) => {
          if (state === 'error' && message) errorMessage = message
        },
      })
    } catch {
      return errorMessage
    } finally {
      setPreparing((current) => ({ ...current, [format]: false }))
    }
  }
  const openEmail = (format: 'pdf' | 'pptx') => {
    setOpen(false)
    setEmailFormat(format)
  }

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
          <MenuHeading
            subStrandName={subStrandName}
            left={`Lesson ${lessonNumber}`}
            semver={semver}
          />
          {showEdit && (
            <div className="share-menu__group">
              <a
                href={editVersionHref({
                  collection: deckSeries.versions,
                  versionId: officialId,
                  planVersion: filesPlanVersionId,
                })}
              >
                Edit presentation
              </a>
            </div>
          )}
          <div className="share-menu__group" role="group" aria-label="Download">
            <p className="share-menu__group-label">DOWNLOAD</p>
            {DOWNLOADS.filter(({ format }) => format !== 'aids' || hasAids).map((item) => (
              <PresentationDownload
                key={item.format}
                item={item}
                preparing={preparing[item.format]}
                download={download}
              />
            ))}
            {madeForTitle && (
              <p className="share-menu__note">
                This presentation was made for “{madeForTitle}”. The lesson plan has changed since.
              </p>
            )}
          </div>
          {/* The Share menu's email, messaging and forum items, for this presentation (issue 654).
              A SHARE label only when the group has an item. */}
          {(showEmail || showMessage) && (
            <div className="share-menu__group" role="group" aria-label="Share">
              <p className="share-menu__group-label">SHARE</p>
              {showEmail && (
                <>
                  <button type="button" onClick={() => openEmail('pdf')}>
                    Email PDF…
                  </button>
                  <button type="button" onClick={() => openEmail('pptx')}>
                    Email PowerPoint…
                  </button>
                </>
              )}
              {showMessage && (
                <Link href={`/messages?deckVersion=${officialId}`}>Message a colleague</Link>
              )}
              {showForum && (
                <Link href={`/discuss/new?deckVersion=${officialId}`}>
                  Start a forum discussion…
                </Link>
              )}
            </div>
          )}
        </div>
      )}
      {emailFormat && (
        <EmailModal
          format={emailFormat}
          url={`/api/decks/${id}/email?planVersion=${filesPlanVersionId}${deckQuery}`}
          title={`Email the ${name} — ${FORMAT_LABEL[emailFormat]}`}
          description={
            <>
              Send this presentation as a {FORMAT_LABEL[emailFormat]} file to any email address —
              your own, or a colleague&apos;s. A file of {EMAIL_ATTACHMENT_LIMIT_TEXT} or more is
              sent as a sign-in link instead.
            </>
          }
          onClose={() => setEmailFormat(null)}
        />
      )}
    </span>
  )
}

/**
 * Every presentation in a list of its own, one row per lesson. The lesson page shows it when the
 * lesson preview could not be made: there are then no lesson rows to carry the buttons, but the
 * downloads and the editor do not need the preview. Each row carries its lesson's `lesson-<n>` anchor
 * in place of the missing lesson row.
 */
export function PresentationList({
  planVersionId,
  decks,
  subStrandName,
  canEdit = false,
  sharing,
  openDeckId,
}: {
  planVersionId: number
  decks: SlideDeck[]
  subStrandName: string
  canEdit?: boolean
  sharing?: PresentationSharing
  /** The presentation whose menu opens on arrival (a presentation reference, issue 654). */
  openDeckId?: number | null
}) {
  if (!decks.length) return null
  return (
    <ul className="presentation-list">
      {decks.map((deck) => (
        // The lesson row's own anchor, so a presentation link (`#lesson-<n>`) still lands on the open
        // menu here; there are no lesson rows to carry it (issue 654 review R7).
        <li key={deck.id} id={`lesson-${deck.lessonNumber}`}>
          <span className="presentation-list__title">Lesson {deck.lessonNumber}</span>
          <PresentationMenu
            key={presentationMenuKey(planVersionId, deck, deck.id === openDeckId)}
            planVersionId={planVersionId}
            deck={deck}
            subStrandName={subStrandName}
            canEdit={canEdit}
            sharing={sharing}
            initiallyOpen={deck.id === openDeckId}
          />
        </li>
      ))}
    </ul>
  )
}
