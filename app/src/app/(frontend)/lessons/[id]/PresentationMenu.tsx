'use client'

/**
 * One lesson's presentation, on that lesson's row. It shares the lesson plan's menu layout,
 * disclosure and email form. Messages and discussions carry the presentation version.
 *
 * A presentation reference opens the menu for someone who can edit, or the lesson with the
 * download box for a reader (`lessons/[id]/page.tsx`).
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
import React, { useMemo, useState } from 'react'
import Link from 'next/link'

import FavoriteToggle from '@/components/FavoriteToggle'
import CurationApprovalLabel from '@/components/CurationApprovalLabel'
import { choiceLabels } from '@/components/CombineVersions/choiceLabels'
import VersionHistory, { type HistoryVersion } from '@/components/LessonControls/VersionHistory'
import NewerOfficialPresentationNotice from '@/components/NewerOfficialPresentationNotice'
import type { PresentationVersionSummary } from '@/lib/personalFavorites'
import { downloadDirect } from '@/components/exportClient'
import { useAnchoredMenu } from '@/components/useAnchoredMenu'
import type { Deck } from '@/payload-types'
import { relId } from '@/lib/relId'
import { comparePath, deckSeries } from '@/lib/versionSeries'
import { editVersionHref } from '@/lib/editVersionHref'
import { showsAction, type InterfaceMode } from '@/lib/advancedTools'
import { EMAIL_ATTACHMENT_LIMIT_TEXT } from '@/lib/emailAddress'
import EmailModal, { FORMAT_LABEL } from './EmailModal'
import MenuHeading from './MenuHeading'
import { MenuFormatButton, MenuFormatRow, MenuGroup } from './MenuLayout'
import { presentationMenuKey } from './presentationMenuKey'

/**
 * A lesson's Official presentation as the lesson page shows it. `madeForTitle` is set only when the
 * lesson plan has since changed that lesson's title: then it is the title the slides were made for
 * (issue 535). `semver` is the Official presentation version's number.
 */
export type SlideDeck = Pick<Deck, 'id' | 'officialVersion'> & {
  lessonNumber: number
  madeForTitle?: string | null
  semver?: string | null
  approved?: boolean
  curationApprover?: string | null
  shownIsOfficial?: boolean
  canFavorite?: boolean
  /** The viewer can read two or more versions of it: offer Compare. */
  canCompare?: boolean
  favorite?: PresentationVersionSummary & { favoriteId: number }
  /** The current Official can differ from the version opened from a shared link. */
  official?: PresentationVersionSummary
  officialHref?: string
  /** The lesson plan version this presentation's files are made with, when not the one on screen: an
   *  emailed link names the version its file was made with (issue 654). */
  planVersionId?: number | null
  /** Its saved versions, as the Version history dialog lists them, and which one is Official. */
  history?: { versions: HistoryVersion[]; officialId: number | null }
}

