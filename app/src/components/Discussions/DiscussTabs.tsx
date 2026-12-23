import React from 'react'
import Link from 'next/link'

import { MOST_DISCUSSED_PATH } from '@/lib/mostDiscussed'

const TABS = [
  { id: 'list', href: '/discuss', label: 'All discussions' },
  { id: 'most-discussed', href: MOST_DISCUSSED_PATH, label: 'Most discussed' },
] as const

/** The Discussions page's two views. Links, because each view is a page with its own address. */
export default function DiscussTabs({ current }: { current: (typeof TABS)[number]['id'] }) {
  return (
    <nav className="disc-tabs" aria-label="Discussion views">
      {TABS.map(({ id, href, label }) => (
        <Link key={id} href={href} aria-current={id === current ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  )
}
