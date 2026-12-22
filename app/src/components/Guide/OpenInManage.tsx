import Link from 'next/link'
import React from 'react'

import { managePanelAnchor, parentOf, type PanelId } from '@/components/Manage/panelState'
import { manageStepHref } from '@/lib/gettingStarted'

/**
 * Where Open in Manage goes: the panel, open and focused. A nested panel's link also names its box
 * (`?open=plans,plans.versions`), because some children show only when they have something in
 * them (Delete individual versions, Set an Official version). Without one, Manage drops the child
 * and still opens the box that would hold it.
 */
export function openInManageHref(panel: PanelId | 'upload'): string {
  const parent = panel === 'upload' ? null : parentOf(panel)
  return parent
    ? `/manage?open=${parent},${panel}&at=${managePanelAnchor(panel)}`
    : manageStepHref(panel)
}

/**
 * **Open in Manage** at the top of a Guide section that describes a Manage panel (issue 885). The
 * Guide shows each section only to readers whose role can use it, with the same predicate Manage
 * uses for the panel (`Guide/availability.ts`), so the link is rendered inside the section. Where
 * Manage has a further condition (browser updates on, Roles & Access groups), the page checks it.
 */
export function OpenInManage({ panel }: { panel: PanelId | 'upload' }) {
  return (
    <p className="guide-more">
      <Link href={openInManageHref(panel)}>Open in Manage</Link>
    </p>
  )
}
