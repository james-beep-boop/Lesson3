'use client'

/**
 * Per-document PDF / Word buttons for one deliverable (teacher-first T2, DECISIONS 2026-07-08).
 * PDF opens in a NEW TAB (the endpoint serves it `Content-Disposition: inline`); Word saves to disk
 * (`attachment`). Both first ensure the (version, kind) artifact cache is warm — a no-op for
 * pre-warmed Officials, a short "Preparing…" for anything cold — and both then hand delivery to
 * `exportClient`, so neither navigates the page the reader is on.
 *
 * ⚑ WORD NO LONGER NAVIGATES. It used to point a bare anchor at the `attachment` URL and rely on the
 * browser aborting the resulting navigation; iOS Safari does not, which dropped a phone reader out
 * of the app when they pressed Back. See `downloadPreparedDocument`.
 *
 * Popup-blocker note: the PDF tab is opened SYNCHRONOUSLY in the click handler (allowed), shows a
 * small "Preparing…" note while the cache warms, then navigates to the document. On failure the
 * tab is closed and the error surfaces inline instead.
 *
 * `variant` changes ONLY the button chrome, never the behaviour — the point of reusing this
 * component on the lesson page's action bar is that the export dance stays in exactly one place:
 *   - `quiet` (default) — the D4 neutral-until-hover pills on catalogue rows and in the Share menu.
 *   - `toolbar` — full-size `.btn`, sized to sit beside Edit / Make Official / Share ▾ in
 *     `.export-bar`; also tags the wrapper `doc-buttons--toolbar`, which is where that bar's
 *     spacing and its group divider live (see `styles.css`).
 */
import React, { useState } from 'react'

import { downloadPreparedDocument, openPreparedPdfInNewTab, type ExportState } from './exportClient'
import type { DeliverableTag } from '@/generator/exportArtifacts'

type Kind = 'docx' | 'pdf'

export default function DocButtons({
  versionId,
  tag,
  variant = 'quiet',
  documentName,
}: {
  versionId: number
  tag: DeliverableTag
  variant?: 'quiet' | 'toolbar'
  /** Name the document in the lesson menu, where several pairs share the same visible labels. */
  documentName?: string
}) {
  const [busy, setBusy] = useState<Kind | null>(null)
  const [status, setStatus] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const onState = (state: ExportState, message?: string) =>
    setStatus(state === 'preparing' ? message : undefined)

  const exportUrl = (kind: Kind) => `/api/lesson-bundle-versions/${versionId}/export?as=${kind}`
  const docUrl = (kind: Kind) =>
    `/api/lesson-bundle-versions/${versionId}/export/doc?doc=${tag}&as=${kind}`

  const openPdf = async () => {
    if (busy) return
    setBusy('pdf')
    setError(null)
    try {
      await openPreparedPdfInNewTab(exportUrl('pdf'), docUrl('pdf'), { onState })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the PDF.')
    } finally {
      setBusy(null)
      setStatus(undefined)
    }
  }

  const downloadWord = async () => {
    if (busy) return
    setBusy('docx')
    setError(null)
    try {
      await downloadPreparedDocument(exportUrl('docx'), docUrl('docx'), { onState })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download the document.')
    } finally {
      setBusy(null)
      setStatus(undefined)
    }
  }

  // ⚑ THE `.btn` PREFIX AND THE `.doc-buttons` WRAPPER ARE LOAD-BEARING in both variants: the
  // phone Word-hiding rule matches `.doc-buttons .btn.doc-buttons__word`, so a variant that dropped
  // either would silently re-show Word at 375px. See `buttonSystem.spec.ts`, which pins all three
  // rendered shapes.
  // ⚑ BOTH CLASSES ARE COMPUTED HERE, NOT INLINE IN `className={…}`. `classNameStyles.spec.ts`
  // reads every string literal inside a className expression — a `variant === 'toolbar'` test
  // written in the attribute makes it demand a `.toolbar` rule that should not exist.
  const toolbar = variant === 'toolbar'
  const btn = toolbar ? 'btn' : 'btn btn--quiet btn--compact'
  // On the lesson page's action row PDF is the one filled button (interface refinement 2026-11-10):
  // it is what most teachers came for. Catalogue rows keep their quiet pair.
  const pdfBtn = toolbar ? 'btn btn--primary' : btn
  const wrap = toolbar ? 'doc-buttons doc-buttons--toolbar' : 'doc-buttons'
  // The lesson toolbar's PDF and Word carry the same download arrow (operator request 2026-11-10,
  // matching the agreed preview); catalogue rows stay text-only to keep their pills compact.
  const icon = toolbar ? <DownloadIcon /> : null

  return (
    <span className={wrap}>
      <button
        type="button"
        className={pdfBtn}
        disabled={busy !== null}
        aria-label={documentName && busy !== 'pdf' ? `Open ${documentName} as PDF` : undefined}
        aria-busy={busy === 'pdf'}
        onClick={openPdf}
      >
        {busy === 'pdf' ? 'Preparing…' : <>{icon}PDF</>}
      </button>
      {/* ⚑ `doc-buttons__word` EXISTS ONLY SO PHONES CAN DROP THIS ONE BUTTON — see the rule in
          `styles.css`. Both pills are otherwise identically classed, so there was nothing to target. */}
      <button
        type="button"
        className={`${btn} doc-buttons__word`}
        disabled={busy !== null}
        aria-label={
          documentName && busy !== 'docx' ? `Download ${documentName} as Word` : undefined
        }
        aria-busy={busy === 'docx'}
        onClick={downloadWord}
      >
        {busy === 'docx' ? 'Preparing…' : <>{icon}Word</>}
      </button>
      {status && (
        <span role="status" className="muted" style={{ maxWidth: 'min(12rem, 35vw)' }}>
          {status}
        </span>
      )}
      {error && (
        <span role="alert" className="inline-error">
          {error}
        </span>
      )}
    </span>
  )
}

/** Decorative download arrow (tray + arrow), drawn in the button's own text colour. The welcome tour's
 *  drawn toolbar uses it too, so its miniature buttons carry the same arrow. */
export function DownloadIcon() {
  return (
    <svg
      className="btn__icon"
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
      <path d="M12 4v11" />
      <path d="M7 10l5 5 5-5" />
      <path d="M5 19h14" />
    </svg>
  )
}
