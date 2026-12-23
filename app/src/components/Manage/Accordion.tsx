'use client'

/**
 * Manage accordion — the disclosure shell (D7/D7a).
 *
 * A disclosure LIST, not a strict accordion: several panels may be open at once, because an
 * administrator comparing two of them should not have one snap shut. Semantics follow the APG
 * disclosure pattern already used in `UserMenu` — `<h3><button aria-expanded aria-controls>` — so a
 * screen reader announces a heading whose control states whether its region is showing.
 *
 * ⚑ CLOSING A PANEL DOES NOT UNMOUNT IT. Today's panels hold consequential local state that a stray
 * click on a heading would otherwise destroy: `DeletePlansPanel`'s selected rows AND active search (a
 * multi-select assembled across a curriculum tree), and the Roles & Access panel's pending picker
 * selections. `{open && <Panel/>}` would silently discard that work, so D7a specifies the lifecycle.
 *
 * ⚑ AND THE `hidden` ATTRIBUTE IS NOT SELF-ENFORCING. An element with `hidden` and any class that sets a
 * `display` value renders in full while still claiming to be closed. The guard in `app-manage.scss` is
 * therefore load-bearing: without it the first panel that needs a layout container leaks its contents
 * onto a page that says it is collapsed.
 */
import React, { createContext, useContext, useEffect, useId, useRef } from 'react'

import { GuideHelpLink } from '../Guide/GuideHelpLink'
import type { GuidePanelId } from '../Guide/panelState'
import { useOpenPanels, type OpenPanels } from './useOpenPanels'
import { managePanelAnchor, parentOf, type PanelId } from './panelState'

const AccordionContext = createContext<OpenPanels | null>(null)

function useAccordion(): OpenPanels {
  const ctx = useContext(AccordionContext)
  if (!ctx) throw new Error('<AccordionPanel> must be rendered inside <AccordionProvider>')
  return ctx
}

/**
 * The `?at=` jump target this page was arrived at with, for the component that owns that target to
 * scroll and focus itself. Null once consumed, and on any ordinary load.
 *
 * Getting-started links name a panel heading. An `sg-12` target instead names a subject-grade's cell
 * in Roles & Access, and `user-12` a person's row in People; those panels handle their own.
 */
const INERT_JUMP_TARGET = {
  consume: (_target: string) => undefined,
  target: null,
} as const

export function useJumpTarget(): {
  consume: OpenPanels['consumeJumpTarget']
  target: string | null
} {
  // Null outside Manage keeps independently-tested/reused group widgets inert; only the provider
  // can supply a URL target, so there is no useful failure to surface in that case.
  const context = useContext(AccordionContext)
  return context
    ? { consume: context.consumeJumpTarget, target: context.jumpTarget }
    : INERT_JUMP_TARGET
}

/** Whether a panel is currently disclosed. Used by lazy children so a hidden panel does no work. */
export function usePanelOpen(id: PanelId): boolean {
  return useAccordion().isOpen(id)
}

/** Navigate to another panel as one reversible history entry (D7a). */
export function usePanelJump(): OpenPanels['jumpTo'] {
  return useAccordion().jumpTo
}

/**
 * Wraps the panel set and owns the shared open state.
 *
 * `available` is the list of panel ids the SERVER actually rendered for this caller — the role gate.
 * It is what makes D7a's "role-inaccessible ids are ignored silently" true by construction rather
 * than by a second role check on the client: an id the server never rendered can never be opened,
 * whatever the URL says.
 */
export function AccordionProvider({
  available,
  initialOpen,
  initialAt = null,
  children,
}: {
  available: readonly PanelId[]
  /** The open set the SERVER computed from the request query — see the ⚑ in `useOpenPanels`. */
  initialOpen: readonly PanelId[]
  /** The `?at=` jump target from the same request, or null. */
  initialAt?: string | null
  children: React.ReactNode
}) {
  const state = useOpenPanels(available, initialOpen, initialAt)
  return <AccordionContext.Provider value={state}>{children}</AccordionContext.Provider>
}

/** One disclosure panel. Heading rank is derived from the id — see below. */
export function AccordionPanel({
  id,
  title,
  count,
  help,
  children,
}: {
  id: PanelId
  title: string
  /** The Guide section about this panel: a small Help link at the top of its body (issue 885). */
  help?: GuidePanelId
  /** Shown after the title as " (n)" when non-zero, so a closed panel still says how much it holds
   *  (Proposal B: a person's own versions and drafts). Part of the button's accessible name. */
  count?: number
  children: React.ReactNode
}) {
  // ⚑ Rank is DERIVED from the id, never passed in. The id grammar already IS the nesting grammar
  // (`plans.mine` is nested by construction, and `panelState` pins the two-level cap), so a
  // `level` prop would be a second statement of the same fact — one that can silently disagree.
  // Boxes sit under a plain `<h2>` section title, so they are `<h3>` and a nested one is `<h4>`.
  // Forgetting it on a nested panel produced a heading inside another of the same rank: no type error,
  // and the E2E `getByRole('heading', { name })` queries do not assert rank, so nothing would fail.
  const nested = parentOf(id) !== null
  const { isOpen, toggle } = useAccordion()
  const open = isOpen(id)
  const reactId = useId()
  const panelId = `manage-panel-${reactId}`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { target, consume } = useJumpTarget()
  const anchor = managePanelAnchor(id)
  useEffect(() => {
    const trigger = triggerRef.current
    if (!open || target !== anchor || !trigger) return
    trigger.focus({ preventScroll: true })
    trigger.scrollIntoView({ block: 'center' })
    consume(anchor)
  }, [anchor, consume, open, target])

  const Heading = nested ? 'h4' : 'h3'

  // The box is the lesson page's (`.doc-disclosure`), at both levels (owner decision 2026-12-22, #1116).
  return (
    <section className="lp-accordion doc-disclosure">
      <Heading className="lp-accordion__heading">
        <button
          type="button"
          id={anchor}
          ref={triggerRef}
          className="lp-accordion__trigger doc-disclosure__title"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => toggle(id)}
        >
          {count ? `${title} (${count})` : title}
        </button>
      </Heading>
      {/* `hidden` rather than conditional rendering — see the ⚑ in this file's header. */}
      <div className="lp-accordion__panel" id={panelId} hidden={!open}>
        {help && (
          <p className="lp-manage__desc">
            <GuideHelpLink section={help} topic={title} />
          </p>
        )}
        {children}
      </div>
    </section>
  )
}