/** A small slide on a stand, shared by the presentation controls and lesson row marker. */
export function SlidesIcon({ className = 'btn__icon' }: { className?: string }) {
  return (
    <svg
      className={className}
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
      <SlidesIcon className="btn__icon presentation-menu__icon" />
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

const DOWNLOADS = {
  pdf: {
    label: 'PDF',
    inlineLabel: 'PDF',
    ariaLabel: 'Download this presentation as PDF',
    extension: 'pdf',
    name: 'PDF',
  },
  pptx: {
    label: 'PPTX',
    inlineLabel: 'PowerPoint',
    ariaLabel: 'Download this presentation as PPTX',
    extension: 'pptx',
    name: 'PowerPoint',
  },
  aids: {
    label: '.zip',
    inlineLabel: 'Teacher aids',
    ariaLabel: 'Download teacher aids (.zip)',
    extension: 'zip',
    name: 'teacher aids',
  },
} as const

type DownloadFormat = keyof typeof DOWNLOADS

function PresentationDownload({
  format,
  inline = false,
  preparing,
  favorite = false,
  download,
}: {
  format: DownloadFormat
  inline?: boolean
  preparing?: boolean
  favorite?: boolean
  download: (format: DownloadFormat) => Promise<string | undefined>
}) {
  const item = DOWNLOADS[format]
  const accessibleLabel = favorite
    ? `Download your favourite as ${item.inlineLabel}`
    : inline && format === 'pptx'
      ? 'Download this presentation as PowerPoint'
      : item.ariaLabel
  // Each button clears its error when the menu closes or the teacher retries this format.
  const [error, setError] = useState<string>()
  const onClick = async () => {
    if (preparing) return
    setError(undefined)
    setError(await download(format))
  }

  return (
    <>
      <MenuFormatButton
        // While it reads "Preparing…", that is the button's name too, so the state is announced.
        label={preparing ? undefined : accessibleLabel}
        aria-disabled={preparing || undefined}
        onClick={() => void onClick()}
      >
        {preparing ? 'Preparing…' : inline ? item.inlineLabel : item.label}
      </MenuFormatButton>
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
  inline = false,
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
  /** Readers who cannot edit use a box inside the opened lesson. */
  inline?: boolean
}) {
  const { open, setOpen, wrapRef, triggerRef, panelRef } = useAnchoredMenu(initiallyOpen)
  const filesPlanVersionId = deck.planVersionId ?? planVersionId
  // Which format the open compose form will send; `null` means the form is closed.
  const [emailFormat, setEmailFormat] = useState<'pdf' | 'pptx' | null>(null)
  // Keep pending downloads busy even if the teacher closes and reopens the panel.
  const [preparing, setPreparing] = useState<Record<string, boolean>>({})
  const [historyOpen, setHistoryOpen] = useState(false)
  const { history } = deck
  const historyLabels = useMemo(() => choiceLabels(history?.versions ?? [], 'Version '), [history])
  const { id, lessonNumber, madeForTitle, semver, favorite } = deck
  const { smtpEnabled = false, mode = 'standard', canDiscuss = false } = sharing
  const officialId = relId(deck.officialVersion)
  const deckQuery = officialId == null ? '' : `&deckVersion=${officialId}`
  const url = `/api/decks/${id}/download?planVersion=${filesPlanVersionId}${deckQuery}`
  const name = `Lesson ${lessonNumber} presentation`
  const showEdit = canEdit && officialId != null
  const showEmail = smtpEnabled && showsAction(mode, 'emailDocuments')
  const showMessage = officialId != null
  const showForum = showMessage && canDiscuss
  // The same item and dialog as the presentation viewer's More menu.
  const showHistory = officialId != null && (history?.versions.length ?? 0) > 0
  const download = async (format: DownloadFormat, favoriteVersion?: number) => {
    const { extension } = DOWNLOADS[format]
    const key = favoriteVersion == null ? format : `${favoriteVersion}:${format}`
    const downloadUrl =
      favoriteVersion == null
        ? url
        : `/api/decks/${id}/download?deckVersion=${favoriteVersion}&planVersion=${planVersionId}`
    setPreparing((current) => ({ ...current, [key]: true }))
    let errorMessage = 'Try again.'
    try {
      const filename = `lesson-${lessonNumber}-${format === 'aids' ? 'teacher-aids' : 'presentation'}.${extension}`
      await downloadDirect(`${downloadUrl}&as=${format}`, filename, {
        onState: (state, message) => {
          if (state === 'error' && message) errorMessage = message
        },
      })
    } catch {
      return errorMessage
    } finally {
      setPreparing((current) => ({ ...current, [key]: false }))
    }
  }
  const openEmail = (format: 'pdf' | 'pptx') => {
    setOpen(false)
    setEmailFormat(format)
  }

  const titleNote = madeForTitle && (
    <p className="share-menu__note">
      This presentation was made for “{madeForTitle}”. The lesson plan has changed since.
    </p>
  )

  const star = (versionId: number, favoriteId: number | null) => (
    <FavoriteToggle
      key={versionId}
      target="deckVersion"
      versionId={versionId}
      favoriteId={favoriteId}
      showLabel
    />
  )
  const currentStar =
    deck.canFavorite &&
    officialId != null &&
    star(officialId, favorite?.id === officialId ? favorite.favoriteId : null)
  const favoriteDetails = favorite && (
    <>
      {favorite.id !== officialId && (
        <MenuFormatRow label={`Your favourite: version ${favorite.semver}`}>
          {(['pdf', 'pptx'] as const).map((format) => (
            <PresentationDownload
              key={`${favorite.id}:${format}`}
              format={format}
              inline
              favorite
              preparing={preparing[`${favorite.id}:${format}`]}
              download={(format) => download(format, favorite.id)}
            />
          ))}
          {star(favorite.id, favorite.favoriteId)}
        </MenuFormatRow>
      )}
      {deck.officialHref && (
        <NewerOfficialPresentationNotice
          favorite={favorite}
          official={deck.official}
          href={deck.officialHref}
          className="share-menu__note"
        />
      )}
    </>
  )

  const approvalLabel = deck.approved && (
    <p>
      {deck.shownIsOfficial && <strong className="official-tag">Official</strong>}
      <CurationApprovalLabel approver={deck.curationApprover} />
    </p>
  )
  if (inline) {
    return (
      <div id={`lesson-${lessonNumber}-presentation`} className="disc-notice lesson-presentation">
        <div className="lesson-presentation__actions">
          <strong className="lesson-presentation__title">
            <SlidesIcon />
            {name}
          </strong>
          <div className="lesson-presentation__downloads">
            <PresentationDownload
              inline
              format="pdf"
              preparing={preparing.pdf}
              download={download}
            />
            <PresentationDownload
              inline
              format="pptx"
              preparing={preparing.pptx}
              download={download}
            />
            <PresentationDownload
              inline
              format="aids"
              preparing={preparing.aids}
              download={download}
            />
          </div>
          {currentStar}
          {showMessage && (
            <Link href={`/messages?deckVersion=${officialId}`}>Message a colleague about it</Link>
          )}
        </div>
        {approvalLabel}
        {titleNote}
        {favoriteDetails}
      </div>
    )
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
          {approvalLabel}
          {showEdit && (
            <MenuGroup>
              <a
                className="btn btn--primary"
                href={editVersionHref({
                  collection: deckSeries.versions,
                  versionId: officialId,
                  planVersion: filesPlanVersionId,
                })}
              >
                Edit presentation
              </a>
            </MenuGroup>
          )}
          {deck.canCompare && (
            <MenuGroup>
              <Link className="btn" href={comparePath(deckSeries, id)}>
                Compare
              </Link>
            </MenuGroup>
          )}
          {showHistory && (
            <MenuGroup>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setOpen(false)
                  setHistoryOpen(true)
                }}
              >
                Version history
              </button>
            </MenuGroup>
          )}
          <MenuGroup label="Download">
            <MenuFormatRow label="Presentation">
              <PresentationDownload format="pdf" preparing={preparing.pdf} download={download} />
              <PresentationDownload format="pptx" preparing={preparing.pptx} download={download} />
            </MenuFormatRow>
            <MenuFormatRow label="Teacher aids">
              <PresentationDownload format="aids" preparing={preparing.aids} download={download} />
            </MenuFormatRow>
            {titleNote}
          </MenuGroup>
          {(currentStar || favoriteDetails) && (
            // Its own group, not inside Download: a star is not a download format, and screen readers
            // announce everything in the Download group as one.
            <MenuGroup>
              {currentStar}
              {favoriteDetails}
            </MenuGroup>
          )}
          {showEmail && (
            <MenuGroup label="Email">
              <MenuFormatRow label="Presentation">
                <MenuFormatButton
                  label="Email this presentation as PDF"
                  onClick={() => openEmail('pdf')}
                >
                  PDF
                </MenuFormatButton>
                <MenuFormatButton
                  label="Email this presentation as PPTX"
                  onClick={() => openEmail('pptx')}
                >
                  PPTX
                </MenuFormatButton>
              </MenuFormatRow>
            </MenuGroup>
          )}
          {showMessage && (
            <MenuGroup label="Discuss">
              <Link href={`/messages?deckVersion=${officialId}`}>Message a colleague</Link>
              {showForum && (
                <Link href={`/discuss/new?deckVersion=${officialId}`}>
                  Start a forum discussion…
                </Link>
              )}
            </MenuGroup>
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
      {historyOpen && history && officialId != null && (
        <VersionHistory
          versions={history.versions}
          labels={historyLabels}
          currentId={officialId}
          officialId={history.officialId}
          href={(versionId) =>
            editVersionHref({
              collection: deckSeries.versions,
              versionId,
              edit: false,
              planVersion: filesPlanVersionId,
            })
          }
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </span>
  )
}

/**
 * One row per presentation when the lesson preview fails. The downloads and the editor still
 * work, and each fallback row carries its lesson's `lesson-<n>` anchor.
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
    <ul className={canEdit ? 'presentation-list' : 'lesson-presentation-list'}>
      {decks.map((deck) => (
        // The lesson row's own anchor, so a presentation link (`#lesson-<n>`) still lands on the open
        // menu here; there are no lesson rows to carry it (issue 654 review R7).
        <li key={deck.id} id={`lesson-${deck.lessonNumber}`}>
          {canEdit && <span className="presentation-list__title">Lesson {deck.lessonNumber}</span>}
          <PresentationMenu
            key={presentationMenuKey(planVersionId, deck, deck.id === openDeckId)}
            planVersionId={planVersionId}
            deck={deck}
            subStrandName={subStrandName}
            canEdit={canEdit}
            inline={!canEdit}
            sharing={sharing}
            initiallyOpen={canEdit && deck.id === openDeckId}
          />
        </li>
      ))}
    </ul>
  )
}
