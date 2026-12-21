'use client'

/**
 * The restore offer — what a teacher sees when unsaved work from a previous session is waiting.
 *
 * Continue editing offers the draft for review (SPEC §5). Save as new version from the bar can
 * restore the exact draft the teacher just confirmed in that tab.
 *
 * ⚑ **A stale or schema-mismatched capture is READ-ONLY here — there is no Restore button at all,
 * not a disabled one.** `baseUpdatedAt` mismatch means the source version moved under the capture,
 * so the row ids the overlay is keyed on may no longer mean what they meant; `schemaVersion`
 * mismatch means the field shape changed. Applying either could land prose on the wrong row. The
 * content is still shown in full so it can be read and copied out, because discarding keystrokes the
 * user really typed would defeat the point of capturing them. ⚑ It is also the one path that shows
 * PLAIN captured text rather than a diff — see `restoreDiff` for why a diff would corrupt that copy.
 *
 * ⚑ **Each listed field shows its CHANGE, word level** (operator suggestion 2026-08-23), using the same
 * engine and the same red/green vocabulary as the version-compare page. Listing only the changed fields
 * was the previous step; without the diff a teacher still had to scan a whole paragraph to find the
 * edit inside it. `restoreDiff` holds the reasoning and the safety argument for the injection.
 *
 * Presentational, like `Indicator`: it renders an offer and reports which button was pressed. Which
 * captures are restorable is decided by `offerKind` in `protocol.ts`, so this file can never become a
 * second place where that question is answered.
 */
import { Button } from '@payloadcms/ui'
import React, { useId, useMemo, useState } from 'react'

import Modal from '../Modal'
import type { CaptureMap } from '../../lib/editRecovery/projection'
import type { DraftCombineSuggestion } from '../../lib/editRecovery/draftCombineSuggestion'
import type { OfferedCapture } from './protocol'
import { RENDER_NOTE, renderOf } from './restoreDiff'
import { groupsOf } from './restoreGroups'

export const DISCARD_FAILED =
  'Your draft could not be discarded. Try again, or discard it in Manage under Your drafts.'

