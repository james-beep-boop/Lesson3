'use client'

import React, { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { wireErrorMessage } from '@/lib/wireError'
import Modal from '../Modal'
import { useAnchoredMenu } from '../useAnchoredMenu'

type Target =
  | {
      kind: 'topic'
      id: number
      titleRemoved: boolean
      pinned: boolean
      handled: boolean
      forumEnabled: boolean
    }
  | { kind: 'reply'; id: number; authorName: string }
type Action = 'pin' | 'handled' | 'redact' | 'delete'

/**
 * A Site Administrator's actions on a thread ("More") or on one reply ("⋯"), in the lesson page's menu
 * (`useAnchoredMenu`, `.share-menu`), and the dialog each opens.
 *
 * All writes use the existing moderation endpoints, never ordinary REST updates.
 */
export default function ModerationControls({
  target,
  bodyRemoved,
}: {
  target: Target
  bodyRemoved: boolean
}) {
  const router = useRouter()
  const { open: menuOpen, setOpen: setMenuOpen, wrapRef, triggerRef, panelRef } = useAnchoredMenu()
  const inFlight = useRef(false)
  const [action, setAction] = useState<Action | null>(null)
  const [title, setTitle] = useState(false)
  const [body, setBody] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const topic = target.kind === 'topic' ? target : null
  // The thread page keys these controls by the saved pin and Handled state when the refresh arrives.
  const [pinned, setPinned] = useState(topic?.pinned ?? false)
  const [handled, setHandled] = useState(topic?.handled ?? false)
  const pinLabel = pinned ? 'Unpin' : 'Pin'
  const handledLabel = `Mark as ${handled ? 'open' : 'handled'}`
  // Each action's dialog in one place. ⚑ The TITLE states the scope, so the confirm button is one word
  // (operator decision 2026-10-22). The thread's own Delete item keeps "Delete thread": it is the
  // only place the destructive scope can be read before the dialog opens. Pin and Handled need no
  // body: the title is the whole question.
  const dialog = action
    ? {
        pin: { title: `${pinLabel} this discussion`, confirm: pinLabel, body: null },
        handled: {
          title: `Mark this discussion as ${handled ? 'open' : 'handled'}`,
          confirm: 'Mark',
          body: null,
        },
        delete: {
          title: 'Delete entire thread and all replies',
          confirm: 'Delete',
          body: 'This cannot be undone.',
        },
        redact: {
          title: 'Redact',
          confirm: 'Redact',
          body: 'Remove the selected text permanently? This cannot be undone. Existing backups keep the text until they age out.',
        },
      }[action]
    : null
  const destructive = action === 'redact' || action === 'delete'
  const canRedact = !bodyRemoved || (topic != null && !topic.titleRemoved)

  const start = (next: Action) => {
    // Focus goes to the menu's button before the dialog opens: the chosen item is about to disappear,
    // and the dialog returns focus to whatever had it.
    setMenuOpen(false)
    triggerRef.current?.focus()
    setTitle(false)
    setBody(false)
    setError(null)
    setAction(next)
  }

  const confirm = async () => {
    if (!action || inFlight.current || uncertain) return
    if (action === 'redact' && topic && !title && !body) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(
        `/api/discussion-${topic ? 'topics' : 'replies'}/${target.id}/${action}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            action === 'pin'
              ? { pinned: !pinned }
              : action === 'handled'
                ? { handled: !handled }
                : action === 'redact' && topic
                  ? { ...(title ? { title: true } : {}), ...(body ? { body: true } : {}) }
                  : {},
          ),
          signal: AbortSignal.timeout(30_000),
        },
      )
      if (!response.ok) {
        // ⚑ The target changed under us (review of #380, 2026-10-11), so show what is true rather than
        // leave live controls on a stale page. 404: the post is gone, and replies only go with their
        // thread, so the thread is gone; return to the list. 409: another administrator already
        // redacted it; re-render, and the page shows the removal. Other refusals (validation, rate
        // limit, permission) keep the dialog and its message so the administrator can act on it.
        if (response.status === 404) {
          setAction(null)
          router.push('/discuss')
          return
        }
        if (response.status === 409) {
          setAction(null)
          router.refresh()
          return
        }
        setError(await wireErrorMessage(response, 'Could not complete this action'))
        // A server failure can follow a committed write. Re-read before attempting another action.
        if (response.status >= 500) setUncertain(true)
        return
      }
      if (action === 'pin') setPinned(!pinned)
      if (action === 'handled') setHandled(!handled)
      setAction(null)
      if (action === 'delete') router.push('/discuss')
      else router.refresh()
    } catch {
      setUncertain(true)
      setError('We could not confirm the result. Reload to see what changed before trying again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  // Order Pin · Delete thread · Redact (operator decision 2026-10-22), Handled beside Pin (issue 1193).
  const items: { action: Action; label: string; danger?: boolean }[] = [
    ...(topic?.forumEnabled
      ? [
          { action: 'pin' as const, label: pinLabel },
          { action: 'handled' as const, label: handledLabel },
        ]
      : []),
    ...(topic ? [{ action: 'delete' as const, label: 'Delete thread', danger: true }] : []),
    ...(canRedact ? [{ action: 'redact' as const, label: 'Redact' }] : []),
  ]
  if (items.length === 0) return null

  return (
    <div
      className="disc-moderation"
      role="group"
      aria-label={topic ? 'Thread moderation' : 'Reply moderation'}
    >
      <span className="share-wrap" ref={wrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className={topic ? 'btn btn--quiet' : 'btn btn--quiet btn--compact'}
          aria-expanded={menuOpen}
          aria-label={
            target.kind === 'reply'
              ? `More actions for the reply by ${target.authorName}`
              : undefined
          }
          onClick={() => setMenuOpen((value) => !value)}
        >
          {topic ? 'More ▾' : '⋯'}
        </button>
        {menuOpen && (
          <div className="share-menu disc-moderation__menu" ref={panelRef}>
            {items.map(({ action, label, danger }) => (
              <button
                key={action}
                type="button"
                className={`share-menu__item${danger ? ' share-menu__item--danger' : ''}`}
                disabled={busy || uncertain}
                onClick={() => start(action)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </span>
      {uncertain && !action && (
        <>
          <p className="inline-error" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload
          </button>
        </>
      )}
      {dialog && (
        <Modal
          title={dialog.title}
          onClose={() => {
            if (!inFlight.current) setAction(null)
          }}
        >
          <form
            className="modal__form"
            onSubmit={(event) => {
              event.preventDefault()
              void confirm()
            }}
          >
            {dialog.body && <p className="modal__body">{dialog.body}</p>}
            {action === 'redact' && topic && (
              <fieldset disabled={busy || uncertain} className="disc-redact-options">
                <legend>Text to remove</legend>
                {!topic.titleRemoved && (
                  <label>
                    <input
                      type="checkbox"
                      checked={title}
                      onChange={(event) => setTitle(event.target.checked)}
                    />{' '}
                    Title
                  </label>
                )}
                {!bodyRemoved && (
                  <label>
                    <input
                      type="checkbox"
                      checked={body}
                      onChange={(event) => setBody(event.target.checked)}
                    />{' '}
                    Opening post
                  </label>
                )}
              </fieldset>
            )}
            {action === 'redact' && !topic && <p>Remove this reply’s text.</p>}
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal__actions modal__actions--pair">
              <button type="button" className="btn" disabled={busy} onClick={() => setAction(null)}>
                Cancel
              </button>
              {uncertain ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => window.location.reload()}
                >
                  Reload
                </button>
              ) : (
                <button
                  type="submit"
                  className={destructive ? 'btn btn--danger' : 'btn btn--primary'}
                  disabled={busy || (action === 'redact' && !!topic && !title && !body)}
                  aria-busy={busy}
                >
                  {busy ? 'Working…' : dialog.confirm}
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
