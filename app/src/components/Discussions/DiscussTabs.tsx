import React from 'react'
import Link from 'next/link'

import { MOST_DISCUSSED_PATH } from '@/lib/mostDiscussed'
import { MOST_EDITED_PATH } from '@/lib/mostEdited'

const TABS = [
  { id: 'list', href: '/discuss', label: 'All discussions' },
  { id: 'most-discussed', href: MOST_DISCUSSED_PATH, label: 'Most discussed' },
  { id: 'most-edited', href: MOST_EDITED_PATH, label: 'Most edited' },
] as const
type TabId = (typeof TABS)[number]['id']

/**
 * The Discussions page's views. Links, because each view is a page with its own address. `hidden` names
 * the ones this reader cannot open: most of them are not found while Discussions are switched off.
 */
export default function DiscussTabs({
  current,
  hidden = [],
}: {
  current: TabId
  hidden?: readonly TabId[]
}) {
  return (
    <nav className="disc-tabs" aria-label="Discussion views">
      {TABS.filter(({ id }) => !hidden.includes(id)).map(({ id, href, label }) => (
        <Link key={id} href={href} aria-current={id === current ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  )
}