export function EditRecoveryRestorePrompt({
  capture,
  exitHref,
  anchors,
  saved,
  readOnly,
  busy,
  newerVersion,
  warning,
  onRestore,
  onExit,
  onDiscard,
}: {
  capture: OfferedCapture
  exitHref: string
  /**
   * `captureAnchors(liveDocument)` — how each capture key is named and ordered.
   *
   * Passed in rather than derived here because it needs the LIVE form document, which only the
   * editor has, and because the key format belongs to `projection.ts`.
   */
  anchors: { key: string; heading: string }[]
  /**
   * `projectCapture(savedDocumentData)` — the SAVED prose, so the panel can list only what differs.
   *
   * ⚑ Without it this listed the whole lesson plan. A capture is a full snapshot (`projectCapture`
   * walks the document and never diffs), so "everything captured" and "everything in the plan" are
   * the same list, and the few fields the teacher actually changed were buried in it.
   */
  saved: CaptureMap
  /** `offerKind(capture) === 'readOnly'` — stale or schema-mismatched, so it may be read, not applied. */
  readOnly: boolean
  busy: boolean
  newerVersion?: { source: string; newer: string; kind: DraftCombineSuggestion['kind'] }
  warning?: string | null
  onRestore: () => void
  /**
   * "Exit edit mode": leave the editor with the draft untouched (2026-10-18; was "Decide later").
   * Also what Escape and a backdrop click do.
   */
  onExit: () => void
  /** Resolves false when the draft could not be discarded; the prompt then stays open and says so. */
  onDiscard: () => Promise<boolean>
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [discardFailed, setDiscardFailed] = useState(false)
  const exitNoteId = useId()
  // Both inputs are stable for the life of the offer — the capture came off one response and the
  // anchors were sampled once when the phase opened — so this recomputes only when the offer changes,
  // and the prose list stops being re-reconciled on every unrelated re-render.
  //
  // ⚑ The DIFF is computed in here too, not at render. It is synchronous CPU over the changed region,
  // and this panel re-renders on every `busy` flip — so outside the memo a restore would re-diff every
  // field to draw one button label.
  const groups = useMemo(
    () =>
      groupsOf(capture, anchors, saved).map((group) => ({
        ...group,
        lines: group.lines.map((line) => ({
          field: line.field,
          render: renderOf(line.was, line.now, readOnly),
        })),
      })),
    [capture, anchors, saved, readOnly],
  )

  // Escape and the backdrop leave edit mode from either step. Cancel returns to the draft.
  const exit = () => {
    if (!busy && !discarding) onExit()
  }

  // On success the offer closes and this prompt unmounts; only a failure needs drawing (#1056).
  // A failure returns to the draft itself, which the hook has re-read from the server: if another
  // tab changed it, the teacher sees the new text before confirming another discard.
  const discard = async () => {
    setDiscarding(true)
    setDiscardFailed(false)
    const discarded = await onDiscard().catch(() => false)
    if (!discarded) {
      setDiscardFailed(true)
      setDiscarding(false)
      setConfirmDiscard(false)
    }
  }

  if (confirmDiscard) {
    return (
      <Modal key="discard" title="Discard your draft? This can't be undone." onClose={exit}>
        <div className="modal__actions modal__actions--pair">
          <Button
            buttonStyle="secondary"
            size="small"
            onClick={() => setConfirmDiscard(false)}
            disabled={discarding}
          >
            Cancel
          </Button>
          <Button
            buttonStyle="error"
            size="small"
            onClick={() => void discard()}
            disabled={discarding}
          >
            {discarding ? 'Discarding…' : 'Discard draft'}
          </Button>
        </div>
      </Modal>
    )
  }

  const capturedAt = new Date(capture.capturedAt)
  const hasDate = Number.isFinite(capturedAt.getTime())
  const shortDate = hasDate
    ? capturedAt.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: capturedAt.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
      })
    : null

  return (
    <Modal
      key="offer"
      title={shortDate ? `You have a draft from ${shortDate}.` : 'You have a draft.'}
      onClose={exit}
      className="lp-restore"
    >
      {/* ⚑ `capturedAt`, NOT `baseUpdatedAt`. The latter is the source version's mtime and would tell
          a teacher their afternoon's work was captured whenever the plan was last saved.
          A real `<time>`: the rendered text is a LOCALE string, so `dateTime` is the only form of this
          value a test — or anything else — can read back without guessing at the browser's locale. */}
      <p className="modal__body" hidden={!hasDate}>
        {hasDate && (
          <>
            Saved at{' '}
            <time dateTime={capture.capturedAt}>
              {capturedAt.toLocaleTimeString(undefined, { timeStyle: 'short' })}
            </time>
            .
          </>
        )}
      </p>
      {discardFailed && (
        <p className="lp-restore__warn" role="alert">
          {DISCARD_FAILED}
        </p>
      )}
      {warning && (
        <p className="lp-restore__warn" role="alert">
          {warning}
        </p>
      )}

      {!readOnly && !capture.combineContext && newerVersion && (
        <p className="modal__body">
          {newerVersion.kind === 'release'
            ? `There's a newer ARES release, version ${newerVersion.newer}. To bring your changes onto it, save your draft as a version, then combine it with ${newerVersion.newer}.`
            : `Version ${newerVersion.newer} builds on version ${newerVersion.source}. To bring your changes together, save your draft as a version, then combine it with ${newerVersion.newer}.`}
        </p>
      )}

      {readOnly && (
        <p className="lp-restore__warn">
          {capture.stale
            ? 'This lesson plan has been saved by someone since your draft was saved, so it cannot be put back automatically.'
            : 'Your draft was saved by an older version of the editor, so it cannot be put back automatically.'}{' '}
          You can read and copy it here — the list below is what differs from the version saved now,
          so it may include someone else&apos;s edits.
        </p>
      )}

      {!readOnly && groups.length > 0 && (
        <p className="lp-restore__key">
          <strong className="lp-restore__key-create">Green</strong> shows your draft; struck through{' '}
          <strong className="lp-restore__key-delete">red</strong> shows the saved version.
        </p>
      )}
      <p className="modal__body">It&apos;s also in Manage, under Your drafts.</p>

      <div className="lp-restore__body">
        {groups.length === 0 ? (
          // Reached when the capture matches what is already stored — usually because the session
          // ended after a save. Nothing to list is the honest answer, and far better than the whole
          // document.
          <p className="modal__body">Nothing in your draft differs from the saved version.</p>
        ) : (
          groups.map((group) => (
            <section key={group.id} className="lp-restore__group">
              <h3 className="lp-restore__heading">{group.heading}</h3>
              <dl className="lp-restore__list">
                {group.lines.map(({ field, render }) => (
                  <React.Fragment key={field}>
                    <dt>{field}</dt>
                    {/* Safe to inject: `unifiedDiff` escapes the prose before the engine sees it, so
                        the only markup is the engine's own annotation spans. `restoreDiff` carries
                        the reasoning, the probe behind it, and why the other three kinds exist. */}
                    {render.kind === 'diff' ? (
                      <dd dangerouslySetInnerHTML={{ __html: render.html }} />
                    ) : render.kind === 'plain' ? (
                      <dd>{render.text}</dd>
                    ) : (
                      <dd>
                        {/* ⚑ Three different statements, because they mean different things to a
                            teacher: the field is cleared, its paragraphs moved (a real change to the
                            generated document, which the diff engine cannot draw), or only invisible
                            spacing differs. `restoreDiff` has the measurements. */}
                        <em className="lp-restore__note">{RENDER_NOTE[render.kind]}</em>
                      </dd>
                    )}
                  </React.Fragment>
                ))}
              </dl>
            </section>
          ))
        )}
      </div>

      <div className="modal__actions">
        {!readOnly && (
          <Button buttonStyle="primary" size="small" onClick={onRestore} disabled={busy}>
            {busy ? 'Opening…' : 'Edit my draft'}
          </Button>
        )}
        <Button
          buttonStyle="error"
          size="small"
          onClick={() => setConfirmDiscard(true)}
          disabled={busy}
        >
          Discard draft and edit original
        </Button>
      </div>
      <p className="lp-restore__exit">
        <a
          href={busy ? undefined : exitHref}
          aria-disabled={busy || undefined}
          aria-describedby={exitNoteId}
          onClick={(event) => {
            event.preventDefault()
            exit()
          }}
        >
          Exit edit mode
        </a>{' '}
        <span id={exitNoteId}>Your draft stays saved.</span>
      </p>
    </Modal>
  )
}
