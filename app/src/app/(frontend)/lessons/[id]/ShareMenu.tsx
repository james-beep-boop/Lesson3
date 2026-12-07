'use client'

/**
 * Share ▾ — the lesson page's home for WHOLE-VERSION share/export actions, and for the supporting
 * documents (declutter L2, 2026-07-15; per-document downloads folded in 2026-07-17 when the page's
 * Documents line was removed; the primary Lesson plan moved OUT to the action bar 2026-08-30, so
 * this is no longer the page's only home for downloads and the docblock no longer claims to be):
 * Download all as Word/PDF .zips (SPEC §9 two-phase export → `downloadExport`), every presentation
 * as one PDF or PowerPoint .zip when the version has any (issue 653), a per-document
 * PDF/Word list for the SUPPORTING documents (a DocStrip — same known-good buttons as the
 * catalogue rows; the Lesson plan's own pair lives on the action bar outside this menu), Email…
 * (SPEC §10 — the compose form is the composed `EmailModal`), and Message a colleague (§10
 * handoff link). Folding these behind one disclosure is what un-clutters the action bar. Every item
 * keeps its exact prior behaviour; what changed on 2026-08-30 is WHICH items are here, not how any
 * of them works.
 *
 * This stays a thin coordinator: it owns the disclosure + the download-all flow, and delegates the
 * email compose form to `EmailModal` and the per-document buttons to `DocStrip`/`DocButtons`
 * (which own their own busy/error state; the menu deliberately stays OPEN for those so their
 * inline "Preparing…" state is visible where the click happened).
 *
 * APG disclosure pattern (the app standard since D6): an aria-expanded button + a toggled panel in
 * plain tab order — not menu ARIA. Outside-click and Escape close it. Download progress and the
 * queued-email note surface as a small status line next to the button, since the menu closes on
 * selection.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Link from 'next/link'

import { downloadExport, downloadVersionJson, type ExportState } from '@/components/exportClient'
import DocStrip, { type SlideDeck } from '@/components/DocStrip'
import { secondaryDeliverables } from '@/generator/deliverables'
import type { DeliverableTag } from '@/generator/exportArtifacts'
import EmailModal, { type EmailFormat } from './EmailModal'
import { showsAction, type InterfaceMode } from '@/lib/advancedTools'
import { downloadFile } from '@/components/exportClient'

export default function ShareMenu({
  planId,
  versionId,
  semver,
  deliverables = [],
  slideDecks = [],
  canEditDecks = false,
  canDiscuss = false,
  smtpEnabled = false,
  hasPresentations = false,
  mode = 'standard',
}: {
  planId: number
  versionId: number
  /** Shown in the menu's footnote so "Download all" is unambiguous while browsing old versions. */
  semver?: string | null
  /** This version's documents — drives the per-document download list (empty → section omitted). */
  deliverables?: DeliverableTag[]
  slideDecks?: SlideDeck[]
  canEditDecks?: boolean
  /** Offer "Start a forum discussion…" — only while the forum is switched on (§16.1 entry points). */
  canDiscuss?: boolean
  /** Hide email-a-doc when SMTP is not configured — mirrors the server-side gate in emailVersion.ts. */
  smtpEnabled?: boolean
  /** The version has Official presentations: offer them all as one .zip (issue 653). */
  hasPresentations?: boolean
  /** Standard / Advanced tools (2026-10-20): Download as JSON and Email all are advanced. */
  mode?: InterfaceMode
}) {
  // ⚑ THE PRIMARY LESSON PLAN IS FILTERED OUT HERE (2026-08-30), and this is the SAME split the
  // catalogue row has always used (`DocStrip … condensed`): the lesson page's action bar now renders
  // the Lesson plan's own PDF/Word, so listing it again three centimetres below would put the
  // identical pair of buttons on screen twice. `deliverables.ts`'s header names this exact hazard —
  // the primary/secondary split exists so that surfacing the primary on one surface cannot
  // "double-render or drop a document" on the other. Surfacing it without filtering here was the
  // one-sided half of that move.
  const supporting = secondaryDeliverables(deliverables)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)

  // Download-all state (was DownloadButtons): one export at a time is plenty for a menu flow.
  const [exportState, setExportState] = useState<ExportState>('idle')
  const [exportMessage, setExportMessage] = useState<string>()
  const exporting = exportState === 'preparing' || exportState === 'downloading'

  // Which format the open compose form will send; `null` means the form is closed.
  const [emailFormat, setEmailFormat] = useState<EmailFormat | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [jsonBusy, setJsonBusy] = useState(false)

  // ⚑ WHICH EDGE THE PANEL HANGS FROM. Share ▾ is the last button on the action row, which sits at
  // the right (interface refinement 2026-11-10), so the panel opens leftwards from the button's
  // right edge (`.share-menu` is `right: 0`). If the row wraps and Share lands at the START of a
  // line, that would run off the other side, so the panel is measured before paint and hung from
  // the button's left edge instead. If neither edge fits, it is kept inside the gutters.
  // ⚑ MEASURED AGAINST `clientWidth`, NOT `100vw` (issue 621 review): `100vw` includes a classic
  // scrollbar, so a 288px panel at 320px started at x=-1 and the old "flip when left < 0" rule then
  // ran it far off the right. Both edges are checked, and the width is clamped to the usable width
  // minus the phone gutters.
  // ⚑ RE-PLACED ON EVERY RESIZE, not only on opening (issue 621 review): turning a phone with Share
  // open changes the usable width, and the landscape limits would run the panel off a 320px screen.
  // The styles are written to the element directly, because each pass first clears them to read the
  // panel's CSS width; a React `style` prop would skip re-applying a value it thinks is unchanged.
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    const wrap = wrapRef.current
    if (!open || !panel || !wrap) return
    const place = () => {
      panel.style.left = panel.style.right = panel.style.maxWidth = ''
      const viewport = document.documentElement.clientWidth
      const gutter =
        parseFloat(getComputedStyle(panel).getPropertyValue('--app-content-pad-sm')) || 16
      const maxWidth = viewport - 2 * gutter
      const width = Math.min(panel.offsetWidth, maxWidth)
      const { left, right } = wrap.getBoundingClientRect()
      let start = right - width // hang from Share's right edge
      if (start < 0) start = left // …or from its left edge
      if (start + width > viewport) start = Math.max(gutter, viewport - gutter - width) // …or fit
      panel.style.left = `${start - left}px`
      panel.style.right = 'auto'
      panel.style.maxWidth = `${maxWidth}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])
  // Outside click / Escape close the panel (same behaviour as the user menu's disclosure).
  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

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

  const onDownloadJson = () => {
    if (jsonBusy) return
    setNote(null)
    setError(null)
    setJsonBusy(true)
    const filename = `lesson-plan${semver ? `-v${semver}` : ''}.json`
    downloadVersionJson(versionId, filename)
      .then(() => setOpen(false))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'Could not download JSON.')
      })
      .finally(() => setJsonBusy(false))
  }

  const openEmail = (format: EmailFormat) => {
    setOpen(false)
    setNote(null)
    setError(null)
    setEmailFormat(format)
  }

  const busyText =
    exportState === 'preparing'
      ? (exportMessage ?? 'Preparing…')
      : exportState === 'downloading'
        ? 'Downloading…'
        : null

  return (
    <span className="share-wrap" ref={wrapRef}>
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        onClick={() => {
          setNote(null)
          setError(null)
          setOpen((v) => !v)
        }}
      >
        Share ▾
      </button>
      {open && (
        <div className="share-menu" ref={panelRef}>
          {/* Hidden at phone width with the per-document Word buttons — see `styles.css`. A .zip of
              .docx files is the least useful thing a phone can be handed. */}
          <button
            type="button"
            className="share-menu__word-zip"
            disabled={exporting}
            onClick={() => onDownloadAll('docx')}
          >
            Download all — Word (.zip)
          </button>
          <button type="button" disabled={exporting} onClick={() => onDownloadAll('pdf')}>
            Download all — PDF (.zip)
          </button>
          {showsAction(mode, 'downloadJson') && (
            <button type="button" disabled={jsonBusy} onClick={onDownloadJson}>
              {jsonBusy ? 'Downloading…' : 'Download as JSON'}
            </button>
          )}
          {hasPresentations && (
            <>
              <button
                type="button"
                disabled={exporting}
                onClick={() => onDownloadPresentations('pdf')}
              >
                Download all presentations — PDF (.zip)
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => onDownloadPresentations('pptx')}
              >
                Download all presentations — PowerPoint (.zip)
              </button>
            </>
          )}
          {/* Per-document downloads (2026-07-17, replacing the page's Documents line; narrowed to
              the SUPPORTING documents 2026-08-30 — see `supporting` above): one row per document,
              PDF opens a tab / Word downloads. These keep the menu OPEN (no onClick close): their
              busy state renders inline on the row. */}
          {(supporting.length > 0 || slideDecks.length > 0) && (
            <div className="share-menu__docs">
              <p className="share-menu__group-label">Download one document</p>
              <DocStrip
                versionId={versionId}
                tags={supporting}
                slideDecks={slideDecks}
                canEditDecks={canEditDecks}
              />
            </div>
          )}
          {/* Email entries only when SMTP is configured. Hidden (not disabled) when absent: a button
              that immediately says "not available" is worse UX than no button. The server gate in
              emailVersion.ts enforces the same condition for direct API callers. */}
          {/* Advanced tools AND email set up: the mode never reveals what cannot work. */}
          {smtpEnabled && showsAction(mode, 'emailDocuments') && (
            <>
              <button type="button" onClick={() => openEmail('docx')}>
                Email all — Word (.zip)…
              </button>
              <button type="button" onClick={() => openEmail('pdf')}>
                Email all — PDF (.zip)…
              </button>
            </>
          )}
          {/* Internal messaging handoff (§10): prefills compose with this plan+version as the link. */}
          <Link href={`/messages?plan=${planId}&version=${versionId}`}>Message a colleague</Link>
          {/* Forum handoff (discussions §16.1): opens Start a discussion with this version referenced. */}
          {canDiscuss && (
            <Link href={`/discuss/new?version=${versionId}`}>Start a forum discussion…</Link>
          )}
          <p className="share-menu__note">
            Everything here acts on this version{semver ? ` (${semver})` : ''}.
          </p>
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
          onClose={() => setEmailFormat(null)}
          onSent={(addr) => {
            setNote(`Sending ${emailFormat === 'pdf' ? 'PDF' : 'Word'} to ${addr}…`)
            setEmailFormat(null)
          }}
        />
      )}
    </span>
  )
}
