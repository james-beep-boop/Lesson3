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
 * The Discussions page's views. Links, because each view is a page with its own address. While
 * Discussions are switched off only Most edited is left: it holds no posts.
 */
export default function DiscussTabs({
  current,
  forumEnabled,
}: {
  current: TabId
  forumEnabled: boolean
}) {
  return (
    <nav className="disc-tabs" aria-label="Discussion views">
      {TABS.filter(({ id }) => forumEnabled || id === 'most-edited').map(({ id, href, label }) => (
        <Link key={id} href={href} aria-current={id === current ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  )
}
