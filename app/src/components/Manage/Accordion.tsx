'use client'

/**
 * Manage accordion — the disclosure shell (D7/D7a).
 *
 * A disclosure LIST, not a strict accordion: several panels may be open at once, because an
 * administrator comparing two of them should not have one snap shut. Semantics follow the APG
 * disclosure pattern already used in `UserMenu` — `<h2><button aria-expanded aria-controls>` — so a
 * screen reader announces a heading whose control states whether its region is showing.
 *
 * ⚑ CLOSING A PANEL DOES NOT UNMOUNT IT. Today's panels hold consequential local state that a stray
 * click on a heading would otherwise destroy: `DeletePlansPanel`'s selected rows AND active search (a
 * multi-select assembled across a curriculum tree), `UploadBundles`'s chosen files including the
 * native input's value, and the editors widget's pending picker selections. `{open && <Panel/>}` is
 * the shorter thing to write and it silently throws that work away, which is why D7a specifies the
 * lifecycle rather than leaving it to whoever typed first.
 *
 * ⚑ AND THE `hidden` ATTRIBUTE IS NOT SELF-ENFORCING. Measured on this page (2026-08-17): a bare
 * `<div hidden>` inside `.lp-admin-dash` computes `display: none` with zero client rects — Payload's
 * cascade does not interfere — but the SAME element carrying any class with a `display` value
 * (`flex` or `block`) renders in full, 1 rect and ~25px tall, while still claiming to be closed. No
 * `[hidden]` guard rule existed anywhere in the loaded stylesheets. The guard in `custom.scss` is
 * therefore load-bearing, not belt-and-braces: without it the first panel that needs a layout
 * container leaks its contents onto a page that says it is collapsed.
 */
import Link from 'next/link'
import React, { createContext, useContext, useEffect, useId, useRef } from 'react'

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
 * Getting-started links name a panel heading. An `sg-12` target instead names a subject-grade
 * group inside Roles & Access and is handled by that group.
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

/** One disclosure panel. Heading rank and type size are derived from the id — see below. */
export function AccordionPanel({
  id,
  title,
  count,
  children,
}: {
  id: PanelId
  title: string
  /** Shown after the title as " (n)" when non-zero, so a closed panel still says how much it holds
   *  (Proposal B: a person's own versions and drafts). Part of the button's accessible name. */
  count?: number
  children: React.ReactNode
}) {
  // ⚑ Rank is DERIVED from the id, never passed in. The id grammar already IS the nesting grammar
  // (`plans.mine` is nested by construction, and `panelState` pins the two-level cap), so a
  // `level` prop would be a second statement of the same fact — one that can silently disagree.
  // Forgetting it on a nested panel produced an `<h2>` at 20px inside another `<h2>`: no type error,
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

  // A top-level accordion header IS the 20px section heading it replaces; a nested one is the 18px
  // sub-region. Both come from the existing scale — see the heading-rank note in `app-tokens.scss`,
  // which makes that a rule rather than a preference.
  const Heading = nested ? 'h3' : 'h2'
  const headingClass = `lp-accordion__heading${nested ? '' : ' lp-accordion__heading--section'}`

  return (
    <section className="lp-accordion">
      <Heading className={headingClass}>
        <button
          type="button"
          id={anchor}
          ref={triggerRef}
          className="lp-accordion__trigger"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => toggle(id)}
        >
          {/* Decorative: the disclosure state is already carried by aria-expanded, so the marker is
              hidden from the accessibility tree rather than announced a second time as a character. */}
          <span className="lp-accordion__marker" aria-hidden="true" />
          {count ? `${title} (${count})` : title}
        </button>
      </Heading>
      {/* `hidden` rather than conditional rendering — see the ⚑ in this file's header. */}
      <div className="lp-accordion__panel" id={panelId} hidden={!open}>
        {children}
      </div>
    </section>
  )
}

/** A top-level row that navigates directly to its screen. */
export function ManageUploadLink() {
  const anchor = managePanelAnchor('upload')
  const ref = useRef<HTMLAnchorElement>(null)
  const { target, consume } = useJumpTarget()
  useEffect(() => {
    if (target !== anchor || !ref.current) return
    ref.current.focus({ preventScroll: true })
    ref.current.scrollIntoView({ block: 'center' })
    consume(anchor)
  }, [anchor, consume, target])

  return (
    <section className="lp-accordion">
      <h2 className="lp-accordion__heading lp-accordion__heading--section">
        <Link id={anchor} ref={ref} href="/ares-upload" className="lp-accordion__trigger">
          Upload ARES files
          <span className="lp-accordion__marker" aria-hidden="true" />
        </Link>
      </h2>
    </section>
  )
}
