import React from 'react'

import NewTabLink from '@/components/NewTabLink'

import { parentOf, type GuidePanelId } from './panelState'

/** A Guide section, opened and focused: `/guide?open=manage&at=manage.backups`. */
export const guideSectionHref = (section: GuidePanelId): string =>
  `/guide?open=${parentOf(section) ?? section}&at=${section}`

/**
 * The small **Help** link on a Manage panel or the setup page, to the Guide section about it
 * (issue 885). It opens in a new tab, so a chosen file or a half-filled form on this page survives.
 * `topic` names the page part for a screen reader: "Help with Backups, opens in a new tab".
 */
export function GuideHelpLink({ section, topic }: { section: GuidePanelId; topic: string }) {
  return (
    <NewTabLink href={guideSectionHref(section)} name={`Help with ${topic}`}>
      Help
    </NewTabLink>
  )
}
