'use client'

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'

import { parentOf, withAncestors, type GuidePanelId } from './panelState'
import RoleChips, { type RoleChipKind } from './RoleChips'

interface GuideAccordionState {
  isOpen: (id: GuidePanelId) => boolean
  toggle: (id: GuidePanelId) => void
  /** Open a panel and its parent, then bring its heading into view and focus it. */
  reveal: (id: GuidePanelId) => void
}

function focusTrigger(id: GuidePanelId) {
  const trigger = document.getElementById(`guide-trigger-${id}`)
  if (!(trigger instanceof HTMLButtonElement)) return
  trigger.scrollIntoView({ block: 'start' })
  trigger.focus({ preventScroll: true })
}

const GuideAccordionContext = createContext<GuideAccordionState | null>(null)

function useGuideAccordion(): GuideAccordionState {
  const context = useContext(GuideAccordionContext)
  if (!context) throw new Error('<GuideAccordionPanel> must be inside <GuideAccordion>')
  return context
}

export function GuideAccordion({
  available,
  initialOpen,
  focusTarget,
  children,
}: {
  available: readonly GuidePanelId[]
  initialOpen: readonly GuidePanelId[]
  focusTarget: GuidePanelId | null
  children: React.ReactNode
}) {
  const [open, setOpen] = useState<GuidePanelId[]>(() => [...initialOpen])
  const [revealed, setRevealed] = useState<{ id: GuidePanelId } | null>(null)
  // `available` is a stable, server-computed prop for the lifetime of the page — recompute the Set
  // only when it actually changes, not on every open/close re-render.
  const availableSet = useMemo(() => new Set(available), [available])

  useEffect(() => {
    if (focusTarget) focusTrigger(focusTarget)
  }, [focusTarget])

  // After the render that opened it, so a panel inside a closed section has a trigger to focus.
  useEffect(() => {
    if (revealed) focusTrigger(revealed.id)
  }, [revealed])

  const state: GuideAccordionState = {
    isOpen: (id) => open.includes(id),
    toggle: (id) => {
      if (!availableSet.has(id)) return
      setOpen((current) =>
        current.includes(id)
          ? current.filter((item) => item !== id && parentOf(item) !== id)
          : withAncestors([...current, id]),
      )
    },
    reveal: (id) => {
      if (!availableSet.has(id)) return
      setOpen((current) => withAncestors([...current, id]))
      // A fresh object, so choosing the same card twice scrolls back to it again.
      setRevealed({ id })
    },
  }

  return <GuideAccordionContext.Provider value={state}>{children}</GuideAccordionContext.Provider>
}

/**
 * A link to a guide panel. Without JavaScript, or opened in a new tab, it is an ordinary deep link;
 * on the page it opens the panel in place and moves focus to its heading.
 */
export function GuideRevealLink({
  target,
  className,
  children,
}: {
  target: GuidePanelId
  className?: string
  children: React.ReactNode
}) {
  const { reveal } = useGuideAccordion()
  return (
    <a
      className={className}
      href={`/guide?at=${target}`}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return
        event.preventDefault()
        reveal(target)
      }}
    >
      {children}
    </a>
  )
}

export function GuideAccordionPanel({
  id,
  title,
  subtitle,
  who,
  anchorId,
  legacyAnchors = [],
  children,
}: {
  id: GuidePanelId
  title: string
  subtitle?: string
  /** Who can do this task: shown at the top of a task's panel, and beside a section's heading. */
  who?: readonly RoleChipKind[]
  /** Retain the previous public guide anchors when a section becomes an accordion. */
  anchorId?: string
  /**
   * Fragments of the earlier role-based sections that now land here (`/guide#editors` → Adapt a
   * lesson), kept for links already published. Each is an empty marker at the top of the section.
   */
  legacyAnchors?: readonly string[]
  children: React.ReactNode
}) {
  const nested = parentOf(id) !== null
  const Heading = nested ? 'h3' : 'h2'
  const { isOpen, toggle } = useGuideAccordion()
  const open = isOpen(id)
  // Every GuidePanelId is rendered exactly once on the page, so `id` is already a stable, unique
  // key — no need for `useId()`'s generated one.
  const panelId = `guide-panel-${id}`
  const triggerId = `guide-trigger-${id}`

  return (
    <section
      className={`guide-accordion__item${nested ? ' guide-accordion__item--nested' : ''}`}
      id={anchorId ?? id}
    >
      {legacyAnchors.map((anchor) => (
        <span key={anchor} id={anchor} />
      ))}
      <Heading className="guide-accordion__heading">
        <button
          id={triggerId}
          type="button"
          className="guide-accordion__trigger"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => toggle(id)}
        >
          <span className="guide-accordion__title">
            {title}
            {!nested && who && <RoleChips who={who} inline />}
          </span>
          <span className="guide-accordion__marker" aria-hidden="true" />
        </button>
      </Heading>
      {subtitle && <p className="guide-accordion__subtitle">{subtitle}</p>}
      <div
        className="guide-accordion__panel"
        id={panelId}
        role="region"
        aria-labelledby={triggerId}
        hidden={!open}
      >
        {nested && who && <RoleChips who={who} />}
        {children}
      </div>
    </section>
  )
}
