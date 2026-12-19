'use client'

/**
 * Whole-version downloads and sharing, plus the supporting documents. Bundle downloads close the
 * menu and report progress beside its trigger. Per-document downloads keep their inline status.
 */
import React, { useState } from 'react'
import Link from 'next/link'

import { downloadExport, downloadFile, type ExportState } from '@/components/exportClient'
import DocButtons from '@/components/DocButtons'
import SupportingFileDownload from '@/components/SupportingFileDownload'
import type { SupportingFileLink } from '@/lib/supportingFiles'
import { useAnchoredMenu } from '@/components/useAnchoredMenu'
import { DELIVERABLE_LABELS, secondaryDeliverables } from '@/generator/deliverables'
import type { DeliverableTag } from '@/generator/exportArtifacts'
import EmailModal, { FORMAT_LABEL, type EmailFormat } from './EmailModal'
import MenuHeading from './MenuHeading'
import { MenuFormatButton, MenuFormatRow, MenuGroup } from './MenuLayout'
import { SlidesIcon } from './PresentationMenu'
import { showsAction, type InterfaceMode } from '@/lib/advancedTools'
import { EMAIL_ATTACHMENT_LIMIT_TEXT } from '@/lib/emailAddress'

export default function ShareMenu({
  planId,
  versionId,
  subStrandName,
  semver,
  deliverables = [],
  supportingFiles = [],
  canDiscuss = false,
  smtpEnabled = false,
  hasPresentations = false,
  mode = 'standard',
  simple = false,
}: {
  planId: number
  versionId: number
  /** The lesson plan's sub-strand name: the menu's heading (`MenuHeading`). */
  subStrandName: string
  /** Shown in the heading to identify the version being shared. */
  semver?: string | null
  /** This version's documents, used for the per-document rows. */
  deliverables?: DeliverableTag[]
  supportingFiles?: SupportingFileLink[]
  /** Offer "Start a forum discussion…" — only while the forum is switched on (§16.1 entry points). */
  canDiscuss?: boolean
  /** Hide email-a-doc when SMTP is not configured — mirrors the server-side gate in emailVersion.ts. */
  smtpEnabled?: boolean
  /** The version has Official presentations: offer them all as one .zip (issue 653). */
  hasPresentations?: boolean
  /** Standard / Advanced tools: Email is an advanced action. */
  mode?: InterfaceMode
  /** Readers who cannot edit see More and a separate presentation download menu. */
  simple?: boolean
}) {
  // ⚑ THE PRIMARY LESSON PLAN IS FILTERED OUT HERE (2026-08-30), and this is the SAME split the
  // catalogue row has always used (its `DocStrip` disclosure): the lesson page's action bar now renders
  // the Lesson plan's own PDF/Word, so listing it again three centimetres below would put the
  // identical pair of buttons on screen twice. `deliverables.ts`'s header names this exact hazard —
  // the primary/secondary split exists so that surfacing the primary on one surface cannot
  // "double-render or drop a document" on the other. Surfacing it without filtering here was the
  // one-sided half of that move.
  const supporting = secondaryDeliverables(deliverables)
  // Open/close, outside click, Escape and the panel's placement: shared with the Presentation menu.
  const { open, setOpen, wrapRef, triggerRef, panelRef } = useAnchoredMenu()
  const {
    open: presentationsOpen,
    setOpen: setPresentationsOpen,
    wrapRef: presentationsWrapRef,
    triggerRef: presentationsTriggerRef,
    panelRef: presentationsPanelRef,
  } = useAnchoredMenu()

  // Download-all state (was DownloadButtons): one export at a time is plenty for a menu flow.
  const [exportState, setExportState] = useState<ExportState>('idle')
  const [exportMessage, setExportMessage] = useState<string>()
  const exporting = exportState === 'preparing' || exportState === 'downloading'

  // Which format the open compose form will send; `null` means the form is closed.
  const [emailFormat, setEmailFormat] = useState<EmailFormat | null>(null)
  // The form sends every presentation as one .zip instead of the lesson plan (issue 654).
  const [emailPresentations, setEmailPresentations] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const onDownloadAll = (as: 'docx' | 'pdf') => {
    startDownload((opts) =>
      downloadExport(`/api/lesson-bundle-versions/${versionId}/export?as=${as}`, opts),
    )
  }
  // Every Official presentation shown on the page, as one .zip (issue 653).
  const onDownloadPresentations = (as: 'pdf' | 'pptx') =>
    startDownload((opts) =>
      downloadFile(`/api/lesson-plan-presentations/${versionId}?as=${as}`, opts),
    )
  // The download-all rows share one busy state: one export at a time, shown as "Preparing…".
  const startDownload = (
    download: (opts: { onState: (s: ExportState, message?: string) => void }) => Promise<void>,
  ) => {
    if (exporting) return
    setOpen(false)
    setPresentationsOpen(false)
    setNote(null)
    setError(null)
    download({
      onState: (s, message) => {
        setExportState(s)
        setExportMessage(s === 'preparing' ? message : undefined)
        if (s === 'error' && message) setError(message)
      },
    }).catch(() => {
      /* state/error already surfaced via onState */
    })
  }

  const openEmail = (format: EmailFormat, presentations = false) => {
    setOpen(false)
    setNote(null)
    setError(null)
    setEmailPresentations(presentations)
    setEmailFormat(format)
  }

  const busyText =
    exportState === 'preparing'
      ? (exportMessage ?? 'Preparing…')
      : exportState === 'downloading'
        ? 'Downloading…'
        : null

  const documentsZip = (
    <MenuFormatRow label={simple ? 'Everything, in one ZIP' : 'All documents'}>
      <MenuFormatButton
        label="Download all documents as PDF"
        disabled={exporting}
        onClick={() => onDownloadAll('pdf')}
      >
        PDF
      </MenuFormatButton>
      <MenuFormatButton
        label="Download all documents as Word"
        hideOnPhone
        disabled={exporting}
        onClick={() => onDownloadAll('docx')}
      >
        Word
      </MenuFormatButton>
    </MenuFormatRow>
  )
  const presentationFormats = hasPresentations && (
    <>
      <MenuFormatButton
        label="Download all presentations as PDF"
        disabled={exporting}
        onClick={() => onDownloadPresentations('pdf')}
      >
        PDF
      </MenuFormatButton>
      <MenuFormatButton
        label={`Download all presentations as ${simple ? 'PowerPoint' : 'PPTX'}`}
        disabled={exporting}
        onClick={() => onDownloadPresentations('pptx')}
      >
        {simple ? 'PowerPoint' : 'PPTX'}
      </MenuFormatButton>
    </>
  )

  const shareMenu = (
    <span className="share-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn"
        aria-expanded={open}
        onClick={() => {
          setNote(null)
          setError(null)
          setOpen((v) => !v)
        }}
      >
        {simple ? 'More ▾' : 'Share ▾'}
      </button>
      {open && (
        <div className="share-menu" ref={panelRef}>
          <MenuHeading
            subStrandName={subStrandName}
            left={simple ? undefined : 'Lesson plan'}
            semver={semver}
          />
          <MenuGroup label={simple ? 'Other documents' : 'Download'}>
            {!simple && documentsZip}
            {!simple && hasPresentations && (
              <MenuFormatRow label="All presentations">{presentationFormats}</MenuFormatRow>
            )}
            {supportingFiles.map((file) => (
              <div className="share-menu__row" key={file.id}>
                <span>
                  <SupportingFileDownload file={file} />
                </span>
              </div>
            ))}
            {supporting.map((tag) => (
              <MenuFormatRow
                key={tag}
                label={DELIVERABLE_LABELS[tag]}
                tone={simple ? 'normal' : 'muted'}
              >
                <DocButtons
                  versionId={versionId}
                  tag={tag}
                  documentName={DELIVERABLE_LABELS[tag]}
                />
              </MenuFormatRow>
            ))}
            {simple && documentsZip}
          </MenuGroup>
          {smtpEnabled && showsAction(mode, 'emailDocuments') && (
            <MenuGroup label="Email">
              <MenuFormatRow label="All documents">
                <MenuFormatButton
                  label="Email all documents as PDF"
                  onClick={() => openEmail('pdf')}
                >
                  PDF
                </MenuFormatButton>
                <MenuFormatButton
                  label="Email all documents as Word"
                  onClick={() => openEmail('docx')}
                >
                  Word
                </MenuFormatButton>
              </MenuFormatRow>
              {hasPresentations && (
                <MenuFormatRow label={simple ? 'Presentations' : 'All presentations'}>
                  <MenuFormatButton
                    label="Email all presentations as PDF"
                    onClick={() => openEmail('pdf', true)}
                  >
                    PDF
                  </MenuFormatButton>
                  <MenuFormatButton
                    label="Email all presentations as PPTX"
                    onClick={() => openEmail('pptx', true)}
                  >
                    PPTX
                  </MenuFormatButton>
                </MenuFormatRow>
              )}
            </MenuGroup>
          )}
          <MenuGroup label={simple ? 'Send to a colleague' : 'Discuss'}>
            <Link href={`/messages?plan=${planId}&version=${versionId}`}>Message a colleague</Link>
            {canDiscuss && (
              <Link href={`/discuss/new?version=${versionId}`}>Start a forum discussion…</Link>
            )}
          </MenuGroup>
        </div>
      )}
      {busyText && (
        <span role="status" className="muted">
          {busyText}
        </span>
      )}
      {note && (
        <span role="status" className="muted">
          {note}
        </span>
      )}
      {error && (
        <span role="alert" className="inline-error">
          {error}
        </span>
      )}

      {emailFormat && (
        <EmailModal
          versionId={versionId}
          format={emailFormat}
          {...(emailPresentations
            ? {
                url: `/api/lesson-plan-presentations/${versionId}/email`,
                title: `Email all presentations — ${FORMAT_LABEL[emailFormat]}`,
                description: (
                  <>
                    Send every presentation in this lesson plan (a .zip of{' '}
                    {FORMAT_LABEL[emailFormat]} files) to any email address — your own, or a
                    colleague&apos;s. If the .zip is {EMAIL_ATTACHMENT_LIMIT_TEXT} or more, the
                    email carries a sign-in link to each presentation instead.
                  </>
                ),
              }
            : {})}
          onClose={() => setEmailFormat(null)}
          onSent={(addr) => {
            setNote(
              emailPresentations
                ? `Sending the presentations (${FORMAT_LABEL[emailFormat]}) to ${addr}…`
                : `Sending ${FORMAT_LABEL[emailFormat]} to ${addr}…`,
            )
            setEmailFormat(null)
          }}
        />
      )}
    </span>
  )

  if (!simple || !hasPresentations) return shareMenu

  return (
    <>
      <span className="share-wrap" ref={presentationsWrapRef}>
        <button
          ref={presentationsTriggerRef}
          type="button"
          className="btn"
          aria-expanded={presentationsOpen}
          onClick={() => setPresentationsOpen((value) => !value)}
        >
          <SlidesIcon />
          <span className="all-presentations__desktop">All presentations ▾</span>
          <span className="all-presentations__phone">Presentations ▾</span>
        </button>
        {presentationsOpen && (
          <div className="share-menu all-presentations__menu" ref={presentationsPanelRef}>
            {presentationFormats}
          </div>
        )}
      </span>
      {shareMenu}
    </>
  )
}
