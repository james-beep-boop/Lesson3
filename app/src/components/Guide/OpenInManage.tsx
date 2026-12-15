import Link from 'next/link'
import React from 'react'

import type { PanelId } from '@/components/Manage/panelState'
import { manageStepHref } from '@/lib/gettingStarted'

/**
 * **Open in Manage** at the top of a Guide section that describes a Manage panel (issue 885). The
 * Guide shows each section only to readers whose role can use it, with the same predicate Manage
 * uses for the panel (`Guide/availability.ts`), so the link is rendered inside the section.
 */
export function OpenInManage({ panel }: { panel: PanelId | 'upload' }) {
  return (
    <p className="guide-more">
      <Link href={manageStepHref(panel)}>Open in Manage</Link>
    </p>
  )
}
